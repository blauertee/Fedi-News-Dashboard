# Scoring & interest learning — design & rationale

How the page ranks items and how it learns each user's interests. This is the design
reference for the scoring work; the user-facing goals live in
[ROADMAP.md](../ROADMAP.md) ("Personalized scoring & interest learning"). Every decision
below is stated with **why**, so a future change has to argue with the reason, not just
the formula.

---

## The score, in one line

```
score = (p + boost) · gate
```

- **`p` — popularity**, normalized to `(0,1)`.
- **`boost` — positive interest**, additive and specificity-weighted, bounded to `[0, β]`.
- **`gate` — negative interest / hide**, multiplicative and un-damped, in `[0,1]`.
  Items whose `gate` falls below `GATE_HIDE_EPS` are **left out of every edition
  entirely**, not tail-ranked.

Everything is bounded (`score ∈ [0, 1+β]`), so nothing runs away, and the two interest
channels are deliberately asymmetric because *love* and *hide* have opposite requirements
(explained in §3–§4). Ties (common on a cold start, where every `p` is neutral) are broken
deterministically by recency (`created_at` descending), so equal scores don't
reshuffle between refreshes.

---

## 1. Popularity `p` — a bounded, outlet-relative signal

```
E     = favourites + K_BOOST · reblogs       # raw engagement, summed across sharers
x     = ln(1 + E)                            # log-compress
p_rel = σ((x − μ̂_outlet) / σ̂_outlet)         # z vs the blended outlet baseline (below)
p_abs = σ((x − μ_pool) / σ_pool)             # z vs the pooled all-outlets baseline
p     = (1 − W_ABS)·p_rel + W_ABS·p_abs   ∈ (0,1)
```

**Why log-engagement.** Real engagement is heavy-tailed: a few viral posts at ~200 boosts, a
broad middle around 10–20, and a long tail at 0–3. Raw `E` lets the handful of virals dominate
any average or z-score. `ln(1+E)` compresses the tail (200→5.3, 15→2.8, 1→0.7, 0→0) so the
middle and tail keep resolution.

**Why per-outlet.** A wire service posts 50 items/day, a niche blog one a week; comparing
their raw counts is meaningless. Judging each outlet against *its own* baseline means
"unusually popular *for this outlet*", which is what we actually want to surface. A single
global mean would drown small outlets.

**Why also blend in an absolute term (`W_ABS`).** Pure per-outlet relativity has a sharp edge:
once baselines are populated, a *modest* post from a normally-quiet outlet (well above its own
low baseline) can outrank a *genuinely viral* post from an always-loud outlet (merely normal for
it). Runtime-observed: a 6-share post beating a 100-share post. That is sometimes what you want
and sometimes absurd, so popularity blends the outlet-relative `p_rel` with an **absolute**
`p_abs` (the same log-engagement z-scored against the *pooled* baseline, ignoring the outlet's
own history). `W_ABS ∈ [0,1]` is the relativity-vs-virality dial: `0` = pure per-outlet (the old
behaviour), `1` = pure absolute, default `0.5` — calibrated on real timelines so a low-engagement
post from a quiet outlet no longer buries a genuinely viral one, while a *real* outlet-relative
outlier (decent absolute engagement that is unusual for its outlet) still surfaces. Both terms
share the `SIGMA_MIN` variance floor so a low-variance outlet or pool can't produce a runaway
z-score.

**The outlet has to be known.** `p_rel` has its share of the blend only once the outlet's buffer
holds `BASELINE_MIN` posts; below that the share grows with their number, and `p_abs` takes
the rest. On a personal timeline most outlets turn up a few times a day: their "own" baseline
was the pool's, and their stories were judged twice by the same yardstick.

**No reaction yet is no verdict.** Minutes after publication every story stands at zero. By
`p_rel` a zero from an outlet that is usually loud was a flop, the same zero from an unknown
website perfectly normal — so the unknown website led. With `E = 0`, `p = p_abs`: the same for
everybody.

**The boost that brought it doesn't count.** A story that is only in the timeline because
somebody boosted it has at least that one boost, or it wouldn't be there; a followed outlet's
own post starts at none. That boost is subtracted (`pipeline/sharers.countedEngagement`).

**Why the sigmoid.** We need popularity on the same bounded scale as the interest terms so the
final score is comparable and can't be dominated by one runaway component. `z` is ~N(0,1) per
outlet, so `σ(z)` lands the broad middle near 0.5, saturates the virals toward 1, and sinks the
tail toward 0 — a faithful, bounded picture of the described distribution.

### The baseline is a ring buffer, and it updates

Engagement keeps federating in after an item is first seen, and `StatsUpdater` keeps
re-reading items' engagement on every refresh. A baseline built once from *first-sight* values
would therefore be compared against ever-*maturing* values — every item would drift "hot"
as it aged, purely mechanically. So the baseline is **updatable by construction**:

- Per outlet, a **ring buffer** of the last `BASELINE_WINDOW` (default 50) log-engagement
  values `x`, keyed by canonical URL, in the CACHE tier.
- **First sight** of an item inserts its `x` (evicting the oldest entry when full).
- When a refresh re-reads an item, `StatsUpdater` **overwrites** its buffered entry with
  the re-fetched `x` (if the entry is still in the window) — replacement is a keyed write,
  so nothing is ever double-counted.
- `μ` and `σ` are computed on demand over the buffer — at ≤50 floats per outlet this is
  trivially cheap, numerically exact, and needs no incremental-statistics machinery.

The updater refreshes within a **per-tick request budget** (`refresh.statsUpdater`):
the edition's stories every tick (as far as `visibleShare` of the budget covers them), the
others in rotation, stalest first. The pool holds a day and a half of stories, so a
full rotation takes hours; "stalest" is therefore relative to a post's age
(`staleness`: time since its counts were read ÷ its age then). Counts grow roughly with
the logarithm of a post's age, so this spends the budget where they still move: a post
in its first hours comes round about every hour, yesterday's a few times a day. The
residual lag only makes a reserve item look slightly *less* mature than it is, and it is
bounded by the rotation, not by the item's age — the systematic "everything drifts hot as it ages" bias of a first-sight
baseline still never appears. This also self-heals the cold-insert problem: a
two-minute-old post's near-zero `x` doesn't permanently drag the outlet's mean down,
because a later refresh overwrites it with the matured value.

### A caveat: counts depend on the home server

Favourites and boosts are what the **user's own server** has heard of. Mastodon
doesn't collect them from everywhere: a server learns of a favourite if it is on
its own accounts or the post's author is, and of a boost if somebody there follows
the booster. The same story can show 200 boosts on a large server and 2 on a small
one, and on a small one most counts are 0 or 1.

Popularity stays defined there, but it says less:

- Baselines are built from the same server's counts, so the *scale* cancels out —
  a story isn't punished for being read on a small server.
- With all counts equal, `σ` is 0 and `SIGMA_MIN` takes its place: `p = 0.5`
  everywhere, never a division by zero, and the order falls back to recency
  (`byRank`). One favourite among zeros is a mild lead, not a hit.
- The *resolution* is gone: most stories tie. Anything that picks a single story
  should therefore not lean on `popularity` alone — source, section, flags and
  recency carry more there.

`supply.test.mjs` pins these cases down; the dev-only `engagement` debug channel
shows how flat a real feed's counts are (see [DEBUG.md](DEBUG.md)).

### Stories a hashtag brought

A story that only a followed hashtag brought (`NewsItem.viaTag`,
[HASHTAG-FOLLOW.md](HASHTAG-FOLLOW.md)) was shared by a stranger, whose few favourites
measure nothing: its `p` is fixed at 0.5, its score capped at 0.85, and it is kept out of the
outlets' baselines. It competes only with its like, in a block of its own.

### Blending, not switching: the shrinkage baseline

A brand-new outlet has no baseline yet. Rather than hard-switching between "outlet" and
"global" stats at a sample-count threshold — which would make `p` jump discontinuously the
moment an outlet crosses it, a spurious reorder event on an otherwise calm page — the
baseline **blends** outlet and pooled statistics by sample weight:

```
n       = outlet buffer size
μ_g, σ_g = pooled stats over ALL outlets' buffers     # derived, no separate store
μ̂       = (n·μ_o + SHRINKAGE_K·μ_g) / (n + SHRINKAGE_K)
σ̂²      = (n·σ_o² + SHRINKAGE_K·σ_g²) / (n + SHRINKAGE_K)
σ̂       = max(σ̂, SIGMA_MIN)                           # variance floor
```

A fresh outlet is judged almost entirely against the pool; as its buffer fills, its own
behaviour smoothly takes over — no cliff, no jump. With no data anywhere, `p = 0.5`
(neutral) so ordering defers to interest until a baseline forms.

**Why the variance floor.** A small outlet whose posts all get 0–2 favourites has
`σ_o ≈ 0`; without a floor, its first slightly-engaged post produces an exploding z-score
and a fake viral. `SIGMA_MIN` (log-space, default 0.3) caps how "surprised" the baseline
is allowed to be by one data point.

---

## 2. Per-topic affinity `a ∈ [−1, 1]` — one continuous spectrum

Each topic stores a single affinity `a` (neutral **0**, `+1` loved, `−1` hidden), in the
portable PROFILE topic tree.

**Why `[−1,1]` and not a `[0,1]` value plus a separate "mute" flag.** The user wants *hide* to
be the natural far end of the same dial they use to express "less / more", reachable
continuously by disliking a topic repeatedly — not a distinct boolean. A single signed,
bounded spectrum captures love → neutral → hide in one number, is symmetric, and can't grow
without bound. An unbounded evidence accumulator would need an extra squashing step and can
drift arbitrarily; a boolean mute is discontinuous and splits one concept into two controls.

**One canonical scale.** `a ∈ [−1,1]` is the *stored* form in `TopicStore` (a stored-shape
change bumps the tree's schema revision; stale data resets to neutral). Every formula in
this document is written in `a`-space and the code stores it as-is — there is no second
internal scale and no conversion boundary to get subtly wrong.

---

## 3. `boost` — positive interest, weighted by specificity **and support**

```
spec(t) = min(1, idf(t) / ln(1/SPECIFICITY_REF))^SPECIFICITY_EXP   # rare ⇒ 1, broad ⇒ ~0
conf(t) = df(t) / (df(t) + SUPPORT_K)                              # attested ⇒ 1, one-off ⇒ ~0
w(t)    = spec(t) · conf(t)                                        # inverted-U ∈ [0,1]
boost   = β · max over t with df(t) ≥ MIN_TAG_DF of  w(t)·max(0,a_t)^CONVEXITY
```

**Why a specificity-weighted max, not a weighted mean.** Two failure modes have to die at
once. *Takeover:* loving a broad root ("politics", on a large share of items) must not lift
every politics item and flood the page — `w(t)` handles that directly: a root's low idf
damps its contribution on **every** item, whether or not co-tags exist to dilute it.
*Dilution:* news pages routinely emit 10–15 rare keywords, and any formula that averages
over the whole tag set lets a crowd of neutral rare co-tags wash a loved niche tag out.
The max is immune by construction — the loved tag's contribution doesn't depend on what
else happens to be stuffed into the page's `keywords`. Multiple loved topics on one item
don't stack, but the strongest is already near the cap, which is the behaviour we want
from a *nudge*.

**Why a support term (`conf`), and why the specificity ceiling is not the noise floor.**
This is the fix for the "whichever article has the most tags wins" failure. Weighting by
idf *alone*, with the ceiling anchored at `MIN_TAG_DF`, made **every** tag seen ≤3 times
saturate at full weight — so a one-off keyword scraped off a single page outweighed the
subject the user actually reads (measured: 13× more boost for a `df=3` keyword than for a
topic on 20% of the feed). Since `boost` is a `max`, each extra keyword was another lottery
ticket, and articles with more tags simply held more of them (measured: 3× boost from 1 tag
→ 20 tags, and a +0.29 correlation between tag count and score). Two changes kill it:
`conf(t)` treats an under-attested tag as noise rather than as maximally informative, and
the `df ≥ MIN_TAG_DF` floor — the noise floor the README always documented and the
hierarchy already enforced, which the scorer used to ignore — keeps sub-floor tags out of
the boost entirely. Together `w` becomes an **inverted-U**: near zero for one-off keywords,
peaking at genuinely attested niche topics, falling away again for broad roots. After the
fix the same measurement gives a +0.05 tag-count correlation and a 412× gain separation
between the real subject and incidental keywords.

**Why `γ` applies to the affinity, not to the weighted product.** Squaring `w·a` crushed
both terms at once and left the whole interest channel at ~1% of its nominal strength
(popularity correlated with the final score at 1.000 — interest was effectively off).
Applying the convexity to `a` alone keeps "a topic you *really* like counts
disproportionately" while letting a well-learned interest actually move the page.

Unknown topics (`df = 0`) and sub-floor tags carry no boost signal and are skipped; the
**gate** (§4) deliberately has no such floor, because hiding must work for any topic.

**Why additive and bounded (`≤ β`).** Love should *nudge* ranking, not dominate it without
limit. Adding a bounded term to `p` means a fully-loved niche item can out-rank a viral neutral
one, but the effect is capped at `β` — no runaway. `β` is the single dial for "how much interest
can override raw popularity" (default balanced, ≈1).

**Why convex.** A topic you *really* like should count disproportionately more than one you
mildly like, so the response curve is `posAgg^CONVEXITY` (γ default 2): near-neutral affinities
barely register, strong preferences pull hard, and the result stays in `[0,1]` before scaling
by `β`. The exponent form is the whole spec — there is deliberately no second shaping curve.

---

## 4. `gate` — hiding, multiplicative, un-damped, tree-aware

```
a_eff(t) = min( a_t , min over ancestors(t) of a )    # a hidden root hides its subtree
gate     = 1 + min(0, min_t a_eff(t))     ∈ [0,1]     # driven by the worst effective topic
gate < GATE_HIDE_EPS  ⇒  item is in no edition
```

**Why multiplicative (and not additive / `−∞`).** A hide must win regardless of how popular an
item is — a viral post on a topic you've hidden should still disappear. Only multiplication
guarantees that: `gate = 0` forces `score = 0` whatever `p` and `boost` are, and every value in
between is a smooth *partial* suppression, giving the continuous slide-to-hide the user asked
for. A `−∞` additive sentinel can't express partial suppression and poisons any
averaging/sorting math with `NaN`/`Infinity`.

**Why un-damped (no idf here).** This is the deliberate asymmetry with §3. Hiding a *root* is a
feature we want; if specificity damped the gate the way it damps the boost, a broad topic could
never be hidden — its low idf would wash the hide out. So the gate ignores idf: any topic,
broad or niche, can pull the score to zero.

**Why tree-aware.** Affinities are stored per topic, but "hide politics" means the *subtree*,
not the literal tag: an item tagged only `socialDemocrats` must not slip past a hidden
`politics` just because the publisher omitted the parent tag. `a_eff` walks each item topic's
ancestor chain and takes the minimum, so hiding a root covers what belongs to it. What belongs
where comes from the topic dictionary, not from co-occurrence ([TOPICS.md](TOPICS.md) §3.4), and
is known for topics too rare to be in the tree as well. A topic without a certain parent has
none: a wrong one would hide stories nobody meant to hide. The boost deliberately does **not** propagate the same way: love of a root is
already expressed through the root tag the item actually carries, and propagating it downward
would re-open the takeover hole the specificity weight exists to close.

**Why `min` over topics, not a product.** A product would over-compound several *mild* dislikes
into an unintended near-hide. Taking the single most-disliked effective topic means an item is
suppressed by its worst match — matching the intuition "hide this item because of *that* topic."

**Why an explicit hide threshold.** Behavioural learning approaches `a = −1` geometrically
(§5) but never lands exactly on it, so without a threshold a "hidden-by-behaviour" topic's
items would still exist at `gate ≈ 0.05`, ranked at the tail — and a thin feed's visible
window would still show them. `GATE_HIDE_EPS` (default 0.1) turns "effectively hidden" into
*actually gone*: the pipeline drops the item before an edition ever sees it.

---

## 5. Learning — slow for broad topics, non-linear toward the extremes

```
g(t)   = R0 / (R0 + df(t)/N)                  # breadth-confidence: niche → ~1, broad → ~0
s      = k^(−CREDIT_SPLIT)                    # credit split across the item's k topics
open   : a ← a + α · g(t) · s · (1 − a)       # approach +1
dismiss: a ← a − ρ · g(t) · s · (a + 1)       # approach −1
```

**Why the credit is split across the item's topics.** One interaction is evidence about
*the item*, not independent evidence about each of its tags. Without a split, a single click
on a page that emits a dozen keywords minted a dozen full-strength affinities (measured: 6
clicks created 36 positive incidental keywords, 30 clicks created 228) — the raw material
for the tag-count bias in §3. Scaling each step by `k^(−CREDIT_SPLIT)` (default `0.5`, i.e.
`1/√k`) keeps a focused single-topic click strong while damping a keyword-stuffed one.
Per-topic actions (the dropdown's "not interested in *this* topic") have `k = 1` and are
unaffected.

**Why scale by breadth — and by the breadth *fraction*, not the raw count.** It is unlikely a
user means to retrain a topic that appears on half their feed from a single click, whereas one
interaction with a rare tag is strong evidence. `g` makes a broad topic move a little per
interaction and a niche one move freely. The input must be the *fraction* `df/N` (share of
items carrying the tag), not raw `df`: a raw count grows monotonically for the life of the
corpus, so `g = R0/(R0+df)` would decay **every** long-lived topic's learning rate toward
zero and an old profile would become untrainable. `df/N` is scale-free — it measures how broad
a tag *is*, not how long the app has been running — so learning speed stays stable as the
corpus grows.

**Why proportional approach (move a *fraction* of the way to the target).** It keeps `a` inside
`[−1,1]` by construction (no clamps), and its steps shrink as `a` nears an extreme — a built-in
non-linearity that (a) prevents one dismiss from lurching straight to a hide, and (b) makes the
final approach to a hide require sustained disinterest. Because `gate = 1 + a` (for `a < 0`),
each dismiss multiplies the gate by `(1 − ρ·g)` — geometric decay.

**The defaults, and what they mean.** With `ρ = 0.6`: a niche tag (`g ≈ 1`) goes
1 → 0.4 → 0.16 → 0.06 — under `GATE_HIDE_EPS` in **3 dismisses**, and a *single* dismiss
already suppresses it by 60%. That aggressiveness is intentional (a dismissal is a strong,
deliberate signal about a specific subject), but it is a consequence of the default, not of
the formula — `ρ` is the dial. A broad root (`df/N ≈ 0.3–0.5`, `g ≈ 0.1–0.25`) needs
**tens of dismissals** to reach the threshold: "expresses disinterest in a root REALLY
often ⇒ it hides." `α` (default 0.1) is calibrated against the nominal feed (§6) so one
open ≈ one rank.

**Collateral, transparency, undo.** "Less like this" updates *every* topic of the story,
and breadth-scaling makes the rarest tags — sometimes incidental ones (a journalist's name,
a one-off keyword) — move fastest toward the gate. We deliberately do **not** damp this in
the learner (that would undo the "specific subjects learn fast" property); the safety valve
is **Undo**, which restores exactly the affinities the click changed, and the Interests
dialog, where every topic can be set back to neutral. A wrong
inference must be *visible and reversible*, not merely rare.

**Why manual and learned hide differ.** Setting *Hide* in the Interests dialog is an explicit,
deliberate act, so it sets `a = −1` immediately. Behavioural learning is noisier, so it only
approaches `−1` gradually — you can't be accidentally trained into an instant hide.

**Locking.** A per-topic lock freezes automatic learning for topics the user has set by hand, so
behavioural drift can't override an explicit choice. (Stored on the topic node, in PROFILE.)

**Batched writes.** One interaction touches every topic on the item; the learner computes all
nudges and commits them through a single bulk `TopicStore` update, not one storage round-trip
per topic — a click on a ten-tag item is one write, not twenty.

---

## 6. Calibration & knobs

All magic numbers are config (`ranking`, `learning`, `ui.*`), so behaviour is tunable and
testable rather than baked in:

| Knob | Where | Default | Meaning |
|---|---|---|---|
| `K_BOOST` | `ranking` | 2 | Reblog weight in `E` |
| `BASELINE_WINDOW` | `ranking` | 50 | Ring-buffer capacity per outlet |
| `SHRINKAGE_K` | `ranking` | 8 | Pooled-baseline weight (pseudo-samples) |
| `SIGMA_MIN` | `ranking` | 0.5 | Variance floor (log-space) |
| `W_ABS` | `ranking` | 0.5 | Absolute-popularity weight (relativity ↔ virality) |
| `BASELINE_MIN` | `ranking` | 8 | Posts from which an outlet's own baseline has its full say |
| `BETA` (β) | `ranking` | 1 | Max boost — interest vs popularity dial |
| `CONVEXITY` (γ) | `ranking` | 2 | Boost curve exponent, applied to the affinity |
| `SPECIFICITY_REF` | `ranking` | 0.02 | Corpus fraction that counts as fully specific |
| `SPECIFICITY_EXP` | `ranking` | 2 | Steepness of the broad-topic (anti-takeover) damping |
| `SUPPORT_K` | `ranking` | 10 | Support half-point — damps under-attested tags |
| `GATE_HIDE_EPS` | `ranking` | 0.1 | Gate below this ⇒ item filtered out |
| `CLICK_STEP` (α) | `learning` | 0.1 | Open step toward +1 |
| `DISMISS_DECAY` (ρ) | `learning` | 0.6 | Dismiss step toward −1 |
| `CREDIT_SPLIT` | `learning` | 0.5 | Splits an interaction's credit over its `k` topics (`k^-x`) |
| `EXPLICIT_FACTOR` | `learning` | 5 | "More like this" counts as this many openings |
| `R0` | `learning` | 0.1 | Breadth-confidence half-point (`g = ½` at `df/N = R0`) |
| `likedThreshold` | `ui.story` | — | `interestSignal` from which "Why am I seeing this?" names the interests (§7) |

**Why calibrate against a *nominal* feed, not the live one.** "One click ≈ one rank higher on
reload" only has meaning relative to how densely items are packed in score-space, which varies
with what's loaded. Tuning `α` against a fixed nominal feed size gives a stable, predictable
"feel" (≈1 rank on a typical feed, a little more/less on a much larger/smaller one) instead of an
effect that silently changes with the current news. The design never reads the live pool to
decide how far to nudge.

**Lock the feel with tests.** The calibration and the hard guarantees are encoded, not
folklore:

- **unit property/golden tests** (`scripts/scoring.test.mjs`) over hand-built inputs: the
  ≈1-rank-per-click feel; `score ∈ [0, 1+β]`; any `a_eff = −1` ⇒ the item is filtered; raising
  any `a_t` never lowers an item's score (monotonicity); the gate is unaffected by idf; `p` is
  continuous in the outlet's sample count (no shrinkage cliff); the `W_ABS` blend (relativity at
  0, absolute at 1, monotonic between);
- **end-to-end invariants over artificial timelines** (`scripts/scoring.timeline.test.mjs`),
  driving the real `Deduplicator → OutletBaselineStore → Ranker` and
  `CooccurrenceStore → TopicHierarchy → TopicScorer` paths: popularity monotonic in engagement
  within an outlet; the absolute-popularity floor (a viral post isn't buried, `W_ABS=0` inverts);
  **neutral interest ⇒ score === popularity** (the bridge); love bounded by β and niche ≫ broad;
  hide beats any popularity; and a learned root, once hidden, gates its subtree.
- **close-to-use-case behavioural invariants** (`scripts/scoring.usecase.test.mjs`), driving the
  real `InterestLearner` + scoring together — guarantees a user would phrase in plain language,
  which must hold in every future version: a +20-boost neutral post always beats a once-clicked
  root post; a few dismissals hide a rare niche (and its later viral post stays gone) while a
  broad root resists them; one dismiss never hides but manual *Hide* does; hide beats a loved
  co-topic; reading a niche a few times lifts it above an equal-popularity generic; one dismiss
  dents a broad root far less than a niche. **If one of these fails, the scoring algorithm/knobs
  are rediscussed — the invariant is not weakened.**

Both run under `npm test`. The `npm run debug` CLI is the instrument for tuning against *real*
feeds (dump ranked items, affinities, and baselines live); these tests keep the tuned values
honest.

---

## 7. What the user sees of it

No badges, no scores: the page shows *news*, in an order that explains itself — and an
answer for whoever asks. **"Why am I seeing this?"** in a story's menu says who posted it,
which other outlets report it, and either that the overview goes by importance for
everyone, or that the story matches the user's interests.

The last one comes from `interestSignal ∈ [−1,1]`, which the ranker stores with the item:
`gate < 1 ? −(1−gate) : boost/β`, plus the topic behind a negative one. With
`score = (p + boost)·gate` the score no longer inverts to a single interest number, and
recomputing it in the UI would hand the view layer the topic tree, breaking the
one-directional layering.

**Where the score counts.** The sections, videos and "More news" of an edition are ordered
by it, decayed with age — of which a week counts at most, so that among old articles the one that many share goes first. A local story of one paper counts 0.7 of
it in the section of the country (`section.localFactor`). The top block is not: it goes by importance, so everybody's overview has the
big story. Which story stands large, there and in a section, has a rule of its own (below).

### Importance

```
importance = (1 + 0.3·p_max + 0.5·ln(newsrooms) + 0.1·ln(1 + sharers) + 0.3 if a primary source)
             · e^(−max(0, age − 6 h) / 16 h)
```

(`editionLogic.importance`; weights in `ui.edition.briefing` and `.lead`.) The top block is filled by it,
and it decides between stories that are equals by the rule for the lead.

Until 0.9.1 the age counted from the first minute, and with the pool of a personal timeline
that decided everything: something published ten minutes ago beat what every newsroom had been
reporting since the morning. The lead of a new edition was regularly its newest story, often
from a website nobody knew, whose zero reactions were "normal for this outlet" (§1). What
each part is for:

- **Six hours without loss.** A morning edition is about the night and the morning. Within
  that time the other terms decide; after it a story fades, by half in eleven hours.
- **The article's age, not the post's** (`util/age.cameOutAt`): from the date its page declares,
  else the one on the preview card, else the post's; never later than the post. A date
  without a time counts as the end of that day. This holds for everything that asks how old a
  story is: importance, the fading of the personal score, the eight hours of the lead. The page shows
  that time, too. Only how long the pool keeps a story goes by the post.
- **Newsrooms, not articles.** Coverage is the best sign of importance there is, so it has
  the largest weight. It counts different sites that are newsrooms
  ([ARCHITECTURE.md](ARCHITECTURE.md#whose-stories)): an archived copy, a blog that comments, a
  second host of the same house add nothing. Satire is no newsroom, whatever its pages declare.
- **Popularity and sharers stay small.** They are what the user's server has heard of (§1), and
  minutes after publication they are noise.
- **A primary source has a head start** ("Leitquellen"): 0.3, as much as the greatest popularity. Until
  0.9.3 one of theirs led as soon as any might; so a chosen outlet's piece on Christmas markets
  beat what everybody else reported.

How the weights were found: the pools of two real days, a holiday and a working day, composed for
every hour of the waking day with the counts as they were then. A term was kept only if it did no
harm on *either* day; bonuses for well-known sources, patterns for headlines that are talk and a slower
fading didn't pass and aren't there. An article that is kept up to date under its first date grows old
with that date, and one whose page can't be read and whose card has no date still counts from the post.

### Which story leads, and what stands large in a section

**What most newsrooms report leads.** Among the stories that may (`LEAD_RULES`), the one with the most
different newsrooms behind it; but coverage counts only from two on (`lead.clusterMinOutlets`).
Between equals, and when no event has two, the order of importance decides — **never "the newest"**.

A story may lead the overview by this rule if it

- comes from a newsroom, has a picture and no warning on it, is no opinion, satire, live blog or
  recurring format, and nothing for subscribers only;
- isn't a **local story** of one paper (`NOT_LOCAL`): news of the country only because an outlet has it among its local news, by one newsroom;
- is **the report of an event** (`StoryFlags.form`): no interview, no reportage or portrait, no open
  letter or appeal, no market report or press review. They are recognised by the page's
  labels, the address, the headline, the teaser (`pipeline.storyFlagger.forms`). A headline that is a quote and nothing else counts as an interview as long as only
  one newsroom has it (`loneBarredForms`); 129 of 6700 stories have one. Until 0.9.6 it passed for a report: "Kritik an Boris Rhein: „Er redet über alles, nur nicht über
  Hessen“" led for three hours. On 134 editions this took the lead from three pieces, in six of them, and 19 of 947 big pictures of sections;
- is **no sport** (`barredSections`), however many report it: that leads its own section;
- is from home, the world, the user's region, or business and work (`eligibleSections`), or reported by **two newsrooms**, whatever section they
  put it in, or none;
- is **eight hours old at most**.

**Fresh goes before old, in three steps** (`pickLead`):

1. The rule above, if any story meets all of it.
2. Else the most *important* story of the last eight hours from whatever other section, or none
   (`FRESH_RULES`: everything but the section). Coverage counts here only as a part of importance. Sport, satire
   and pieces that report no event don't lead at this step either.
3. Only if nothing of the last eight hours may lead does an older story have the big picture: of those on the
   overview that meet all but section and age, the one most newsrooms report, else the most important. The edition counts as having no
   lead then (`Edition.lead` is null).

What is older than a week, or an outlet's own plea for support (a post or a page), takes part in none of these steps, nor in the overview
([ARCHITECTURE.md](ARCHITECTURE.md#editions), "No news of the day").

**Two newsrooms from anywhere, one only from the news.** Until 0.9.5 it took three, outside those four sections. But a quarter to a third of all stories had no section at
all, among them much of the day's politics, and with a handful of sources hardly anything has three newsrooms: on 25 December
a mother and child from Syria held at an airport, reported by two, lost to one paper's piece on a search in old
files. What one newsroom alone reports still leads only from the sections of the news and of business: a
single light story from culture or technology is what the overview should *not* open with. Those stories nobody had
filed and whose topics place them at home or abroad count as from there. On 134 editions of cached days 7 have another
lead. By the blind grades (below) that is neither better nor worse, 1.48 on average against 1.46: far too few cases to tell.

**A known weakness of it:** two newsrooms may agree on something light. On 19 December "Jan Böhmermann apologises for the 187th time", a farewell reported by two, led
instead of a sentencing two others had: of equals the more important one, and that is no judgement of weight. Coverage doesn't tell grave from cheerful, and the words that would were the rule that
failed on other days (below). It is one of 134 editions, and is left as it is.

So a science story of this afternoon goes before what three newsrooms reported last night. Until 0.9.4 was finished
the second step was missing, and a small list of sources without a story from the usual sections led with yesterday's.
The explanation says which step it was (`leadCovered` or `lead`, `leadFresh`, `leadNone`); where an edition is only
worked out afterwards nobody knows, and it tells the rule (`leadRule`).

**In a section**, "More news" included, the same order and conditions hold, but for the section itself and the age, which may be a day —
and the story has to be strong: two newsrooms, or an importance of 0.75 (`sectionMinImportance`; one newsroom's
unremarkable story falls below it some twelve hours after it came). **Otherwise the section has no big picture**, it is a plain
list. An outlet that has all its places on the page already yields to another of equal coverage, but
is never the reason for a missing picture.

**Why so simple.** Five rules were tried against each other in two packets of days that none of them had been made
on, 81 hours of the overview and 525 section views, graded by somebody who didn't know which rule had
picked what (0: shouldn't lead, 1: passable, 2: strong). The means of the overview:

| | both packets | |
|---|---|---|
| importance as in 0.9.1 | 1.14 | |
| importance as in 0.9.3 | 1.10 | |
| most newsrooms, then the newest | 1.10 | best in the sections in both packets |
| words of weight in the headline ("Tote", "Krieg", "Urteil") | 1.07 | **1.79 on the days it was made on**, 1.28 and 0.84 on the others |
| the newest | 0.74 | the only one that is clearly worse |
| drawing lots | 0.71 | |

So on what a Mastodon timeline knows, **no rule picks the top story clearly better than another**, and a
clever one mostly learns its own training days. The choice was made by *how* they fail. Words of weight
were fooled most often by grave-sounding trifles. Coverage never led the overview with opinion, curiosities or
press releases; its failures are dull — a reform of the football leagues, on top for twelve hours. Hence sport is
barred and twelve hours became eight. And its tie-break, the newest, is the one approach that clearly lost: with a few mixed
sources every event has one newsroom, so the tie-break would *be* the rule. Hence importance takes its place.

**The honest limits.** This very combination hasn't been graded blind; it is put together from parts that were. Two and a
half news days, one grader, mostly night hours: differences of 0.1 mean nothing. What several
newsrooms report is what they *all* find important, seldom what is surprising. With few sources coverage
decides rarely, and then the known weaknesses of importance remain: with little going on, a light story may lead.
Of the pieces that report no event most don't say so and pass: among 1755 public articles of 18 sites that
nobody had seen when the patterns were written, 16 were recognised, 15 of them rightly — about one in
twelve of all there were (`fixtures/lead`). Whoever changes the rule should grade it on days they
haven't looked at, or leave it.

---

## 8. Reading the ranking explanation

**Settings → Display → Explain the ranking** (off by default, `ExplainSwitch`) puts every
story's key numbers on its picture. A click on them opens "Why am I seeing this?" with every
number below the sentences; "Ranking of this edition" (from there, from the line above the
stories, or from the settings) is a table of *all*
articles that were up for selection, with their place — also among the further stories behind a section's line — or the reason why they have none. This is a
part of the product, for whoever wants to know — not the developers' hook ([DEBUG.md](DEBUG.md)).

**It only reads, and it knows no rule.** The ranking's functions return their numbers as
lists of named terms, conditions as named checks ([`domain/terms`](../src/domain/terms.ts)),
and the number that counts *is* the total of its list. The explanation notes the lists and
shows them, each entry with the words the locale files have for its key (or the bare key, if
they have none yet). So there is no second formula to drift, and a rule that changes is
explained by the change itself. `explain.test.mjs` holds editions byte for byte against
each other with and without it, and totals every list again.

To change a rule, change what its function returns, and give new keys their words:

| What | Function | Words |
|---|---|---|
| Points of the reactions | `Ranker.engagementTerms` (of `sharers.reactionsOf`) | `ranking.terms`, `ranking.how` |
| Popularity; what to know about it | `Ranker.popularityTerms`; `explainPopularity` (remarks) | …, `ranking.remarks` |
| Personal score | `Ranker.scoreTerms`; per topic `TopicScorer` with a `terms` list | |
| Importance; the same with age, below the top block | `importanceTerms`; `personalTerms` (`ui/editionLogic`) | |
| Conditions for the lead, and for the big picture of a section | `LEAD_RULES`, `SECTION_RULES` (both start with `BIG_STORY_RULES`); what isn't asked: `NOT_ASKED` | `ranking.checks`, `ranking.notAsked` |
| Which of them has it | `byCoverage`; the steps of the overview: `pickLead` | `ranking.placeWhy` |
| What makes an article no report | `flagStory` (`pipeline.storyFlagger.forms`) | `ranking.facts.form` |
| Why a story is from the user's region | `region/regionMatcher` (`NewsItem.regional`) | `ranking.facts.regionBy` |
| By what a part of the page goes | `TOP`, `BELOW` | `ranking.orders`, `ranking.measures` |
| The big picture of a view | `FrontView.leadWhy` (`ui/frontPageModel`), `CompositionTrace.lead.why` | `ranking.placeWhy` |
| Why a story isn't there | `Omission` (with what the gate says, `sources/gate`), `TopBar` | `ranking.omitted`, `ranking.selection.barred` |
| "For comparison" | `TracedStory.whatIf` (`traceStories`) | `ranking.whatIf` |

**The read-out on the pictures** answers "why is this here?" at a glance. The line above the
stories explains its signs (German in brackets):

| Sign | Is | From |
|---|---|---|
| `I` (`W`) or `S` (`P`) | the measure the story's place goes by: importance in the overview, and the big pictures of the sections, the personal score in their rows and for hashtag stories | `measure` |
| `#` | its rank by that measure among all stories up for selection | `rank` |
| `★` `⟲` | favourites and boosts, as counted when the edition was made | `points.favourites`, `points.boosts` |
| `P` (`B`) | popularity | `popularity` |
| `T` (`I`) | what your topics add; `–` nothing; with `×`, what a disliked one costs | `score.interest`, `score.dislike` |
| `2.7 h` | its age when the edition was made, counted from the post | `measure.age` |
| `2 outlets`, `Main source` | said if it is so: how many newsrooms report it | `importance.coverage`, `importance.primary` |
| `no newsroom`, `warning`, `no event report` | why it can't be a big picture, if it is that | `checks.newsroom`, `checks.unwarned`, `checks.event` |
| `×0.84` | what the age leaves of the measure | `measure.age` |
| `≈` | worked out afterwards: the edition was made with the switch off | |

It is chosen from the lists above and works out nothing (`explain/readout`): which terms, in
which order, is `explain.readout.small`, and `.lead` for a view's large picture, which has room for
words and says why it is the large one. **A new term gets there by an entry in both lists**,
`{ "term": "importance.standing" }`: the list and the key; `show` for something the term says about
itself instead of its value, `zero` for what a 0 looks like, `as` for other words. Its words are
`ranking.readout.short`, `.long` and, if it needs explaining, `.legend`; without any it goes by its
key. The most telling come first, because a small picture shows only as many lines as it has
room for; the rest is a click away, and a screen reader hears all of it. The read-out lies on
the picture and takes no room, so no story is laid out differently for it; one without a
picture has it as a line of its own.

**One example** (pinned by the same test: real headlines of 21 December 2026, 17:05, with
made-up reactions, all outlets newsrooms). The big picture of the overview is *"VW-Tarifrunde
eskaliert: IG Metall droht mit Warnstreiks nach Jahreswechsel"* — without a single favourite
or boost. Why?

| Group | It says | Meaning |
|---|---|---|
| Popularity | points 0 · no reactions yet **0.36** | Half an hour old, it has none yet. That is no verdict: every story without any gets the same, whatever its outlet. |
| Importance | base 1 · popularity 0.3 × 0.36 = 0.11 · three newsrooms 0.5 × ln 3 = 0.55 · three posts 0.1 × ln 4 = 0.14 · main source 0 | Three newsrooms report it. |
| | × 1.00 for its 30 minutes = **1.79** | No story loses anything in its first six hours. |
| Conditions | all twelve "Yes" | 13 of the 57 stories could have led. No event has more than three newsrooms, so this one does. |
| For comparison | three hours older: **1.79** | It would stand there at eight in the evening as well. |
| Just after it | popularity 0.90, two newsrooms, over five hours old: **1.73** | From nothing to the greatest popularity is worth 0.3 at most, a second newsroom 0.35. |

**What the panel makes visible**, as it is behind most surprising leads:

1. *How many newsrooms report a story* decides about the large pictures, and only newsrooms do: a story in five
   blogs has no coverage.
2. *Age*: nothing for six hours, then half in eleven. "What if" shows the same story older,
   and with the greatest possible popularity.
3. *The boost that brings a story* is among its boosts, and taken off its points again. Who
   boosted it the pipeline forgets; while the switch is on `explain/BoostLog` notes it on the
   way in, and for posts from before the panel says that it isn't known.
4. *Whether a newsroom stands behind the source* is the first condition. A story without one is
   marked on its picture. What the gate left out altogether is in the table of the edition, with the reason.
5. *An old article shared again*: "Article published" stands beside "Posted" when the two differ, and
   the age counts from the former. Said below the conditions: without a declared date it is the post's.

**So popularity decides little at the top, on purpose** (§1, "counts depend on the home
server"; `popularityWeight`). Its whole range is worth about **four hours of age** past the
first six: importance halves every 11.1 hours (`recencyTauMs` 16 h · ln 2). A main source
counts for as much as that whole range (`primarySourceBonus` 0.3).

**In a section** the big picture goes by the same rule. What it takes there besides is listed below the
conditions for the overview; if no story meets that, there is none. The row below goes by the personal score, halving
every 16.6 hours.

**Is it time dependent?** Yes, but only from one edition to the next. All numbers are worked
out when the edition is made and stand still while it is shown. "Then and now" sets them
beside those of an edition made at this moment (`EditionDesk.explainNow`: on copies of the
pool, nothing is stored or changed).

**What is noted, and when.** With the switch on, each new edition is stored with its
explanation (`editionExplanations`, CACHE; the last `explain.maxRecords`, about 3 KB an
article, at most `explain.maxArticles`), because the pool goes on changing: like counts are
read again, stories expire. An edition made before the switch was on says so, and shows
numbers worked out now instead; an earlier edition without a record shows none. Switching
off deletes all of it, the noted boosts (`broughtBy`) included. A record holds the lists as
they were, so one from before a rule changed still tells how *its* edition was made.

**What it can't say**, because the pipeline never kept it: replies (never read; they count
nowhere), each single post's date (only the first's), whether a tag was a hashtag or came
from the article's page, and which of the page's labels named section or language — only
whether address, tags and headline alone come to the same.

---

## 9. Persistence & related mechanisms

- **Affinity `a`, lock, and the learned topic tree** live in the **PROFILE** tier — portable,
  exported/imported — because they are the user's personalization. Stored-shape changes bump
  the tree's schema revision (stale data resets to neutral). The tree is rebuilt from the
  vocabulary on every recompute, so nodes that are **locked or non-neutral are carried over
  even when they fall below `MIN_TAG_DF`** — otherwise an explicit *Hide* on a rare topic
  would silently revert to neutral on the next refresh.
- **Baseline ring buffers** (per outlet; pooled stats are derived, no separate store) and
  **tag `df`/co-occurrence counts** live in **CACHE** (the counts capped by
  `cooccurrence.maxTags`/`maxPairs`, pruning the rarest, and fading with a half-life of
  `topics.statistics.halfLifeDays`; `df/N` is unaffected by that): they are reconstructible observations,
  not personalization. One accepted consequence: an exported profile carries affinities but
  not `df`, so on a fresh device breadth-confidence `g` briefly runs high (everything looks
  niche) until the co-occurrence store repopulates — learning is momentarily faster, never
  wrong-direction, and it self-corrects within a few sessions.
- **Blocked outlets** (by domain) are a separate hard filter in the same spirit as a hidden
  topic, also in PROFILE.
- **Stability** is handled elsewhere: an edition is composed once and never re-ranked, so
  score changes can't reshuffle what the user is looking at; the scoring only decides the
  *order* of the next one.

---

## Status

The whole model above is implemented:

- ring-buffer baseline (`OutletBaselineStore`) with keyed overwrite from `StatsUpdater`,
  shrinkage blend, and the `SIGMA_MIN` floor (§1);
- the canonical `a ∈ [−1,1]` affinity scale in `TopicStore` (schema revision 3) (§2);
- the specificity-weighted **max** boost and the multiplicative, tree-aware **gate** with
  `GATE_HIDE_EPS` filtering in `TopicScorer` + `Ranker` (§3–4);
- the breadth-scaled non-linear learner (`InterestLearner`, `df/N`, proportional approach)
  with batched `TopicStore.updateInterests` writes (§5);
- the recency tie-break (`byRank`), and exact undo of every step (`InterestLearner.undo`).

The calibration and the hard guarantees are locked by `npm test`
(`scripts/scoring.test.mjs`): score bounds, the `a = −1 ⇒ filtered` invariant, gate
idf-invariance, affinity monotonicity, popularity continuity, the learner's
niche-hides-fast / root-hides-slow behaviour, and the nominal-feed one-click-≈-one-rank
golden check (§6).

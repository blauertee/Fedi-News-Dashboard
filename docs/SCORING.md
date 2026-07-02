# Scoring & interest learning — design & rationale

How the wall ranks items and how it learns each user's interests. This is the design
reference for the work on `claude/scoring-rework`; the user-facing goals live in
[ROADMAP.md](../ROADMAP.md) ("Personalized scoring & interest learning"). Every decision
below is stated with **why** — the alternatives were considered and rejected for the
reasons given.

---

## The score, in one line

```
score = (p + boost) · gate
```

- **`p` — popularity**, normalized to `(0,1)`.
- **`boost` — positive interest**, additive and idf-weighted, bounded to `[0, β]`.
- **`gate` — negative interest / hide**, multiplicative and un-damped, in `[0,1]`; `gate → 0`
  is a guaranteed hide.

Everything is bounded (`score ∈ [0, 1+β]`), so nothing runs away, and the two interest
channels are deliberately asymmetric because *love* and *hide* have opposite requirements
(explained in §3–§4).

---

## 1. Popularity `p` — a bounded, outlet-relative signal

```
E = favourites + K_BOOST · reblogs           # raw engagement
x = ln(1 + E)                                # log-compress
z = (x − μ_outlet) / σ_outlet                # per-outlet Welford baseline
p = σ(z) = 1 / (1 + e^−z)   ∈ (0,1)          # sigmoid
```

**Why log-engagement.** Real engagement is heavy-tailed: a few viral posts at ~200 boosts, a
broad middle around 10–20, and a long tail at 0–3. Raw `E` lets the handful of virals dominate
any average or z-score. `ln(1+E)` compresses the tail (200→5.3, 15→2.8, 1→0.7, 0→0) so the
middle and tail keep resolution.

**Why per-outlet, and z-score.** A wire service posts 50 items/day, a niche blog one a week;
comparing their raw counts is meaningless. Judging each outlet against *its own* rolling
baseline (Welford, online, survives sessions) means "unusually popular *for this outlet*",
which is what we actually want to surface. Rejected: a single global mean (drowns small
outlets), raw ratios (still tail-sensitive).

**Why the sigmoid.** We need popularity on the same bounded scale as the interest terms so the
final score is comparable and can't be dominated by one runaway component. `z` is ~N(0,1) per
outlet, so `σ(z)` lands the broad middle near 0.5, saturates the virals toward 1, and sinks the
tail toward 0 — a faithful, bounded picture of the described distribution.

**Why a global fallback.** A brand-new outlet has no baseline yet. Below `MIN_SAMPLE` samples we
fall back to a pooled all-outlets baseline; with no data anywhere, `p = 0.5` (neutral) so
ordering defers to interest until a baseline forms. Rejected: showing raw `E` for new outlets
(inconsistent scale, tail-sensitive).

---

## 2. Per-topic affinity `a ∈ [−1, 1]` — one continuous spectrum

Each topic stores a single affinity `a` (neutral **0**, `+1` loved, `−1` hidden), in the
portable PROFILE topic tree.

**Why `[−1,1]` and not a `[0,1]` value plus a separate "mute" flag.** The user wants *hide* to
be the natural far end of the same dial they use to express "less / more", reachable
continuously by disliking a topic repeatedly — not a distinct boolean. A single signed,
bounded spectrum captures love → neutral → hide in one number, is symmetric, and can't grow
without bound. Rejected: an unbounded evidence accumulator (needs an extra squashing step and
can drift arbitrarily); a boolean mute (discontinuous, and splits one concept into two
controls).

---

## 3. `boost` — positive interest, idf-weighted and additive

```
posAgg = Σ_t idf(t)·max(0, a_t) / Σ_t idf(t)      # idf-weighted mean of the positive affinities
boost  = β · shape(posAgg)                        # convex; ∈ [0, β]
idf(t) = ln(N / df(t))
```

**Why idf-weighting *here*.** Without it, loving a broad root ("politics", on a large share of
items) would lift *every* politics item and flood the wall — a takeover. idf down-weights broad
topics in the boost, so loving a niche tag shows through strongly while loving a root nudges
only gently. idf-weighting *also* prevents the opposite failure — dilution: because a loved
niche has high idf, it dominates both numerator and denominator, so its love isn't averaged
away by neutral co-tags (e.g. niche `a=1, idf=3` with a neutral root `idf=0.7` → `posAgg≈0.81`,
still strong). Rejected: plain mean (dilutes a lone strong interest); max-magnitude (removes the
anti-takeover damping — a loved root saturates every item that mentions it).

**Why additive and bounded (`≤ β`).** Love should *nudge* ranking, not dominate it without
limit. Adding a bounded term to `p` means a fully-loved niche item can out-rank a viral neutral
one, but the effect is capped at `β` — no runaway. `β` is the single dial for "how much interest
can override raw popularity" (default balanced, ≈1).

**Why convex (`shape`).** A topic you *really* like should count disproportionately more than one
you mildly like, so the response is convex (strong preferences pull harder). It stays within
`[0,1]` before scaling by `β`.

---

## 4. `gate` — hiding, multiplicative and un-damped

```
gate = 1 + min(0, min_t a_t)     ∈ [0,1]      # driven by the item's most-disliked topic
```

**Why multiplicative (and not additive / `−∞`).** A hide must win regardless of how popular an
item is — a viral post on a topic you've hidden should still disappear. Only multiplication
guarantees that: `gate = 0` forces `score = 0` whatever `p` and `boost` are, and every value in
between is a smooth *partial* suppression, giving the continuous slide-to-hide the user asked
for. A `−∞` additive sentinel was rejected: it can't express partial suppression, and it
poisons any averaging/sorting math with `NaN`/`Infinity`.

**Why un-damped (no idf here).** This is the deliberate asymmetry with §3. Hiding a *root* is a
feature we want; if idf damped the gate the way it damps the boost, a broad topic could never be
hidden (its low idf would wash the hide out) — which is exactly the flaw in the pre-rework
scorer. So the gate ignores idf: any topic, broad or niche, can pull the score to zero.

**Why `min` over topics, not a product.** A product would over-compound several *mild* dislikes
into an unintended near-hide. Taking the single most-disliked topic (`min a_t`) means an item is
suppressed by its worst match and hidden only when some topic actually reaches `a = −1` — matching
the intuition "hide this item because of *that* topic."

---

## 5. Learning — slow for broad topics, non-linear toward the extremes

```
g(t) = D0 / (D0 + df(t))                      # seen-confidence: rarely-seen → ~1, often-seen → ~0
open   : a ← a + α · g(t) · (1 − a)           # approach +1
dismiss: a ← a − ρ · g(t) · (a + 1)           # approach −1
```

**Why scale by `df` (how often the tag was seen).** It is unlikely a user means to retrain a
topic they've seen thousands of times from a single click, whereas one interaction with a rare
tag is strong evidence. `g = D0/(D0+df)` makes an often-seen/broad topic move only a little per
interaction and a rare/niche one move freely. This is what fixes the reported bug (a loved
`politics` collapsing from one dismiss) *without* damping broad topics in the score itself — the
breadth correction lives in the **learning rate**, not the ranking.

**Why proportional approach (move a *fraction* of the way to the target).** It keeps `a` inside
`[−1,1]` by construction (no clamps), and its steps shrink as `a` nears an extreme — a built-in
non-linearity that (a) prevents one dismiss from lurching straight to a hide, and (b) makes the
final approach to a *safe hide* require sustained disinterest. Because `gate = 1 + a`, the gate
then decays geometrically per dismiss: a niche tag reaches an effective hide in ~3 dismisses, a
broad root in ~10 (df-scaled) — "expresses disinterest in a root REALLY often ⇒ it hides."
Rejected: fixed-size steps (linear; ignore the gate's non-linearity and can over/undershoot).

**Why manual and learned hide differ.** Setting *Hide* in the Interests dialog is an explicit,
deliberate act, so it sets `a = −1` immediately. Behavioural learning is noisier, so it only
reaches `−1` gradually via the approach above — you can't be accidentally trained into hiding a
topic.

**Locking.** A per-topic lock freezes automatic learning for topics the user has set by hand, so
behavioural drift can't override an explicit choice. (Stored on the topic node, in PROFILE.)

---

## 6. Calibration & knobs

All magic numbers are config (`ranking`, `learning`, `ui.*`), so behaviour is tunable and
testable rather than baked in:

- `β` (interest strength), `CONVEXITY` (boost curve), `K_BOOST`, `MIN_SAMPLE`.
- `α` (open step), `ρ` (dismiss step), `D0` (seen-confidence).
- Badge thresholds (§7).

**Why calibrate against a *nominal* feed, not the live wall.** "One click ≈ one rank higher on
reload" only has meaning relative to how densely items are packed in score-space, which varies
with what's loaded. Tuning `α` against a fixed nominal feed size gives a stable, predictable
"feel" (≈1 rank on a typical feed, a little more/less on a much larger/smaller one) instead of an
effect that silently changes with the current wall. The design never reads the live wall to
decide how far to nudge.

---

## 7. Tile indicators — popularity and interest, separately

A tile shows **two** at-a-glance badges so the user can see *why* it ranks:

- **Popularity** (🔥): from `p`, on a `[0,1]` scale (hot / warm / cold thresholds).
- **Interest**: from a stored `interestSignal ∈ [−1,1]` — positive (loved) tinted up, negative
  (being suppressed) tinted down and deeper as it nears a hide, hidden near neutral.

**Why store `interestSignal` rather than derive it.** With `score = (p + boost)·gate`, the score
no longer inverts to a single interest number from `(score, p)` alone (two hidden channels). So
the ranker emits one combined display value (`gate < 1 ? −(1−gate) : boost/β`) and the tile just
renders it. Rejected: recomputing in the UI (the view layer would need the topic tree, breaking
the one-directional layering).

---

## 8. Persistence & related mechanisms

- **Affinity, lock, and the learned topic tree** live in the **PROFILE** tier — portable,
  exported/imported, synced across devices — because they are the user's personalization.
  Stored-shape changes bump the tree's schema revision (stale data resets to neutral).
- **Blocked outlets** (by domain) are a separate hard filter in the same spirit as a hidden
  topic, also in PROFILE.
- **Wall stability** is handled elsewhere (top-N visible window, flip-in backfill, gentle
  reconciliation) so that score changes never reshuffle what the user is currently looking at;
  the scoring here only decides *order*, not *when* the wall repaints.

---

## Status

Popularity normalization, bounded interest, per-topic lock, the Interests dialog, and the
not-interested / block-outlet controls are implemented on `claude/scoring-rework`. The
multiplicative **gate** hide model (§4), the **df-scaled non-linear learner** (§5), and the
**two-badge** display (§7) are the remaining pieces of this design to build.

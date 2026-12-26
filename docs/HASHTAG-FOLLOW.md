# Following hashtags: design & rationale

When a user is *really* interested in a topic, the app can follow the matching
hashtag on their Mastodon account, so that more about it reaches the page. It is
**off until somebody switches it on** (Settings → "More on topics I really care
about").

It writes to a real account without a click each time, and it lets posts by strangers
near a news page. So every decision here leans the same way: **not following a good tag costs little, following a wrong one costs trust.**

Every number below is config (`hashtagFollow` in `public/config.json`). Code:
`src/hashtags/` (decisions are pure functions), `src/app/HashtagFeature.ts` (the
page's side), `src/ui/Hashtag*.ts`, `src/ui/ExposureWatcher.ts`.

```
shown / opened ──► evidence ──► specificity ──► supply ──► follow (one at a time)
 (this device)     (free)        (free)         (2 requests)      │
                                                                  ▼
 page ◄── own block, labelled ◄── gate for strangers' posts ◄── home timeline
                                                                  │
                         unfollow ◄── review ◄── what came, what was read
```

## 0. What Mastodon does

Checked against the API documentation and the server's source (`main`, December 2026):

| Fact | Consequence |
|---|---|
| `POST /api/v1/tags/:name/follow` / `/unfollow` need `write:follows`; `GET /api/v1/followed_tags` needs `read:follows`; `GET /api/v1/tags/:name` and `GET /api/v1/timelines/tag/:name` are public (an instance may restrict the latter). Since 4.0. | The scopes the app already asks for are enough. |
| A followed tag inserts **public, original** posts into the **home** timeline, by *any* account the server knows. Never boosts, never into lists. | With a list as feed source nothing would arrive: no follows then. |
| A post that came through a tag is **not marked** in the timeline (`REST::StatusSerializer` has no such field). | §3 has to work it out. |
| The server only sees what federates to it. | Volume is asked of *the user's* server; on a small one a tag can be empty that is busy elsewhere. |
| `history` has seven days, today first and unfinished. An unknown tag answers 200 with zeros. | Today is ignored; "unknown" and "unused" look alike, and both mean no. |
| Unfollowing also takes the tag's posts out of the home timeline. | Undo is complete on the server too. |
| Follows are limited to 400 a day, requests to 300 per 5 minutes. | Irrelevant at one follow every few days. |
| Tags are compared folded: lower case, no accents or separators. | `tagKey` does the same. |
| Followed tags are visible to the account and the server's admins; no public page or federation carries them (*featured* tags are another thing). | [PRIVACY.md](PRIVACY.md). |

## 1. Evidence of real interest

### Why the affinity isn't enough

`TopicStore` keeps an affinity `a ∈ [−1, 1]` per topic ([SCORING.md](SCORING.md) §5). It
moves on opens and on "Not interested", and nothing else:

- it doesn't know what was **passed over**: 5 opens of 6 stories and 5 of 300 leave the
  same `a`;
- it has no **uncertainty**, no dates, no outlets: one evening and three months look alike;
- a story at the **top** gets opened more, whatever it is about;
- it was built to be generous (a nudge in the ranking is harmless).

So it only serves as a **veto** (`a < 0` for the topic or anything above it: never), and
as an explicit wish (below).

### The exposure log

`EvidenceLog` notes each story that was really **shown** (half of it visible for a
second, in a tab being looked at) with its place, outlet and topics, and whether it was
opened, played or sent away. It is a reading diary, therefore: CACHE tier (never in a
saved profile file, gone at sign-out), addresses only as hashes, at most 180 days and
5000 stories, written only while the feature is on, deleted when it is switched off. It
never leaves the device. Losing it costs waiting, never a wrong follow.

There is no "save" or "more like this" button to learn from today. "Not interested"
counts as three plain non-opens.

### The baseline: what would they have opened anyway?

For each story `i` shown on a day with any reading:

```
q_i = r · position(i) · max(1, outlet(i)) · max(1, day(i))
```

`r` is the user's overall rate. Each factor is observed ÷ expected opens for that zone
of the page / outlet / day, shrunk toward its prior by pseudo-opens (10 / 3 / 2). Days
without a single open are left out: nobody was reading. Outlet and day may only *raise*
the expectation, so fondness for one paper, or an evening of reading everything, can
only make a topic look *less* special.

### The model

A topic's interest is an odds multiplier `θ` on top:

```
logit P(open_i) = logit q_i + ln θ          θ = 1: like any other topic
```

This is the Beta-Binomial idea (an open rate with uncertainty against the user's own
baseline) in a form that lets each story have its own baseline chance; it can't exceed
100 % for somebody who opens half of everything. With `x = ln θ` on a grid:

```
ℓ(x) = Σ w_i · [ y_i·x − ln(1 + (e^x − 1)·q_i) ]
w_i  = 2^(−age/90 d) · min(1, 2 / opens of this topic that day)
```

The second weight is what a **binge** meets: ten reports on one flood read in an evening
count like two.

Two questions, one likelihood:

1. **How large, at least?** Posterior under a sceptical prior `x ~ N(0, 1)`; its 5 %
   quantile must be **θ ≥ 2**.
2. **Could it be luck?** The evidence ratio against "no interest",

   ```
   E = ∫ e^ℓ(x) π(x) dx,   π half-normal on x > 0, sd 1.5
   follow only if  E ≥ m / α      m = topics tested,  α = 0.25
   ```

**Why this second one.** Hundreds of topics are looked at every day; at "95 % sure" each,
some would pass weekly by luck. `E` is a likelihood ratio, so without an interest its
expectation is at most 1 *at every moment* (a test martingale), and by Ville's inequality
the chance that it **ever** passes `m/α` is at most `α/m`. Summed over all `m` topics: at
most `α = 0.25` false interests per memory span of 180 days, however often one looks.
(Exact without the fading weights and with a known `q`; with them it is an approximation,
which is why §7 measures it.)

Plus plain minimums, readable by anybody: at least 150 stories shown and 15 opened in
all; for the topic at least 8 shown, 5 opened, on 4 different days, spread over 14 days,
from 2 outlets.

**The shortcut.** A topic set to "Love" *and locked* in the Interests dialog was asked
for. It skips all of the above, but none of what follows.

## 2. Narrow enough, with something to bring

### In the user's own pool (no requests)

| Test | Rejects | Rule |
|---|---|---|
| **rubric** | `politik`, `sport`, `video`, `panorama`, `deutschland`, `wirtschaft` | 2 or more outlets use the word as a folder in their addresses (`/politik/…`): a drawer newsrooms file under, not a subject |
| **umbrella** | `klima`, `politik`, `news` | 5 or more other tags are built on it (Klimawandel, Klimaschutz, …): there is always a narrower one |
| **broad** | whatever is everywhere | on more than 4 % of the stories |
| **outletBrand** | `tagesschau`, `taz` | the name of an outlet |
| **singleOutlet** | programme and format tags | over 80 % of the shown stories with it from one outlet |
| **dated** | `btw25`, `vol62` | ends in a number or contains a year |
| **stoplist** | `germans`, `breaking`, … | 28 words; a last guard for a small pool, not the mechanism |

**What didn't work**, so nobody tries it again: *clarity* (the Kullback-Leibler
divergence between a tag's co-tags and everything's), the textbook measure of a tag's
specificity. On 875 real stories it put `news` and `panorama` among the *clearest* tags
and `bundestag` and `nvidia` among the vaguest: it measures one outlet's tagging habits.
The number of tags *below* one in the subsumption tree fails too (it grows with
frequency). The rubric test, in contrast, separated 3994 real addresses cleanly.

Of two passing tags on the same subject the **narrower** goes first; a tag is never
followed next to its own ancestor, descendant or compound, nor when half its stories
carry a followed tag already.

### On the user's server (two requests per candidate)

`GET /tags/:name` gives posts per day; the last 40 posts are put through the very gate of
§3. Then

```
stories/day = posts/day · (qualifying, new stories + 0.5) / (posts looked at + 5)
```

(the pseudo-counts are the roughly 10 % seen across real tags). Admitted if

- 0.25 ≤ stories/day ≤ 4: neither dead nor a flood;
- posts/day ≤ 60: the home feed holds 800 posts, and a flood would push the user's own
  sources out of it and clutter their other Mastodon apps;
- used on 5 of 6 days, no day with over half of the week's posts (**an event of the day
  is not a topic**), by at least 2 accounts a day;
- no single account behind over 60 % of the qualifying posts (then follow *it*);
- at least 40 % of the sample in the user's language;
- all followed tags together ≤ 15 % of what the user's own sources bring.

### Checked on real tags

mastodon.social, 25 December 2026 (a holiday, so rather quiet), gate with the configured
newsrooms only. `npm run build && node scripts/hashtags.table.mjs` reprints it from the
committed fixture; `npm test` asserts it.

| # | posts/day | with a link | pass the gate | stories/day | verdict | because |
|---|---|---|---|---|---|---|
| **broad** | | | | | | |
| news | 5854.0 | 68 % | 0 % | 65.04 | no | stoplisted, rubric, umbrella, broad, outletBrand, flood, tooMany, tooFew, otherLanguage |
| politics | 415.2 | 15 % | 0 % | 4.61 | no | stoplisted, seedRoot, rubric, flood, tooMany, tooFew, otherLanguage |
| sport | 275.2 | 53 % | 0 % | 3.06 | no | rubric, flood, tooFew, otherLanguage |
| berlin | 256.5 | 50 % | 5 % | 14.25 | no | flood, tooMany |
| politik | 171.0 | 55 % | 0 % | 1.90 | no | stoplisted, rubric, umbrella, broad, flood, tooFew |
| video | 130.7 | 60 % | 0 % | 1.45 | no | stoplisted, rubric, flood, tooFew, otherLanguage |
| nachrichten | 121.5 | 90 % | 5 % | 6.75 | no | stoplisted, rubric, flood, tooMany |
| germany | 115.8 | 60 % | 0 % | 1.29 | no | stoplisted, flood, tooFew, otherLanguage |
| deutschland | 106.7 | 40 % | 3 % | 3.56 | no | stoplisted, rubric, flood |
| europa | 89.8 | 33 % | 3 % | 2.99 | no | flood, otherLanguage |
| wirtschaft | 61.3 | 33 % | 8 % | 4.77 | no | rubric, broad, flood, tooMany |
| breaking | 36.5 | 80 % | 0 % | 0.41 | no | stoplisted, tooFew |
| taz | 25.2 | 68 % | 65 % | 14.82 | no | outletBrand, tooMany, singleSource |
| wissenschaft | 25.2 | 43 % | 25 % | 5.31 | no | rubric, outletBrand, tooMany |
| klima | 12.3 | 38 % | 10 % | 1.23 | no | umbrella |
| tagesschau | 3.5 | 45 % | 33 % | 1.05 | no | outletBrand |
| germans | 1.0 | 65 % | 0 % | 0.01 | no | stoplisted, tooFew, fewAccounts, otherLanguage |
| **narrow** | | | | | | |
| ukraine | 1625.3 | 33 % | 3 % | 54.18 | no | rubric, flood, tooMany, otherLanguage |
| ki | 112.0 | 40 % | 15 % | 11.20 | no | flood, tooMany |
| energiewende | 39.2 | 33 % | 3 % | 1.31 | **follow** | |
| hochwasser | 33.7 | 95 % | 0 % | 0.37 | no | tooFew, burst |
| klimawandel | 19.0 | 50 % | 18 % | 2.32 | **follow** | |
| deutschebahn | 18.7 | 23 % | 18 % | 1.87 | **follow** | |
| leipzig | 18.3 | 68 % | 0 % | 0.20 | no | tooFew |
| astronomie | 14.7 | 58 % | 5 % | 0.81 | **follow** | |
| raumfahrt | 9.3 | 50 % | 23 % | 1.35 | **follow** | |
| freiburg | 7.3 | 35 % | 0 % | 0.08 | no | tooFew |
| fcbayern | 6.7 | 90 % | 0 % | 0.07 | no | tooFew |
| windkraft | 6.7 | 25 % | 8 % | 0.52 | **follow** | |
| balkonkraftwerk | 6.5 | 23 % | 0 % | 0.07 | no | tooFew |
| bvb | 5.7 | 18 % | 8 % | 0.44 | **follow** | |
| rente | 4.5 | 55 % | 3 % | 0.15 | no | tooFew |
| bundeswehr | 4.2 | 48 % | 20 % | 0.69 | **follow** | |
| radverkehr | 3.7 | 40 % | 8 % | 0.20 | no | tooFew |
| schach | 3.0 | 35 % | 3 % | 0.10 | no | tooFew |
| denkmalschutz | 1.3 | 35 % | 3 % | 0.04 | no | tooFew, fewAccounts |
| kuenstlicheintelligenz | 1.0 | 55 % | 13 % | 0.12 | no | tooFew, fewAccounts, singleSource |
| archaeologie | 0.7 | 80 % | 30 % | 0.19 | no | tooFew, irregular, fewAccounts, otherLanguage |
| fcstpauli | 0.7 | 58 % | 0 % | 0.01 | no | tooFew, irregular, fewAccounts |
| waermepumpe | 0.2 | 30 % | 5 % | 0.01 | no | tooFew, burst, irregular, fewAccounts |

- **None of the 17 broad tags gets in, nor would any without the stoplist** (tested).
- **Volume alone would not do**: `#germans` and `#klima` are *rarer* than
  `#klimawandel`. `klima` hangs on the umbrella test alone and `tagesschau` on the brand
  test alone, so neither may be weakened casually; `klima` is exactly at the threshold.
- `singleOutlet` needs the user's log and isn't part of this table.

### What following a tag really brings

Of these 1600 posts **47 % link to nothing, 37 % to a site that isn't a recognised
newsroom, 8 % pass the gate**. A good narrow tag means 5 to 40 posts a day for *half a
story to two stories*. That is the honest size of this feature, and it shaped it: the gate
is strict because over nine tenths is chatter, the caps are low because there is no
more, and 15 of 23 sensible topics find no useful tag at all. Part of what passes will
also be the outlets' own posts, which a user following those outlets has anyway.

## 3. What a tag lets in: the gate

`TagGate` stands between the timeline and the pipeline.

**Which posts came through a tag?** A tag brings only originals, and an original is
otherwise in the home timeline only if its author is followed. So: *carries a managed
tag, is no boost, isn't the user's own, and the author isn't followed.* Whether an
account is followed is asked once (`GET /accounts/relationships`, all of a page's unknown
accounts in one request) and remembered for a day. If the server can't say, the account
counts as a stranger: a followed outlet's article then still passes, whereas the opposite
mistake would put an unchecked post on the page. Posts that also carry a tag the user
follows *themselves* are left alone.

**What may pass.** A link to an article or video of a **recognised newsroom**: a domain
the followed accounts have brought on at least two days, or one of 66 configured ones.
Not a reply, no content warning, not from an account the server limits, in the user's
language, at most 12 hashtags, account older than 30 days. The article's page must
confirm itself (for followed accounts a failed fetch is forgiven, here it isn't).
Blocked outlets, hidden topics and dismissed stories win as always. Platforms, link
collectors and satire are never recognised.

*Why not "two independent sharers" for unknown sites?* Two accounts cost a manipulator
nothing, and the user can't judge an unknown site. *Why not the Discover catalogue?* It
isn't a quality list: 42 German outlets with a website, without tagesschau, Spiegel, Zeit
or Süddeutsche, but with several activist papers.

**What the user sees is the newsroom's.** Headline, picture and text come from the
article. The stranger's words are never shown and their post isn't linked.

**How much.** At most 8 such stories on the wall, 3 per tag. They count as averagely
popular (a stranger's favourites say nothing about the story), are kept out of the
outlets' popularity baselines and the topic statistics (which describe the user's *own*
sources), and never score above 0.85.

### The contract for the front page

`NewsItem.viaTag?: string` (the tag as the server writes it) means: *only a hashtag
brought this.* It disappears by itself once a followed account shares the story. The
composer (`ui/editionLogic.ts`) already keeps these rules; views must too:

1. **Never** in the top block, never the lead, in no section, not in the videos strip,
   not in "more", and never counted as "new stories".
2. Only in their own block, kind `topics` (**"Zu Ihren Themen"**), after sections and
   videos and before "more": at most 4 stories, 2 per tag, nothing behind a button; no
   block when there are none.
3. In a cluster, an article shared by a followed account leads if there is one, and the
   story is then an ordinary one. A clusterer needn't care.
4. Every such story carries the label `tile.viaTag` ("über #Klimawandel"), visibly, not
   as a tooltip.
5. `section` may be set on them; it is ignored for placing.

For the evidence, a view must set **`data-story-url`** (the canonical address) on each
story's element inside `#tile-wall`, in reading order. That is all `ExposureWatcher`
needs.

## 4. The control loop

At most **one change per evaluation** (daily), at most one follow in 3 days, at most
**6 tags**.

| A followed tag leaves when | |
|---|---|
| the topic is turned down | at once |
| **flood**: over 90 posts a day on 3 or more days | at once |
| **silent**: 28 days without a story | after 21 days of probation |
| **faded**: at least 12 stories shown, and P(θ > 1.25) < 20 %, three evaluations in a row | after probation |
| **replaced**: the set is full and a newcomer is worth 1.5 × as much (stories/day × pessimistic open rate) | after probation |

Getting in takes 95 % certainty of θ ≥ 2; staying only takes not being clearly ordinary.
That gap is the hysteresis. After leaving, a tag rests for 60 days; after an Undo, a "no"
or a removal by hand on Mastodon, for 180; after "never", for good.

**Only its own.** A tag is written down as the app's *before* the request (`pending`), so
a crash or lost answer can't orphan it; the next look at `followed_tags` settles it. A tag
the user follows already is never adopted, so never unfollowed.

**Accounts.** The record is account-bound: never exported, kept when a profile file is
loaded. Before any change the app asks whose account it is; if a renewed sign-in led to
another one, it switches itself off there. Signing out unfollows everything the app
followed (up to 8 seconds; what fails is remembered and cleaned up at the next sign-in to
that account) and switches off: consent was for *this* account.

**Trouble.** No `write:follows`: says so and offers the existing sign-in. 404 on
`followed_tags`: "your server doesn't support this", asked again in 30 days. Rate limit
or outage: later the same day. A refresh never fails because of any of it.

## 5. Consent and transparency

The switch has three positions: **off**, **automatic**, **ask me first**. Automatic is
the recommended one: a question about hashtags that comes up weeks after the helper set
the app up is no better consent than an announcement that can be undone. "Ask" is there for those who prefer it, and an unanswered question changes nothing.

Every change is announced in one line, with its reason and a way back, until closed or
for 14 days: *"Neu dabei: Meldungen zu #Raumfahrt, weil Sie oft darüber lesen. 12 von 15
Meldungen dazu gelesen, in 3 Wochen. [Rückgängig]"*. The Interests dialog lists what is
followed and why, with "stop", "never" and "switch off and stop all".

**The safety case for writing without a click:** opt-in per account; hashtags only, never
accounts or posts; at most 6, one change a day; only what it followed itself; each change
announced, recorded and reversible in one click, all of them in one; removed at sign-out.

## 6. When it runs, and what it costs

At the end of a refresh that has already been saved, in a tab or Firefox's background,
under the same lock; at most once in 24 hours. **Never when a page opens.**

| | API requests |
|---|---|
| off, or on without a candidate or tag | 0 |
| a day with followed tags, no change | 2 (whose account, which tags) |
| a day with new candidates | + 2 per candidate, at most 3 candidates, + 1 for the change |
| hard limit per evaluation | 10 |
| the gate | at most 1 per timeline page, only for tagged posts by unknown accounts |

A tag's posts also lengthen the home timeline: 6 tags at 20 posts a day are 3 more pages
of 40 a day. Answers about candidates are kept for 14 days. All of it passes the
`RateLimitGate`.

## 7. Does it work? Simulated users

No real account was available; every write was tested against a fake server only. The
statistics were tested on synthetic users whose true interests are known
(`scripts/hashtags.sim.mjs`): 300 topics, 12 outlets, 150 stories a day, opens depending
on place, mood and interest, none of which the code under test is told.
`node scripts/dev/hashtag-sim.mjs 60 180` prints the table; `npm test` asserts a small run.

Large server, 60 users of each kind × 180 days, evaluated daily:

| User | opens / week | false follows / month | broad tags | follows per user | found within 6 months | first one (median) | share of stories shown (mean / worst) | unfollows / month |
|---|---|---|---|---|---|---|---|---|
| two narrow interests (odds × 12) | 19.5 | 0 | 0 | 1.53 | 93 % | 8 weeks | 2.2 % / 5.5 % | 0.02 |
| the same, but they end after 90 days | 16.9 | 0 | 0 | 0.95 | 73 % | 8 weeks | 1.4 % / 4.7 % | 0.11 |
| broad: likes everything political (× 6) | 19.3 | 0 | 0 | 0.95 (all narrow ones) | 63 % | 19 weeks | 1.0 % / 6.4 % | 0.03 |
| few opens, two strong interests (× 25) | 4.2 | 0 | 0 | 0.87 | 75 % | 14 weeks | 1.9 % / 6.5 % | 0 |
| few opens, none | 4.7 | 0 | 0 | 0 | – | – | 0 | 0 |
| average, none | 15.3 | 0 | 0 | 0 | – | – | 0 | 0 |
| heavy clicker, none | 78.7 | 0 | 0 | 0 | – | – | 0 | 0 |
| binge on one event for a day | 15.7 | 0 | 0 | 0 | – | – | 0 | 0 |
| loves one outlet | 15.2 | 0 | 0 | 0 | – | – | 0 | 0 |

- **No false follow in 1800 user-months without an interest** (nor in the other 1440).
  With 95 % confidence the true rate is below 0.002 a month. The proven bound (0.25 per
  180 days) is looser because the other minimums help and shrinking is one-sided.
- An interest that ended is given up a median of **61 days** later (15 of 17 within 210
  days): slow on purpose, and harmless, since the tag's stories never leave their small
  block.

Two worlds that take away a safeguard (15 users of each kind × 180 days, every second
day, so the times are rougher):

| World | User | false follows | broad tags | found | first one |
|---|---|---|---|---|---|
| **small server**: every tag has a twentieth of the posts, so broad ones are no flood | two narrow interests | 0 | 0 | 73 % | 11 weeks |
| | broad: political | 0 | 0 | 7 % | – |
| | heavy clicker / average, none | 0 | 0 | – | – |
| **rubrics unknown** | two narrow interests | 0 | 0 | 93 % | 11 weeks |
| | broad: political | 0 | 0 | 53 % | 23 weeks |
| | heavy clicker / average, none | 0 | 0 | – | – |

*What the simulation can't show:* that real people behave like it. Its interests are
constant and its topics independent; the `θ` of real users is unknown.

## 8. Is it worth it for a user who opens five stories a week?

**Mostly not by itself.** Plainly:

- With two strong, narrow interests (opening about four in ten of the stories on them),
  the first correct follow comes after **13 to 14 weeks** (median), and one user in four
  has none after half a year. The bottleneck isn't the rule but the data: a narrow topic
  passes by once or twice a week.
- Averaged over the half year it brings **about two more stories a week** in front of
  them, of which perhaps one gets read.
- With weaker interests, or few narrow ones, nothing ever happens. That is the right
  outcome, but it is nothing.

**Would a lower bar help?** Not for following without asking. But a *question* has a
smaller price for being wrong, so it was tried, not shipped: 3 opens on 3 days, θ ≥ 1.5 at
80 %, α = 5 (20 simulated users of each kind × 180 days, every second day).

| | first right one (median) | found within 6 months | wrong ones |
|---|---|---|---|
| few opens, two strong interests | 6 weeks (instead of 14) | 95 % (instead of 75 %) | 0 |
| few opens, none | – | – | 0 in 120 user-months |
| average user, none | – | – | 0.05 a month: one in 20 months |

As it is built, "ask me first" uses the same strict bar as "automatic".

What helps most is **being told**. The helper can ask the person they set it up for "What
do you like to read about?", set those topics to "Love" and lock them in the Interests dialog; they are
then checked and, if narrow and supplied, followed one every three days.

**Recommendation:** treat *automatic* as a feature for active users. For users with few
opens, offer the switch in the helper's setup together with that question, and, if the
product owner agrees, give "ask me first" the milder bar above. Better than any
hashtag is following one more good outlet: the 8 % that pass the gate are articles by
newsrooms that have their own accounts.

## 9. What it takes from the topic layer

Only `src/hashtags/topicSource.ts` knows topics; everything else works with **tag keys**
(a hashtag's name, folded), so it doesn't care how topic ids look.

| Input | From | Used for |
|---|---|---|
| a story's topics | `NewsItem.topics` | the exposure log, hence all of the evidence (§1) |
| stories observed, and how many carried each topic | `CooccurrenceStore.snapshot()`: `n`, `df` | `broad`, `rareInPool`, `smallPool`, the order of asking; the *names* of all topics for `umbrella` |
| parents | `TopicStore.getTree()` | narrower before wider; never next to an ancestor or descendant; a dislike above counts |
| affinity, lock | the same | the veto (`< 0`); the explicit wish (locked and ≥ 0.5) |
| the seeded roots | `SEED_TOPIC_ROOTS` | `seedRoot` |

Not from there: rubrics and brands (article addresses), `singleOutlet` (the exposure log),
supply (the server). Co-occurrence *pairs* aren't used.

If topics become identifiers of entities, `hashtagOf` must return the name people write
after the `#`, and `umbrella` and `dated` keep working because they look at those names.
The log's `tags` are such names too: if their spelling changes, bump `EvidenceLog`'s
revision. Then run the simulation and the table of §2 again.

## 10. Limits, and what could be done differently

- **Asking instead of following.** The app could read `timelines/tag/:name` itself (one
  request per tag and refresh). Same stories, exact attribution, no write to the account,
  no clutter in other Mastodon apps, works with lists. The price is a request per tag and
  refresh instead of none. Everything here except `followTag` / `unfollowTag` would stay.
- The rubric, umbrella and outlet tests are only as good as the pool: with fewer than 300
  stories observed nothing is followed.
- The newsroom list is German-language plus five English domains; another audience needs its
  own.
- Two tags for one subject (`#KI`, `#KünstlicheIntelligenz`) are two topics.
- The fixture was fetched on a public holiday from one large server.

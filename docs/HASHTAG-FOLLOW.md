# Following hashtags: design & rationale

When a user is *really* interested in a topic, the app can follow the matching
hashtag on their Mastodon account, so that more about it reaches the page. It is
**off until somebody switches it on** (Settings → *Topics* → "Follow topics
automatically", or the setup).

It writes to a real account without a click each time, and it lets posts by strangers
near a news page. So every decision here leans the same way: **not following a good tag costs little, following a wrong one costs trust.**

Every number below is config (`hashtagFollow` in `public/config.json`). Code:
`src/hashtags/` (decisions are pure functions), `src/app/HashtagFeature.ts` (the
page's side), `src/ui/HashtagSettings.ts`, `src/ui/ExposureWatcher.ts`.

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
| Tags are compared folded: lower case, no accents or separators. | `tagKey` does the same. (Only "ß" and "ss" differ on the server; here they are one, and the server is asked for what was written.) |
| Followed tags are visible to the account and the server's admins; no public page or federation carries them (*featured* tags are another thing). | [PRIVACY.md](PRIVACY.md). |

## 1. Evidence of real interest

### Why the affinity isn't enough

`TopicStore` keeps an affinity `a ∈ [−1, 1]` per topic ([SCORING.md](SCORING.md) §5). It
moves on opens and on "Less like this", and nothing else:

- it doesn't know what was **passed over**: 5 opens of 6 stories and 5 of 300 leave the
  same `a`;
- it has no **uncertainty**, no dates, no outlets: one evening and three months look alike;
- a story at the **top** gets opened more, whatever it is about;
- it was built to be generous (a nudge in the ranking is harmless).

So it only serves as a **veto** (`a < 0` for the topic or anything above it: never), and
as an explicit wish (below).

### The exposure log

`EvidenceLog` notes each story that was really **shown** (half of it visible for a
second, in a tab being looked at) with the zone of the page it stood in, its outlet and
topics, and whether it was opened, played or sent away. The page has views behind tabs, and
**a story in a view nobody opened, or further down than anybody scrolled, was not shown**.
Each story counts once, where it was first seen, in however many editions it stands; past
editions don't count. It is a reading diary, therefore: CACHE tier (never in a
saved profile file, gone at sign-out), addresses only as hashes, at most 180 days and
5000 stories, written only while the feature is on, deleted when it is switched off. It
never leaves the device. Losing it costs waiting, never a wrong follow.

"Less like this" counts as three plain non-opens (taken back with its Undo). "Nothing more
from …" is about an outlet and "Save" may mean anything, so neither is used.

### The baseline: what would they have opened anyway?

For each story `i` shown on a day with any reading:

```
q_i = r · zone(i) · max(1, outlet(i)) · max(1, day(i))
```

`r` is the user's overall rate. Each factor is observed ÷ expected opens for that zone
of the page / outlet / day, shrunk toward its prior by pseudo-opens (10 / 3 / 2).

| Zone | | first guess |
|---|---|---|
| `lead` | the larger story of the overview | 2 |
| `top` | the six below it | 1.2 |
| `sectionLead` | the larger story of a section, or of the videos | 1.4 |
| `row` | its first four rows | 0.8 |
| `lowRow` | the rest of it | 0.6 |
| `followUp` | "What happened next" | 1 |
| `topics` | "On your topics" | 0.8 |

The first guesses are guesses: nobody has measured this page. They matter little — after a
few weeks the user's own opens outweigh them, and §7 runs readers for whom they are quite
wrong. Two effects would be mistaken for habit: the ranking puts loved stories at the top of
their section, so `sectionLead` looks a little more attractive than it is, which errs on the
safe side; and "On your topics" holds nothing but what the user is thought to love, so its
stories are left out when the zone's factor is worked out — or a tag would be found ordinary
exactly because it is read. Days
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
   follow only if  E ≥ m / α      m = topics tested,  α = 0.05
   ```

**Why this second one.** Hundreds of topics are looked at every day; at "95 % sure" each,
some would pass weekly by luck. `E` is a likelihood ratio, so without an interest its
expectation is at most 1 *at every moment* (a test martingale), and by Ville's inequality
the chance that it **ever** passes `m/α` is at most `α/m`. Summed over all `m` topics: at
most `α = 0.05` false interests per memory span of 180 days, however often one looks.
(Exact without the fading weights and with a known `q`; with them it is an approximation,
which is why §7 measures it.)

Plus plain minimums, readable by anybody: at least 150 stories shown and 15 opened in
all; for the topic at least 8 shown, 5 opened, on 4 different days, spread over 14 days,
from 2 outlets.

Most topics are nothing special, and that is seen without the integral: the posterior is
log-concave, so where it doesn't rise at θ = 2 any more its 5 % quantile is below 2.

**The shortcut.** A topic somebody set to "Much more", the highest level, in the Interests
dialog (which locks it) was asked for. It skips all of the above, but none of what follows.

## 2. Narrow enough, with something to bring

### Which hashtag

Topics are concepts (`Künstliche Intelligenz`, [TOPICS.md](TOPICS.md) §3.6); a server knows only
hashtags. The one for a topic is **the one the user's own sources write most often** after a
`#` — counted with the topics (`CoData.hashtags`), never made up: "Klimapolitik" may be a topic
without being a hashtag anybody uses, and "Deutsche Bahn" could be `#DeutscheBahn`, `#Bahn` or
`#DB`. A topic nobody tags isn't followed.

A tag with a history keeps standing for its topic, whatever is written more by now: one that is
followed, refused, resting, or followed by the user themselves. So a topic never has two
hashtags at a time, and "never" to `#KI` is also never to `#KünstlicheIntelligenz`.

### In the user's own pool (no requests)

| Test | Rejects | Rule |
|---|---|---|
| **rubric** | `politik`, `sport`, `video`, `panorama`, `deutschland`, `wirtschaft` | 2 or more outlets use the word as a folder in their addresses (`/politik/…`): a drawer newsrooms file under, not a subject |
| **umbrella** | `klima`, `berlin`, `politik` | 5 or more names of other topics are built on it (Klimawandel, Klimaschutz, …): there is always a narrower one. Names seen in the pool, and those of the concepts in the shipped dictionary |
| **broad** | `künstlicheintelligenz`, whatever is everywhere | on more than 4 % of the stories |
| **seedRoot** | `wirtschaft`, `sport` | one of the 15 fixed top-level topics |
| **outletBrand** | `tagesschau`, `taz` | the name of an outlet the user's sources bring |
| **singleOutlet** | `leipzig` where one local paper is followed; programmes, formats | over 80 % of the stories with it from one outlet |
| **noHashtag** | `breaking`, `fcbayern` | none of the user's sources writes it as a hashtag |
| **dated** | `btw25`, `vol62` | ends in a number or contains a year |
| **stoplist** | `germans`, `breaking`, … | 35 words; a last guard for a small pool, not the mechanism. Among them what was a top-level topic until 0.9.4 (`gesellschaft`, `welt`, `unterhaltung`) |

Rubric, umbrella, brand, root and stoplist are asked of the hashtag *and* the topic's proper
name. The pool's counts halve every 21 days ([TOPICS.md](TOPICS.md) §3.3), so they say what is in
the news now. That moves two thresholds from "ever" to "lately": at least 300 stories observed
means, in the long run, 10 a day, and at least 3 with the topic one every twelve days. The
shares aren't affected.

The dictionary's names are new, and settle what hung by a thread: `klima` is built on by 5 of
them, `energie` and `krieg` by 13, `berlin` by 8; the sensible tags of the table below by none
to 3. So a small pool, which hasn't seen the compounds yet, knows them too.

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
- at least 40 % of the sample in the user's language (or those chosen under *Languages of stories*);
- all followed tags together ≤ 15 % of what the user's own sources bring.

### Checked on real tags

mastodon.social, 25 December 2026 (a holiday, so rather quiet). The user's pool: 2024 real
stories of 24 German outlets from the week before, run through the app's own tagger and
dictionary; stories may come in from those 24 outlets.
`npm run build && node scripts/hashtags.table.mjs` reprints it from the committed fixtures;
`npm test` asserts it.

| # | posts/day | with a link | pass the gate | stories/day | verdict | because |
|---|---|---|---|---|---|---|
| **broad** | | | | | | |
| news | 5854.0 | 68 % | 0 % | 65.04 | no | noHashtag, stoplisted, umbrella, rareInPool, flood, tooMany, tooFew, otherLanguage |
| politics (as politik) | 415.2 | 15 % | 0 % | 4.61 | no | stoplisted, seedRoot, umbrella, broad, flood, tooMany, tooFew, otherLanguage |
| sport | 275.2 | 53 % | 0 % | 3.06 | no | seedRoot, umbrella, broad, flood, tooFew, otherLanguage |
| berlin | 256.5 | 50 % | 0 % | 2.85 | no | umbrella, flood, tooFew |
| politik | 171.0 | 55 % | 0 % | 1.90 | no | stoplisted, seedRoot, umbrella, broad, flood, tooFew |
| video | 130.7 | 60 % | 0 % | 1.45 | no | noHashtag, stoplisted, rareInPool, flood, tooFew, otherLanguage |
| nachrichten | 121.5 | 90 % | 3 % | 4.05 | no | noHashtag, stoplisted, rubric, rareInPool, flood, tooMany |
| germany (as deutschland) | 115.8 | 60 % | 0 % | 1.29 | no | stoplisted, rubric, umbrella, broad, flood, tooFew, otherLanguage |
| deutschland | 106.7 | 40 % | 0 % | 1.19 | no | stoplisted, rubric, umbrella, broad, flood, tooFew |
| europa | 89.8 | 33 % | 3 % | 2.99 | no | flood, otherLanguage |
| wirtschaft | 61.3 | 33 % | 8 % | 4.77 | no | seedRoot, rubric, umbrella, broad, flood, tooMany |
| breaking | 36.5 | 80 % | 0 % | 0.41 | no | noHashtag, stoplisted, rareInPool, tooFew |
| taz (as no hashtag) | 25.2 | 68 % | 65 % | 14.82 | no | noHashtag, singleOutlet, tooMany, singleSource |
| wissenschaft | 25.2 | 43 % | 25 % | 5.31 | no | seedRoot, umbrella, broad, tooMany |
| klima | 12.3 | 38 % | 10 % | 1.23 | no | umbrella |
| tagesschau | 3.5 | 45 % | 33 % | 1.05 | no | noHashtag, rareInPool, outletBrand |
| germans | 1.0 | 65 % | 0 % | 0.01 | no | noHashtag, stoplisted, rareInPool, tooFew, fewAccounts, otherLanguage |
| **narrow** | | | | | | |
| ukraine | 1625.3 | 33 % | 3 % | 54.18 | no | umbrella, flood, tooMany, otherLanguage |
| ki (as kunstlicheintelligenz) | 112.0 | 40 % | 3 % | 3.73 | no | broad, flood |
| energiewende | 39.2 | 33 % | 0 % | 0.44 | no | tooFew |
| hochwasser | 33.7 | 95 % | 0 % | 0.37 | no | noHashtag, rareInPool, tooFew, burst |
| klimawandel | 19.0 | 50 % | 15 % | 1.90 | **follow** |  |
| deutschebahn | 18.7 | 23 % | 10 % | 1.04 | **follow** |  |
| leipzig | 18.3 | 68 % | 45 % | 6.72 | no | umbrella, singleOutlet, tooMany, singleSource |
| astronomie | 14.7 | 58 % | 8 % | 1.14 | **follow** |  |
| raumfahrt | 9.3 | 50 % | 20 % | 1.14 | **follow** |  |
| freiburg (as no hashtag) | 7.3 | 35 % | 0 % | 0.08 | no | noHashtag, rareInPool, tooFew |
| fcbayern (as no hashtag) | 6.7 | 90 % | 0 % | 0.07 | no | noHashtag, tooFew |
| windkraft | 6.7 | 25 % | 3 % | 0.22 | no | rareInPool, tooFew |
| balkonkraftwerk | 6.5 | 23 % | 0 % | 0.07 | no | noHashtag, rareInPool, tooFew |
| bvb (as no hashtag) | 5.7 | 18 % | 0 % | 0.06 | no | noHashtag, rareInPool, tooFew |
| rente | 4.5 | 55 % | 3 % | 0.15 | no | umbrella, tooFew |
| bundeswehr | 4.2 | 48 % | 15 % | 0.51 | **follow** |  |
| radverkehr | 3.7 | 40 % | 5 % | 0.20 | no | tooFew |
| schach | 3.0 | 35 % | 3 % | 0.10 | no | rareInPool, tooFew |
| denkmalschutz | 1.3 | 35 % | 0 % | 0.01 | no | noHashtag, rareInPool, tooFew, fewAccounts |
| kuenstlicheintelligenz (as kunstlicheintelligenz) | 1.0 | 55 % | 10 % | 0.10 | no | broad, tooFew, fewAccounts, singleSource |
| archaeologie (as no hashtag) | 0.7 | 80 % | 28 % | 0.17 | no | noHashtag, rareInPool, tooFew, irregular, fewAccounts, singleSource, otherLanguage |
| fcstpauli | 0.7 | 58 % | 0 % | 0.01 | no | noHashtag, rareInPool, tooFew, irregular, fewAccounts |
| waermepumpe (as warmepumpen) | 0.2 | 30 % | 0 % | 0.00 | no | rareInPool, tooFew, burst, irregular, fewAccounts |

- **None of the 17 broad tags gets in, nor would any without the stoplist**, nor for somebody
  who follows only 8 of the outlets (all tested).
- **Volume alone would not do**: `#germans` and `#klima` are *rarer* than
  `#klimawandel`. `klima` still hangs on the umbrella test alone. `europa` has nothing against
  it in this pool (3.4 % of the stories) but its flood of posts in other languages.
- `ki` and `kuenstlicheintelligenz` are one topic now. For these sources it goes by the long
  form, and it is too broad anyway.
- `rareInPool` and `noHashtag` are about this one week; they are waited out, not held against a
  tag.

**With topics read out of headlines** ([TOPICS.md](TOPICS.md) §10) the verdicts are the same. The
fixture has tags only, so this was run on cached stories that still have their headlines: 2443
of the same 24 outlets, and all 5012. None of the broad tags gets in, the five sensible
ones do, whether all languages count or German alone. What changes is around them: of the 24
outlets' own topics 226 instead of 210 pass the pool's tests (Anschlag, Leichtathletik,
Rechenzentrum: no longer rare) and none fails that passed before; of all outlets', 272
instead of 250, and #trump, #weihnachten (too broad), #kirche, #linux and #unwetter no longer do.
`#sport` and `#wissenschaft` fall below the 4 % of *broad*, as there are more stories with
topics now; three and two other tests still keep them out.

### What following a tag really brings

Of these 1600 posts **47 % link to nothing, 39 % to a site that isn't one of the user's
outlets, 7.8 % pass the gate**. A good narrow tag means 5 to 20 posts a day for *half a
story to two stories*. That is the honest size of this feature, and it shaped it: the gate
is strict because over nine tenths is chatter, the caps are low because there is no
more, and 18 of 23 sensible topics find no useful tag at all. Part of what passes will
also be the outlets' own posts, which a user following those outlets has anyway.

**Whose stories may come in** makes less of a difference than one would think. The first
version had 66 newsrooms built in; the app has no such list any more (§3):

| Outlets | posts passing | sensible tags with enough |
|---|---|---|
| the built-in 66 (as it was) | 8 % | 8 of 23 |
| 8 followed outlets | 5.6 % | 5 of 23 |
| 24 followed outlets | 7.8 % | the same 5 |
| 8 followed + the 42 that "Find news sources" finds | 7.3 % | 6 |
| 24 followed + those 42 | 8.1 % | 6 |

Lost are `energiewende`, `windkraft` and `bvb`: a tag has to bring something from outlets one
knows. Won is that nobody at the app decides what a newspaper is. In the mean over the 22
sensible tags without `leipzig` (whose posts are one followed local paper's), about two thirds of
the stories remain; §7 reckons with that.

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

**What may pass.** A link to an article or video of a **recognised outlet**: a website that is
a newsroom for this user, by the same measure as everywhere else in the app
([ARCHITECTURE.md](ARCHITECTURE.md#whose-stories)) — because it is marked as a source, has an
account they follow, declares news on its pages, is brought again and again by the accounts they follow, or was listed by
"Find news sources" in whatever language, if that was ever opened (read from what it
stored, nothing is asked for). The app has no list of its own, and what a hashtag brought never
makes an outlet known.
Not a reply, no content warning, not from an account the server limits, in the user's
language, at most 12 hashtags, account older than 30 days. The article's page must
confirm itself (for followed accounts a failed fetch is forgiven, here it isn't).
Blocked outlets, hidden topics and dismissed stories win as always. Platforms, link
collectors and what counts as satire elsewhere in the app are never recognised.

*Why not "two independent sharers" for unknown sites?* Two accounts cost a manipulator
nothing, and the user can't judge an unknown site. *Is the Discover catalogue a quality
list?* No: 42 German outlets with a website, without tagesschau, Spiegel, Zeit or
Süddeutsche, but with several activist papers, and anybody can edit it. It is what the user
has been shown as news sources, no more.

**What the user sees is the newsroom's.** Headline, picture and text come from the
article. The stranger's words are never shown and their post isn't linked.

**How much.** At most 8 such stories in the pool, 3 per tag. They count as averagely
popular (a stranger's favourites say nothing about the story), are kept out of the
outlets' popularity baselines and the topic statistics (which describe the user's *own*
sources), and never score above 0.85.

### The contract for the front page

`NewsItem.viaTag?: string` (the tag as the server writes it) means: *only a hashtag
brought this.* It disappears by itself once a followed account shares the story. The
composer (`ui/editionLogic.ts`) keeps these rules:

1. **Never** in the top block, never the lead, in no section, not among the videos,
   not in "more", and never counted as "new stories".
2. Only in their own block, kind `topics` (**"Zu Ihren Themen"**, "On your topics"), on the
   overview below "What happened next": at most 4 stories, 2 per tag, none that is the same
   story as one above it; no block when there are none, and none on a page without anything
   else.
3. If the user's own sources have the story, it is theirs, and gains nothing from the
   stranger's: neither weight nor a line in "Also in …".
4. Every such story carries the label "über #Klimawandel" in its meta line, visibly, not as a
   tooltip; "Why am I seeing this?" says the same in a sentence.
5. A tag that was given up, by the app or by the user, brings nothing into the next edition
   (`EditionDesk`). The one on the page stays as it is, like always.

## 4. The control loop

At most **one change per evaluation** (daily), at most one follow in 3 days, at most
**6 tags**.

| A followed tag leaves when | |
|---|---|
| the topic is turned down | at once |
| **flood**: over 90 posts a day on 3 or more days | at once |
| **silent**: 28 days without a story | after 21 days of probation |
| **faded**: of the stories shown in the last 45 days (or the last 12, if that is longer), P(θ > 1.25) < 20 %, three evaluations in a row | after probation |
| **replaced**: the set is full and a newcomer is worth 1.5 × as much (stories/day × pessimistic open rate) | after probation |

Getting in takes 95 % certainty of θ ≥ 2; staying only takes not being clearly ordinary.
That gap is the hysteresis. Only *lately* counts: the first version judged everything since the
follow, and on this page, where a tag is followed earlier and has more loved weeks on record,
kept one for a median of 128 days after the interest had gone. After leaving, a tag rests for 60 days; after an Undo, a "no"
or a removal by hand on Mastodon, for 180; after "never", for good.

**Only its own.** A tag is written down as the app's *before* the request (`pending`), so
a crash or lost answer can't orphan it; the next look at `followed_tags` settles it. A tag
the user follows already is never adopted, so never unfollowed.

**Accounts.** The record is account-bound: never exported, kept when a profile file is
loaded. Switching it on asks whose account it is, and so does every change; if a renewed
sign-in led to another one, it switches itself off there — consent was for *this* account —
and remembers what is still followed on the first. **Signing out** leaves the tags followed if
the settings are kept on the device: the record stays with them, and whoever signs in to the
same account again goes on where they were. If the settings are deleted, the app would forget
what it followed, so it unfollows it first (up to 8 seconds).

**Trouble.** No `write:follows`: says so and offers the existing sign-in. 404 on
`followed_tags`: "your server doesn't support this", asked again in 30 days. Rate limit
or outage: later the same day. A refresh never fails because of any of it.

## 5. Consent and transparency

The switch is **off** or **on**, and on means: follow, then say so. A question about hashtags that
comes up months after the helper set the app up is no better consent than an announcement
that can be undone.

Every change is announced once, in one line with its reason and a way back: *"Neu abonniert:
#raumfahrt – weil Sie oft darüber lesen. [Rückgängig]"*. It appears with the next view or the
next tab, never while somebody reads, and moves nothing; four seconds in sight count as
seen, for all tabs, and it goes with the next step. In simple mode it is said just the same:
it is about the user's account. Settings → *Topics* lists what is followed and why ("12 von 15
Meldungen gelesen in 3 Wochen"), with "Unfollow", "Never follow" and "Unfollow all".

**The safety case for writing without a click:** opt-in per account; hashtags only, never
accounts or posts; at most 6, one change a day; only what it followed itself; each change
announced, recorded and reversible in one click, all of them in one; gone with the settings.

## 6. When it runs, and what it costs

At the end of a refresh that has already been saved, in a tab or Firefox's background,
under the same lock; at most once in 24 hours. **Never when a page opens.**

| | API requests |
|---|---|
| opening a page, whatever is switched on | 0 |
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
(`scripts/hashtags.sim.mjs`): 300 topics, some written in two ways and some never as a
hashtag, 12 outlets, 150 stories a day. The users read the page as it is: an edition a day, its
overview, then some of the sections, some of those to the end. What they open depends on the
place, their mood and their interest, none of which the code under test is told.
`node scripts/dev/hashtag-sim.mjs 60 180` prints the tables; `npm test` asserts a small run.
The figures here were made with commit `b499fe9`; for 0.9.1 (topics from headlines, languages of
stories) two worlds were run again, `usual` and `impersonal`, with the same result to the
last digit: no false follow, no broad tag. Its users' topics are made up, so what it checks is that
counting and the evidence didn't suffer; what headlines change is measured in §2.

60 users of each kind × 180 days, evaluated daily; in the last column the first version of this
feature, on the page there was then:

| User | opens / week | false follows / month | broad tags | follows per user | found within 6 months | first one (median) | share of stories shown (mean / worst) | was: found, first one |
|---|---|---|---|---|---|---|---|---|
| two narrow interests (odds × 12) | 21.1 | 0 | 0 | 1.62 | 98 % | 7 weeks | 1.7 % / 3.6 % | 93 %, 8 weeks |
| the same, but they end after 90 days | 17.1 | 0 | 0 | 1.30 | 90 % | 7 weeks | 0.6 % / 1.5 % | 73 %, 8 weeks |
| broad: likes everything political (× 6) | 18.8 | 0 | 0 | 0.42 | 35 % | – | 0.4 % / 4.7 % | 63 %, 19 weeks |
| few opens, two strong interests (× 25) | 4.7 | 0 | 0 | 1.37 | 90 % | 9 weeks | 1.8 % / 4.7 % | 75 %, 14 weeks |
| few opens, none | 4.3 | 0 | 0 | 0.00 | – | – | 0 | – |
| average, none | 16.1 | 0 | 0 | 0.00 | – | – | 0 | – |
| heavy clicker, none | 87.7 | 0 | 0 | 0.00 | – | – | 0 | – |
| binge on one event for a day | 16.2 | 0 | 0 | 0.00 | – | – | 0 | – |
| loves one outlet | 18.2 | 0 | 0 | 0.00 | – | – | 0 | – |

- **No false follow and no broad tag**, here and in every world below: over 7500 different
  user-months without an interest, so with 95 % confidence the true rate is below one in 200 years
  of reading. What the political reader gets are narrow political topics, all of them right.
- **It took a higher bar.** With α = 0.25, as the first version had it, one reader in some
  hundred without any interest did get a hashtag, for 17 opens where 5 were to be expected. That bar
  stands at 4 times the number of topics tested; in 800 further ones luck alone got over it twice,
  as far as 7.4 times. It is at 20 now (α = 0.05). That costs the active reader about a week and the
  others more; the political one, whose interest is weaker, is found half as often.
- **An interest that ended is given up a median of 44 days later**, 74 of 75 within 210 days (45 days
  and 42 of 43 where nothing on the page is personal). The first version took 61 days, and 15 of 17
  were gone by then. Ported as it was, its rule took 128 days on this page (§4); `npm test` holds
  the new one to 70.
- A tag that is still loved is hardly ever dropped: less than once in ten years of following.
- **Requests**: 1.45 a day on average for a reader with followed tags, 2.0 at most, none for one without an
  interest.

### What the figures depend on

The first right follow comes *sooner* than it did, although the bar is higher. That is **the page,
not the method**. The simulated user turns to the sections they like three times as often, and the
app's ranking moves loved stories up in them, so stories on a loved topic are seen more often than
on a page that treats all alike. Take that away (*nothing personal*), and with the old bar the
figures are the old ones: 8 weeks for the active reader, 15 for the one with few opens. Whether
real people read like that nobody knows. So the range is the honest answer (found within 6 months,
median of the first one):

| World | two narrow interests | few opens, two strong ones | broad: political |
|---|---|---|---|
| as above | 98 %, 7 weeks | 90 %, 9 weeks | 35 %, – |
| the larger stories get nearly all the opens | 97 %, 7 weeks | 83 %, 12 weeks | 17 %, – |
| the place makes no difference | 97 %, 7 weeks | 85 %, 11 weeks | 33 %, – |
| **nothing personal** | 85 %, 11 weeks | 57 %, 23 weeks | 22 %, – |
| **…and half the visits, half the stories seen on each** | 17 %, – | 5 %, – | 2 %, – |
| a small server: a twentieth of the posts, so broad tags are no flood | 85 %, 8 weeks | 78 %, 14 weeks | 0 %, – |
| rubrics unknown | 98 %, 7 weeks | 90 %, 9 weeks | 35 %, – |
| as many recognised stories as with the 66 newsrooms | 98 %, 7 weeks | 90 %, 8 weeks | 35 %, – |

The model starts from first guesses about the page (§1) that are wrong in all of these worlds, and
in none does it follow anything it shouldn't. Giving up the list of newsrooms costs little in
speed; it costs topics (§2).

*What the simulation can't show:* that real people behave like it. Its interests are
constant and its topics independent; the `θ` of real users is unknown.

## 8. Is it worth it for a user who opens five stories a week?

**Mostly not by itself.** Plainly:

- With two strong, narrow interests (opening about four in ten of the stories on them),
  the first correct follow comes after **9 weeks at best and 23 at the cautious estimate** (medians), and with
  few visits usually never. The bottleneck isn't the rule but the data: a narrow topic passes by
  once or twice a week.
- Averaged over the half year it brings **one or two more stories a week** in front of
  them, of which perhaps one gets read.
- With weaker interests, or few narrow ones, nothing ever happens. That is the right
  outcome, but it is nothing.

A lower bar would help, and was tried: 3 opens on 3 days, θ ≥ 1.5 at 80 %, α = 5 finds the first
one after 6 weeks — and gives an average user without an interest a wrong one every 20 months. That
is no bar for following without asking.

What helps most is **being told**. The helper can ask the person they set it up for "What
do you like to read about?" and set those topics to "Much more" in the Interests dialog; they are
then checked and, if narrow and supplied, followed one every three days.

**Recommendation:** treat it as a feature for active users. For users with few opens, offer the
switch in the helper's setup together with that question. Better than any
hashtag is following one more good outlet: the posts that pass the gate link articles by
newsrooms that mostly have their own accounts.

## 9. What it takes from the topic layer

Only `src/hashtags/topicSource.ts` knows topics; everything else works with **tag keys**
(a hashtag's name, folded), so it doesn't care how topic ids look. It gives each topic its
hashtag (§2), and is the one place where stored ids are brought up to date
(`TopicLinker.relink`).

| Input | From | Used for |
|---|---|---|
| a story's topics | `NewsItem.topics` | the exposure log, hence all of the evidence (§1) |
| stories observed, how many carried each topic, from which outlets | `CooccurrenceStore.snapshot()`: `n`, `df`, `by` | `broad`, `rareInPool`, `smallPool`, `singleOutlet`, the order of asking |
| how each topic was written, and with which hashtags | the same: `spelled`, `hashtags` | the hashtag to follow; `umbrella` |
| the names of known concepts | `TopicLinker.entities()` | `umbrella` |
| parents | `TopicStore.getTree()` | narrower before wider; never next to an ancestor or descendant; a dislike above counts |
| affinity, lock | the same | the veto (`< 0`); the explicit wish (locked, at the highest level) |
| the seeded roots | `SEED_TOPIC_ROOTS` | `seedRoot` |

A story nobody tagged may have topics that were read out of its headline (TOPICS.md §10).
They are in `NewsItem.topics` and count in `n` and `df` like any other. In `by`,
`spelled` and `hashtags` they are not: a hashtag is only worth following if at least two
newsrooms really *tag* with it. Stories in a language the user doesn't want to read
(*Languages of stories*) are in none of these: they aren't counted, never on the page, hence
never "shown and not opened", and left out when the pool is looked at.

Not from there: rubrics and brands (article addresses), supply (the server). Co-occurrence
*pairs* aren't used.

The log keeps topic ids, not hashtags: which hashtag stands for a topic can change, and is
worked out when the log is read. When the dictionary, the counting or these tests change,
run the simulation and the table of §2 again.

## 10. Limits, and what could be done differently

- **Asking instead of following.** The app could read `timelines/tag/:name` itself (one
  request per tag and refresh). Same stories, exact attribution, no write to the account,
  no clutter in other Mastodon apps, works with lists. The price is a request per tag and
  refresh instead of none. Everything here except `followTag` / `unfollowTag` would stay.
- The rubric, brand and outlet tests are only as good as the pool: with fewer than about 10
  stories a day nothing is ever followed.
- A topic only comes with stories from outlets one already has. Somebody who follows three
  outlets gets next to nothing out of this, and is better served by following a fourth.
- The dictionary's compounds are German names; an English pool has only its own.
- Words nobody has linked are topics of their own: two spellings of one of them are two topics.
- The fixture was fetched on a public holiday from one large server.
- No real account has ever been written to ([RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md)).

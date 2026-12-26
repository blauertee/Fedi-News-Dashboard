# Topics — how tags become topics

Design note for `src/topics/`: what was wrong, what was tried on real data, what
runs now and why, what it costs, and what a third party could learn. Every number
below was measured in December 2026 on the corpus described in §2.

---

## 1. What topics are for

Publishers tag their stories; the app turns those tags into **topics**. They have
four jobs: learn what the user is interested in, let the user see and steer it,
hide or boost stories in the score ([SCORING.md](SCORING.md)), and say which
hashtags are worth following ([HASHTAG-FOLLOW.md](HASHTAG-FOLLOW.md) §9). They no longer provide the front page's sections — those
come from the pages themselves (`pipeline/stages/SectionClassifier`).

The first version folded tags algorithmically and derived a tree from which tags
occur together. On real data that went wrong in three ways:

- **A** — one topic in several languages (Klimawandel / climate change),
- **B** — one topic in several spellings (KI, K.I., Künstliche Intelligenz, AI,
  `#kunstlicheintelligenz` — Mastodon servers hand hashtags out without umlauts),
- **C** — subtopics that have nothing to do with their parent, and a list that
  grows without end, full of outlet names, rubrics and codes.

## 2. The mess, measured

**Corpus:** 3435 stories of 36 outlets (22 German, 9 English, 3 French, 1 Spanish,
1 Italian) from 7½ days of public posts, with the pages they link, read by the
app's own harvester. 2959 have tags. **Labels, by hand:** 155 topics in 601 pairs
of spellings (373 across languages), 313 look-alike pairs that must stay apart,
260 parent–child links of the old tree, 168 rubric/format/code tags, 76 real ones.

| After | topics (old) | topics (now) |
| --- | --- | --- |
| 1 day | 146 | 94 |
| 3 days | 382 | 239 |
| 7½ days | **981** | **622** (587 of them known concepts) |

- Of the labelled spellings, the old folding joined **2 %**.
- Of 259 judged parent–child links, **40 % made sense**, 53 % were nonsense
  ("Catherine Pollard → UN Security Council"), 7 % were one topic filed under
  itself ("Open Ai → Openai").
- 134 of the 168 labelled rubrics and codes were topics (10 now, half of them
  because "Kommentar" and "Kolumne" have become the topic Opinion). Among the
  largest "parents" were `News`, `100312362`, `Articles` and `Latest News`.

## 3. How it works now

```
raw tag ─► text ─► known concept? ──────────────► topic  (id, names, kind, broader topic)
            │        1. shipped dictionary           ▲
            │        2. learned from Wikipedia (off by default)
            │        3. no: the word stands for itself
            └► code, date, rubric, the outlet's own name: dropped
counts (fading, per outlet) ─► which topics are current ─► tree = topics + their broader topics
```

### 3.1 Text (`tagText.ts`)

A tag's **key** is its letters: entities decoded, diacritics off, lower case,
nothing in between. A publisher's wrapping is removed (`Schwerpunkt …`,
`Category: …`, a year at the end, `(AfD)` after the long name — but not the
`(Oder)` in `Frankfurt (Oder)`). Tags that can't be topics are dropped by pattern
and word list (`topics.text`): `pagetype:story`, `100312362`, `Thursday`, `News`.
An outlet's own name is no topic on its own stories, but is one elsewhere.

Endings (plural, case) are only cut when the shorter word is a **known** spelling.

### 3.2 The dictionary (`EntityIndex.ts`, `public/topics/topics.txt`)

3372 concepts with their German and English spellings (482 KB, **179 KB
compressed**), each linked to its Wikidata item and filed under a broader topic. It
answers without a request. `scripts/dev/topics/` builds it:

- **Which concepts:** those that a week of real news tags lead to, the IPTC Media
  Topics, the countries and the German, Austrian and Swiss states. Choosing by
  *use in the news* beats choosing by fame: 2600 concepts picked from four days
  covered 93 % of the tag uses of the following days (73–79 % for outlets not
  looked at), while the 32 000 best-known Wikidata items covered 79 % at 1.5 MB.
- **Which spellings:** Wikipedia's editors have already decided what a word mainly
  means. In order of trust: article titles; redirects; what most readers pick on a
  disambiguation page, from Wikipedia's public clickstream (`KI` → artificial
  intelligence for 99 %; `Georgia` splits 49/44 and stays open); Wikidata labels;
  aliases. A spelling that another article claims is not used, and one that is
  ambiguous in its own language is not explained by another ("Rat" is never a rat).
- **By hand** (`curated.mjs`): the root topics, 26 pairs of items that mean one
  thing in the news, names for 69 concepts, some 50 words that stay open, and the
  broader topic of the 290 most used concepts.

### 3.3 Counts (`tagStatistics.ts`, `CooccurrenceStore.ts`)

How often each topic is used, by which outlets, with which others, and by which hashtags. The counts
decide *whether* something is a topic — never what it belongs to:

- **Fading.** Counts halve every 21 days, so the list is bounded by what is in the
  news, not by everything ever seen.
- **Known concepts** need 3 stories. **Unknown words** need 3 stories and a second
  outlet (or 12 stories in one).
- **House style:** an unknown tag that one outlet alone puts on ≥ 10 % of its
  stories ("Reden wir darüber", "Social-Auswahl") is not shown and not learned.
- **Related topics** share ≥ 3 stories in ≥ 2 outlets, at least 3 times more than
  expected. Expected is computed per outlet, `Σ_o A_o·B_o / N_o`: a site that tags
  every page "Politik" explains its own coincidences.

### 3.4 The tree (`TopicHierarchy.ts`)

A topic's parent is the broader topic the dictionary names for it: IPTC's own
hierarchy where the topic is an IPTC subject; occupation, sport or party for
people; the administrative chain for places; sport or industry for organisations;
otherwise the shortest Wikidata path to an IPTC subject. Broader topics nobody
tags with are skipped, so it stays shallow. Without a certain answer there is **no
parent**: that costs nothing, while a wrong one hides stories once its parent is
hidden. Countries have none on purpose — hiding "World" must not hide Germany.

### 3.5 Asking Wikipedia (`WikipediaLookup.ts`) — optional, off

With `topics.lookup.enabled`, tags the dictionary doesn't know are looked up after
a refresh: fifty words a request, redirects followed, ambiguous answers and
redirects to a mere section refused, answers kept for 180 days (30 when there is
none), at most 2 requests a run and 12 a day. Kind and broader topic come from the
article's one-line description ("deutscher Politiker (CDU)"). Slow, busy (429) or
unreachable: the pause it asks for is kept, and tags stay as they are.

### 3.6 Identity

A known topic's id is **its article's title in the German Wikipedia** (else the
English one): `Künstliche Intelligenz`, whichever language and spelling led there.
Root topics keep their short ids (`politics`); an unknown word is its key
(`doppelhaushalt`). The Wikidata number is an attribute (`TopicEntity.qid`), not the
id. Why not `wd:Q11660`? A readable id needs no lookup to be shown, still means
something in a saved settings file and in the log, folds to a real hashtag, and —
since every id is also a spelling of its topic — can be *re-linked*:

- **Interests survive.** `TopicNode` keeps its shape, so its revision stays 3 and
  nothing is discarded. On every rebuild, topics the user has set are re-linked
  (`TopicLinker.relink`): `künstlicheIntelligenz` from an old tree becomes today's
  topic. That is no migration of an old format but the standing rule for a word
  the dictionary comes to know. If several become one, a pinned setting beats a
  learned one, then the stronger, then the dislike. An id that is ambiguous without
  its language ("ki") stays where it is rather than being guessed.
- **A click on an old story counts for today's topic.** An edition may still hold
  stories tagged before a word was known. `InterestLearner` re-links their topics
  before it learns — needing the dictionary only when a topic isn't counted under
  its name, so not for a story of today — and "Undo" follows a topic that was renamed
  in between. The one thing it can't take back exactly: a new dictionary has made one
  topic of two the user had feelings about since the click. Then the topic keeps what
  it has, unless that is just what the click left.
- **Counts don't.** They changed shape (revision 2, CACHE) and start again.

Names are shown in the interface language (`topicNames.ts`, "AI" / "Künstliche
Intelligenz"), for unknown words the best spelling seen.

## 4. Showing and correcting topics

`TopicCatalog.list()` returns everything an interests list needs: id, name, kind,
Wikidata number, broader topic, the other spellings it was seen in, related topics,
use, affinity, lock. Changes go through `TopicStore` as before. The Interests window
(`topics/interestRows` → `ui/InterestsDialog`) shows the name and the level, nothing
else; its search also finds a topic by its other spellings ("AI" → Künstliche
Intelligenz).

A wrong merge can be undone: `separate(id, spelling)` takes a spelling out of a
topic from the next story on, `rejoin` puts it back. The corrections are PROFILE
data (`topics:splits`) and travel in the settings file. There is no button for it:
a list of spellings under every topic would crowd a window that asks one simple
question, for a mistake that is made once in a hundred merges.

**Stability.** The same tag in the same language is always the same topic, whatever
came before; the tree is a function of the counts. The test suite shuffles a week
of stories and gets the same tree.

## 5. What was tried

Precision = pairs joined rightly / all joined, on the labels.

| Remedy | recall | precision | cost | verdict |
| --- | --- | --- | --- | --- |
| Old camelCase folding | 2 % | 54 % | — | |
| Fold everything | 10 % | 85 % | — | **used** |
| + wrapping, year, ae/oe/ue | 16 % | 90 % | — | **used** |
| + plural endings if both seen (stem ≥ 5) | 20 % | 88 % | — | only against known words |
| CISTEM stemmer on everything | 21 % | 84 % | 2 KB | no: Messe = Messer |
| Edit distance 1 (≥ 7 letters) | 21 % | 89 % | — | no: Fußball-WM = -EM |
| Wikidata labels + aliases, ≥ 20 sitelinks | 40 % | 95 % | 391 000 items | no idea what a word *mainly* means |
| + article titles decide | 62 % | 98 % | | |
| Wikipedia titles + redirects, live | 62 % | 99 % | 116 requests for the week | optional |
| **Shipped dictionary** | **96 %** | **99 %** | 179 KB, no requests | **used** |
| Same story, other outlet → same tag? | | 6 % of the top 50 | | no: related, not equal |
| Similar company → same tag? | | 2 % of the top 50 | | no |

The dictionary was corrected while looking at these labels, so 96 % flatters it.
Two fairer checks, with a dictionary built from the first four days only: of 200
random tags of the later days that it had never seen, it got **196 right**; and it
knew 84 % of the uses of recurring tags (77 % from two stories on). Not perfectly
fair either: the hand-made part was written with the whole week in view.

| Broader topics | sensible | |
| --- | --- | --- |
| Old: P(parent \| child) ≥ 0.8 | 40 % | |
| + log-likelihood ratio ≥ 40 / NPMI ≥ 0.6 / Wilson bound ≥ 0.6 | 35 / 38 / 34 % | the coincidences are significant, too |
| + lift within outlets ≥ 2 | 51 % | the one correction that helps |
| Best combination of six thresholds | 64 % | and keeps 20 % of the good ones |
| First Wikidata class (P279/P31) | ~20 % | "Mark Rutte → human" |
| **IPTC + rules + shortest path** (200 random, none by hand) | **95 %** | **used** |
| The tree in use (all 459 links read) | 97 % | errors found were corrected |

Statistics can't repair the old tree: with a few stories per tag, "always together"
is what one event looks like. They are good at *related*, and that is their job now.

### Databases

| Source | Covers (tag uses) | Browser access | Licence | Verdict |
| --- | --- | --- | --- | --- |
| Wikipedia action API | ~all that is real | CORS `*`; 200 requests/min for browsers, 10 for unidentified clients | CC BY-SA 4.0 | build + optional |
| Wikipedia clickstream (dumps) | ambiguous words | build only, 64 + 441 MB | CC0 | build |
| Wikidata, via QLever | labels, properties | build only | CC0 | build |
| Wikidata Query Service | same | CORS `*`; timed out on "best-known items" | CC0 | no |
| `wbsearchentities` | first hit right for 62 of 80 | CORS `*`, one tag a request | CC0 | no: `nasa` is a plant, `IT` is Italy |
| Wikibase REST API | same data | CORS `*`; no batches | CC0 | no |
| IPTC Media Topics | 27 % | CORS `*`; 1059 subjects, 13 languages, 1016 linked to Wikidata | CC BY 4.0 | build: the hierarchy |
| Publishers' own entity links (`sameAs`) | 0 of 4029 pages | — | — | only ever the publisher itself |
| IPTC codes in pages | 0 of 4029 pages | — | — | no |
| GND (lobid.org) | has 31 of 60 known German tags by that name | CORS `*`, one tag a request | CC0 | German only |
| EuroVoc | 41 % share a word with it | no CORS, 12 s a query | free reuse | EU law, not news |
| DBpedia Spotlight / Lookup, ConceptNet | — | down (refused / 502) when tested | | no |
| GeoNames | places only | needs an account | CC BY 4.0 | no |

### A model as last resort?

*Decision models* (TypeSafe's Jev and others like it) answer typed questions with
calibrated probabilities. They are not chat models and not OpenAI-compatible:
`POST https://api.typesafe.ai/v1/systemone` (or OpenRouter's `/api/v1/decisions`)
takes `{model, state, questions: {id: {type: "noul" | "choice" | "score",
instructions, criteria}}}` with a bearer key and returns `answers.<id>.noul`, a
probability; Google's `/v1beta/decisions` is the same with `input` for `state` and
an `x-goog-api-key` header. OpenRouter and Google allow calls from web pages,
TypeSafe's own endpoint refused the test origin. "Is A the same topic as B?" is
exactly what they are made for, and the price is negligible (Jev: $0.042 per
million tokens).

It is **not worth offering**: after the free layers, 25 topics a week are left that
nobody knows — **1.6 % of all topic uses** — and most are ambiguous words
("Haushalt", "Waffen") that no model can settle without the story. Against that
stand an account, a key and one more party that reads the user's vocabulary. If it
ever is, the place is `WikipediaLookup.questions()`: the same list, the same cache,
one `noul` question per candidate pair.

## 6. Cost

On the development machine while it was busy with other work, for a week of 460
stories a day:

- **Reading the dictionary:** 30–90 ms, once per page and only when a refresh runs, the
  Interests window is opened, or something is done with a story from before (§3.6).
  A new tab doesn't touch it; it reads only the small list of names.
- **Reading the counts:** 30 ms, on a computer four times slower 130, in two steps (the
  pairs are a record of their own). A run reads them once and goes on with them in memory
  (`CooccurrenceStore`, `forOneRun`), and the page can react before work on them starts.
  With both, the longest step of a refresh with 40 new stories blocks that slower computer
  for 115–165 ms, now and then for a little over 200 (`scripts/dev/front-page-perf.mjs`).
- **Tagging:** 0.1–0.2 ms a story. **Rebuilding the tree:** 70–100 ms, twice a run.
- **Storage:** tree 85 KB (was 126), counts 0.96 MB (was 0.87).
- **Requests:** none. With the lookup on: about 5 in the first week, then one now
  and then.

## 7. Privacy

By default nothing leaves the device: the dictionary is part of the app. With the
lookup on, Wikipedia (Wikimedia Foundation) learns the IP address, the app's name
and **words that news outlets put on their stories** — never an address, an outlet,
an account, or what was opened, liked or hidden. See [PRIVACY.md](PRIVACY.md).

## 8. Known limits

- The dictionary ages. New names stay plain words until the next build (or the
  lookup). Rebuild it with a release: `scripts/dev/topics/`, three commands.
- French, Spanish and Italian are known only for the most common subjects.
- A tag's language is its page's. Hashtags of a post whose page couldn't be read
  are only understood if German and English agree on them.
- Words spelled alike in two languages that nobody knows are one topic ("Rat").
- `Bildung` and `Ausbildung` are one topic (Wikipedia's German article covers both).

## 9. Rebuilding the dictionary

```bash
npx tsc
node scripts/dev/topics/collect.mjs --cache=/some/folder   # ~15 min, a week of public posts
node scripts/dev/topics/resolve.mjs --cache=/some/folder   # ~15 min at 10 requests/min
node scripts/dev/topics/build.mjs   --cache=/some/folder --audit
```

Read the audit: tags found under another name, unknown tags, words that mean one
thing in German and another in English, 200 random broader topics no hand chose.
Correct `curated.mjs`, build again, run `npm test`
(`scripts/topics.test.mjs`). The build stops if its bulk redirects disagree with
what the live API said. `--why=ki,eu` explains single spellings.

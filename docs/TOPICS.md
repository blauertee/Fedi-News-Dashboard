# Topics — how tags become topics

Design note for `src/topics/`: what was wrong, what was tried on real data, what
runs now and why, what it costs, and what a third party could learn. Every number
below was measured in December 2026 on the corpus described in §2.

---

## 1. What topics are for

Publishers tag their stories; the app turns those tags into **topics**. They have
five jobs: learn what the user is interested in, let the user see and steer it,
hide or boost stories in the score ([SCORING.md](SCORING.md)), say which
hashtags are worth following ([HASHTAG-FOLLOW.md](HASHTAG-FOLLOW.md) §9), and give the front page its subjects: the roots of the
tree are its sections, called what the dictionary calls them. Which section a story is in its page says first;
its topics make that more precise, or say it where the page doesn't
([ARCHITECTURE.md](ARCHITECTURE.md), "What the front page reads from an item"). Where a story has no
tags that say anything, its headline does (§10).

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

3371 concepts with their German and English spellings (608 KB, **227 KB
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
- **By hand** (`curated.mjs`): which of the IPTC's subjects are roots (§3.4), 26 pairs of items that mean one
  thing in the news, names for 72 concepts, some 50 words that stay open, the
  broader topic of 298 of the most used concepts, and what of all this can be read out
  of a headline (§10.3).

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
hidden. Countries have none on purpose, nor have outlets: a newspaper among the tags mostly says
who reported it, and "NDR Info" made a lack of doctors a matter of culture.

**The roots.** A root is what a general reader would accept as the name of a section. They are the top
subjects of the IPTC, as far as that holds; what is under a root is what the IPTC has there. In the fixed
order of `TOPIC_ROOTS` (`domain/taxonomy.ts`), with the concepts filed under each and the stories, of 4035 of
December 2026, most of whose topics lie there:

| Root | Called | The IPTC's subject | Concepts | Stories |
| --- | --- | --- | --- | --- |
| `politics` | Politik / Politics | politics and government; rights, discrimination, poverty, welfare | 472 | 767 |
| `business` | Wirtschaft / Business | economy, business and finance | 379 | 240 |
| `Arbeit (Sozialwissenschaften)` | Arbeitswelt / Work | labour | 34 | 18 |
| `technology` | Technik / Technology | technology and engineering; computing | 154 | 254 |
| `science` | Wissenschaft / Science | science and technology, without the former | 78 | 90 |
| `health` | Gesundheit / Health | health; mental wellbeing | 81 | 63 |
| `environment` | Umwelt / Environment | environment | 44 | 42 |
| `Wetter` | Wetter / Weather | weather | 10 | 46 |
| `culture` | Kultur / Culture | arts, culture, entertainment and media | 227 | 201 |
| `Religion` | Religion / Religion | religion, without its feasts | 52 | 43 |
| `Ausbildung` | Bildung / Education | education | 31 | 27 |
| `sports` | Sport / Sports | sport | 268 | 148 |
| `justice` | Justiz / Justice | crime, law and justice | 109 | 128 |
| `conflict` | Krieg und Konflikte / War and conflict | conflict, war and peace | 69 | 106 |
| `disaster` | Unglücke / Disasters | disaster, accident and emergency incident | 33 | 40 |

55 % of the stories reach a root; the others have no topic, or none that belongs to one. 1330 of the 3371 concepts are under
none: places, outlets, words of everyday life. (The stories were counted with the dictionary of 0.9.5, the concepts are today's.)

**Two marks for what a topic is worth when it alone has to name the section** (`domain/taxonomy.ts`; ARCHITECTURE.md, "The story's topics").
`byIndustry`: under business and technology the dictionary has companies and products by their industry, and one of them alone says who is in the
story, not what it is about: an accident in a Mercedes is no business news. `isEvent`: a war or a disaster is news of where it happens, whoever talks
about it at home.

**What is no root, and why.** Until 0.9.4 there were four more:

- **Society** was a drawer of our own: education, labour, religion, lifestyle, human interest and the IPTC's
  "society" in one. Of 14 stories under it, judged without knowing that, it was the right word for 8. The first
  three are roots now. Under the other three is what has nothing in common for a reader (families, birthdays,
  zoos); it has no broader topic. Four branches of the IPTC's "society" do have something in common, and are politics now: fundamental rights,
  discrimination, poverty and homelessness, welfare.
- **Entertainment** is a part of culture for the IPTC. It is filed below culture, not made one with it: whoever hid it
  has not hidden all culture.
- **World** is a place and **Opinion** a form. Nothing was ever filed under either.

**Feasts** have no broader topic: "Christmas" says when something happens. The IPTC has them under religion, where the
traffic, the weather and the markets of December would have made up most of it.

They all are topics as before, under the ids they had.

**Four roots with a mark** (`byCountry`): politics, justice, conflict and disaster are subjects, but readers look for
them under the country something happened in. `domain/taxonomy.ts` says what was measured. The other eleven can be sections of the
front page, in the order of the table; `rubric` there says which of the four rubrics of publishers each belongs to
("Wissen" covers technology, science, health, environment and weather), `isWhole` which of them stands for the rubric.

**Chosen by hand** for this, in `curated.mjs`; everything else follows from the IPTC and the rules above:

| What | Which | Why |
| --- | --- | --- |
| `BRANCH`: which subjects are roots | the 17 at the top of the IPTC, and nine below | society, lifestyle and human interest are none; technology is no science; the media are culture, not business; feasts are no religion; rights, discrimination, poverty and welfare are matters of politics; mental wellbeing is one of health |
| below culture | entertainment | see above |
| under weather | El Niño, heavy rain, snow, winter | Wikidata leads them nowhere |
| under religion | the Protestant Church in Germany, faith, church service | the same |
| under Christmas, hence under no root | Christmas markets, trees, Father Christmas | the rules lead to culture |
| under politics | National Socialism, Islamism | the rules lead to racism; hiding that must not hide these |
| under nothing | everyday life, supporters' association, Newsbeat, the public | the rules lead to culture, politics, technology, science |
| under technology | hackers, the darknet | Wikidata leads them nowhere |
| under politics | the state parliaments, basic income support, MeToo | nowhere; MeToo to technology, as a hashtag |
| under business | bicycles, tourism, mining, gas storage | nowhere |
| under conflict | military operations, fighter aircraft | nowhere |
| under culture | streaming, radio | nowhere |
| under science | the moon, the supermoon | nowhere |
| under health | the health system | nowhere |
| under justice | crime (Straftat), attacks, domestic violence, the Berlin police; drugs | nowhere, crime to science; drugs were under health by hand, and most stories on them are the police's |
| under drugs | cocaine | nowhere |
| under environment, weather, religion, disaster | the wolf; storms; bishops; power cuts | nowhere |

The lower ten rows (26 names, "the public" included) are of December 2026: concepts that at least five different stories of the cached timelines
carry, and that Wikidata's paths lead nowhere or to the wrong root. Longer paths instead of names (three or four steps up) were tried: of what they
newly file only 25 to 60 % is right, by root. 50 concepts more have a root than before, 28 of them through the IPTC's branches. Read one by one: 45 rightly, 6
acceptably (day nurseries and care of the elderly are politics as welfare; one would look for them under education and health, too), none wrongly, and one lost its root. What is
filed elsewhere by hand takes along what is below it in the IPTC: debts and monopolies go with economics to business.

The rows above those are 16 names. The hand-made lists for "society" (24) and of outlets under culture (3) are gone.

**People** belong to what most of their occupations are. Occupations that say it only by their field count if that is
the field of more than half of them: Jesus, a healer and a preacher, is no matter of health any more. The price is a few
who now have no broader topic, a lawyer among them.

`topics.test.mjs` fails if a root appears that isn't in the first table, or anything else gathers topics like one.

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
The oldest roots, and what was one until 0.9.4, keep their short ids (`politics`, `society`); an unknown word is its key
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
  A new tab doesn't touch it; it reads only the small list of names. It is read in slices
  (`topics.dictionary.sliceMs`), so the page can react in between.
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
- `Bildung` and `Ausbildung` are one topic (Wikipedia's German article covers both). So under Education there is
  a survey about temporary jobs, too: of 16 stories there 8 were right and 4 wrong.

## 9. Rebuilding the dictionary

```bash
npx tsc
node scripts/dev/topics/collect.mjs --cache=/some/folder   # ~15 min, a week of public posts
node scripts/dev/topics/resolve.mjs --cache=/some/folder   # ~15 min at 10 requests/min
node scripts/dev/topics/build.mjs   --cache=/some/folder --audit
node scripts/dev/topics/places.mjs  --cache=/some/folder           # which country what belongs to (§11), ~5 min
```

Read the audit: tags found under another name, unknown tags, words that mean one
thing in German and another in English, topics that stand in many headlines and are
hardly ever a tag there (candidates for `GENERAL` and `NOT_IN_TEXT`), 200 random
broader topics no hand chose. A tag that means something else than the concept Wikipedia
files it under goes to `OPEN` ("Widerstand": against somebody, hardly ever in ohms). Correct `curated.mjs`, build again, run `npm test`
(`scripts/topics.test.mjs`, `topics-text.test.mjs`). The build stops if its bulk
redirects disagree with what the live API said. `--why=ki,eu` explains single spellings.

## 10. Stories nobody tagged

### 10.1 The problem, measured

Topics came only from tags somebody else assigned. A story with none had `topics: []`,
and that was that: its score was its popularity, no interest could raise it and no
hidden topic could hide it, not even a root like Politics; "More like this" and "Less
like this" moved nothing; it wasn't counted (`n`), and the diary for followed hashtags
noted it under no topic. Title and teaser were used for the section, for "same story" and
for "What happened next" (both compare *words*, never topics, so untagged stories always
took part in those), but not for topics.

5012 stories, 16–25 December 2026 — the posts and pages of §2 and of the work on supply —
through the real pipeline. German and English, 4020 stories:

| | no topic at all | nothing telling¹ |
| --- | --- | --- |
| all | **40 %** → 14 % | **52 %** → 18 % |
| … whose page could be read (3127) | 23 % → 8 % | 38 % → 13 % |
| German | 40 → 15 | 48 → 18 |
| English | 42 → 12 | 63 → 19 |
| one day (Dec 24, noon to noon, 512) | 51 → 15 | 61 → 20 |
| section region / world / sport / none | 51 → 33 / 32 → 0 / 22 → 10 / 80 → 35 | 53 → 34 / 42 → 1 / 59 → 33 / 87 → 38 |

(before → now.) ¹ Only a root, the folder the page stands in, a word nobody knows, or one of
the general words of §10.3: "Politik; Deutschland" on `/politik/deutschland/…`. For
interests that is as good as untagged.

It is a matter of the outlet, not of the story. Without any tag: derstandard.at (answers
with its consent page), hz.de, ilpost.it 100 %, deutschlandfunk.de 92 %, rnz.de (a list of
25 towns, the same on every page) 87 %, netzpolitik.org 81 %. Tagged, but tellingly never:
arstechnica.com, zdfheute.de, lapresse.ca; dw.com in 18 %, bbc.co.uk in 47 %. taz, t-online,
BR, KStA, heise, tagesschau, spiegel.de: always or nearly. zeit.de and npr.org couldn't be
measured (their robots.txt kept the pages out of the research cache): they count as unread
here, in the app their pages are read. Every untagged story has a headline and a teaser.

**Does it matter?** Not for everything: such a story still has a section, an outlet, its
age and the reports of others beside it, and with no interests set the page looks the same.
It matters for whoever has set some — "hide sport" let every untagged match report through —
and most for somebody whose sources hardly tag: five outlets (derstandard, hz, rnz,
Deutschlandfunk, ZDFheute), 977 stories, gave an Interests list of **9** topics. It is 106 now.

### 10.2 What was tried

505 stories labelled by hand (340 without a telling tag, 165 well tagged); "right" means an
editor might well tag the story with it, a passing mention is wrong. The rules were made
with these, so they flatter them. The honest figures are the **fresh** ones: 520 further
stories, 220 of them from outlets never used, judged only after the rules were made — 340,
which led to a few corrections, then another 180. (What runs now gets 97 % on them.)

| Remedy | gets a right topic | precision | verdict |
| --- | --- | --- | --- |
| Publishers' own tags, by this yardstick | 92 % | about 80 %² | the bar to beat |
| **a. Names and terms of the dictionary in the headline** | 61 % | 99 % (fresh **96 %**, 93.8–97.0) | **used** |
| … countries by their adjectives ("russische") | +3 points | 27 of 27 | **used** |
| … people in the teaser's first sentence | +½ | fresh 22 of 22 | **used** |
| … everything else in the teaser's first sentence | +5 | fresh 85 % | no: sources, venues, examples |
| … the whole teaser | +11 | 87 % | no |
| … parts of compounds ("Zentralbankchef") | +1 | 83 % | no: Bundesländer → BUND, Nachbarschaft → cash |
| … headline and teaser before the finer rules of §10.3 | 73 % | 92 % | no |
| b. Same story, two other outlets agree on the topic | 3 % | 22 of 22 | no: all but one had it from the headline |
| … one other outlet is enough | 7 % | about two thirds | no |
| … hashtags of others who shared the link | 28 stories of 5012 | – | too rare |
| **c. Tag lists only readers see** | BBC 11 of 14 pages, netzpolitik.org 7 of 9 | the publisher's | **used**, for these two |
| … folders of the address | 6 % | two thirds of them "Deutschland" | no |
| … other meta tags (Sailthru, cXense, …) | 0 of 31 outlets | – | no; a feed would be one more request |
| d. Unknown words that return in ≥ 3 outlets on ≥ 2 days | 366 words | a dozen are topics | no: "Jahren", "Millionen", "Angriff" |
| e. What an outlet is always about | – | – | no: Cologne for KStA is "follow this outlet" |
| f. A small word model (logistic regression, 8192 hashed words) | | 80 % at 5 % recall, 60 % at 20 % | no: 110–320 KB for that |
| g. A language model | not measured | not measured | no, see §10.6 |

² Of 130 of their tags on the control stories, 40 were beside the point as far as headline
and teaser tell (Miami, Dublin, "Trauer" on Clint Eastwood's death).

Of the 31 outlets whose whole pages were at hand, a dozen more show topic links — and name
the same tags in their metadata. BBC and netzpolitik.org don't. Their pages were read to
the end anyway (there is no early stop without keywords), so the lists cost no extra byte:
`pipeline.metadataEnricher.tagLists`.

The model of (f) was trained on 1629 well-tagged stories and tested on outlets it hadn't
seen. The app couldn't ship that corpus or retrain it, and Wikipedia's prose is further from
headlines than one outlet's are from another's.

### 10.3 How it works (`TopicSpotter.ts`)

`TopicTagger` asks it only when the tags name nothing telling; whatever tags there are stay
in front. The headline is cut into words, and the longest run of up to six that is a
spelling in the dictionary counts, with the endings a name takes on in a sentence
("Israels", "in der Europäischen Union", "Trump's"). Every doubt means no:

- **Compounds** (`topics.inText.compounds`), in German only, for a capitalised word the dictionary doesn't know. Its last word says what it is:
  a "Reisebusunfall" is an accident. The *longest* known end counts, also if it is too general or a place, and then the word is about
  nothing: "Energierevolution" is no evolution, "Gelsenkirchen" no churches, "Entscheidung" no divorce (what is before the end needs four
  letters). If no end is known, a long beginning says what it has to do with ("Pflegeheimbewohner"): such a topic only describes something else (`isAttribute`), which counts less
  for the section. On all 1025 stories of the fixture this finds 34 topics more, 30 of them rightly. §10.2 has the trial that failed: it
  took any part of a word.
- **What is too general** (437 of the 3371 concepts: `GENERAL` in `curated.mjs`, and "Politics", "Culture", "Society" and the
  others with a short id; "Weather", "Religion" and "Education" do say something): "Mensch",
  "Regierung", "Streit", "Kosten" stood in 13 to 70 headlines and teasers of well-tagged
  stories each and were a tag there once or never. As a tag they still count. 14 of them (marked `+` in the
  dictionary: government, war, election, military …) are no topic of a story, but leave no doubt that it is **news of a country**. Which, no
  hand chose: `build.mjs` takes those that lie under a root with `byCountry` and stand in at least three headlines that publishers filed as such news, three times as many as
  they filed under a subject.
- **What means something else in a sentence**: a subject's one-word alias that is neither its
  name nor ever used as a tag ("warmer" → heating), found when the dictionary is built, and
  some 70 by hand (`NOT_IN_TEXT`): Bund, Essen, "strikes", "plant"; also "Bank" (a bench), "Neuer" and "Wolf" (people), "Rep." (no
  German party; `places.mjs` heeds the list for the parties' letters, too).
- **What is mostly a figure of speech** (`topics.inText.needSupport`: dogs and cats) has to be
  named twice, or beside something akin. "Schlafende Hunde wecken" is about no dog.
- **The end of a longer English term**: a subject right behind another one is part of its name.
  "IP address space" is about addresses, not about space.
- **How it is written:** a capital for names, and for everything in German; a short word only
  in capitals ("KI", never "who"), unless that is the topic's name ("Rom") or an organisation
  written like a word ("Nato"); "Jean-Claude" is no chatbot, "Further" not Fürth.
- **Towns in a story about sport** are teams.
- At most `maxTopics` (5); on average it finds 1.8.

**In the story's own language, and no other:** a German spelling is only looked for in a
German headline, an English one in an English headline, and nothing is in a French one or in
one whose language nobody can tell ("Le Rat", "Gift"). Names of places, people and organisations
count in both. The language is the one the rest of the app goes by (`NewsItem.lang`: what the
page declares, unless the words plainly contradict it; ARCHITECTURE.md, "The language of a
story"), not the post's: all of derstandard.at's claim to be English.

### 10.4 What a topic read from a headline counts for

**It is a topic like any other** in `NewsItem.topics`: it raises, hides and learns with full
weight. There is no mark and no second class, because only what is good enough to hide a story
gets in — at 96 % it is more reliable than the tags it stands in for. Keeping the teaser's
other mentions (85 %) would have needed one: a field on every story, a rule that they never
hide, a third state in the scorer. Five points of coverage aren't worth that.

**In the counts** it is one of the story's topics (`df`, pairs, `n`), so it shows in the
Interests list and an interest in it can work (`MIN_TAG_DF`). But nobody *tagged* with it: it
is noted under no outlet, no spelling and no hashtag. Hence nothing changes in what is house
style, in related topics, or in the names a topic is found by; and a followed hashtag still
needs two newsrooms that tag with it. Its evidence — which stories on the subject were shown
and opened — gets more complete. On the 4020 stories 24 more hashtags pass the tests of the
user's own pool, all because the subject turns out to be less rare than its tags, and two no
longer do: #trump (on 4.9 % of the stories, the limit is 4) and #kirche.

The Interests list for all 33 outlets together goes from 624 to 784 topics.

**Stories in a language that wasn't chosen** (Settings → *News* → *Languages of stories*) have
topics, but count for nothing, neither their tags nor their headlines. The page never shows
them, so their topics would only be names in the list that no switch there does anything to.
Counts from before the choice stay, and fade.

**Stability.** A function of the words, the dictionary and the user's own corrections
(`separate`, §4): the same on every device and run, whatever else is in the pool.

**Stored data** keeps its shape, but the pool got a new revision with it: a story tagged by the
old rules would pass for one that is about nothing. The counts stay as they are.

### 10.5 Cost

0.1–0.3 ms a story on the development machine, within the refresh, with the dictionary that is
open there anyway; nothing at a new tab, no request. The dictionary grows by 7 KB (4 KB
compressed), the page's and the background's script by 11 KB each, uncompressed.

### 10.6 What is left

18 % of the stories, 13 % of those whose page can be read; for somebody who followed all 33
outlets about 100 a day, for a selection of ten perhaps two dozen. Of 123 such stories in the
sample, 13 are about nothing the dictionary could know, in 94 some of the subject isn't in it
(Heidelberg, BMW, chatbots, bird flu, Dune, a club, a local politician), and the rest
don't say it in the headline ("Beim 1:2 nach Verlängerung die Belohnung vergessen"). Hardly
any are about the world (1 %) or German politics (2 %); of regional news and sport it is a
third.

**A model, then?** From the headline and teaser a large one would probably name a fitting
topic for most of the 110 that have one. The price: every untagged headline of the user's sources, that
is a good picture of what they follow, sent to a company, day after day, with an account and a
key somebody has to set up and pay — for a couple of dozen stories a day that already have
their section, outlet and age. **Not worth it**, as in §5. A wider dictionary closes more of
the gap, for everybody, without telling anyone: `collect.mjs` now keeps headlines, so the next
build could also take concepts that many *headlines* name and no tag does.

**Would a wider dictionary fill the section "More news" less?** Hardly. (What did: that a local paper's own local news is news of the country, 0.9.7.) Of 1061 stories without a section in December 2026 one with 33,000
Wikidata items would reach 45 to 60, and agree with the publishers on 81 % of others. The words that return in the week's headlines are better chosen:
227 concepts, 91 % agreement, but 27 stories. For the next build: take such words if a Wikipedia article has them as its title and lies at most two steps
below an IPTC subject, and leave out those that newsrooms file elsewhere.

**Known mistakes** (all kept in the fixture): a name inside a name — "Wohnen wie Paris Hilton",
"Miami Heat", "Armin Wolf", the frigate "Baden-Württemberg"; the river and the shop ("tribe
from the Amazon"); pictures of speech ("Koexistenz ist in unserer DNA"); a date ("born just
days before Christmas"); the place a report was sent from ("Potsdam – …").

## 11. Places, and whose country they are in

The front page tells home news from the world, and to do that it has to know that "Graz" is in Austria
and "SPÖ" one of its parties. Until 0.9.3 that was written down by hand: 200 names of foreign
countries and regions, 74 of German states, cities and districts, a hundred politicians and parties.
Such lists end where their author's knowledge does, and they made Germany the home of every user.

Now the dictionary says it. `scripts/dev/topics/places.mjs` adds three kinds of lines to
`topics.txt`, from Wikidata (CC0) and without a name chosen by hand:

- **`=`** — which country the dictionary's own concepts belong to: places, organisations and events by
  P17, people by their citizenship; 1274 of the 3371. The Crimea belongs to two (`RU+UA`). `*` stands for what many
  countries lie in or belong to, found by counting them: Africa, the Middle East, the EU, the UN. So does an organisation that many countries
  run together, wherever it has its seat: the European Central Bank is not Germany's (P1001, P2541: what it has authority over).
- **`@`** — further places: countries, their first-level units (everything with an ISO 3166-2 code) and
  towns from 100 000 people on, 5600 spellings. A name counts in a language only if that Wikipedia has the
  place under this plain title: then its editors have decided that the word mainly means the
  place ("Dresden", not "Reading").
- **`&`, `%`** — a country's parties and present heads of state and government; and the words for its people and what
  is theirs ("österreichisch", "Austrians").

`topics/placeNames` looks names up in a headline (longest first, written like a name, "Israels" with its
ending) and in a label ("us-news", `/koeln/`, "Krieg in der Ukraine"). `SectionClassifier` asks it; words for
institutions every country has ("Bundesrat", "Koalition") mean those of the outlet's own country, which its
address says (`.at`, `.ch`; not `.tv`, nor `redd.it`: ARCHITECTURE.md, "Whose news").

**Is it as good as the lists?** On the 370 hand-labelled stories of `fixtures/supply`, 121 of which
are home news or foreign news:

| | right | home and abroad confused | left open |
|---|---|---|---|
| Hand-made lists (0.9.3) | 95 | 2 | 21 (and 3 in another section) |
| **Dictionary** | **98** | **0** | 22 (and 1) |

And it works for others: `sections.test.mjs` goes through one day as seen from Austria, Switzerland and Germany.

It costs 94 KB in the file (44 compressed) and 5 ms more to read it, once per refresh. The user's own region
needs villages, which would be hundreds of thousands: those are fetched for that region
alone ([ARCHITECTURE.md](ARCHITECTURE.md), "Where the user is at home").

**Known limits.** Presidents and parties age with the dictionary. A company's nationality is ignored outside
politics. Of a story that names home *and* a country abroad nobody says which it is about: it stays open. What isn't
known in German or English is known in neither.

---

## 12. Which outlets are satire

A step of the same build, with a file of its own: `scripts/dev/topics/satire.mjs` writes `public/topics/satire.txt` from
Wikidata (CC0). What the app does with it: [ARCHITECTURE.md](ARCHITECTURE.md), "What the front page reads from an item".

```
npx tsc && node scripts/dev/topics/satire.mjs --cache=/some/folder --list
```

It asks the same mirror as the other steps, about a hundred queries, each once (they are kept in the folder); the same answers give
the same file, byte for byte. **To correct it, correct Wikidata and build again.** Nothing is added or taken out by hand.

**Who is in.** Of 121 035 entries that publish (periodicals, news media, websites, programmes, podcasts; no learned
journals) and have a website or an account, those that *are* satire, rather than having some:

| By | Entries | Why not that alone |
|---|---|---|
| class: news satire, satirical newspaper, magazine, website, and what is below | 32 | Wikidata's editors rarely use them |
| genre: satire and what is below, if that is most of its genres | 81 | a podcast on politics has "political satire" as one of five |
| description in English or German, the word belonging to what it is: "Irish satire news website" | 169 | 119 of them by nothing else, The Daily Mash, Waterford Whispers News and Reductress among them. "Reportage and satirical commentary" doesn't count |

227 in all. A date of ending is ignored: The Onion has one, meaning its first printed edition.

**What is kept of them.** Accounts (P4033) that are no other entry's; and the website's domain (P856) if it is the
outlet's own. 129 addresses aren't, for they are a page on somebody's website: the volumes a library has scanned (gallica.bnf.fr, retro.seals.ch),
a show at its broadcaster's (zdf.de). Nor is a platform or archive, by the host rules the app has anyway, nor a domain three
or more other entries publish on. A name *below* a domain (`anstalt.zdf.de`) stands for itself and
is never widened. So no whole host becomes satire. Left are 140 entries with 147 domains and 4 accounts, 6 KB.

**Checked** against the 17 websites the app used to list by hand: 16 are in; der-enthueller.de has no entry in Wikidata. Of
its six accounts one is (Wikidata doesn't know the others; their links lead to the sites that are).
Against the 667 websites of all cached posts and pages: it marks two, der-postillon.com and theonion.com, and no other.
`satire.test.mjs` holds the file, the rules, and that no host and no outlet of the labelled stories is in it.

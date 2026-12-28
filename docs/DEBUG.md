# Debugging with real data

A tiny, dependency-free CLI (`scripts/debug.mjs`, `npm run debug`) lets you see
**live data from a running, logged-in dashboard** in the terminal — real
statuses, preview cards, harvested metadata tags, pruned candidates, final
ranked items, the learned topic tree, storage tiers, and the log stream. Use it
to tune topics/ranking against real feeds.

## How it works

The app installs a **dev-only** hook, `window.__fedi`, when served from
`localhost` (or with `?debug=1`). It's defined in `src/util/debug.ts` and is
**inert on the extension, standalone `file://` and Android builds** — it never
ships (Android is excluded explicitly, since Capacitor serves from
`https://localhost`). Only the dev page logs verbosely (SILLY); shipped builds
log at WARN — see `logging` in `src/config/Config.ts`. The
CLI builds the app, serves `public/`, launches your Chrome/Chromium with remote
debugging, and reads that hook over the Chrome DevTools Protocol (via Node's
built-in `WebSocket`). No npm dependencies are added.

**Not to be confused with "Explain the ranking"** (Settings → Display,
[SCORING.md](SCORING.md) §8). That is a feature for users: it ships in every build, is
switched on by whoever wants to know why a story stands where it does, shows its numbers on
the page and exposes nothing else. This hook is for developers, reaches everything, and is
absent from what ships. Neither uses the other. For "why does this story lead?" the
explanation is the quicker way, also on a real installation; to look at its record from
here: `npm run debug -- eval "window.__fedi.storage.peek('CACHE', 'editionExplanations')"`.

## One-time setup: get a token

The app normally logs in via OAuth in the browser. For headless inspection,
seed a **personal access token** instead:

1. On your instance: **Preferences → Development → New application**.
2. Scope **`read`** is enough (Discover's Follow buttons then show the "allow
   following" prompt; add `write:follows write:lists` to try following). Create it
   and copy the **access token**.
3. Either pass it per-command, set env vars, or drop a gitignored
   `.debug-session.json` at the repo root:

   ```json
   { "instance": "mastodon.social", "token": "YOUR_READ_TOKEN" }
   ```

The token is stored only in the local browser profile (`.debug-profile/`, also
gitignored). Storage dumps redact it by default.

## Usage

```bash
npm run debug -- <command> [options]
# or: node scripts/debug.mjs <command> [options]
```

| Command | What it does |
| --- | --- |
| `login --instance <d> --token <t>` | Seed a session so the app runs logged in (reads `.debug-session.json` / `FEDI_INSTANCE` / `FEDI_TOKEN` if omitted) |
| `logout` | Wipe the SECRET/CACHE session |
| `open` | Launch a headed browser and stream logs live until Ctrl-C |
| `logs [--follow]` | Print (or follow) the log buffer |
| `items [n]` | Print the current ranked `NewsItem`s (default 10) |
| `samples <channel> [n]` | Real samples per stage: `status`, `card`, `meta`, `pruned`, `item`, `section`, `engagement`, `video`, `refresh`, `discover`, `edition`, `clusters`, `language`, `spotted`, `topicLookup`, `hashtags` |
| `tree` | Print the learned topic tree |
| `storage [tier] [--secrets]` | Dump `SECRET` / `PROFILE` / `CACHE` (secrets redacted unless `--secrets`) |
| `eval "<expr>"` | Evaluate JS against the page (e.g. `eval "window.__fedi.items().length"`) |

### Examples

```bash
# Log in once (persists in the browser profile)
npm run debug -- login --instance mastodon.social --token YOUR_READ_TOKEN

# See the harvested metadata tags feeding the topic normalizer
npm run debug -- samples meta 5

# Inspect final ranked items and the derived topic tree
npm run debug -- items 20
npm run debug -- tree

# Watch the pipeline run live
npm run debug -- open

# Per-tick refresh accounting: delta vs full fetch, partial pages, pending-card
# re-checks, and how many sharer re-fetches the stats budget allowed
npm run debug -- samples refresh 10
```

The `refresh` channel carries one record per stage per tick: `{stage:"timeline",
delta, partial, pendingAdded, recheckRequests, recheckAdmitted}` from
`FeedRefresher` and `{stage:"stats", stories, queued, requests, refetched, dropped,
rateLimited, fromTimeline}` from `StatsUpdater` — plus one `{stage:"older", maxId,
pages, newItems, exhausted, partial}` per "Look further back" and one
`{stage:"backfill", …}` of the same shape per step of filling the time span.

The `section` channel shows how each story got its front-page section and flags:
`{url, section, country, source, ld, breadcrumb, meta, flags}`, where `source` names what
decided (`ld`, `breadcrumb`, `meta`, `url`, `politics`, `news`, `mixed`, `keywords`, `tags`; `usual`: what the outlet usually
writes about; `topics`: nothing but what the story is about; `words`: only that it is news of a country; `local`: only that its outlet calls it local) and `country` whose affairs they are, if that matters (`DE+FR`: both; `en`: nobody can tell, the language of the outlet). Whether
that is home, and what is from the user's region, is worked out for the edition: `section`, `near` and `regional` of the
items. A subject is named by its root in the topic tree. A `null` section, or `topics`, with labels in `ld`/`breadcrumb` usually
means a word missing from `pipeline.sectionClassifier`, a wrong country a name in the topic
dictionary ([TOPICS.md](TOPICS.md) §11), a wrong subject by `topics` a topic under the wrong root (§3.4).

The `language` channel carries one record per page that wasn't opened because its story is
certainly in a language that wasn't chosen: `{url, title, lang, page}`. The language of every
other story is `lang` on the `item` channel; what its page declared, `languages` on `meta`.

The `spotted` channel shows which topics were read out of a story's own words because its
tags named none ([TOPICS.md](TOPICS.md) §10): `{url, title, topics}`, each topic as `{id,
spelling, where}` with the words that named it and `title` or `teaser`. A wrong one is
fixed in `scripts/dev/topics/curated.mjs` (`GENERAL`, `NOT_IN_TEXT`).

The `topicLookup` channel shows each question to Wikipedia: `{language, asked,
found}`, `found` mapping a tag to its topic or null. Empty unless
`topics.lookup.enabled` ([TOPICS.md](TOPICS.md) §3.5). What became of the tags:
`npm run debug -- tree`. Why the dictionary takes a word for what it does:
`node scripts/dev/topics/build.mjs --cache=… --why=<key>`.

The `hashtags` channel (only while following hashtags is switched on) carries the daily
evaluation, `{stage, value}`: `screen` — every topic with a few opens, its verdict
(`probe`, `hold`, `reject`) and all reasons; `review` — the followed ones; `admit` — what the
server said about a candidate; `done` — requests spent and the change made. And one record
per post that came through a hashtag: `{stage:"gate", tag, acct, url, problem}`, `problem`
null when it passed. The evaluation runs once a day; to have one with the next refresh, set
`nextEvalAt` to 0 in the stored state:

```js
const s = await __fedi.storage.get("PROFILE", "hashtagFollow", 1);
await __fedi.storage.set("PROFILE", "hashtagFollow", { ...s, nextEvalAt: 0 }, 1);
```

The `engagement` channel carries one record per pipeline run: `{items,
zeroPercent, atMostOnePercent, median, max, distinctPopularity}` over favourites +
boosts of the new stories. On a small home server most are 0 or 1 — see "A caveat"
in [SCORING.md](SCORING.md).

`pruned` names its `reason`: `not-article`, `unconfirmed-link` (a post without a
card whose page couldn't be read and whose text isn't enough), `gone` (404 or 410),
`fediverse-post` (a preview card of somebody's post elsewhere), `no-title`,
`blocked-outlet`, and for pages that are never news their kind (`encyclopedia`, `archive`,
`shop`, … — `pipeline.sources`) or what they declared (`product`, `Event`). What stays in the
pool but off the page ([ARCHITECTURE.md](ARCHITECTURE.md#whose-stories)) isn't here: look at
`claim` and `sharers` on the `item` channel, and at the stored `sourceBook`.

The `video` channel shows what the video resolver made of each item: `{url,
stage:"card", video}` when the card or attachments already give a playable
video, and `{url, stage:"page", page, video}` after the page's `og:video` /
`twitter:player` / JSON-LD `VideoObject` were harvested (`page`, raw) and
resolved (`video`, the sanitized `NewsItem.video`, or null when nothing on the
page may play here):

```bash
npm run debug -- samples video 20
```

The `discover` channel carries one `{stage:"candidates", language, count, failed}`
per Discover run (`SourceDiscovery`: how many outlets the providers found, and
which provider failed) and one `{stage:"seed", accounts, requests, statuses,
recent, items, left, limited}` when follows fill the page (`SourceSeeder`).

The `edition` channel carries one record per composed edition (`compose` in
`ui/editionLogic.ts`; dry runs for the update line aren't recorded): `{id, daypart,
lead, blocks: [{key, stories, overflow, rest}], relaxed, pool, expired, excluded, read,
candidates, sections, leadEligible, unplaced}`. `relaxed` lists every cap the pool
didn't allow to keep, as `{cap, limit, actual}`; `sections` counts the candidates
per section, whether or not there is such a section in the edition (`none`: nobody knows where they belong); `leadEligible` those that could have led, `0`
if only an older story was left for the big picture, or none; `rest` waits behind the line at a section's end; `unplaced` stories are nowhere on the page:
only hashtags' finds, of which there are a few at most.

```bash
npm run debug -- samples edition 5
```

What is on the screen — the edition with copies of its stories — is
`window.__fedi.page()`:

```bash
npm run -s debug -- eval "window.__fedi.page().blocks.map((b) => [b.key, b.stories.length])"
```

To try other `ui.edition` values on the same news, save the pool once and compose
from the file (no browser needed; prints the page story by story and the report):

```bash
npm run -s debug -- eval "window.__fedi.items()" > pool.json
npm run build && node scripts/dev/edition-stats.mjs pool.json
```

The `clusters` channel carries one record per `storyMatcher`
(`pipeline/StoryClusterer.ts`: which items are the same story): `{pool,
unknownLanguage, formats, alike, stories}` — items looked at, items left alone
because their language couldn't be told or their title is a recurring format,
pairs alike enough, and the stories found, each a list of `"<outlet>: <title>"`.
One is built for every edition and every dry run.

```bash
npm run debug -- samples clusters 1
```

Why two items are (not) one story is what `why(a, b)` answers: the first condition
they fail, the score, and the words they share. For a whole saved pool, with the
pairs that only just missed, and to try another threshold:

```bash
node scripts/dev/cluster-stats.mjs pool.json        # or: pool.json 0.18
```

## Browser checks without an instance

`scripts/dev/` holds small CDP helpers (no npm dependencies; Node 21 needs
`--experimental-websocket`, Chrome from `$CHROME` or `google-chrome`). Every
browser they start is headless, has a throwaway profile, is **muted** and ends
with the script: start new ones through `launch()` (`cdp.mjs`) or
`launchFirefox()` (`marionette.mjs`) only, never directly. A command a browser doesn't
answer fails after 45 seconds, by name (`replies.mjs`).

- `verify-all.mjs` — **all of them, before a release**: one after the other, each with a time
  limit and a log, and a summary with the commit each ran on. They run in a network of their
  own that leads nowhere (Linux): a VPN that reconnects makes Chrome drop every request under
  way, those to localhost too, and then a page doesn't start. The browsers' profiles land in `TMPDIR`: Chrome
  doesn't start where that is a long path, Firefox neither downloads nor installs where it isn't a whole one.

```bash
npm run build && make extension app android
node scripts/dev/verify-all.mjs --firefox ~/firefox/firefox --out /tmp/checks   # [name …] for some
```

- `shot.mjs` — screenshot a URL, optionally after a page-side seed (`SEED=seed.js`
  plants a fake session + 24 cached stories) and an `EVAL` expression.
- `extshot.mjs` — load the unpacked Chrome extension and check it boots with no
  debug hook.
- `verify-front-page.mjs` — end-to-end checks of the front page against the dev page
  with a stubbed network: `cdp.mjs`'s `stubNetwork()` answers requests through the CDP
  Fetch domain. `front-page.fixtures.mjs` has what this and the other checks share: a
  made-up news pool that fills every view, a fake instance (`social.invalid`, with
  `since_id`/`max_id` paging, slow or failing on request) with article pages and
  pictures, a page clock that can be set, and the seed.

```bash
npm run build && npm run serve       # another terminal
node --experimental-websocket scripts/dev/verify-front-page.mjs /tmp/shots             # all scenarios
node --experimental-websocket scripts/dev/verify-front-page.mjs /tmp/shots still sizes  # some
```

Scenarios: `stable` (five openings with refreshes in between show the identical page),
`still` (no change in the DOM while the page is looked at), `update` (the button, past
editions, Back, "Check for news"), `sections` (as many tabs as there can be at 1440, 1024, 768 and 390 px: one line that scrolls,
fades and has the current one in view, keys and arrows, the contents list; a past edition with sections the current one hasn't),
`rest` (the line at a section's end: opened with the keyboard thirty at a time, moving nothing, asking nobody; an old article behind it, with its date; all of it open again in a new tab, at the same story far down, left and gone back to
while it is drawn, and in a past edition),
`places` (tabs, history, scroll positions, a new tab),
`steady` (reading, saving, "Also in …", dismissing and undoing move no other story: boxes
compared, 1366 and 390 px), `keyboard`, `morning` (waiting for the new edition; server
down; offline), `woken` (the page is there before the network: for a moment, for longer, used
meanwhile, in a tab left open), `updated` (the first start after an update has discarded pool,
edition and forecast), `languages` (a timeline in several, only some chosen),
`personal` (people boosting whatever they like among outlets' posts), `signedOut`, `pictures`, `sizes` (1366, 1093 and 390 px, three text
sizes, German and English: no sideways scrolling, every control at least 44 px),
`first` (first load, failing load, no news, a deleted list), `tabs`, `settings`, `queue`, `signIn`,
`setup` (from the first sign-in to simple mode, and again from the settings), `windows`
(every dialog and every page of the settings: nothing cut off, every control at least
44 px, at three widths in German and English), `comeBack` (a tab left open overnight, used
at once, offline and online again, a provisional edition), `arrivals` (news arrive at four
widths, at the top and further down: no story moves on the screen), `trouble` (a first
start offline, a server out of reach without a saved pool, a full disk, a damaged edition),
`hands` (arrow keys, middle button, focus after Back, two tabs, the setup again),
`hashtags` (switched on in the settings, weeks of reading, a follow with its announcement
and no story moving, Undo, "On your topics", never, switched off, signed out). Each
prints one line per check, saves screenshots and exits non-zero on a failure. It runs
in German unless a scenario says otherwise: the longest labels.

- `front-page-perf.mjs` — the Chrome extension build with the CPU throttled (4x): time to
  the first story of a stored edition and the longest main-thread task, switching views, opening the rest of a section,
  composing a new edition, and a refresh that brings 40 stories while the page is looked
  at (with a week of real topics in storage); last, a section with 290 stories behind its line, all opened: loaded again at its top and far down, and the first
  switch to it, with the place kept. Fails if a warm open, a refresh or a long rest blocks for
  more than 200 ms at a time. `--only refresh` and `--only rest` measure just that, `--ext <dir>` another build's extension, for comparison, `--profile
  out.cpuprofile` records it for the DevTools, `--hashtags` measures with following hashtags
  switched on, `--untagged` with real headlines nobody tagged, each read for its topics and language.

```bash
make extension
node --experimental-websocket scripts/dev/front-page-perf.mjs [pool.json] [--throttle 4] [--runs 5]
```

- `real-pool.mjs --gate` — what the gate would leave out of an account that follows only outlets, per account
  and with the reason ([ARCHITECTURE.md](ARCHITECTURE.md#whose-stories)); to be run after every change there.
- `real-pool.mjs` and `front-page-shots.mjs` — for looking at the page with real content:
  the first makes a pool from cached answers of outlets' servers (through the real
  pipeline, no request) and, with `--book`, what was learned about the sources on the way, the second photographs the page with it at a chosen time of
  day, size, language, look and text size, dialogs and player included. The pictures are
  on the outlets' servers, so each is drawn as a card with its own address — is it the
  right one for the story? — unless `--pictures` names a folder of others.

- `verify-i18n.mjs` — the same harness for languages: each scenario starts Chrome
  with a browser language and checks the UI against `public/lang/<tag>.json`.
  Scenarios: `loginDe`, `loginEn`, `loginSwitch` (de-AT → German; switching on the
  login screen stores the choice and survives reload), `pageDe` (tabs,
  stories, end of the edition, Settings / logout / Interests dialogs), `errorsDe` (401, 429
  with a 24-hour time, a failed first load), `emptyDe` (no news, all hidden), `storedChoice` (a stored English beats a German browser; switching in
  Settings), `standalone` (needs `make app`) and `extension` (needs `make
  extension`; runs Chrome with `LANGUAGE=de`, which is what picks the manifest's
  `_locales` on Linux). Every scenario also fails on horizontal overflow (against
  the emulated width — a mobile viewport widens itself) and on visible buttons /
  labels whose text is cut off.

```bash
node --experimental-websocket scripts/dev/verify-i18n.mjs /tmp/i18n-shots
```

- `verify-profile.mjs` — "Back up the settings": the Settings controls in
  German and English at 1280 and 390 px, a real download of the profile file, and
  loading it back (confirmation → replace → reload), with the file picker
  answered over CDP.

```bash
node --experimental-websocket scripts/dev/verify-profile.mjs /tmp/profile-shots
```

- `verify-profile-firefox.mjs` — the same file from the add-on's own page in a real
  Firefox: a real download, two open tabs, loading it back.

```bash
make extension
node --experimental-websocket scripts/dev/verify-profile-firefox.mjs --firefox ~/firefox/firefox
```

- `verify-discover.mjs` — the Discover panel with every answer stubbed (Wikidata
  from `scripts/fixtures/discover/sparql-de.json`, `ard.social`'s directory, each
  account's home server with a delay so rows stream in, the instance's search /
  follow / lists / account statuses), in German and English at 1280 and 390 px.
  Scenarios: `firstRunDe` (a feed without news opens it; read-only session → the
  "allow following" prompt), `followDe` (Follow, Unfollow, "Follow all" with
  confirmation, the page filling from the new sources), `pausedDe` (a 429 mid-way),
  `listEn` (list mode, filters, search, follow-then-list order on the wire, the
  address field, a warm start making no Wikidata request), `carefulDe`
  (double-clicks, unfollowing asks first, Stop, a refused account, closing ends the
  lookups, a failed permission sign-in), `errorsEn` (Wikidata
  failing + "Try again", an empty result). Chrome needs a short `$TMPDIR` (its
  profile socket path is length-limited).
- `discover-live.mjs` — **live, read-only**: the real Wikidata query, publisher
  directories and home-server lookups through the compiled app code, printing
  counts, how many accounts are inactive / moved / confirmed, the top rows, the
  satire and the journalists' group per language
  (`node scripts/dev/discover-live.mjs de en`). Nothing is followed.
- `wikidata-classes.mjs` — maintenance: re-derive `discovery.wikidata.classes`
  (the news-media classes the Discover query matches) from Wikidata's subclass
  tree, which is too slow to walk live.

```bash
TMPDIR=/tmp/fd node --experimental-websocket scripts/dev/verify-discover.mjs /tmp/discover-shots
```

Every browser these checks launch is headless and muted.

- `verify-firefox.mjs` — the Firefox build in a **real Firefox**, driven over
  Marionette (for the browser's own UI: opening a tab like Ctrl+T, the home-page
  setting, accepting Firefox's notices and permission prompt) and WebDriver BiDi
  (console and network events), both from `marionette.mjs`. Give it an official
  Firefox release binary — e.g. the tarball from mozilla.org unpacked anywhere; a
  snap/flatpak Firefox can't run with a temporary profile. It starts its own
  headless instance with a fresh profile (`-no-remote`), never your own Firefox,
  loads `dist-ext/firefox` as a temporary add-on and checks install, first-run
  tab, new-tab + home-page overrides, toolbar placement, the "new tab has
  changed" notice and address-bar focus, the login in the chosen locale, a stored
  edition painting with **zero** requests when no refresh is due (and contacting only
  the instance when one is), the message about withdrawn website access end to end, and no CSP
  violations or errors (with a deliberate violation as a control).

  With `--video` it then plays every provider in the video view
  (`video-wall.mjs`: YouTube, PeerTube, Vimeo, a native Mastodon mp4,
  tagesschau's mp4, ARTE, ARD Mediathek, an article with a clip) inside the
  `moz-extension://` page: no request to a video host before play, no Referer
  rule before play, the YouTube rule tab-scoped and its `Referer` read off the
  real channel (`http-on-examine-response`, i.e. after the rule), each player's
  own `<video>` advancing (switching into the cross-origin frame), and the
  player plus rule gone after Esc / Close / Back. These need the network;
  `--offline` keeps only the checks before play.

```bash
make extension
node --experimental-websocket scripts/dev/verify-firefox.mjs --firefox ~/firefox/firefox --out /tmp/ff-shots [--locale en-US] [--video [--offline]]
```

- `verify-browser-pages.mjs` — the first minutes after installing, in the same kind of headless Firefox: the add-on installed
  for good through Firefox's own prompt (the demand for a signature is switched off in the running test browser), Firefox's question
  over the first new tab, typing into a new tab's address bar, the first step of the setup with the permission refused and
  granted, new tabs and then the home page given back in Firefox's settings, the toolbar button, and the browser started again
  twice with the same profile. No network.

```bash
make extension
node --experimental-websocket scripts/dev/verify-browser-pages.mjs --firefox ~/firefox/firefox --out /tmp/bp-shots
```

- `verify-new-tab.mjs` — what a new tab shows, installed in the same way (`installed-addon.mjs` has what the two share): the update from a build as 0.9.10 was, without a question, with a
  build that would need one as a control; the field before the sign-in; a search with a default engine that is a server of the
  script's own, so that no real one is asked; addresses; Firefox's prompt for the most visited sites refused and allowed, the
  tiles compared with Firefox's own list, with paid ones put into it; nothing of them in storage; the news below on two screens, the
  order for the keyboard, zero requests; both switches; the toolbar button; the browser started again. No network.

```bash
make extension
node --experimental-websocket scripts/dev/verify-new-tab.mjs --firefox ~/firefox/firefox --out /tmp/nt-shots
```

- `verify-top-sites.mjs` — whether the most visited sites are those of Firefox's own new tab: both pages opened in the same profile and compared as drawn, place by
  place (address, name, icon). A new profile, few sites, many, pins, a dismissed site, paid tiles, Firefox's rows and switches. The sites and the ad server are made up and answer from a
  proxy on this computer (`top-sites-world.mjs`). Remote control switches Firefox's own new tab and its paid tiles off; the check sets them back to what Firefox ships with. What an extension
  can't have the same is marked "(limit)" and checked, too: a failure there may be good news. `--ext dir` takes another build.

```sh
node scripts/build-extension.mjs --target=firefox
node --experimental-websocket scripts/dev/verify-top-sites.mjs --firefox ~/firefox/firefox --out /tmp/ts-shots
```

- `verify-start-page.mjs` — the start page's services in the same kind of headless
  Firefox (in German): with a town and its forecast cached, a new tab
  shows the weather with **zero** requests, and so does the view behind it (looks and
  content: `verify-weather.mjs`, on the dev page in Chrome); articles from a local test site open in
  the reader view next to the page, closing returns to it, and pages the reader
  can't show end up on the normal page; and, over the network, setup through the
  Settings dialog (Firefox's location consent before anything is sent, rounded
  coordinates), and the "Watch all" queue. `--offline` skips the network parts.

```bash
make extension
node --experimental-websocket scripts/dev/verify-start-page.mjs --firefox ~/firefox/firefox --out /tmp/sp-shots [--offline]
```

- `verify-region-firefox.mjs` — the user's region in the same kind of Firefox, without the network: the two
  services answer what they really said (`scripts/fixtures/region`), at that pace. Firefox's question refused and
  allowed, the settings closed before the places are there, the edition with the section, a further tab without a request.

```bash
node --experimental-websocket scripts/dev/verify-region-firefox.mjs --firefox ~/firefox/firefox --out /tmp/region-shots
```

- `verify-bg-firefox.mjs` — the Firefox build's background refresh in the same kind
  of Firefox, against a local HTTPS stub instance and a copy of the add-on with
  short timings: an alarm refreshes with no tab open, the next tab has an edition of that
  news without a request, a tab and the background never refresh at once, a run outlives
  the event page's 30 s idle limit, and the Settings switch stops it. Takes a few
  minutes.

```bash
node --experimental-websocket scripts/dev/verify-bg-firefox.mjs --firefox ~/firefox/firefox --out /tmp/ff-bg
```

- `verify-video.mjs` — inline video in Chrome. Scenarios: `fixtures` (the
  resolver tables of `scripts/video.fixtures.mjs` through the real `DOMParser`,
  including trimmed real page heads), `page` (dev page, en-US + de-DE at 1280px
  and 390px: every playable video in its view, the dialog's built iframe attributes,
  every way of closing, teardown, focus return, "Next video", "Save", the interest
  nudge, no video-host request before play), `hostile` (a site that only claims
  to be PeerTube, framed: no top navigation, pop-up, dialog or microphone, and
  its history entries don't break Back; drags and double clicks don't close the
  player; slow preparation, a slow or refused player, native close), `play` (every provider reaches
  playback on the dev page; its Referer is the page origin only) and
  `extension` (the Chrome build: the Referer rule, every provider, teardown).
  `--offline` skips the network parts and answers everything else itself. Headless Chrome announces itself as
  "HeadlessChrome" (user agent and client-hint brands), which Vimeo's bot check
  refuses; the script presents a plain Chrome identity to the page and the
  player frames.

```bash
make extension
node --experimental-websocket scripts/dev/verify-video.mjs [--offline] /tmp/video-shots [fixtures page hostile play extension]
```

`shifted-clock.mjs` runs every node suite with the wall clock moved, from two days back to
400 days ahead: a suite that fixes "now" while something in its path reads the real clock
passes today and fails some day. Not part of `npm test` (it takes five times as long).

### The Android app without a phone

`android-page.mjs` opens the app's own bundle (`dist-android/www`) in headless Chrome as a phone would have it: at its
address `https://localhost/`, with touch, a phone's screen, its cut-out and system bars (as `--safe-area-inset-*`, the way
Capacitor hands them over), and a stand-in for the bridge — native requests, storage, the browser tab over the app, Back, coming from and to
the background, the bars. It notes what the app asks of the phone. No request leaves the computer.

It is a desktop Chrome with a stand-in, not a WebView with the native parts: those are in [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md#4-on-a-real-phone).

- `verify-phone.mjs` — the layout and what a phone does to it: eight screens (sideways with the cut-out on either side,
  upright, tablets) in three text sizes, every view, the menu, the list of editions, every window, the player and the reading view: nothing over the edge,
  nothing under the cut-out or a bar, 44 px for a finger, the lines at the top within their share of a short screen, every window's last control to
  be reached. Then: as many sections as there can be, the rest of one opened, its end, stories arriving meanwhile, on five of the screens; the line at the top goes and comes, turning the phone keeps the place (page and article), Back from everything there is, the
  sign-in and every way it can end, videos, the settings' file. `PARTS=turning,backKey` runs some, `WWW=<dir>` looks at another build's bundle.
- `verify-reader.mjs` — the reading view: Mozilla's real Readability and the browser's real parser on made-up pages, hostile ones among
  them (`scripts/reader.fixtures.mjs`, `scripts/fixtures/reader`); what is asked of whom, and that it is without cookies, Referer
  and the app's name; each reason for showing none; the way back, out, on, and to other reports.

```bash
npm run build && make android
node --experimental-websocket scripts/dev/verify-phone.mjs /tmp/phone-shots
node --experimental-websocket scripts/dev/verify-reader.mjs /tmp/reader-shots
```

The seeds write the stores directly, so they mirror the storage keys/revisions
(`REV` in `front-page.fixtures.mjs`, `seed.js`) — bump them there when a revision
changes (AGENTS.md Rule 4).

## Environment knobs

| Var | Default | Purpose |
| --- | --- | --- |
| `CHROME_BIN` | auto-detect | Path to Chrome/Chromium if not found automatically |
| `FEDI_PORT` | `8080` | Static server port (reused if already serving) |
| `FEDI_CDP_PORT` | `9222` | Chrome remote-debugging port |
| `FEDI_HEADLESS` | _(unset)_ | Force headless for `open` |
| `FEDI_NO_SANDBOX` | _(unset)_ | Add `--no-sandbox` (auto-enabled when running as root) |

## Adding new sample channels

Real-world samples are captured by `debug.sample("<channel>", value)` calls in
the pipeline (see `src/pipeline/Pipeline.ts`) and the refresh units
(`src/app/FeedRefresher.ts`, `src/app/StatsUpdater.ts`). The call is a no-op unless the
debug surface is enabled. When you add a pipeline stage worth inspecting, add a
`debug.sample(...)` tap and document the channel here. Per `AGENTS.md`, debug
code must never change production behaviour.

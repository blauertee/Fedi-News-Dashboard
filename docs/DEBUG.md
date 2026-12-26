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
| `samples <channel> [n]` | Real samples per stage: `status`, `card`, `meta`, `pruned`, `item`, `section`, `engagement`, `video`, `refresh`, `discover`, `edition`, `clusters`, `topicLookup` |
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
`FeedRefresher` and `{stage:"stats", tiles, queued, requests, refetched, dropped,
rateLimited, fromTimeline}` from `StatsUpdater` — plus one `{stage:"older", maxId,
pages, newItems, exhausted, partial}` per "Load older" click and one
`{stage:"backfill", …}` of the same shape per step of filling the time span.

The `section` channel shows how each story got its front-page section and flags:
`{url, section, source, ld, breadcrumb, meta, flags}`, where `source` names what
decided (`ld`, `breadcrumb`, `meta`, `url`, `politics`, `mixed`, `outlet`,
`regional`, `tags`). A `null` section with labels in `ld`/`breadcrumb` usually
means a word missing from `pipeline.sectionClassifier`.

The `topicLookup` channel shows each question to Wikipedia: `{language, asked,
found}`, `found` mapping a tag to its topic or null. Empty unless
`topics.lookup.enabled` ([TOPICS.md](TOPICS.md) §3.5). What became of the tags:
`npm run debug -- tree`. Why the dictionary takes a word for what it does:
`node scripts/dev/topics/build.mjs --cache=… --why=<key>`.

The `engagement` channel carries one record per pipeline run: `{items,
zeroPercent, atMostOnePercent, median, max, distinctPopularity}` over favourites +
boosts of the new stories. On a small home server most are 0 or 1 — see "A caveat"
in [SCORING.md](SCORING.md).

`pruned` names its `reason`: `not-article`, `unconfirmed-link` (a post without a
card whose page couldn't be read and whose text isn't enough), `no-title`,
`blocked-outlet`.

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
recent, items, left, limited}` per wall seeding after follows (`SourceSeeder`).

The `edition` channel carries one record per composed edition (`compose` in
`ui/editionLogic.ts`; dry runs for the update line aren't recorded): `{id, daypart,
lead, blocks: [{key, stories, overflow}], relaxed, pool, expired, excluded, read,
candidates, sections, leadEligible, unplaced}`. `relaxed` lists every cap the pool
didn't allow to keep, as `{cap, limit, actual}`; `sections` counts the candidates
per section (`none`: no section known); `leadEligible: 0` explains a page without a
lead; `unplaced` stories aren't even behind a "More" button.

```bash
npm run debug -- samples edition 5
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
Empty until something on the page builds a matcher.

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
`launchFirefox()` (`marionette.mjs`) only, never directly.

- `shot.mjs` — screenshot a URL, optionally after a page-side seed (`SEED=seed.js`
  plants a fake session + a 24-tile cached wall) and an `EVAL` expression.
- `extshot.mjs` — load the unpacked Chrome extension and check it boots with no
  debug hook.
- `verify-wall.mjs` — end-to-end checks of the wall against the dev page with a
  stubbed network: `cdp.mjs`'s `stubNetwork()` answers requests through the CDP
  Fetch domain, so a fake instance (`social.invalid`, with `since_id`/`max_id`
  paging, or a forced 401 / 503 / 429) and fake article pages stand in for the
  real thing.

```bash
npm run build && npm run serve       # another terminal
node --experimental-websocket scripts/dev/verify-wall.mjs /tmp/wall-shots          # all scenarios
node --experimental-websocket scripts/dev/verify-wall.mjs /tmp/wall-shots pill auth  # some
```

Scenarios: `showMore`, `loadOlder`, `auth`, `server`, `rateLimit`, `coldError`, `hidden`,
`noNews`, `pill`, `autoApply`, `dismiss` (across two tabs and a reload),
`filterEmpty` (the last video dismissed under the filter), `discardedWall` (an update
made the saved wall unreadable), `olderGap` (another context's refresh skipped a
stretch), `startPage`
(new tabs that must not fetch, and one opening during another's save), `missingList`,
`logout`, `rebuild`. Each prints one line per check,
saves screenshots (1280px and, for most, 390px) and exits non-zero on a failure.
It is **locale-pinned** to en-US (`--lang`/`--accept-lang`) and reads some
expected text from `public/lang/en-US.json`.

- `verify-i18n.mjs` — the same harness for languages: each scenario starts Chrome
  with a browser language and checks the UI against `public/lang/<tag>.json`.
  Scenarios: `loginDe`, `loginEn`, `loginSwitch` (de-AT → German; switching on the
  login screen stores the choice and survives reload), `wallDe` (status bar,
  tiles, footer, Settings / logout / Interests dialogs), `errorsDe` (401, 429
  with a 24-hour time, cold-start card), `emptyDe` (no news, all hidden: German
  plurals), `storedChoice` (a stored English beats a German browser; switching in
  Settings), `standalone` (needs `make app`) and `extension` (needs `make
  extension`; runs Chrome with `LANGUAGE=de`, which is what picks the manifest's
  `_locales` on Linux). Every scenario also fails on horizontal overflow (against
  the emulated width — a mobile viewport widens itself) and on visible buttons /
  labels whose text is cut off.

```bash
node --experimental-websocket scripts/dev/verify-i18n.mjs /tmp/i18n-shots
```

- `verify-profile.mjs` — "Back up or move your settings": the Settings controls in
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
  Scenarios: `firstRunDe` (empty first wall opens it; read-only session → the
  "allow following" prompt), `followDe` (Follow, Unfollow, "Follow all" with
  confirmation, the wall filling from the new sources), `pausedDe` (a 429 mid-way),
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
  changed" notice and address-bar focus, the login in the chosen locale, a seeded
  wall painting with **zero** requests when no refresh is due (and contacting only
  the instance when one is), the host-permission banner end to end, and no CSP
  violations or errors (with a deliberate violation as a control).

  With `--video` it then plays every provider of the seeded video wall
  (`video-wall.mjs`: YouTube, PeerTube, Vimeo, a native Mastodon mp4,
  tagesschau's mp4, ARTE, ARD Mediathek, an article with a clip) inside the
  `moz-extension://` page: no request to a video host before play, no Referer
  rule before play, the YouTube rule tab-scoped and its `Referer` read off the
  real channel (`http-on-examine-response`, i.e. after the rule), each player's
  own `<video>` advancing (switching into the cross-origin frame), and the
  player plus rule gone after Esc / ✕ / Back. These need the network;
  `--offline` keeps only the checks before play.

```bash
make extension
node --experimental-websocket scripts/dev/verify-firefox.mjs --firefox ~/firefox/firefox --out /tmp/ff-shots [--locale en-US] [--video [--offline]]
```

- `verify-start-page.mjs` — the start page's services in the same kind of headless
  Firefox (in German): with shortcuts, weather and the daily clip cached, a new tab
  shows all of it with **zero** requests; articles from a local test site open in
  the reader view next to the page, closing returns to it, and pages the reader
  can't show end up on the normal page; and, over the network, setup through the
  Settings dialog (Firefox's location consent before anything is sent, rounded
  coordinates, a shortcut's icon from its own site), the clip playing, and the
  "Watch all" queue. `--offline` skips the network parts.

```bash
make extension
node --experimental-websocket scripts/dev/verify-start-page.mjs --firefox ~/firefox/firefox --out /tmp/sp-shots [--offline]
```

- `verify-bg-firefox.mjs` — the Firefox build's background refresh in the same kind
  of Firefox, against a local HTTPS stub instance and a copy of the add-on with
  short timings: an alarm refreshes with no tab open, the next tab paints that wall
  without a request, a tab and the background never refresh at once, a run outlives
  the event page's 30 s idle limit, and the Settings switch stops it. Takes a few
  minutes.

```bash
node --experimental-websocket scripts/dev/verify-bg-firefox.mjs --firefox ~/firefox/firefox --out /tmp/ff-bg
```

- `verify-video.mjs` — inline video in Chrome. Scenarios: `fixtures` (the
  resolver tables of `scripts/video.fixtures.mjs` through the real `DOMParser`,
  including trimmed real page heads), `wall` (dev page, en-US + de-DE at 1280px
  and 390px: play buttons and badges, the filter applied without a fetch and
  remembered, the dialog's built iframe attributes, every way of closing,
  teardown, focus return, "Next video", the interest nudge, the filter's empty
  state, no video-host request before play), `hostile` (a site that only claims
  to be PeerTube, framed: no top navigation, pop-up, dialog or microphone, and
  its history entries don't break Back; drags and double clicks don't close the
  player; slow preparation, a slow or refused player, native close), `play` (every provider reaches
  playback on the dev page; its Referer is the page origin only) and
  `extension` (the Chrome build: the Referer rule, every provider, teardown).
  `--offline` skips the network parts. Headless Chrome announces itself as
  "HeadlessChrome" (user agent and client-hint brands), which Vimeo's bot check
  refuses; the script presents a plain Chrome identity to the page and the
  player frames.

```bash
make extension
node --experimental-websocket scripts/dev/verify-video.mjs [--offline] /tmp/video-shots [fixtures wall hostile play extension]
```

The seeds write the stores directly, so they mirror the storage keys/revisions
(`wallItems` rev 4, `wallFilter` rev 1, …) — bump them there when a revision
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

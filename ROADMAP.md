# Roadmap

Three phases, each a strict superset of the seams already built — **never a rewrite.**
**Phase 1 delivers the whole product on the static dev page**; Phases 2–3 only swap
backends behind the two facades. The Phase-1 ordering is deliberate: **get real news
tiles on screen first** — that's the core loop and the easiest thing to debug with
browser web-security disabled — and defer following/Discover until tiles already
render.

> **Dev surface for all of Phase 1:** a pure HTML/JS static page opened in a browser
> launched with web-security disabled, so cross-origin `fetch` just works. No build
> step, no extension, no native bridge — the simplest possible thing to debug. This
> page stays the everyday development surface even after the extension exists.

The live-ranked **tile wall** that Phase 1 describes was the first form of the page. It has
been replaced by the [front page in editions](#the-front-page-in-editions); what only the
wall needed (progressive paint, reconciliation, the "new stories" pill, badges, the All /
Articles / Videos filter) is gone.

See the [README](README.md) for the architecture these phases build on, and the
[Topics](README.md#topics) section for the dynamic-topics design referenced below.

---

## Phase 1 — Static local dev page (the whole product, dev-grade)

**1A · Foundation** — _no deps_ — the shell and the two seams, no app logic yet.

_Shell & composition root_

- [x] `public/index.html` + `src/main.ts` — static shell (no build step); `main.ts` finds `#app` and boots `App`
- [x] `src/app/Bootstrap.ts` (`bootstrapPlatform` / `Platform`) — composition root, the ONLY place backends are chosen; feature-detect once and pick one backend per seam
- [x] `src/app/App.ts` — minimal lifecycle (bootstrap platform, then hand off; full auth + pipeline wiring lands in 1B)
- [x] `src/app/FoundationCheck.ts` — Phase-1A seam self-check rendered on the unauthenticated dev page (superseded by `FediLogin` in 1B; since deleted as dead code)

_Network seam_

- [x] `platform/net/NetBackend.ts` — `NetBackend` interface + `NetRequest` / `NetResponse` shapes
- [x] `platform/net/FetchNetBackend.ts` — dev-page + extension backend over `fetch` (AbortController timeout, `Range` header, lower-cased headers, copy `finalUrl`)
- [x] `platform/net/ConcurrencyPool.ts` — bounded in-flight request pool
- [x] `platform/net/NetFacade.ts` — single entry point: pool + auth injection (Bearer from tier S) + defaults (User-Agent, timeouts)
- [x] Separate API vs scrape pools (`net.apiConcurrency` / `net.scrapeConcurrency`) + per-host scrape cap (`net.scrapePerHost`); shared `RateLimitGate` honouring 429 / `X-RateLimit-Remaining`/`-Reset` (fail fast while closed)
- [x] Capped streamed reads (`NetRequest.maxBytes` / `readUntil`: fetch streams + cancels, native uses `Range`)

_Storage seam_

- [x] `platform/storage/StorageBackend.ts` — `StorageBackend` interface + `Tier` (`SECRET` / `PROFILE` / `CACHE`)
- [x] `platform/storage/DevIndexedDBBackend.ts` — every tier in page-origin IndexedDB (dev-only, zero isolation)
- [x] `platform/storage/StorageFacade.ts` — `get`/`set`/`delete`/`list` + `export`/`import` profile + logout-wipe

> The other seam backends (`CapacitorNetBackend`, `ExtensionBackend`, `AndroidBackend`)
> stay stubs until Phases 2–3 — 1A only needs the dev-page pair above.

- [x] **Done when:** a hard-coded cross-origin GET returns through the facade and a value round-trips through storage. _(storage round-trip verified headless; cross-origin GET pending verification from an unblocked network)_

**1B · First tiles on screen — the MVP vertical slice** — _needs 1A_ — ⭐ **earliest debuggable win**

- [x] OAuth to one instance (`/api/v1/apps` → PKCE auth-code → token), persisted to tier S
- [x] Implement function-first oauth dialog (instance input) -> token fetching.
- [x] Fetch home timeline; process `Create` + `Announce` (resolve the boost); dedup by canonical URL
- [x] Filter to `article | video` (card `type` → native video → known-host list; page `@type` confirmation lands with enrichment in 1C)
- [x] Tile wall rendered **straight from the Mastodon preview card** (thumbnail / title / outlet) — no enrichment, no ranking yet
- [x] Click tile → open source in a new tab (the v1 reader)
- [x] **Done when:** logging in shows a wall of real, clickable news tiles drawn from your own timeline.

**1C · Enrichment & ranking** — _needs 1B_

- [x] Implement setting to fetch Custom List instead of home timeline
- [x] Reverse metadata fetch (JSON-LD ▸ OG ▸ IPTC); render from card immediately, upgrade the tile when the scrape resolves; harvest all raw tags
- [x] Tag onto the open topic vocabulary (normalize → tree by co-occurrence); no fixed taxonomy, no LLM (see [Dynamic topics](#dynamic-topics-open-learned-taxonomy))
- [x] Per-outlet ring-buffer baseline on `ln(1+E)` (pool-shrunk, σ-floored) → sigmoid → normalized `popularity p∈(0,1)`; `score = (p + BETA·boost)·gate` — specificity-weighted boost + tree-aware hide gate (see [docs/SCORING.md](docs/SCORING.md))
- [x] For Debugging: Make Tiles for which no topics could be extracted with a bright red frame and a css grayscale filter (If they are few we'll just throw them out later)
- [x] Implement Storage Backend Per-Outlet Popularity baseline
- [x] Implement `TagNormalizer` (algorithmic camelCase canonicalization)
- [x] Implement `CooccurrenceStore` (per-item `df`/`co` counts in tier CACHE)
- [x] Implement `TopicStore` (PROFILE tree storage + per-topic affinity `a∈[−1,1]` + lock); merge post hashtags with page tags into topics
- [x] Implement `TopicHierarchy.recompute` (subsumption DAG → transitive reduction →
      tree; seeded roots + emergent roots)
- [x] Implement `TopicScorer` (specificity-weighted max boost + multiplicative, tree-aware hide gate) and `InterestLearner` (df-scaled affinity learning from opens/dismissals)
- [x] One topic however it is written: a shipped dictionary instead of folding, broader
      topics from knowledge instead of co-occurrence, no LLM ([docs/TOPICS.md](docs/TOPICS.md);
      replaces the canonicalization and the subsumption tree above)
- [x] **Done when:** tiles carry topic chips and a popularity indicator, and the wall orders by `score`.

**1D · Progressive loading & ordering** — _needs 1B (richer once 1C lands)_

- [x] Loading state with progress; first paint **gated** on a fraction of enrichment (default 60%) or a timeout — enrich before paint, so pruned candidates are never shown (no latent-prune reshuffle). Threshold + reconcile interval are user settings.
- [x] Background refresh fetches `since_id` deltas (cursor per feed source, reset on source change / cold cache, never advanced past a partial fetch); a later page failing keeps the pages already fetched (time-window backfill done in 1B)
- [x] "Load older" control; never "everything since last online" — `max_id` paging below a persisted per-source cursor, `olderPagesPerClick` pages per click under the refresh lock, older stories appended after today's (kept for `cache.backfillKeepMs`), and an "all caught up" end state
- [x] Wall beyond the first 20: "Show more stories" from the reserve (also automatic near the end, up to `ui.wall.autoRevealLimit`), append-only
- [x] Header status: "Updated X minutes ago" (shared timestamp), Refresh button through the lock with progress, offline state, typed error kinds (`AppError`) mapped to friendly text + "Sign in again" / "Try again" / "paused until HH:MM"
- [x] Empty states that explain why and offer the next step (look further back, Settings, find accounts; adjust interests / unblock websites)
- [x] API timeouts (`net.apiTimeoutMs` + hard deadline) and a deadline on lock-holding runs, so a hung call can't block every tab's refresh
- [x] Settings apply immediately (feed source / time span rebuild the wall with reset cursors; other knobs live); logout asks whether to keep the profile on this device
- [x] Refresh safety: refresh only when the interval elapsed since the last successful refresh by **any** tab (shared timestamp; tab-visible no longer refreshes early); one tab refreshes under a Web Lock and broadcasts the delta to the others (cache-merge fallback); per-tick API request budget for sharer re-fetches + pending-card re-checks (visible tiles first, reserve in rotation); failure backoff
- [x] Link posts whose preview card isn't generated yet are remembered and re-checked (bounded attempts/age/per tick) instead of being lost
- [x] Enricher byte cap (1 MiB) with early stop at `</head>` once the needed JSON-LD is in hand; co-occurrence/topic-tree writes batched once per run, co-occurrence counts capped
- [x] Freeze the visible region; late arrivals append to the tail; gentle FLIP reconciliation via `ProgressiveOrderer`; "N new stories ↑" pill (one mechanism, also replacing the old reorder banner) — new top stories applied in place only while nobody is reading
- [x] Stable layout (fixed `aspect-ratio` tiles, `content-visibility`/`contain`, scroll anchoring)
- [x] **Done when:** an idle feed paints (at the threshold) and never reorders what you're currently looking at.

**Languages** — _English and German_

- [x] Every user-facing string in `public/lang/<bcp-47>.json`; German (`de-DE.json`) complete, key parity enforced by `npm test`
- [x] Locale choice at boot: stored choice → browser languages (`de-AT` → `de-DE`) → `i18n.defaultLocale`; language switch on the login screen and in Settings
- [x] Plurals via `Intl.PluralRules`; numbers, percentages, clock and relative times via `Intl` in the active locale
- [x] Standalone build inlines every locale; extension name/description localised through `_locales`
- [x] **Done when:** a German browser gets a German app on first run (login included), the choice survives reloads, and nothing is cut off at 390px.

**1E · Profile portability** — _needs 1A_

- [x] Versioned `profile.json` export/import (topic tree + per-topic affinity and locks, hidden websites, the user-edited knobs, language); secrets, cache and the account-bound feed source never exported. Ranking & topic knobs are config defaults, not per-user, so they aren't in the profile.
- [x] Strict import: size cap, app id, envelope version, key whitelist, value checks, per-key revision (other revisions skipped and named, no migration); confirmation, then replace under the refresh lock, other tabs reload
- [x] "Back up or move your settings" in Settings (dev page, standalone, extension)
- [x] Android: a small plugin of the app's own opens the system's "Save as …" window
- [x] **Done when:** export → wipe → import restores interests and knobs unchanged (`scripts/profile.test.mjs`, `scripts/dev/verify-profile.mjs`; in Firefox: `scripts/dev/verify-profile-firefox.mjs`).

**1F · Source discovery & following** — _needs 1B; intentionally last in Phase 1_

- [x] List mode: read `/api/v1/timelines/list/:id` as an alternative feed source (landed with 1C)
- [x] Discover: Wikidata SPARQL (outlet-language picker) → outlets' **Mastodon addresses** (P4033) directly,
      filtered by news-media class (P31, `discovery.wikidata.classes`, derived by `scripts/dev/wikidata-classes.mjs`)
      and language (P407) or country (P17); plus **publisher-run servers'** directories (`ard.social`, `zdf.social`,
      `social.heise.de`); pluggable `CandidateProvider`s, cached with TTLs in CACHE
- [x] ~~`rel="me"` sweep~~ — **dropped**: 3 of 18 major homepages carry a `rel="me"` link, all already covered;
      the account's server reports its own verification (`verified_at`), shown as "Website confirmed: …"
      (evidence in README "Source discovery")
- [x] Resolve followers / last post / moved / suspended on each account's **home server** (anonymous lookup, not the
      user's rate limit); stream as they land; order satire last, then followers → notability → name; journalists'
      own accounts in a separate group; flag inactive (90 days) and moved
- [x] Add = **follow first** (`POST /accounts/:id/follow`), then add to list if in list mode (or into Discover's own
      list on request); Unfollow (asks first); "Follow N at once" (bounded, names them, stoppable, stops on 429); follow any address
- [x] OAuth scopes `read write:follows write:lists`; read-only sessions get a one-click "Allow following" sign-in
      (registration redone, profile kept, Discover reopens)
- [x] Newly followed accounts' recent posts seed the wall at once (`/accounts/:id/statuses` through the pipeline,
      request-budgeted)
- [x] Discover opens from the header, the empty wall, and once per sign-in when the first load finds no news
- [x] **Done when:** Discover bootstraps sources from empty, and ticking an outlet makes its articles appear in the wall.
      _(verified against a stubbed instance in `scripts/dev/verify-discover.mjs` and the live Wikidata / home-server
      reads in `scripts/dev/discover-live.mjs`; following on a real account is still to be tried by hand)_

## Phase 2 — Universal browser extension (MV3) — _needs Phase 1; swaps backends only_

- [x] MV3 shell + per-browser builds (Chrome / Firefox; Edge = Chrome build) from the same source
      tree via `make extension` (`scripts/build-extension.mjs`, esbuild). `browser.*` is read through a
      tiny lazy facade (`platform/ext/webext.ts`) — Chrome MV3 APIs are already promise-based, so no
      `webextension-polyfill` dependency is needed. Smoke-loaded headless: the dashboard page boots as
      an extension page with no JS errors.
- [x] Network seam → `FetchNetBackend` under `host_permissions: <all_urls>` (same code, now legitimate
      instead of security-disabled)
- [x] Storage seam → `ExtensionBackend` (`SECRET`→`storage.local`, `PROFILE`+`CACHE`→IndexedDB
      via the shared `IdbKv`); selected in `Bootstrap` by feature detection. `storage.sync` is not
      used — its hard quota (100 KB / 8 KB-per-item, not liftable by `unlimitedStorage`) can't hold
      the learned topic tree; portability is via profile export/import
- [x] OAuth via `identity.launchWebAuthFlow` behind an injectable `AuthFlow` capability
      (`ExtensionAuthFlow`); per-instance `client_secret` in isolated `storage.local`
- [x] Background refresh writing the wall cache — **Firefox** (MV3 event page with DOM): one `alarms`
      alarm at the exact due time + `runtime.onStartup` warm-up + back-from-idle check; the tab's own
      cycle (`app/RefreshCycle.ts`) on a `NewsPool`, under `REFRESH_LOCK` (`ifAvailable`) and the
      task deadline, writing wall + cursor + timestamp and posting `WALL_CHANNEL`; quiet back-off,
      401 parking, idle/offline skips, keep-alive API calls during a run; Settings switch
      "Keep news up to date in the background" (default on); `alarms` + `idle` permissions (no
      install warning). Node suite `scripts/background.test.mjs`, real-Firefox check
      `scripts/dev/verify-bg-firefox.mjs`
- [ ] Chrome/Edge background refresh — _deliberately not done_: the service worker has no `DOMParser`
      and an offscreen document can't use `chrome.storage` (the SECRET tier), so it would need a
      storage proxy over messaging + the `offscreen` permission; the tab refreshes itself when due
- [ ] Optional cross-device profile sync of a **compact subset** (knobs + blocked-outlet domains only,
      never the tree) via `storage.sync`; optional WebCrypto token-at-rest
- [x] ~~In-app reader~~ — Firefox has a reader view of its own; the Android app has one built in (Phase 3), which
      the Chrome build could take over
- [x] Firefox, installable for real: Mozilla **unlisted** signing via `make ext-sign`
      (`scripts/sign-firefox.mjs`: credentials from `.env.amo`, clean tree, version newer than
      `release/firefox-versions.json`, build, `web-ext lint`, `git archive` source + reviewer README,
      byte-identical clean-room rebuild, `web-ext sign --channel=unlisted`, signed `.xpi` in
      `dist-ext/signed/`); optional opt-in `update_url` + `updates.json`. Manifest: `strict_min_version`
      140, `data_collection_permissions` (`authenticationInfo`), icons, toolbar button in the nav bar.
      Guide [docs/INSTALL-FIREFOX.md](docs/INSTALL-FIREFOX.md), policy [docs/PRIVACY.md](docs/PRIVACY.md)
- [x] Start page: new-tab override (Chrome + Firefox) and home page (Firefox); first install opens
      it once; startup paints the stored page with no requests of its own (lists load when Settings
      opens), no autofocus so the address bar keeps the focus
- [x] Revocable host permissions: checked at startup and on `permissions.onAdded/onRemoved`; a message
      asks again with `permissions.request` from the click
- [x] App icon (`public/icons/icon.svg` + PNGs) for the extension and as the favicon on the dev page,
      extension and standalone builds
- [x] Real-Firefox check: `scripts/dev/verify-firefox.mjs` (headless release Firefox over
      Marionette + WebDriver BiDi)
- [ ] Public store listings (Chrome Web Store, AMO listed, Edge Add-ons) — the zips are ready; Edge
      "hidden" listing is the documented fallback

## Inline video — _work package 6_

- [x] Data: card `html`/`embed_url`/size and media `preview_url`/`remote_url`/`meta` mapped; typed
      `NewsItem.video` (iframe | file, src, poster, size, duration, provider); wall cache rev 4
- [x] `pipeline/VideoResolver.ts` (pure): embed allowlist + rebuild rules in config
      (`pipeline.videoResolver.embedRules`), provider HTML never injected (only the iframe's https
      `src`, exact host + path, URL rebuilt), progressive files before players, HLS refused; the
      enricher harvests `og:video*`, `twitter:player*`, JSON-LD `VideoObject`
- [x] Classification: `og:type video.*` pages are videos, articles with a clip stay articles (with
      a ▶ Video button), link cards to video hosts are videos, `videoHosts` matched on the host
      (the "peertube" substring bug fixed); native videos get their post text as title and their
      preview as poster, and skip the pointless enrichment fetch
- [x] Player dialog: big ▶ with length/host on the tile, modal player at the real aspect, "Video not
      playing? Watch on …", "View post", "Next video"; ✕ / Esc / backdrop / Back; focus returned;
      torn down on close, logout and rebuilds; nothing loaded from a video host before play;
      playing counts as an open for interest learning
- [x] ~~Wall filter All / Articles / Videos in the header~~ — replaced by a view of its own
- [x] Extension: YouTube's Referer from a tab-scoped DNR session rule, installed on the first
      YouTube play and removed on close (`declarativeNetRequestWithHostAccess`, no install warning);
      ARD Mediathek not offered in the Chrome-family extension (its CSP admits only web parents);
      `file://` doesn't offer YouTube
- [x] Verified in real browsers: `verify-firefox.mjs --video` (Firefox 162 extension) and
      `verify-video.mjs` (dev page + Chrome extension): every provider reaches playback
- [x] Android: provider players in the app, in a `sandbox` without pop-ups and top navigation _(not yet seen on a phone)_
- [ ] Later: Dailymotion / ZDF if they become embeddable here; HLS via a vendored hls.js if a real source ever needs it

## The front page in editions

- [x] Editions: composed once from the news pool, stored with their stories, drawn without a
      request, never changed; a new one after a break, in another part of the day, or on request
      (`ui/editionLogic.ts`, `app/EditionStore.ts`, `app/EditionDesk.ts`, `app/FrontPageController.ts`)
- [x] Views (overview, the sections the day has, videos, the rest), each with an end and a way on; Back and
      Forward, places kept across tabs; a table of contents
- [x] One story per event ("Also in …"), main and regional sources, "What happened next"
- [x] Read, save, dismiss and block without moving another story; exact undo
- [x] Saved stories (in the settings file) and recently read ones
- [x] Simple mode; settings for everybody and for the helper; text size, light and dark
- [x] Plain messages for the user, the technical fix behind "For the helper"
- [x] **Done when:** opening the page five times in one edition shows the identical page while
      refreshes go on behind it (`scripts/dev/verify-front-page.mjs`), and a warm open on a slow
      computer blocks for no more than 200 ms (`scripts/dev/front-page-perf.mjs`)
- [x] A setup checklist for the helper (`ui/SetupView.ts`, `startpage/SetupStore.ts`): after the
      first sign-in, and again from the settings
- [x] Settings in short pages; sign-in, Discover, Interests and the confirmations in the same
      design (`ui/dialog.ts`, `ui/formParts.ts`)
- [x] Following hashtags on Mastodon by what is read a lot (`src/hashtags/`), off by default, with
      the notice, *On your topics*, the page in the settings and the switch in the setup
      ([docs/HASHTAG-FOLLOW.md](docs/HASHTAG-FOLLOW.md)); tested against a fake server and simulated
      users only

## Not done

What a release would still want, in rough order; how to check the first is in
[docs/RELEASE-CHECKLIST.md](docs/RELEASE-CHECKLIST.md).

- [ ] **Tried by hand on a real account**: sign-in, following in Discover, followed hashtags. Every
      write so far went to a fake server
- [ ] **Tried on a real Windows computer**, signed and installed: a tab left open overnight, a start
      without a connection, two tabs, 125 % and 150 % scaling with large text, signing out
- [ ] Background refresh in Chrome and Edge (why not: above); public store listings
- [ ] **The Android app tried on a real phone** ([docs/RELEASE-CHECKLIST.md](docs/RELEASE-CHECKLIST.md#4-on-a-real-phone)): the
      WebView, the native parts and the tab for signing in were only ever seen through a stand-in; then a release build
- [ ] Syncing settings between devices by itself
- [ ] The interface in more languages than German and English; topics are known in those two

## Phase 3 — Later (keep the routes open; build nothing that blocks them)

- [x] Behavioral signals → learned topic scores: opening a tile reinforces its topics, a hover **"Not interested"** control devalues a topic (whole-tile or one specific) and can **block an outlet by domain** (`InterestLearner` + `BlockedOutletStore`). _(dwell-time signals still later)_
- [x] ~~Gentle reconciliation~~ (gone with the wall): the ~30 s reconcile loop swaps the few most-diverged tiles' content **in place as a card flip** (no node movement / grid reflow); the same flip animates "not interested" removals
- [x] Android via Capacitor — the same web bundle in a WebView, shipped as an APK.
      Four backends behind the existing seams, chosen in `Bootstrap` by `isNative()`:
  - [x] `CapacitorNetBackend` over `CapacitorHttp` (native HTTP, no CORS); synthesizes
        `ok`, lower-cases headers, keeps `Range` and the timeouts working
  - [x] `AndroidBackend` — tier S in `Preferences` (app-private; it can enumerate its
        keys, which `wipeSession`/`exportProfile` need), P and C in IndexedDB via the
        shared `IdbKv`
  - [x] `CapacitorAuthFlow` — Custom-Tab authorize + custom-scheme deep-link return,
        including the cold-start launch URL; PKCE unchanged. Widened
        `AuthFlow.codeFromReturn()` to a promise for it
  - [x] `Opener` seam — `window.open`/`target="_blank"` would navigate the WebView
        away and destroy the wall; on Android a tile opens a Custom Tab instead
  - [x] Working again after the page became an edition with sections: Back, the sign-in given up, no cookies, old charsets,
        the settings file, provider videos, system bars and cut-outs
  - [x] Reading view in the app (`src/reader`, `ui/ReadingView`): Readability, a strict allowlist, a sentence and the
        browser where a page gives no article
  - [x] A phone held sideways (`styles/phone.css`); one line at the top of every narrow window
  - [x] `make apk` / `make apk-release` from the committed `android/` project, folded
        into the default `make` and skipped with a notice when no Android SDK is present
  - [ ] Release AAB + Play Store submission (icons, privacy policy, signing key)

## Personalized scoring & interest learning — _implemented; design in [docs/SCORING.md](docs/SCORING.md)_

Reworked how the wall ranks so it visibly adapts to the individual, stays bounded and
predictable, and lets the user steer it — including turning topics off entirely. Goals below,
now delivered; the maths, knobs, and the reasoning behind each decision live in the design doc
[docs/SCORING.md](docs/SCORING.md), and the invariants are locked by `npm test`.

_Learning from behaviour_

- [x] Opening a tile raises interest in its topics — on reload that tile sits, on average,
      about one rank higher.
- [x] "Not interested" on a tile lowers interest in its topics; repeated disinterest keeps
      pushing them down.
- [x] Interest is a **continuous per-topic spectrum** from *hidden → neutral → loved* (a signed
      affinity `a∈[−1,1]`), not a flat flag.
- [x] Effects are **wall-independent**: a click/dismiss means the same thing regardless of what
      happens to be loaded right now (calibrated against a nominal feed, not the live wall).

_Broad vs niche fairness_

- [x] Broad / top-level (root) topics keep a **meaningful influence on ranking** — they are not
      damped out of the score just for being common (the gate is idf-un-damped).
- [x] Broad topics are **affected by learning more slowly** than niche ones: the learning rate
      scales by the breadth fraction `df/N`, so a topic you've seen thousands of times barely
      moves per interaction, a rare one moves fast.
- [x] No single topic can **take over the whole wall** from a positive preference alone
      (specificity-weighted, β-capped boost).

_Hiding topics_

- [x] The user can **hide any topic — including a root** — not just niche tags.
- [x] Hiding is reachable **continuously through sustained disinterest**: expressing "not
      interested" in a topic often enough slides it all the way to a **guaranteed ("safe")
      hide** (gate under `GATE_HIDE_EPS`) that removes its items from view, however popular.
- [x] Setting a topic to *Hide* in the Interests dialog hides it **immediately**; learning
      reaches the same state gradually.

_User control & transparency_

- [x] An **Interests dialog** to set each topic's affinity on an intuitive scale (Hide … Love).
- [x] A per-topic **lock** to freeze automatic learning for topics the user has set by hand.
- [x] **Block an outlet** entirely by domain.
- [x] ~~Every tile shows two at-a-glance indicators~~ — now "Why am I seeing this?" on request.
- [x] Scores stay **bounded and stable** (`score ∈ [0, 1+β]`) — no runaway values, and the wall
      never reshuffles under the user (backfills/animates instead).

- [x] **Done when:** clicking tiles measurably reshapes the next load, disliking a broad topic
      enough reliably hides it, and each tile clearly shows its popularity and interest fit.

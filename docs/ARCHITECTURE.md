# Code structure

This maps the directory layout onto the concepts in the [README](../README.md).
The guiding rule from the README holds everywhere: **app logic is identical
across targets; everything platform-specific lives behind two seams.**

```
public/                     Static assets served as-is (the dev surface)
  index.html                The shell; loads ./dist/main.js as an ES module
  config.json               All tunable parameters, grouped by module/class
  lang/
    en-US.json              All user-facing strings, grouped by dialog/view (base locale)
    de-DE.json              German — exactly the same keys (scripts/lang.test.mjs)
  styles/                   CSS only — one file per concern, composed by main.css
    base.css                Design tokens, reset, typography
    layout.css              App shell (sticky bar + content), header status area
    tile-wall.css           Grid, tile, hover-enlarge, stable-layout rules, wall states + footer
    notification.css        The update pill ("3 new stories ↑")
    video.css               The inline video player dialog
    start-page.css          Shortcuts, weather, daily clip, their Settings block, the watch queue's line
    discover.css            Discover side sheet (full screen on phones)
  dist/                     tsc output (git-ignored)

src/                        TypeScript only — compiled to native ES modules
  main.ts                   Entry: load config + strings, find #app, start the App
  app/
    Bootstrap.ts            Composition root — THE ONLY place backends are chosen
    App.ts                  Lifecycle: bootstrap -> auth -> seed/refresh -> dashboard
    SettingsStore.ts        Loads/persists user settings (feed knobs) in PROFILE
    BlockedOutletStore.ts   Blocked outlet domains (PROFILE); hard feed filter
    OutletListStore.ts      Lists of outlets by role (PROFILE): main sources, regional, satire (SatireSources)
    WallFilterStore.ts      The header's All / Articles / Videos choice (PROFILE)
    LocaleStore.ts          The UI language choice (PROFILE)
    ProfileTransfer.ts      profile.json: export the portable PROFILE keys, strictly validate + apply a file
    version.ts              APP_VERSION (= package.json; written into profile files)
    DismissedStore.ts       Dismissed story URLs (CACHE, bounded): stay away in every tab
    FeedRefresher.ts        DOM-free: runs the pipeline on the recent window / a since_id delta / pages further back
    StatsUpdater.ts         Budgeted re-fetch of the stalest sharer statuses, re-scores tiles
    WallCacheStore.ts       Persists the wall, last-refresh time + delta and "Load older" cursors to CACHE
    EditionStore.ts         Current edition, past editions (with story snapshots), last seen (CACHE)
    RefreshScheduler.ts     Refresh-when-due driver (shared timestamp, Web Lock, backoff)
    RefreshProtocol.ts      Cross-context lock name + broadcast message (tabs + the Firefox background)
    RefreshCycle.ts         One refresh (timeline delta + stats, save, broadcast) — tab and background alike —
                            and fillPool: completing the wall's time span in steps
    HeadlessWall.ts         The wall as data (the dashboard's model rules, no view) for the background
    BackgroundPolicy.ts     Pure background scheduling rules: due, skips, back-off, next alarm
    BackgroundRefresher.ts  Background wake-up: decide, then run the cycle under lock + deadline
    RequestBudget.ts        Per-tick API request allowance shared by the refresh steps
    PendingCardStore.ts     Link posts awaiting their preview card (bounded re-checks, then taken by their link)
    DiscoverController.ts   Discover glue: panel <-> discovery + following; built on first open
    DiscoverFlags.ts        CACHE flags: Discover auto-opened once / reopen after "Allow following"
    StartPageController.ts  Start-page glue: services <-> strip + Settings block; render() reads storage only
    SourceSeeder.ts         Fill the wall from newly followed accounts' recent posts (budgeted)
  platform/                 The seams (the only target-specific code)
    ext/                    WebExtension surface
      webext.ts             Lazy, typed `browser.*`/`chrome.*` facade + isExtension()
      HostAccess.ts         The revocable "all websites" grant: check / request / onChange
      DataConsent.ts        Firefox's optional consent to send the weather town's rough position
    native/                 Capacitor (Android) surface
      capacitor.ts          Lazy, typed `Capacitor.Plugins.*` facade + isNative()
    open/                   Leaving the app (the v1 reader)
      Opener.ts             open / openArticle / openHere: new tab (web) vs Chrome Custom Tab (Android)
      ReaderOpener.ts       Firefox desktop: articles in the browser's reader view, with a way out of its dead ends
      readable.ts           Has a page anything to show in the reader? (from its HTML; pure, linear time)
    video/                  What the video player's provider iframes can do per target
      EmbedSupport.ts       Dev page / file:// (origin as Referer or none), extension
                            (tab-scoped DNR session rule for YouTube's Referer), Android (files only)
    files/                  Handing the user a file / picking one (profile backup)
      FileTransfer.ts       Blob + <a download> and <input type=file> (web); unsupported on Android
    net/                    Network / transport facade
      NetBackend.ts         Interface + NetRequest/NetResponse
      FetchNetBackend.ts    Dev page + extension (plain fetch)
      CapacitorNetBackend.ts  Android (CapacitorHttp — native stack, no CORS)
      ConcurrencyPool.ts    Bounded in-flight pool
      RateLimitGate.ts      Per-host 429 / X-RateLimit-* handling (fail fast while closed)
      NetErrors.ts          AppError taxonomy (kind: auth/network/timeout/server/rateLimited/…)
      NetFacade.ts          API + scrape pools, per-host cap, auth, rate limits, timeouts (one entry point)
    sync/                   Cross-context coordination
      LockRunner.ts         Web Locks (navigator.locks) facade + in-tab fallback
      TabChannel.ts         BroadcastChannel facade + no-op fallback
      Deadline.ts           withDeadline: backstop for lock holders (abandon + abort signal)
    storage/                Storage facade (tiers SECRET / PROFILE / CACHE)
      StorageBackend.ts     Interface + Tier
      IdbKv.ts              Shared IndexedDB key/value store (dev + extension + Android)
      DevIndexedDBBackend.ts  Dev page (page-origin IndexedDB) — implemented
      ExtensionBackend.ts   Extension: storage.local (SECRET) / IndexedDB (PROFILE + CACHE)
      AndroidBackend.ts     Android: Preferences (SECRET) / IndexedDB (PROFILE + CACHE)
      StorageFacade.ts      export/import profile, logout-wipe, per-object revisions, profile epochs
      keys.ts               Storage keys + revisions shared across layers (every PROFILE key)
  ext/                      Extension background entry (bundled separately)
    backgroundBase.ts       Toolbar button + first-install tab (every build)
    background.ts           Chrome/Edge service worker entry: just the base (no background refresh — why: header)
    background-firefox.ts   Firefox event page entry: base + alarms/onStartup/idle → BackgroundRefresher
  auth/
    Pkce.ts                 PKCE verifier/challenge
    AuthFlow.ts             OAuth redirect seam: web redirect / launchWebAuthFlow / Custom Tab
    OAuthClient.ts          Per-instance OAuth (register, authorize, exchange)
  mastodon/
    MastodonApi.ts          Thin client over the Mastodon endpoints used (timeline, lists, follow, search…)
    accounts.ts             Full account / relationship shapes + mappers (shared with home-server lookups)
    acct.ts                 Fediverse addresses: parse (@u@d, URLs), qualify, compare
  pipeline/                 The data pipeline (one class per stage)
    Pipeline.ts             Orchestrates the stages, emits NewsItems progressively
    statusLinks.ts          Posts without a card: article link, headline and teaser from the post's HTML (pure)
    outletIdentity.ts       Who published an item (accounts + domain), and matching it against an outlet list
    VideoResolver.ts        Card + attachments + page video metadata → NewsItem.video
                            (embed allowlist, rebuilt player URLs, progressive files; pure)
    OutletBaseline.ts       Ring-buffer stats: mean/variance + pool-shrink blend
    StoryClusterer.ts       Which items are obviously the same story (pure; see "Same story")
    OutletBaselineStore.ts  Per-outlet log-engagement ring buffers (tier CACHE)
    stages/
      TimelineSource.ts     1. Pull Create + Announce
      StatusListSource.ts   1'. Statuses fetched elsewhere (a new source's posts) through the same path
      Deduplicator.ts       2. Dedup by canonical URL, aggregate engagement
      ContentFilter.ts      3. Keep article | video (card, native video, or a link where no card will come)
      MetadataEnricher.ts   4. Reverse fetch: JSON-LD > OG > IPTC; harvest raw tags + og:video/VideoObject
      TopicTagger.ts        5. Normalize tags → open topic set; feed co-occurrence
      StoryClassifier.ts    5b. NewsItem.section + flags: the two below, with the outlet looked up in the lists
      SectionClassifier.ts      Section from articleSection > breadcrumb > meta > URL > outlet > tags (pure)
      StoryFlagger.ts           Opinion, satire, paywalled, live (pure)
      Ranker.ts             6. Normalized popularity + score (p+β·boost)·gate
  topics/                   Open, learned topic vocabulary (no fixed taxonomy)
    TagNormalizer.ts        Raw tag → canonical camelCase TopicId (algorithmic)
    CooccurrenceStore.ts    Per-tag df + pairwise co-occurrence (tier CACHE; batched, capped)
    TopicStore.ts           Topic tree + per-topic affinity a∈[−1,1] + lock (PROFILE)
    TopicHierarchy.ts       Derive the tree by subsumption (seeded + emergent roots)
    TopicScorer.ts          Specificity-weighted boost + tree-aware hide gate
    InterestLearner.ts      Learn affinity from opens/dismissals (df-scaled)
  discovery/                Source discovery (Discover button) — see README "Source discovery"
    types.ts                OutletCandidate / DiscoveredOutlet + the CandidateProvider interface
    WikidataClient.ts       Provider: SPARQL -> outlets with a Mastodon address (P4033), per language
    DirectoryProvider.ts    Provider: profile directories of publisher-run servers (ard.social, …)
    remoteJson.ts           Anonymous GET to a host named by others' data: public hosts only, size-capped
    ProfileLookup.ts        Anonymous lookup on each account's home server (+ WebFinger), cached
    SourceDiscovery.ts      Providers -> merge by address -> profiles; streams outlets (async generator)
    FollowService.ts        Resolve on the user's server, follow/unfollow, then add to list; who's followed
    TtlCache.ts             CACHE-tier values / maps with TTL and negative TTL
  startpage/                The jobs of a browser start page — see "Start page services" below
    services.ts             createStartPageServices(): the one place providers are chosen; refresh() for the cycle
    shortcuts.ts            "My pages": what a shortcut is, which addresses are acceptable (pure)
    ShortcutStore.ts        PROFILE: list / add / update / remove / move / setIcon, checked and serialized
    SiteIcon.ts             A site's own icon, from the site, once, when a shortcut is added
    imageData.ts            Small raster pictures as data: URLs (sniffed, size-capped)
    text.ts                 Tidying typed / remote short texts
    StartPagePrefs.ts       PROFILE: weather town, clip choice, reader view, helper's name, simple mode
    SetupStore.ts           PROFILE (never exported): which setup steps are done or skipped on this device
    DueCache.ts             CACHE: last good value + last attempt; due after a TTL, later after a failure
    weather/                weather.ts (model, glance, grid; pure), WeatherProvider (interface),
                            OpenMeteoProvider, WeatherService
    clip/                   dailyClip.ts (model, offer; pure), DailyClipProvider (interface),
                            PodcastClipProvider (any outlet's video podcast feed), DailyClipService
  ui/                       View layer (DOM only; no network/storage)
    FediLogin.ts            First-run login form: instance input -> OAuth handoff
    Dashboard.ts            Top-level view controller
    SettingsDialog.ts       Settings modal (<dialog>): feed coverage + logout
    ProfileTransferSection.ts  Settings block: save / load the profile file, confirmation dialog
    LogoutDialog.ts         Logout confirm: keep the profile on this device, or wipe it
    TileWall.ts             The grid; append-don't-insert; loading/empty states; in-place repaint
    Tile.ts                 One tile, upgrades in place; the ▶ play affordance
    VideoPlayerDialog.ts    Inline video player (modal, outside the wall): build, play, tear down
    watchQueue.ts           "Watch all": the finite, user-started queue as a pure state machine
    plainStatus.ts          Errors / offline / signed out in words for the reader; technical text behind it
    StartPageStrip.ts       Minimal bar: shortcuts, weather, daily clip, "Watch all" (hidden when empty)
    StartPageSettings.ts    Minimal Settings block for all of it
    weatherSymbols.ts       Weather condition → built-in symbol
    WallFilterControl.ts    All / Articles / Videos switch in the header
    ProgressiveOrderer.ts   Three-ranks reconciliation
    wallLogic.ts            Pure wall decisions: wall order, show-more plan, footer state, update rule,
                            the wall filter
    editionLogic.ts         Pure edition rules: compose the front page, when a new one is due (see "Editions")
    WallFooter.ts           End of the wall: Show more / Load older / all caught up
    UpdatePill.ts           The one "N new stories ↑" / "stories updated" prompt
    StatusBar.ts            Header status: updated-ago, refresh button, offline, errors + actions
    HostAccessBanner.ts     Extension: "allow access to websites again" notice + button
    dom.ts                  el(): build small DOM pieces without innerHTML
    statusText.ts           Error kind → message + action; "Updated X minutes ago"
    DiscoverPanel.ts        Discover side sheet: filters, search, streamed rows, Follow / Follow all
  domain/                   Plain data types (no behaviour)
    models.ts               NewsItem, MastodonStatus, Outlet, Engagement, ...
    taxonomy.ts             Topic types + seeded-but-open SEED_TOPIC_ROOTS
  config/
    Config.ts               AppConfig + DEFAULT_CONFIG; loads public/config.json
    settings.ts             Knob type interfaces (values live in config.json)
  lang/
    Strings.ts              Strings type + loader for public/lang/<locale>.json;
                            format / plural / Intl number, clock, relative time
    locale.ts               Locale choice: stored choice > browser languages > default
  util/
    url.ts                  Canonical URL, domain extraction, HTML escaping
    log.ts                  Logger facade over `tslog` (the one runtime dep)
    merge.ts                Deep-merge helper (config + locale layering)
    age.ts                  isOlderThan(iso, ms) — wall-cache TTL check
    debug.ts                Dev-only introspection hook (window.__fedi); inert in prod

scripts/
  build-standalone.mjs      Bundle to one portable file:// HTML
  build-extension.mjs       Bundle to an MV3 extension per browser (make extension)
  sign-firefox.mjs          Mozilla unlisted signing: build, lint, source zip, repro check, submit (make ext-sign)
  gen-icons.mjs             Render public/icons/icon-*.png from icon.svg (run after editing the SVG)
  debug.mjs                 Dependency-free CLI to inspect a running page over CDP
  scoring*.test.mjs         Property + golden tests for the scoring model (npm test)
  refresh.test.mjs          Refresh safety tests over a fake NetBackend (npm test)
  background.test.mjs       Background scheduling rules + BackgroundRefresher over a fake instance (npm test)
  wall.test.mjs             Wall growth, load-older paging, error kinds, update rule (npm test)
  edition.test.mjs          Editions: composing, every cap, when a new one is due, EditionStore (npm test)
  cluster.test.mjs          Same story: no wrong merge on labelled real headlines, every rule, compose() (npm test)
  profile.test.mjs          Profile export/import: round trip, no secrets, every refusal (npm test)
  video.test.mjs            Video resolver (providers, hostile HTML, ids), classification, filter (npm test)
  video.fixtures.mjs        Its tables — shared with the browser check (real DOMParser)
  regression.test.mjs       One reproducing test per defect found in review (npm test)
  startpage.test.mjs        Shortcuts, weather, daily clip, setup, export, plain messages (npm test)
  queue-opener.test.mjs     The watch queue's rules; openers, reader fallback, readability (npm test)
  fixtures/startpage/       Real Open-Meteo answers and tagesschau podcast feeds
  discover.test.mjs         Discover: providers, caching, profiles, follow-then-list, seeding, scopes (npm test)
  supply.test.mjs           Posts without a card, short links, filling the time span, tiny counts (npm test)
  sections.test.mjs         Sections (accuracy on hand-labelled real stories), flags, outlet lists (npm test)
  minidom.mjs               Just enough DOMParser for the page harvester in node tests
  fakeidb.mjs               Just enough IndexedDB (transactions, abort) for the storage backends in node tests
  fixtures/discover/        A trimmed real Wikidata answer + Mastodon account / relationship answers
  fixtures/supply/          Real outlet posts without a card; 370 real articles' section metadata, hand-labelled
  fixtures/cluster/         816 real headlines of 28 outlets, labelled by hand: same story / different / related;
                            made-up look-alikes: two events in the same words
  dev/                      CDP helpers: shot/extshot screenshots, verify-wall / verify-i18n / verify-profile
                            browser checks (all through cdp.mjs's muted launcher);
                            verify-video (player, filter, every provider; dev page + Chrome ext);
                            verify-discover.mjs: the Discover panel against a stubbed network;
                            marionette.mjs + verify-firefox.mjs (--video): the same for a real Firefox;
                            verify-profile-firefox.mjs: the profile file saved and loaded in the add-on;
                            verify-start-page.mjs: shortcuts, weather, clip, reader view, queue in a real Firefox;
                            verify-bg-firefox.mjs: the background refresh against a stub instance;
                            video-wall.mjs: the seeded wall of real videos both use;
                            discover-live.mjs: read-only live run of Wikidata + home-server lookups;
                            wikidata-classes.mjs: regenerate `discovery.wikidata.classes`;
                            edition-stats.mjs: compose an edition from a saved pool and print it;
                            cluster-stats.mjs: the stories found in a saved pool, their scores, the near misses

tools/web-ext/              Mozilla's web-ext, pinned with its own lockfile (lint/sign only)
release/firefox-versions.json  Every version sent to Mozilla (each number is accepted once)
public/icons/               App icon: icon.svg (source) + generated PNG sizes

public/ext/                 Extension shell + manifests (copied/merged by the build)
  dashboard.html            Extension page shell (external bundle, CSP-safe)
  manifest.base.json        Shared MV3 manifest (icons, new-tab override, permissions);
                            per-browser overrides deep-merged on top
  manifest.chrome.json      Chrome: service_worker background
  manifest.firefox.json     Firefox: scripts background, + alarms/idle (added to the base's
                            permissions), gecko id + min version, data
                            collection declaration, toolbar placement, home page

public/vendor/              Checked-in browser ESM for the no-bundler dev page
  tslog/                    Vendored `tslog` ESM; mapped from "tslog" via the
                            index.html import map (bundled targets use node_modules)
```

## The two rules that keep it portable

1. **Never call `fetch` or a concrete store directly from app code.** Go through
   `NetFacade` / `StorageFacade`. A new target is a new backend behind a seam,
   selected in `app/Bootstrap.ts` — never a rewrite.
2. **Keep the layers one-directional.** `ui` depends on `pipeline`/`domain`;
   `pipeline` depends on `topics`/`platform`/`domain`;
   `topics`/`discovery`/`auth`/`mastodon` depend on `platform` + `domain`;
   `platform` and `domain` depend on nothing else. Nothing depends on `ui`.

## Configuration & strings

Two cross-cutting foundations, loaded once at boot (`main.ts`) before anything is
constructed, then read synchronously everywhere:

- **`config/Config.ts` + `public/config.json`** — every tunable parameter, keyed
  by the module/class that owns it. Read via `getConfig()`.
- **`lang/Strings.ts` + `public/lang/<bcp-47>.json`** — every user-facing string,
  keyed by the dialog/view that owns it, in every shipped language. Read via
  `getStrings()` (`format()` for `{placeholders}`, `plural()` for counts).

Boot order (`main.ts`): `loadConfig()` → `bootstrapPlatform()` (storage is now
available) → read the language choice (`app/LocaleStore`, PROFILE `uiLocale`) →
`resolveLocale()` (`lang/locale.ts`: the stored choice, else `navigator.languages`
against `i18n.supportedLocales` — exact tag, then language — else
`i18n.defaultLocale`) → `loadStrings(locale)` → `new App(root, platform, choice)`.
`App.applyShellStrings` sets `<html lang>` and the shell's labels; the language
selects (login screen, Settings — `ui/languagePicker.ts`, names from
`Intl.DisplayNames`) store a new choice and reload.

These are the one allowed exception to the one-directional layering rule: like
the logger, any layer may read config/strings. **No new hard-coded parameter or
string may be added to class logic** — see [`AGENTS.md`](../AGENTS.md) for the
mandatory procedure.

## What the front page reads from an item

Beyond title, picture and score, a `NewsItem` says what kind of story it is and
whose. All of it is set in the pipeline, so a tab and the background produce the
same items (`HeadlessWall` and the wall cache just carry them).

- **`section`** — `germany | world | region | economy | science | culture | sport`
  (`SECTION_IDS` in `domain/models.ts`), or absent. `SectionClassifier` asks, in
  this order, JSON-LD `articleSection`, the breadcrumb, section meta tags, the
  URL's directories, the outlet's default, and finally tags and headline words;
  the first clear answer wins. "Politik" is settled by places and institutions in
  tags and headline, "Panorama" by whether the headline is about somewhere
  abroad. All words are in `pipeline.sectionClassifier`. No answer beats a wrong
  one: 87 % of the 370 hand-labelled stories in `fixtures/supply` get a section,
  96 % of those a right one; `sections.test.mjs` holds the line.
- **`flags`** — `{ opinion?, satire?, paywalled?, live? }`, each only ever `true`
  (`StoryFlagger`, `pipeline.storyFlagger`). They don't touch the ranking; they
  are there to keep such stories out of the lead.
- **Outlet identity** — `outletDomain` (host without `www.`) and
  `sharers[id].acct` (`user@instance` of the account that posted it, for a boost
  the original author). `outletIdentity(item)` gives both, `matchesOutlet(identity,
  ids)` compares them with a list: an account id matches exactly, a domain also
  covers its subdomains.
- **Outlet lists** (`app/OutletListStore`, PROFILE, in the profile file) —
  `primarySources(storage)` (order = preference), `regionalOutlets(storage)` and
  `SatireSources`. The last two extend `pipeline.outlets.regional` / `.satire`;
  Discover adds an outlet it labels as satire to `SatireSources` when the user
  follows it (its account only — a satire show's website is its broadcaster's).
  The lists are read at the start of every pipeline run, and `StatsUpdater` applies
  later changes to stories already on the wall (`applyOutletLists`).

**Posts without a card.** Mastodon makes no preview card for a post with a
picture attached. `ContentFilter.linkOf` takes such a post by the first article
link in its text (`statusLinks.articleLink`), with the attachment as picture and
the post's headline-like line as title until the page supplies better. The page
must confirm it as an article like any other; if the page can't be read the item
needs a headline of its own *and* an address that looks like an article's, or it
is dropped. A link shortener (`url.shortenerHosts`) hides the outlet, so such an
item gets its address, outlet and baseline sample only once its page was opened
(`Pipeline.settleUrl`) — or joins the story it turns out to be. So does the
outlet's own short form of an address (`taz.de/!6238508`), whose long form a post
with a card has. Whatever a post claims, the site its link *ends* at is the
outlet. Redirects are the browser's (it can't show them to us before following
them; http(s) only, at most 20, within `fetchTimeoutMs`), so a link may still lead
into the home network by a detour: that page is dropped, and a post that names
such an address itself isn't followed at all (`isPublicHost`). Posts already
counted on the wall are recognised by status id (`RunOptions.knownStatuses`), so
the same short link isn't opened twice.

## Refresh & caching

The wall stays live after the first load:

- **Instant repaint.** `WallCacheStore` persists the rendered items to the CACHE
  tier; on open the Dashboard `seed()`s them immediately — even day-old ones — so
  there's never a loading screen ("rather yesterday's tiles than a spinner").
  Stale tiles (source post > `cache.maxItemAgeMs`, 36h) are removed only *after* a
  refresh brings fresher content, or on a user-confirmed reorder.
- **Refresh only when due — by any tab.** `WallCacheStore` records the time of the
  last *successful* refresh in CACHE, shared by every tab. `RefreshScheduler`
  (driven by a timer armed for the exact due time, plus `visibilitychange`)
  refreshes only once `progressive.REFRESH_INTERVAL_MS` has elapsed since then —
  so a reload, a new tab or a tab switch never fetches early. Hidden tabs never
  refresh; a failed attempt backs off for `refresh.scheduler.retryMs`. A cold open
  (no cache) fetches at once.
- **One tab refreshes; the rest listen.** The cycle runs under the Web Lock
  `RefreshProtocol.REFRESH_LOCK` (`platform/sync/LockRunner`, taken with
  `ifAvailable`; the timestamp is re-checked inside the lock). The holder saves
  the wall, then the timestamp, then posts the delta on `WALL_CHANNEL`
  (`platform/sync/TabChannel`); other tabs merge it (`applyUpdates` +
  `appendItems`) with no network. A tab that missed it merges from the wall cache
  when it becomes visible. A dismissal is remembered (`DismissedStore`) and posted
  as `dismissed`, so it holds in every open and future tab. A tab opening reads
  the timestamp *before* the wall and never writes back what it read. The cold load takes
  the same lock (waiting), so two tabs opened on an empty cache don't both fetch.
- **Background refresh — two steps, one request budget.** Each tick creates a
  `RequestBudget(refresh.statsUpdater.requestBudget)` — in the extension background
  the smaller `refresh.background.requestBudget`; timeline pages are bounded
  separately by `pipeline.timelineSource.maxPages`. Then:
  1. **Fetch new items** — `FeedRefresher.refresh()` re-checks due pending-card
     posts (`PendingCardStore`, charged to the budget) and runs the pipeline on a
     **`since_id` delta** from the cursor persisted per feed source (reset on a
     source change or a cold wall; not advanced past a partial fetch —
     `TimelineSource` keeps earlier pages when a later one fails). URLs already on
     the wall aren't rebuilt or re-folded (no baseline double-count); instead their
     fetched statuses are surfaced as `known` events. New tiles append to the tail,
     each carrying every sharer's last counts (`sharers`).
  2. **Update existing tiles' stats** — `StatsUpdater` is the *sole* updater of
     existing tiles. Counts from the delta's `known` statuses are free; the rest of
     the budget re-fetches the stalest stored sharers (`GET /api/v1/statuses/:id`)
     — visible tiles first up to `visibleShare`, the reserve in rotation. Stale is
     measured against the post's age (`staleness`): with a pool of several hundred
     stories a plain rotation takes hours, too long for a story in its first one. 404/410
     drops a sharer; transient errors keep its counts; a 429 (via the shared
     `RateLimitGate`) ends the tick's re-fetches. Each changed tile's buffered
     baseline sample is **overwritten** with its matured `ln(1+E)` (never a second
     insert, so no double-count), and every tile's popularity/score is recomputed.

  The gentle reconcile loop then nudges tiles toward the new ranked order.
- **Recent first, then the rest of the span.** The wall covers
  `feed.MIN_TIME_WINDOW_MS` (24 h; "How far back to look"), and keeps what it has
  up to `cache.maxItemAgeMs` (36 h). No fetch does that in one go: a cold load and
  a refresh fetch only the last `pipeline.timelineSource.recentWindowMs` (3 h),
  save and show it, and then `fillPool` (`RefreshCycle.ts`) pages backwards from
  the older cursor — a skipped stretch (`gap`) first — in steps of
  `refresh.poolBackfill.pagesPerStep` pages, each saved, committed and posted
  (`older`) before the next. A run ends at `maxPagesPerRun` pages or `maxRunMs`;
  the next refresh continues from the cursor. In the extension background these
  pages are paid for from its request budget — at most
  `refresh.background.backfillPages`, set aside before the like counts are read.
  On a covered wall the filling makes no request. A first load without any story searches the span before saying so.
  Cost, measured on real posts of 23 outlets: 8 more timeline pages and about 310
  more article pages, once per cold start; afterwards a refresh costs what it did
  before (1 timeline page, at most 40 status requests).
- **One update rule.** `appendItems` (own refresh, a broadcast, a cache merge)
  marks arrivals *fresh*; fresh stories that rank within the wall's places but
  aren't shown are applied in place (`TileWall.repaintInPlace`: changed slots
  flip, nothing moves) only while nobody is reading — at the top and idle, or
  hidden at the top — otherwise `UpdatePill` offers them ("3 new stories ↑";
  tapping scrolls up and applies). The reconcile loop's drift check (a too-old
  tile counts as maximally divergent; past
  `progressive.REORDER_DIVERGENCE_PER_TILE`) raises the same pill ("Stories
  updated"), never a rebuild on its own. `wallLogic.decideUpdate` is the rule.
- **Growing the wall.** The window starts at `ui.tile.maxVisible`; `WallFooter`
  reveals `ui.wall.showMoreBatch` more from the reserve (also automatically near
  the end, up to `ui.wall.autoRevealLimit`), then "Load older":
  `FeedRefresher.loadOlder` pages `max_id` below the persisted older cursor (the end
  of what `fillPool` covered, per feed source; its `gap`, if any, first) for at most
  `pipeline.timelineSource.olderPagesPerClick` pages, under `REFRESH_LOCK` and the
  task deadline; results carry `backfilledAt` (ordered after live items, exempt
  from the age TTL for `cache.backfillKeepMs`) and are posted as an `older`
  message. An empty page sets the cursor `exhausted` — the footer's end state.
- **Hangs and failures.** API calls time out (`net.apiTimeoutMs` + a hard
  deadline in `NetFacade`); a refresh / "Load older" run holding the lock is
  bounded by `refresh.scheduler.taskTimeoutMs` (`withDeadline`: abandoned runs
  can't commit and the lock is released). Failures are `AppError` kinds; the
  scheduler reports runs to `StatusBar` (and waits for a rate limit's reset),
  which maps kinds to text and actions.
- **Rebuilds.** A feed-source or time-span change clears the wall cache (items,
  both cursors, timestamp) under the lock, posts `reset` (other tabs reload
  settings and re-seed once the lock frees) and cold-loads.
- **Profile import.** Loading a saved profile file replaces PROFILE under the
  same lock (account-bound keys kept), clears the wall cache, posts
  `profileReplaced` and reloads; every other tab reloads on that message. What
  any of them still wants to store until then builds on the old profile and is
  refused: each replacement (and "delete everything" when signing out) stores a
  new **profile epoch** in the same transaction, a page remembers the epoch it
  started with, and `StorageFacade` lets a PROFILE write through only while that
  is still the stored one — compared inside the write's own transaction. A page
  that missed the message reloads at its first refused write (`main.ts`); the
  extension background starts every run with the current epoch.
- **Background refresh (Firefox extension).** `ext/background-firefox.ts` wakes
  on one `alarms` alarm (set for the exact due time, with a
  `refresh.background.alarmPeriodMinutes` repeat as fallback), `runtime.onStartup`
  / `onInstalled` (a warm-up `startupDelayMinutes` later) and `idle` → active.
  `BackgroundRefresher.tick` reads settings, session, the shared timestamp and its
  own CACHE state (`backgroundRefreshState`: failures, back-off, 401 time),
  asks `BackgroundPolicy.decide`, and — only if a refresh is due (at most every
  `refresh.background.minIntervalMs`, whatever a tab's interval), enabled,
  signed in, online and the user isn't idle — takes `REFRESH_LOCK` with
  `ifAvailable`, re-checks due inside it, and runs `runRefreshCycle` (the very
  body `App.refreshFeed` runs) on a `HeadlessWall` from the wall cache and the
  remembered dismissals, bounded by `refresh.scheduler.taskTimeoutMs`. Without a
  saved wall (an update changed its format) it fetches the recent hours and
  starts on the rest of the time span, as a tab's cold load does — in smaller
  portions (`backfillPages`). A `loggedOut` broadcast aborts it, and it checks that the
  account it started with is still signed in before saving, and once more after:
  a wall that lost that race is dropped while the lock is still held. Result,
  back-off and the next alarm come from `BackgroundPolicy.afterRun`.
  The event page shares origin with the tabs (IndexedDB, Web Locks,
  BroadcastChannel) and has `DOMParser`; it is suspended after ~30 s without
  extension API calls, so a run makes a no-op `runtime.getPlatformInfo()` every
  `keepAliveMs`. Signing out and switching it off post `stopBackground` (before
  anything is wiped); then, as past its deadline, the run's own storage and
  network refuse everything further. The page offers the Settings switch only when the manifest has
  `alarms` (`Platform.backgroundRefresh`). Chrome's service worker has no
  `DOMParser` and an offscreen document can't use `chrome.storage`, so the Chrome
  build has no background refresh (`ext/background.ts`).
- **Network budget per tick.** API calls and article scrapes use separate pools
  (`net.apiConcurrency` / `net.scrapeConcurrency`, plus `net.scrapePerHost`), and
  the enricher reads at most `pipeline.metadataEnricher.maxBytes` per page,
  stopping at `</head>` once the needed JSON-LD is in hand.
- **Co-occurrence writes are batched.** `TopicTagger` buffers each run's topic
  sets; `CooccurrenceStore` and `TopicStore` are written once per pipeline run
  (plus a debounce safety net) instead of once per item, and the counts are capped
  (`cooccurrence.*`).

## Editions

The front page is to be *printed in editions* instead of being re-ranked live: an
edition is an immutable layout composed from the pool of cached items, shown
unchanged until the user asks for a new one or comes back after a real break. The
rules and the storage exist; **the views aren't wired to them yet** — until then
the wall works as described above. Three parts, deliberately apart:

- **`ui/editionLogic.ts` decides** — pure functions of the pool, the previous
  edition, a context (`now`, exclusions, primary sources, accessors) and
  `ui.edition` in config. No DOM, storage or clock; every ranking ends in the
  story's address, so the same pool in any order gives the same edition.
- **`app/EditionStore.ts` remembers** (CACHE) — the current edition (addresses
  only; its stories come from the pool), the last `history.max` before it with a
  bounded snapshot per story, readable after the pool dropped them, and `lastSeenAt`.
- **The view draws** `Edition.blocks` and acts on decisions. It never ranks.

**Composition** (`compose`). Expired, hidden, excluded and read stories never
enter. Each story is claimed once, in this order:

1. `briefing`, the top block: the lead plus the next most important stories.
   `importance` is the same for everyone — recency first, then coverage by several
   outlets, sharers and popularity as minority terms, and a bonus for the user's
   primary sources. The lead must have a picture, come from an eligible section, be
   fresh and one story (no live blog or recurring format: `StoryFlags.live`,
   `lead.formatPatterns`); if none qualifies, `Edition.lead` is null and there is no
   lead.
   Opinion, satire and paywalled stories (`StoryFlags`) stay out of this block. A
   greedy pick with penalties and hard caps keeps outlets and sections mixed; a few
   unread stories of the previous top block may stay (`Story.carriedFrom`).
2. `videos`: what plays in the app. A video may also be in the top block; it is
   then not repeated here.
3. `section`s from `NewsItem.section`, always in the configured order, each with at
   least `section.minStories` stories; ranked by the personal score, decayed.
4. `more`: stories without a section, then what is left.

`Story` can hold a cluster (`memberUrls`), as `pipeline/StoryClusterer` finds them
(below); without an injected `Clusterer` every item is its own story. No outlet fills more than `outletShareMax` of the visible
page. Caps a thin pool can't keep are relaxed in a fixed order and listed in
`Edition.relaxed`; blocks are never padded, and never empty.

**When** (`decideEdition`, only for a page being opened, hidden or shown again):
`keep`, `compose`, or — if a new edition is due but the last refresh is older than
`staleRefreshMs` — `refresh-then-compose`: refresh, wait up to `composeWaitMs`, ask
`decideAfterRefresh`. Due means a break (`awayMs`, `minEditionAgeMs`,
`minNewForAuto`) or a new part of the day (`daypartHours`, `daypartAwayMs`, one new
story). An edition without any story ends with the first one that comes. Parts of
the day are local calendar time; the evening lasts until morning.
`previewUpdate` is the dry run behind the update line. New means *arrived* since:
`Edition.known` holds a short hash of every address the pool had at composition, so
older stories moving up behind read ones aren't announced as news.

### Same story

`pipeline/StoryClusterer.ts` finds items that are *obviously* the same story, so an
event is on the page once, with the other outlets as `memberUrls` ("also at …").
Not wired to the app yet; a caller passes both of its answers to `compose`:

```ts
const main = await primarySources(storage).list();
const stories = storyMatcher(pool, { leadRank: outletRank(main) });
compose(pool, previous, {
  now, primarySources: new Set(main), cluster: stories.cluster, sameStory: stories.sameStory,
});
```

`leadRank` decides which article stands for a story: one from the user's main
sources before one with a picture or many likes (never one for subscribers only while
another isn't). It doesn't change what is grouped.

A wrong merge is much worse than a missed one: it hides a story — and with a read
article in it, unread news. So it compares words only, and needs many reasons to say
yes. All of it is tuned in `pipeline.storyClusterer`:

1. **Words.** Title, teaser and tags, folded (ä → ae), without stopwords and common
   endings, cut to 8 letters so compounds meet. The language is guessed from the
   stopwords; items in different or unknown languages are never compared.
2. **Weight.** TF-IDF against the pool, per language; the title counts double, tags
   half, everyday news words ("police", "Trump") half.
3. **Conditions.** Published within a day; no recurring format in the title (live
   blog, "in 100 Sekunden", weather, comment); not one article before and one after a
   turn of events (`turnPatterns`: a veto, and its override); not the same kind of
   event in two places (`elsewhere`, below); two *facts* in common in the titles — a
   run of neighbouring words is one fact, so two stories about "Alice Weidel" share one.
4. **Score.** Cosine similarity, discounted if it rests on few or on not very rare
   facts, if a headline has words the other text never mentions, and with the hours
   between the two.
5. **Groups.** Best pairs first, joined only if every pair across the two groups is
   somewhat alike, with one article per outlet: what an outlet publishes later is a
   follow-up, hence another story, unless it is nearly a copy.

**Look-alikes** are what similarity alone gets wrong: "Black ice in Hamburg: many
accidents" / "Black ice in Munich: many accidents", two recalls, two rulings, the
women's and the men's relay. The more alike the wording, the surer it looked. So two
items are apart if each headline names a place the other article never mentions
(`placePattern`), or if the headlines are mostly the same words
(`sameWordingShare`) and each still has a name or noun of its own. Different kickers
don't count, a dateline does.

`scripts/fixtures/cluster/headlines.json` holds real headlines with hand-made
labels, `lookalikes.json` 119 made-up look-alikes; the test allows no wrong merge on
either and sets a floor on what is found (45 % of the same-story pairs, half of the
repeated headlines). What remains apart is mostly the same event told from another
angle, or under a synonym ("cyber attack" / "hacker attack"). Known limits: an early
and a late article on a running story can end up together ("before the vote" /
"after the vote"), and words are all it knows — it tells two events apart by what
their headlines name, not by what happened.

## Start page services

The extension replaces the browser's new-tab page, so it also does a start
page's jobs. Everything lives in `startpage/` without a view; `ui/StartPageStrip`
and `ui/StartPageSettings` are deliberately plain views over it, and
`app/StartPageController` connects them.

- **Never a request at page open.** `render()` reads storage only: shortcut icons
  and the clip's still are data URLs, weather symbols are text. The network is
  used in two places: `services.refresh()` inside the refresh cycle
  (`runRefreshCycle({ startPage })`, so tab and Firefox background alike, once per
  due time for all tabs), and explicit clicks in Settings. After a first load —
  which used the network anyway — it runs once outside the cycle. It never
  throws, runs even when the news failed, and does nothing while nothing is
  switched on. Other tabs re-read storage on `refreshed` or `startPage` messages.
- **Weather.** Off until a town is confirmed. The place search is one request per
  click; stored and sent afterwards are the name (stored only) and coordinates
  rounded to `startPage.weather.gridDegrees`. A report holds 72 hours and three
  days, so `glanceOf` shows the *current* hour and day from an older report
  without asking again. **Open-Meteo** was chosen over Bright Sky (DWD): place
  search, daily values and probabilities from one operator in ~2 KB, not only for
  Germany; its price is *non-commercial use only* and the attribution link
  (CC BY 4.0) that must stand next to the data. Another provider is a class behind
  `WeatherProvider`.
- **Daily clip.** Opt-in, in Settings only — the page never asks its reader;
  `offered()` lets the Settings block suggest it when stories of the outlet are on
  the wall (or an account list is passed in). `PodcastClipProvider` reads the
  outlet's **official video podcast feed**, not tagesschau's undocumented app
  interface (`/api2u/channels` carries the same files); any programme with such a
  feed is a config entry (`startPage.dailyClip.clips`). The edition is an ordinary
  `VideoInfo` file for `VideoPlayerDialog` (`clipAsNewsItem`).
- **Watch all.** `VideoPlayerDialog.openQueue(items)` drives `watchQueue.ts`: a list
  fixed at the start, each step announced for `ui.videoPlayer.queueGapMs` with
  Stop. Iframes can't report their end, so there the queue waits for "Next video" —
  as it does after a failure and while a file is slow to load (until it plays).
  Queue steps don't count as opening a story (nothing is learned from them).
- **Openers.** `Opener.openHere` (shortcuts) uses the same tab — a start page has
  done its job then, and Back returns to it; on Android it stays a Custom Tab
  because the page is the app. `Opener.openArticle` is `ReaderOpener` in Firefox
  on a computer: `tabs.create({ openInReaderMode, openerTabId })`, no extra
  permission. The reader dead-ends on pages it can't parse and an extension can't
  look into a reader tab, so the page is read once in parallel and judged by
  `readerVerdict`; without enough running text, on an HTTP error, or when marked
  subscribers-only the tab moves on to the normal page — after its first load,
  because Firefox sometimes drops an address set earlier.
- **Plain messages.** `plainStatus(input)` turns error kind, offline, signed-out and
  the last refresh time into a sentence for the reader and keeps
  `technical: { text, action }` for the helper. Pass the edition on screen as
  `editionAt`, so that the offline message names it as its own heading does. Not
  placed on the page yet.
- **Setup state.** `SetupStore.progress()` for a checklist; `signedIn`, `sources`,
  `town`, `shortcuts` and `helperName` are marked by the controller, the rest by
  the views that will offer them. `StartPagePrefs.simpleMode` is stored, without
  effect so far.

## Debugging with real data

`src/util/debug.ts` installs a **dev-only** hook (`window.__fedi`) when served
from `localhost` — inert (and absent) on the extension and standalone `file://`
builds, so it never ships. `scripts/debug.mjs` (`npm run debug`) is a
dependency-free CLI that builds the app, serves `public/`, launches your
Chrome/Chromium, and reads that hook over the Chrome DevTools Protocol to stream
logs and dump live data (statuses, cards, harvested metadata, items, topic
tree). Seed a read token to run logged-in headlessly. See
[DEBUG.md](DEBUG.md).

## Build & run (Phase 1 dev page)

```bash
npm install        # typescript + tslog
npm run build      # tsc -> public/dist
npm run serve      # static server on :8080
npm test           # tsc + scoring property/golden tests (scripts/scoring.test.mjs)
```

Open the served page in a browser launched with web-security disabled so the
cross-origin calls in Phase 1 work (see the README's Phase-1 dev-surface note).
`npm run watch` recompiles on change. No bundler is involved — `tsc` emits native
ES modules and the page imports them directly.

## Build the browser extension (Phase 2)

```bash
make extension          # dist-ext/chrome/ and dist-ext/firefox/ (esbuild bundles)
make ext-chrome         # just Chrome; make ext-firefox for Firefox; MINIFY=1 for smaller
make ext-zip            # per-browser zips for the Chrome Web Store / AMO
make ext-lint           # Mozilla's add-on linter on dist-ext/firefox
make ext-sign           # Mozilla-signed .xpi -> dist-ext/signed/ (docs/INSTALL-FIREFOX.md)
```

The same `src/` builds the extension: `scripts/build-extension.mjs` esbuild-bundles
`main.ts` → `dashboard.js` (one CSP-safe classic script), the stylesheet, and
the background (`ext/background-firefox.ts` for Firefox, `ext/background.ts` for
Chrome), then copies `config.json`/`lang` and merges the manifest. At
runtime `Bootstrap` feature-detects the extension (`platform/ext/webext.ts`) and
selects `ExtensionBackend` + `ExtensionAuthFlow`. Load `dist-ext/chrome/` unpacked
at `chrome://extensions` (or `dist-ext/firefox/manifest.json` via
`about:debugging`). The manifest is the base deep-merged with the browser's
override, its version taken from `package.json`; the Firefox build is never
minified (Mozilla's reviewers rebuild and diff it). The page doubles as the
new-tab page (and Firefox home page), so its startup must stay free of network
work beyond the refresh protocol. `platform/ext/HostAccess.ts` is the one
extension-only capability the UI uses (the website-access banner); `Bootstrap`
hands the other targets `null`. `platform/video/EmbedSupport.ts` is chosen per
target the same way: the extension's variant installs the declarativeNetRequest
session rule that gives YouTube's player its Referer — lazily, on the first
YouTube play, scoped to the tab, removed on close — so startup stays free of it
too (permission `declarativeNetRequestWithHostAccess`, which carries no install
warning).

# Code structure

This maps the directory layout onto the concepts in the [README](../README.md).
The guiding rule from the README holds everywhere: **app logic is identical
across targets; everything platform-specific lives behind two seams.**

```
public/                     Static assets served as-is (the dev surface)
  index.html                The shell; loads ./dist/main.js as an ES module
  config.json               All tunable parameters, grouped by module/class
  lang/
    en-US.json              All user-facing strings, grouped by dialog/view
  styles/                   CSS only — one file per concern, composed by main.css
    base.css                Design tokens, reset, typography
    layout.css              App shell (sticky bar + content)
    tile-wall.css           Grid, tile, hover-enlarge, stable-layout rules
    skeleton.css            Skeleton first-paint placeholders
    discover.css            Discover slide-in panel
  dist/                     tsc output (git-ignored)

src/                        TypeScript only — compiled to native ES modules
  main.ts                   Entry: load config + strings, find #app, start the App
  app/
    Bootstrap.ts            Composition root — THE ONLY place backends are chosen
    App.ts                  Lifecycle: bootstrap -> auth -> seed/refresh -> dashboard
    SettingsStore.ts        Loads/persists user settings (feed knobs) in PROFILE
    BlockedOutletStore.ts   Blocked outlet domains (PROFILE); hard feed filter
    FeedRefresher.ts        DOM-free: builds + runs the pipeline, returns new items
    StatsUpdater.ts         Re-fetches existing tiles' statuses, re-scores their stats
    WallCacheStore.ts       Persists the rendered wall to CACHE (instant repaint)
    RefreshScheduler.ts     Periodic background-refresh driver (interval + guards)
  platform/                 The seams (the only target-specific code)
    ext/                    WebExtension surface
      webext.ts             Lazy, typed `browser.*`/`chrome.*` facade + isExtension()
    native/                 Capacitor (Android) surface
      capacitor.ts          Lazy, typed `Capacitor.Plugins.*` facade + isNative()
    open/                   Leaving the app (the v1 reader)
      Opener.ts             New tab (web) vs Chrome Custom Tab (Android)
    net/                    Network / transport facade
      NetBackend.ts         Interface + NetRequest/NetResponse
      FetchNetBackend.ts    Dev page + extension (plain fetch)
      CapacitorNetBackend.ts  Android (CapacitorHttp — native stack, no CORS)
      ConcurrencyPool.ts    Bounded in-flight pool
      NetFacade.ts          Pool + auth injection + defaults (one entry point)
    storage/                Storage facade (tiers SECRET / PROFILE / CACHE)
      StorageBackend.ts     Interface + Tier
      IdbKv.ts              Shared IndexedDB key/value store (dev + extension + Android)
      DevIndexedDBBackend.ts  Dev page (page-origin IndexedDB) — implemented
      ExtensionBackend.ts   Extension: storage.local (SECRET) / IndexedDB (PROFILE + CACHE)
      AndroidBackend.ts     Android: Preferences (SECRET) / IndexedDB (PROFILE + CACHE)
      StorageFacade.ts      export/import profile, logout-wipe, per-object revisions
      keys.ts               Storage keys + revisions shared across layers
  ext/                      Extension background entry (bundled separately)
    background.ts           SW/event page: opens the dashboard tab (alarms later)
  auth/
    Pkce.ts                 PKCE verifier/challenge
    AuthFlow.ts             OAuth redirect seam: web redirect / launchWebAuthFlow / Custom Tab
    OAuthClient.ts          Per-instance OAuth (register, authorize, exchange)
  mastodon/
    MastodonApi.ts          Thin client over the Mastodon endpoints used
  pipeline/                 The data pipeline (one class per stage)
    Pipeline.ts             Orchestrates the stages, emits NewsItems progressively
    OutletBaseline.ts       Ring-buffer stats: mean/variance + pool-shrink blend
    OutletBaselineStore.ts  Per-outlet log-engagement ring buffers (tier CACHE)
    stages/
      TimelineSource.ts     1. Pull Create + Announce
      Deduplicator.ts       2. Dedup by canonical URL, aggregate engagement
      ContentFilter.ts      3. Keep article | video
      MetadataEnricher.ts   4. Reverse fetch: JSON-LD > OG > IPTC; harvest raw tags
      TopicTagger.ts        5. Normalize tags → open topic set; feed co-occurrence
      Ranker.ts             6. Normalized popularity + score (p+β·boost)·gate
  topics/                   Open, learned topic vocabulary (no fixed taxonomy)
    TagNormalizer.ts        Raw tag → canonical camelCase TopicId (algorithmic)
    CooccurrenceStore.ts    Per-tag df + pairwise co-occurrence (tier CACHE)
    TopicStore.ts           Topic tree + per-topic affinity a∈[−1,1] + lock (PROFILE)
    TopicHierarchy.ts       Derive the tree by subsumption (seeded + emergent roots)
    TopicScorer.ts          Specificity-weighted boost + tree-aware hide gate
    InterestLearner.ts      Learn affinity from opens/dismissals (df-scaled)
  discovery/                Source discovery (Discover button)
    WikidataClient.ts       SPARQL -> news domains
    RelMeSweeper.ts         rel="me" homepage sweep
    SourceDiscovery.ts      Orchestrates discover, streams outlets
    FollowService.ts        Follow first, then add to list
  ui/                       View layer (DOM only; no network/storage)
    FediLogin.ts            First-run login form: instance input -> OAuth handoff
    Dashboard.ts            Top-level view controller
    SettingsDialog.ts       Settings modal (<dialog>): feed coverage + logout
    TileWall.ts             The grid; append-don't-insert
    Tile.ts                 One tile, upgrades in place
    Skeleton.ts             Placeholder tiles
    ProgressiveOrderer.ts   Three-ranks reconciliation
    ReorderBanner.ts        Non-blocking "wall is outdated — reorder?" prompt
    DiscoverPanel.ts        Discover UI
  domain/                   Plain data types (no behaviour)
    models.ts               NewsItem, MastodonStatus, Outlet, Engagement, ...
    taxonomy.ts             Topic types + seeded-but-open SEED_TOPIC_ROOTS
  config/
    Config.ts               AppConfig + DEFAULT_CONFIG; loads public/config.json
    settings.ts             Knob type interfaces (values live in config.json)
  lang/
    Strings.ts              Strings type + loader for public/lang/<locale>.json
  util/
    url.ts                  Canonical URL, domain extraction, HTML escaping
    log.ts                  Logger facade over `tslog` (the one runtime dep)
    merge.ts                Deep-merge helper (config + locale layering)
    age.ts                  isOlderThan(iso, ms) — wall-cache TTL check
    debug.ts                Dev-only introspection hook (window.__fedi); inert in prod

scripts/
  build-standalone.mjs      Bundle to one portable file:// HTML
  build-extension.mjs       Bundle to an MV3 extension per browser (make extension)
  debug.mjs                 Dependency-free CLI to inspect a running page over CDP
  scoring.test.mjs          Property + golden tests for the scoring model (npm test)

public/ext/                 Extension shell + manifests (copied/merged by the build)
  dashboard.html            Extension page shell (external bundle, CSP-safe)
  manifest.base.json        Shared MV3 manifest; per-browser overrides merged on top
  manifest.chrome.json      Chrome: service_worker background
  manifest.firefox.json     Firefox: scripts background + gecko id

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
- **`lang/Strings.ts` + `public/lang/en-US.json`** — every user-facing string,
  keyed by the dialog/view that owns it. Read via `getStrings()` (`format()` for
  `{placeholders}`).

These are the one allowed exception to the one-directional layering rule: like
the logger, any layer may read config/strings. **No new hard-coded parameter or
string may be added to class logic** — see [`AGENTS.md`](../AGENTS.md) for the
mandatory procedure.

## Refresh & caching

The wall stays live after the first load:

- **Instant repaint.** `WallCacheStore` persists the rendered items to the CACHE
  tier; on open the Dashboard `seed()`s them immediately — even day-old ones — so
  there's never a loading screen ("rather yesterday's tiles than a spinner").
  Stale tiles (source post > `cache.maxItemAgeMs`, 24h) are removed only *after* a
  refresh brings fresher content, or on a user-confirmed reorder.
- **Reload doesn't re-hit the API.** `WallCacheStore` also records the last feed
  fetch time. On open, if the last fetch was within `REFRESH_INTERVAL_MS`, the
  wall paints from cache and the fetch is *deferred* — the scheduler's first tick
  is set to when the interval actually elapses (via `RefreshScheduler.start`'s
  `initialDelayMs`), so reloading the page never fetches more often than the
  configured interval. A cold open (no cache) or a stale one fetches at once.
- **Background refresh — two independent steps.** `RefreshScheduler` ticks on the
  configurable `progressive.REFRESH_INTERVAL_MS` (default 10 min; an *Advanced*
  setting) and runs:
  1. **Fetch new items** — `FeedRefresher.refresh()` runs the pipeline. URLs
     already on the wall aren't rebuilt or re-folded (no baseline double-count);
     instead their fetched statuses are surfaced as `known` events. New tiles
     append to the tail, each carrying every sharer's id (`sourceStatusIds`).
  2. **Update existing tiles' stats** — `StatsUpdater` is the *sole* updater of
     existing tiles. For each tile it sums engagement across all of an article's
     sharer statuses, drawing counts from the statuses the timeline just returned
     (handed over from step 1) and individually re-fetching only the tile's stored
     ids that weren't in that batch (`GET /api/v1/statuses/:id`). New sharer ids
     are appended; ids that 404 are dropped. Each tile's buffered baseline
     sample is **overwritten** with its matured `ln(1+E)` (never a second insert,
     so no double-count), and popularity/score are recomputed against it.

  The gentle reconcile loop then nudges tiles toward the new ranked order.
- **Reorder prompt.** The reconcile loop tracks mean per-tile drift between
  on-screen order and ranked order; a too-old tile counts as maximally divergent
  (drift = wall size). Past `progressive.REORDER_DIVERGENCE_PER_TILE` it raises a
  non-blocking `ReorderBanner`; **Reorder** re-sorts the wall and drops stale tiles.
- **Extension seam (kept open).** `FeedRefresher`, `StatsUpdater`, and
  `WallCacheStore` are **DOM-free**, so a future extension background service
  worker can run the same refresh on `chrome.alarms` and write the cache for the
  popup to paint — no app logic fork, just the existing
  `Bootstrap.selectStorageBackend` seam.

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
```

The same `src/` builds the extension: `scripts/build-extension.mjs` esbuild-bundles
`main.ts` → `dashboard.js` (one CSP-safe classic script), the stylesheet, and
`ext/background.ts`, then copies `config.json`/`lang` and merges the manifest. At
runtime `Bootstrap` feature-detects the extension (`platform/ext/webext.ts`) and
selects `ExtensionBackend` + `ExtensionAuthFlow`. Load `dist-ext/chrome/` unpacked
at `chrome://extensions` (or `dist-ext/firefox/manifest.json` via
`about:debugging`). Icons are still TODO before store submission.

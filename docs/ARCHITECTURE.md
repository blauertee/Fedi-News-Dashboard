# Code structure

This maps the directory layout onto the concepts in the [README](../README.md).
The guiding rule from the README holds everywhere: **app logic is identical
across targets; everything platform-specific lives behind two seams.**

```
public/                     Static assets served as-is (the dev surface)
  index.html                The shell; loads ./dist/main.js as an ES module
  styles/                   CSS only — one file per concern, composed by main.css
    base.css                Design tokens, reset, typography
    layout.css              App shell (sticky bar + content)
    tile-wall.css           Grid, tile, hover-enlarge, stable-layout rules
    skeleton.css            Skeleton first-paint placeholders
    discover.css            Discover slide-in panel
  dist/                     tsc output (git-ignored)

src/                        TypeScript only — compiled to native ES modules
  main.ts                   Entry point: find #app, start the App
  app/
    Bootstrap.ts            Composition root — THE ONLY place backends are chosen
    App.ts                  Lifecycle: bootstrap -> auth -> pipeline -> dashboard
    SettingsStore.ts        Loads/persists user settings (feed knobs) in PROFILE
  platform/                 The two seams (the only target-specific code)
    net/                    Network / transport facade
      NetBackend.ts         Interface + NetRequest/NetResponse
      FetchNetBackend.ts    Dev page + extension (plain fetch)
      CapacitorNetBackend.ts  Android (native HTTP) — stub
      ConcurrencyPool.ts    Bounded in-flight pool
      NetFacade.ts          Pool + auth injection + defaults (one entry point)
    storage/                Storage facade (tiers SECRET / PROFILE / CACHE)
      StorageBackend.ts     Interface + Tier
      DevIndexedDBBackend.ts  Dev page (page-origin IndexedDB) — implemented
      ExtensionBackend.ts   Browser extension — stub
      AndroidBackend.ts     Android (Keystore) — stub
      StorageFacade.ts      export/import profile, logout-wipe
  auth/
    Pkce.ts                 PKCE verifier/challenge
    OAuthClient.ts          Per-instance OAuth (register, authorize, exchange)
  mastodon/
    MastodonApi.ts          Thin client over the Mastodon endpoints used
  pipeline/                 The data pipeline (one class per stage)
    Pipeline.ts             Orchestrates the stages, emits NewsItems progressively
    OutletBaseline.ts       Welford rolling per-outlet stats
    stages/
      TimelineSource.ts     1. Pull Create + Announce
      Deduplicator.ts       2. Dedup by canonical URL, aggregate engagement
      ContentFilter.ts      3. Keep article | video
      MetadataEnricher.ts   4. Reverse fetch: JSON-LD > OG > IPTC; harvest raw tags
      TopicTagger.ts        5. Normalize tags → open topic set; feed co-occurrence
      Ranker.ts             6. z-score popularity + score
  topics/                   Open, learned topic vocabulary (no fixed taxonomy)
    TagNormalizer.ts        Raw tag → canonical camelCase TopicId (algorithmic)
    CooccurrenceStore.ts    Per-tag df + pairwise co-occurrence (tier CACHE)
    TopicStore.ts           Persisted topic tree + per-topic interest (tier PROFILE)
    TopicHierarchy.ts       Derive the tree by subsumption (seeded + emergent roots)
    TopicScorer.ts          idf-weighted + conditional per-topic interest score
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
    DiscoverPanel.ts        Discover UI
  domain/                   Plain data types (no behaviour)
    models.ts               NewsItem, MastodonStatus, Outlet, Engagement, ...
    taxonomy.ts             Topic types + seeded-but-open SEED_TOPIC_ROOTS
  config/
    settings.ts             Ranking + topic + feed + discovery knobs (defaults)
  util/
    url.ts                  Canonical URL, domain extraction, HTML escaping
    log.ts                  Logger facade over `tslog` (the one runtime dep)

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

## Build & run (Phase 1 dev page)

```bash
npm install        # typescript + tslog
npm run build      # tsc -> public/dist
npm run serve      # static server on :8080
```

Open the served page in a browser launched with web-security disabled so the
cross-origin calls in Phase 1 work (see the README's Phase-1 dev-surface note).
`npm run watch` recompiles on change. No bundler is involved — `tsc` emits native
ES modules and the page imports them directly.

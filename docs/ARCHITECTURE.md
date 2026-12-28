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
    tokens.css              Colours (light, dark), sizes, radii — change the look here
    base.css                Reset, typography, buttons, fields, focus
    masthead.css            Top line, bar with the tabs, list of editions, messages
    story.css               A story in all its forms, its menu, "Also in …"
    front-page.css          Views, contents list, end of a view, waiting and empty page, toast
    dialog.css              The common window and the small dialogs; settings.css: the settings
    interests.css           Interests: a topic, less, more
    setup.css               Sign-in and the setup checklist: one calm column
    new-tab.css             What a new tab has above the news, and its quieter top line (Firefox)
    video.css               The video player
    reading.css             The reading view
    phone.css               A phone held sideways: everything that is different there, in one place
    discover.css            Find news sources
  dist/                     tsc output (git-ignored)

src/                        TypeScript only — compiled to native ES modules
  main.ts                   Entry: load config + strings, find #app, start the App
  app/
    Bootstrap.ts            Composition root — THE ONLY place backends are chosen
    App.ts                  Lifecycle: auth -> front page; keeps the news pool filled (refreshes, other tabs)
    FrontPageController.ts  The front page in one tab: which edition, when another, what the user does
    NewTabStart.ts          The start block of a new tab: what it shows, what becomes of a click (main.ts puts it up)
    EditionDesk.ts          Makes editions: hands editionLogic all it asks for, stores the result
    SettingsController.ts   Reads what Settings shows, stores what it changes, says what follows
    NewsPool.ts             The news pool as data — the same in a tab and in the background
    ExplainSwitch.ts        "Explain the ranking" on or off (PROFILE, never exported)
    SettingsStore.ts        Loads/persists user settings (feed knobs) in PROFILE
    BlockedOutletStore.ts   Blocked outlet domains (PROFILE); hard feed filter
    StoryLanguageStore.ts   The languages stories may be in (PROFILE); null: all
    SharedPostsStore.ts     What to do with stories that were merely boosted (PROFILE)
    loadStoryGate.ts        Brings together what says who is a newsroom; PageGate: what the page leaves out
    OutletListStore.ts      Lists of outlets by role (PROFILE): main sources, those of the region, satire (SatireSources)
    HomeDesk.ts             Which section a story is in for this user: whose home news, whose region
    AppearanceStore.ts      Text size, light / dark (PROFILE); applied before the first paint
    SavedStore.ts           Saved stories (PROFILE, in the settings file)
    ReadHistoryStore.ts     What was read lately (CACHE): ticks, "What happened next"
    StorySteering.ts        More / less like this, nothing more from …: each with an exact way back
    LocaleStore.ts          The UI language choice (PROFILE)
    ProfileTransfer.ts      profile.json: export the portable PROFILE keys, strictly validate + apply a file
    version.ts              APP_VERSION (= package.json; written into profile files)
    DismissedStore.ts       Dismissed story URLs (CACHE, bounded): stay away in every tab
    patiently.ts            Ask again while there is no connection at all, for a page that waits (pure)
    FeedRefresher.ts        DOM-free: runs the pipeline on the recent window / a since_id delta / pages further back
    StatsUpdater.ts         Budgeted re-fetch of the stalest sharer statuses, re-scores known stories
    WallCacheStore.ts       Persists the news pool, last-refresh time + delta and older cursors to CACHE
    EditionStore.ts         Current and past editions with their pages, last seen, the user's place (CACHE)
    RefreshScheduler.ts     Refresh-when-due driver (shared timestamp, Web Lock, backoff)
    RefreshProtocol.ts      Cross-context lock name + broadcast message (tabs + the Firefox background)
    RefreshCycle.ts         One refresh (timeline delta + stats, save, broadcast) — tab and background alike —
                            and fillPool: completing the pool's time span in steps
    BackgroundPolicy.ts     Pure background scheduling rules: due, skips, back-off, next alarm
    BackgroundRefresher.ts  Background wake-up: decide, then run the cycle under lock + deadline
    HashtagFeature.ts       Followed hashtags, the page's side: what is read, the announcement, the settings' actions
    RequestBudget.ts        Per-tick API request allowance shared by the refresh steps
    PendingCardStore.ts     Link posts awaiting their preview card (bounded re-checks, then taken by their link)
    DiscoverController.ts   Discover glue: panel <-> discovery + following; built on first open
    DiscoverFlags.ts        CACHE flags: Discover auto-opened once / reopen after "Allow following"
    SourceSeeder.ts         Fill the pool from newly followed accounts' recent posts (budgeted)
  platform/                 The seams (the only target-specific code)
    ext/                    WebExtension surface
      webext.ts             Lazy, typed `browser.*`/`chrome.*` facade + isExtension()
      HostAccess.ts         The revocable "all websites" grant: check / request / onChange
      BrowserPages.ts       Are new tabs and the home page ours? Read from Firefox, never written
      WebSearch.ts          A search with the engine set in Firefox; does the end of a host name exist?
      TopSites.ts           The sites Firefox lists as visited most: permission, lists
      DataConsent.ts        Firefox's optional consent to send a town: its name to the place search, the weather's rough position
    native/                 Capacitor (Android) surface
      capacitor.ts          Lazy, typed `Capacitor.Plugins.*` facade + isNative()
      DeviceBars.ts         Clock, battery, buttons: legible on the app's colours, gone while a video plays
      pageUserAgent.ts      What the app says it is when it asks for an article: a browser on some phone
    back/
      BackKey.ts            Android's Back: one handler, and `firstThatApplies`
    open/                   Opening a story, leaving the app
      Opener.ts             open / openArticle: new tab (web) vs Chrome Custom Tab (Android)
      InAppReaderOpener.ts  Articles go to the app's own reading view, everything else out (Android)
      ReaderOpener.ts       Firefox desktop: articles in the browser's reader view, with a way out of its dead ends
      readable.ts           Has a page anything to show in the reader? (from its HTML; pure, linear time)
    video/                  What the video player's provider iframes can do per target
      EmbedSupport.ts       Dev page / file:// (origin as Referer or none), extension
                            (tab-scoped DNR session rule for YouTube's Referer), Android (a tighter
                            sandbox; none where a frame could reach the native bridge)
    files/                  Handing the user a file / picking one (profile backup)
      FileTransfer.ts       Blob + <a download> and <input type=file> (web); Android's "Save as …" (FileSaverPlugin.java)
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
    backgroundBase.ts       Toolbar button (to the open full page, else this new tab becomes it, else another tab) +
                            first-install tab (every build)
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
  reader/                   An article out of a publisher's page, as plain data — see "The reading view"
    ArticleReader.ts        Asks for the page when a story is opened, keeps the last few in memory; why there is none
    extract.ts              Readability on an inert copy, then headline, author, date, text; what isn't an article
    sanitize.ts             The allowlist: which elements and attributes become data, all else is left out (pure)
  pipeline/                 The data pipeline (one class per stage)
    Pipeline.ts             Orchestrates the stages, emits NewsItems progressively
    statusLinks.ts          Posts without a card: article link, headline and teaser from the post's HTML (pure)
    storyLanguage.ts        Which language a story is in: declared, else voted on (pure; see "The language of a story")
    languageDetector.ts     The language of a short text by its words and script (pure)
    sharers.ts              What the posts sharing a story say: followed or boosted, counts, a warning (pure)
    outletIdentity.ts       Who published an item (accounts + domain), and matching it against an outlet list
    VideoResolver.ts        Card + attachments + page video metadata → NewsItem.video
                            (embed allowlist, rebuilt player URLs, progressive files, what to
                            try when a file is gone; pure)
    OutletBaseline.ts       Ring-buffer stats: mean/variance + pool-shrink blend
    StoryClusterer.ts       Which items are obviously the same story (pure; see "Same story")
    followUps.ts            What happened next to a story the user has read (pure)
    outletName.ts           What an outlet calls itself: on its page, the card, its account — or its address
    OutletBaselineStore.ts  Per-outlet log-engagement ring buffers (tier CACHE)
    stages/
      TimelineSource.ts     1. Pull Create + Announce
      StatusListSource.ts   1'. Statuses fetched elsewhere (a new source's posts) through the same path
      Deduplicator.ts       2. Dedup by canonical URL, aggregate engagement
      ContentFilter.ts      3. Keep article | video (card, native video, or a link where no card will come)
      MetadataEnricher.ts   4. Reverse fetch: JSON-LD > OG > IPTC; harvest raw tags + og:video/VideoObject
      TopicTagger.ts        5. Tags → topics (spellings merged, rubrics dropped), else the headline's; count them
      StoryClassifier.ts    5b. NewsItem.section + flags: the two below, with the outlet looked up in the lists
      SectionClassifier.ts      Section from articleSection > breadcrumb > meta > URL > outlet > tags > topics (pure)
      StoryFlagger.ts           Opinion, satire, paywalled, live (pure)
      Ranker.ts             6. Normalized popularity + score (p+β·boost)·gate
  sources/                  Whose stories make the page — see "Whose stories" below
    sourceKind.ts           What an address says: whose site, kinds of site that have no news, archived copies (pure)
    pageClaim.ts            What a page, or its preview card, declares itself to be (pure)
    standing.ts             From evidence to a standing: trusted, probable, unknown, none (pure)
    SourceBook.ts           The evidence: who brought what, which accounts speak for a site (CACHE, fading)
    satireData.ts           Which outlets are satire: reads public/topics/satire.txt (TOPICS.md §12)
    gate.ts                 Which story of the pool the page leaves out, and why (pure)
    leftOut.ts              Whose stories those are, for the settings (pure)
  topics/                   Open topic vocabulary — see TOPICS.md
    tagText.ts              What a raw tag says: folding, publishers' wrapping, codes and rubrics (pure)
    EntityIndex.ts          The shipped dictionary (public/topics/topics.txt): spelling → concept, no request
    TopicLinker.ts          Tag → topic: dictionary, learned links, the user's corrections; re-links old ids
    TopicSpotter.ts         Topics a headline names, for stories nobody tagged (pure; TOPICS.md §10)
    TagNormalizer.ts        The linker as the tagger uses it; re-exports topicLabel
    topicNames.ts           topicLabel(id): a topic's name in the interface language (CACHE)
    tagStatistics.ts        What the counts say: vocabulary, house style, related topics, fading (pure)
    CooccurrenceStore.ts    df, pairs, outlets and spellings per topic (tier CACHE; batched, capped, fading)
    TopicStore.ts           Topic tree + per-topic affinity a∈[−1,1] + lock (PROFILE)
    TopicHierarchy.ts       The tree: topics in use under the broader topics the dictionary names
    TopicSplitStore.ts      "These are not the same" (PROFILE)
    TopicCatalog.ts         The topics as data for an interests list: names, kinds, aliases, related
    WikipediaLookup.ts      Optional, off: ask Wikipedia about unknown tags, within a daily budget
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
  hashtags/                 Following hashtags by what is read a lot — off until switched on; see HASHTAG-FOLLOW.md
    HashtagController.ts    Carries it out: the daily evaluation inside a refresh, follow / unfollow, whose account
    decide.ts               What to follow, what to give up (pure)
    evidence.ts             How sure is it that a topic interests the user? (pure)
    EvidenceLog.ts          Which stories were shown and opened, by zone of the page (CACHE; only while on)
    topicSource.ts          Topics ↔ hashtags: the only contact with topics/
    specificity.ts          Narrow enough? By the user's own pool and the dictionary (pure)
    supply.ts               Does the hashtag bring anything? Which stranger's post may pass (pure)
    PoolMemory.ts           Rubrics, stories a day (CACHE)
    TagGate.ts              Marks and checks what only a hashtag brought into the timeline
    HashtagStore.ts         What is followed, refused, to be announced (PROFILE, account-bound); state.ts: its shape
  startpage/                The jobs of a browser start page — see "Start page services" below
    services.ts             createStartPageServices(): the one place providers are chosen; refresh() for the cycle
    text.ts                 Tidying typed / remote short texts; ownFirst.ts: of towns found, the one at home first
    StartPagePrefs.ts       PROFILE: weather town, reader view, simple mode, what a new tab has above the news
    typedAddress.ts         Is what was typed an address, or something to search for? (pure)
    frequentSites.ts        The tiles: Firefox's own without the paid and the suggested ones (pure)
    SetupStore.ts           PROFILE (never exported): which setup steps are done or skipped on this device,
                            and whether the checklist is to be shown
    DueCache.ts             CACHE: last good value + last attempt; due after a TTL, later after a failure
    weather/                weather.ts (model, glance, grid; pure), WeatherProvider (interface),
                            OpenMeteoProvider, WeatherService; for the view behind the glance, pure:
                            forecastView.ts (parts of the day, days), outlook.ts (what the one
                            sentence says), localTime.ts (the place's own date and hour)
  explain/                  "Explain the ranking" (docs/SCORING.md §8): reads what the ranking returns, changes nothing
    record.ts               What an edition was composed from: the composer's trace and the ranking's lists of terms (pure)
    story.ts                Where a story stands, and among whom (pure)
    readout.ts              The few numbers on its picture, chosen by `explain.readout` in the config (pure)
    BoostLog.ts             CACHE: who boosted a post into the timeline; noted only while the switch is on
    origins.ts              Where a story's topics, section and language come from, asked again of what is kept
  ui/                       View layer (DOM only; no network/storage)
    FediLogin.ts            Sign-in screen: instance input -> OAuth handoff
    SetupView.ts            The setup checklist, in place of the news
    FrontPage.ts            Draws an edition as views; browser history, places, what is finished
    frontPageModel.ts       What the views show, the way from one to the next, times and names (pure)
    editionLogic.ts         Edition rules: compose the front page, when a new one is due (pure; see "Editions")
    editionPage.ts          An edition with copies of its stories: what is stored and drawn
    Masthead.ts             Date, list of editions, weather, tabs, update control
    StoryCard.ts            One story: lead, row, text only; menu, stub with Undo
    SlicedList.ts           The opened rest of a section, drawn bit by bit
    StoryReadout.ts         Its key numbers on the picture, and the line that explains them; termText.ts: words for terms
    Notice.ts               The one place for messages; never moves a story
    Toast.ts                The answer to an action, with Undo
    dialog.ts               The common window; in it: SavedDialog.ts (saved, recently read), WhyDialog.ts, …
    RankingPanel.ts         All numbers of one story, under "Why am I seeing this?"; RankingDialog.ts: the table of all
    overlays.ts             The browser's Back closes the dialog on top
    SettingsDialog.ts       Settings: the short window of simple mode, and the full one in pages
    formParts.ts            Rows, switches, choices and tick lists of settings and setup
    weatherPicker.ts        The town for the weather: search, matches, off; regionPicker.ts: the same for the region
    viewNames.ts            What the views are called: the user's country by its own name, a subject by the topic dictionary's
    WeatherDialog.ts        The view a click on the weather opens; weatherText.ts: its words, weatherSymbols.ts: its symbols
    BrowserPagesSettings.ts New tabs and the home page: what is set, and where to change it (setup too)
    StartBlock.ts           The top of a new tab: field, sites or the offer to show them
    NewTabHead.ts           Above the field, where a browser has its logo: date and weather
    StartBlockSettings.ts   The two switches for it (setup too)
    LanguageSettings.ts     "Languages of stories": the choice (setup too), how many that hides, and which
    SharedPostsSettings.ts  "Shared posts (boosts)": the three choices (setup too)
    LeftOutSettings.ts      "What isn't shown": which accounts and websites are missing, and why
    HashtagSettings.ts      "Follow topics automatically": the switch, what is followed and why; hashtagText.ts: its words
    ExposureWatcher.ts      Which stories were really looked at (half of it, a second, in a tab on show)
    InterestsDialog.ts      Topics as a list, a step less or more
    icons.ts                The few line icons
    ProfileTransferSection.ts  Settings block: save / load the profile file, confirmation dialog
    LogoutDialog.ts         Logout confirm: keep the profile on this device, or wipe it
    VideoPlayerDialog.ts    Video player (modal, outside the edition): build, play, tear down
    ReadingView.ts          The reading view: bar, text, or why there is none; articleDom.ts: elements from the data
    phone.ts                Says on <html> whether the screen is a phone's held sideways (`data-short`)
    watchQueue.ts           "Watch all": the finite, user-started queue as a pure state machine
    plainStatus.ts          Errors / offline / signed out in plain words, and what to do; technical text behind it
    dom.ts                  el(): build small DOM pieces without innerHTML
    statusText.ts           Error kind → technical message + action
    DiscoverPanel.ts        Find news sources: filters, search, streamed rows, Follow / Follow all
  domain/                   Plain data types (no behaviour)
    models.ts               NewsItem, MastodonStatus, Outlet, Engagement, ...
    terms.ts                What a number is made of: named terms and checks; `total` works them out
    taxonomy.ts             Topic types + seeded-but-open TOPIC_ROOTS (TOPICS.md §3.4)
  config/
    Config.ts               AppConfig + DEFAULT_CONFIG; loads public/config.json
    settings.ts             Knob type interfaces (values live in config.json)
    topicsConfig.ts, hashtagConfig.ts, languageConfig.ts, sourcesConfig.ts, regionConfig.ts, readerConfig.ts  The large
                            slices, with their defaults
  lang/
    Strings.ts              Strings type + loader for public/lang/<locale>.json;
                            format / plural / Intl number, clock, day, list
    locale.ts               Locale choice: stored choice > browser languages > default
    countries.ts            Countries by the browser's own data (Intl): their names, the one a language says
  util/
    url.ts                  Canonical URL, domain extraction, HTML escaping
    log.ts                  Logger facade over `tslog` (the one runtime dep)
    merge.ts                Deep-merge helper (config + locale layering)
    age.ts                  isOlderThan(iso, ms) — how long the pool keeps a story
    attempt.ts              Do something on the side whose failure must not disturb the page
    days.ts, hash.ts        The number of a day; a short hash
    breath.ts               Long work in slices, so that a slow computer can react in between
    debug.ts                Dev-only introspection hook (window.__fedi); inert in prod

scripts/
  build-standalone.mjs      Bundle to one portable file:// HTML
  build-extension.mjs       Bundle to an MV3 extension per browser (make extension)
  build-android.mjs         Bundle for the Android app: dist-android/www (make android)
  sign-firefox.mjs          Mozilla unlisted signing: build, lint, source zip, repro check, submit (make ext-sign)
  gen-icons.mjs             Render public/icons/icon-*.png from icon.svg (run after editing the SVG)
  debug.mjs                 Dependency-free CLI to inspect a running page over CDP
  scoring*.test.mjs         Property + golden tests for the scoring model (npm test)
  refresh.test.mjs          Refresh safety tests over a fake NetBackend (npm test)
  background.test.mjs       Background scheduling rules + BackgroundRefresher over a fake instance (npm test)
  wall.test.mjs             The news pool, load-older paging, error kinds, messages (npm test)
  hashtags.test.mjs         Followed hashtags: evidence, names, breadth and supply on real tags, the gate through the
                            pipeline, the controller's whole life, simulated users (npm test; takes a minute)
  hashtags.sim.mjs          Those users; dev/hashtag-sim.mjs prints them at length, hashtags.table.mjs the real tags
  front-page.test.mjs       Views, names and times, stores, exact undo, the desk, follow-ups (npm test)
  edition.test.mjs          Editions: composing, every cap, when a new one is due, EditionStore (npm test)
  lead.test.mjs             What leads, and what stands large in a section, on made-up follow lists; forms of article on
                            labelled public headlines (npm test)
  region.test.mjs           The user's region and country: a village, Wikidata and its bad days, which stories are from
                            there, the sections with and without one (npm test)
  settings.test.mjs         A setting changed right before its window closes: nothing lost, nothing waits (npm test)
  explain.test.mjs          The explanation: same editions with and without, exact sums, every reason (npm test)
  cluster.test.mjs          Same story: no wrong merge on labelled real headlines, every rule, compose() (npm test)
  profile.test.mjs          Profile export/import: round trip, no secrets, every refusal (npm test)
  video.test.mjs            Video resolver (providers, hostile HTML, ids), classification (npm test)
  video.fixtures.mjs        Its tables — shared with the browser check (real DOMParser)
  regression.test.mjs       One reproducing test per defect found in review (npm test)
  startpage.test.mjs        Weather, setup, export, plain messages, the toolbar button (npm test)
  new-tab.test.mjs          The new tab's start block: address or search, which sites, what is asked and when, what is
                            stored (npm test)
  weather.test.mjs          The weather view: real answers, clock changes, another time zone, every rule of the
                            sentence in both languages, every weather code, the cache (npm test)
  queue-opener.test.mjs     The watch queue's rules; openers, reader fallback, readability (npm test)
  reader.test.mjs           The allowlist against hostile markup, extraction, every way a page can fail, that it is asked for
                            once and without a trace (npm test); reader.fixtures.mjs: its cases — shared with the browser check
  android.test.mjs          What stands in for the browser on Android: requests, Back, sign-in, files, players, bars (npm test)
  fixtures/startpage/       Real Open-Meteo answers
  discover.test.mjs         Discover: providers, caching, profiles, follow-then-list, seeding, scopes (npm test)
  supply.test.mjs           Posts without a card, short links, filling the time span, tiny counts (npm test)
  satire.test.mjs           Satire: the data and its rules, who overrides whom, from an unmarked account to the page (npm test)
  sections.test.mjs         Sections (accuracy on hand-labelled real stories; the same day read in three countries), flags,
                            outlet lists (npm test)
  language.test.mjs         The language of stories on 520 hand-labelled ones, which sign counts, pages not opened, no
                            other language in any block or count (npm test)
  sources.test.mjs          Whose stories: addresses, pages, accounts, standings, the gate and its setting through the
                            pipeline, warned media, the lead rule, an unfinished first edition (npm test)
  topics.test.mjs           Topics on 1480 real stories: merges, look-alikes, noise, the tree, lookup, splits (npm test)
  topics-text.test.mjs      Topics read out of 1025 real headlines: precision, coverage, traps, counting, the pipeline (npm test)
  minidom.mjs               Just enough DOMParser for the page harvester in node tests
  fakeidb.mjs               Just enough IndexedDB (transactions, abort) for the storage backends in node tests
  fixtures/discover/        A trimmed real Wikidata answer + Mastodon account / relationship answers
  fixtures/supply/          Real outlet posts without a card; 370 real articles' section metadata, hand-labelled
  fixtures/cluster/         816 real headlines of 28 outlets, labelled by hand: same story / different / related;
                            made-up look-alikes: two events in the same words
  fixtures/lead/            135 public articles, labelled by hand: report, interview, feature, digest
  fixtures/language/        520 real stories with what declares their language, labelled by hand
  fixtures/topics/          Tags of real stories, labelled headlines, hand labels, one real Wikipedia answer
  fixtures/hashtags/        40 real hashtags as mastodon.social answered; hashtags and tags of 2024 real stories
  dev/topics/               Rebuild public/topics/topics.txt: collect.mjs → resolve.mjs → build.mjs → places.mjs (which
                            country what belongs to); curated.mjs by hand; satire.mjs: satire.txt
  dev/                      CDP helpers: shot/extshot screenshots, verify-front-page / verify-i18n /
                            verify-profile browser checks (all through cdp.mjs's muted launcher);
                            front-page.fixtures.mjs: the made-up pool, fake server and clock they share;
                            front-page-perf.mjs: the extension page with a throttled CPU, measured;
                            real-pool.mjs + front-page-shots.mjs: cached real posts as a pool, photographed;
                            verify-video (video view, player, every provider; dev page + Chrome ext);
                            verify-discover.mjs: the Discover panel against a stubbed network;
                            marionette.mjs + verify-firefox.mjs (--video): the same for a real Firefox;
                            verify-profile-firefox.mjs: the profile file saved and loaded in the add-on;
                            verify-start-page.mjs: weather, reader view, queue in a real Firefox;
                            verify-browser-pages.mjs: installing, new tabs, home page, restart;
                            verify-new-tab.mjs: what a new tab shows, and the update to it (both: installed-addon.mjs);
                            verify-top-sites.mjs: its sites beside those of Firefox's own new tab (top-sites-world.mjs);
                            verify-region-firefox.mjs: setting a region in a real Firefox, with its question and a slow Wikidata;
                            verify-weather.mjs: the weather view in every window, text size and theme;
                            verify-explain.mjs: "Explain the ranking" on, looked at, off;
                            verify-bg-firefox.mjs: the background refresh against a stub instance;
                            android-page.mjs: the Android bundle in a phone's shape, with a stand-in for the bridge;
                            verify-phone.mjs: its layout, turning, Back, sign-in; verify-reader.mjs: the reading view;
                            video-wall.mjs: the real videos both use;
                            discover-live.mjs: read-only live run of Wikidata + home-server lookups;
                            wikidata-classes.mjs: regenerate `discovery.wikidata.classes`;
                            edition-stats.mjs: compose an edition from a saved pool and print it;
                            cluster-stats.mjs: the stories found in a saved pool, their scores, the near misses

tools/web-ext/              Mozilla's web-ext, pinned with its own lockfile (lint/sign only)
release/firefox-versions.json  Every version sent to Mozilla (each number is accepted once)
public/icons/               App icon: icon.svg (source) + generated PNG sizes

public/ext/                 Extension shell + manifests (copied/merged by the build)
  dashboard.html            Extension page shell (external bundle, CSP-safe)
  newtab.html               The same for new tabs and the home page (Firefox only): `data-page="newtab"`
  manifest.base.json        Shared MV3 manifest (icons, permissions);
                            per-browser overrides deep-merged on top
  manifest.chrome.json      Chrome: service_worker background
  manifest.firefox.json     Firefox: scripts background, + alarms/idle (added to the base's
                            permissions), gecko id + min version, data
                            collection declaration, toolbar placement, new-tab + home page,
                            search, and the optional permissions to read these two and the most visited sites

android/                    The native project (Capacitor), committed; web assets are copied in by the build
  app/src/main/java/…       MainActivity (no cookie jar, no app name for websites), FileSaverPlugin ("Save as …")

public/vendor/              Checked-in browser code
  tslog/                    Vendored `tslog` ESM for the no-bundler dev page; mapped from "tslog" via the
                            index.html import map (bundled targets use node_modules)
  readability/              Mozilla's Readability as published, with licence and checksum; shipped with the Android app only
```

## The two rules that keep it portable

1. **Never call `fetch` or a concrete store directly from app code.** Go through
   `NetFacade` / `StorageFacade`. A new target is a new backend behind a seam,
   selected in `app/Bootstrap.ts` — never a rewrite.
2. **Keep the layers one-directional.** `ui` depends on `pipeline`/`domain`;
   `pipeline` depends on `topics`/`platform`/`domain`;
   `topics`/`discovery`/`auth`/`mastodon` depend on `platform` + `domain`; `sources` stands
   beside `pipeline` (each uses pure functions of the other); `hashtags` uses
   all of these (and the stores in `app` it reads) and is used only by `app` and, for its
   types and words, `ui`;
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
`i18n.defaultLocale`) → `loadStrings(locale)`, along with the topics' names
(`topics/topicNames`, CACHE — not the dictionary) and the look (`app/AppearanceStore`)
→ `new App(root, platform, choice)`.
`App.applyShellStrings` sets `<html lang>` and the title; the language
selects (login screen, Settings — `ui/languagePicker.ts`, names from
`Intl.DisplayNames`) store a new choice and reload.

These are the one allowed exception to the one-directional layering rule: like
the logger, any layer may read config/strings. **No new hard-coded parameter or
string may be added to class logic** — see [`AGENTS.md`](../AGENTS.md) for the
mandatory procedure.

## What the front page reads from an item

Beyond title, picture and score, a `NewsItem` says what kind of story it is and
whose. All of it is set in the pipeline, so a tab and the background produce the
same items (`NewsPool` just carries them).

- **`section`** — `national | world | region`, or a **subject**: one of the eleven roots of the topic tree
  that readers look for under their own name, from `business` to `sports` (`SECTION_IDS` in `domain/models.ts`,
  `TOPIC_ROOTS` in `domain/taxonomy.ts`); or absent: where the story belongs *for this user* (next
  section). Which of them an edition has is another matter ("Editions"). It follows from **`filed`**, what the story
  says of itself: first what its publisher calls it, then what it is about.

  *The publisher's rubric.* `SectionClassifier` asks, in
  this order, JSON-LD `articleSection`, the breadcrumb, section meta tags, the
  URL's directories, and finally tags and headline words;
  the first clear answer wins. One label is doubted: outlets file the business side of
  anything under "Wirtschaft", so keywords that all name another section win over it
  (`contestedSections`). A story that says nothing gets the rubric of nearly all others of its
  outlet, which is learned (`SourceBook.usualSection`: 90 % of at least eight), so there is none for
  netzpolitik.org, half technology and half politics. Until 0.9.3 the app came with 21 such defaults. Without
  them 11 of 2444 stories of German pools stand elsewhere or nowhere, all of heise.de, which writes about
  other things too; in five languages 36 of 3896. Most outlets with one subject say so on every page.
  Three kinds of rubric say little by themselves. "Politik" is settled by whom and what tags and
  headline name. Crime, courts, accidents, disasters and the weather (`newsLabels`) are **news, not
  culture**: of the country the places named are in, else as below. And mixed bags such as
  "Panorama" (`mixedLabels`) say nothing: what the story is about decides, unless that is a crime, a disaster or a war, too;
  else a place.
  The word lists in `pipeline.sectionClassifier` hold **rubrics and other vocabulary, no names of places
  or people**: those are looked up in the topic dictionary ([TOPICS.md](TOPICS.md) §11). Nor does any setting name a root of the
  topic tree: which subjects there are, which rubric covers which, and which are news of a country stands in
  `domain/taxonomy.ts` alone (`sections.test.mjs` checks it).

  *The story's topics* do two things, and nothing else. They **make a rubric more precise** that is broader than a
  section: "Wissen" is health or technology if most of the story's topics lie there, else science
  (`sectionOfRubric`). And they **place a story nobody has filed** (`sectionByTopics`): under the root they agree on. *One
  incidental topic must not decide* ("Deutsche Bahn", one of eight on an essay about parents), so they vote (`pipeline.sectionClassifier.topicVotes`). A
  topic the headline names counts three times one that is only a tag; the four roots below stand together, as they lead to the same
  place; the strongest side needs a third of the votes, or two topics with an eighth of them and no other side close to it. Of two equal
  subjects neither wins. A company or a product alone names no section (`TopicRoot.byIndustry`). Four roots are looked for under a country — politics,
  justice, conflict, disaster (`TopicRoot.byCountry`) —, so such a story is home news or the world's: by the
  countries its headline names, else those its tags name; it is at home for whoever lives in one
  of them. If the headline names only one abroad and the teaser a *place* in the outlet's own, it is home news, too: a nurse is deported to
  Iraq, from Schleswig-Holstein. (Not for wars and disasters, `isEvent`.)

  Where no topic decides, **words** may still tell that something happened (`isNewsByWords`): the government or an election in the headline
  ([TOPICS.md](TOPICS.md) §10.3), a crime, an accident, politics in the teaser's first sentence. That is enough for a country, and for nothing else: as a
  subject such words are right in two of three cases.

  And where nothing says what a story is about, but its outlet has it among its **local news** (`localLabels`: a folder `/lokales/` or `/region/`, a
  rubric "Region"), it is news of that outlet's country: home news to who lives there (`localNews`). To anybody abroad it is somebody else's village, and no news
  of the world; it stays without a section. If it is the user's own region, the regional section goes before that. On the cached
  timelines that are 135 different stories, nearly all of two local papers. Of 80 judged blind, mixed with 40 that stayed, by one person: 20 an event or a matter of the country, 50 acceptable (life in
  a town: a Christmas market, an anniversary), 10 wrong (emigrants telling of San Diego). So most of them are of little interest elsewhere, and they mustn't crowd out the
  others: one that a single newsroom has counts `section.localFactor` (0.7) of its personal score, never leads the page and is never the
  big picture (`NOT_LOCAL`). In those timelines none is in the first row, 1 of 268 among the nine a section shows; half stand in its last fifth. For somebody who follows
  two local papers and three national outlets it is 3 of 135 places shown at first.

  `filed.by` (`tags`, `topics`, `words`, `local`) notes that no publisher filed the story: where several
  newsrooms report an event, one's rubric goes before what the topics of all the others come to; and a place of the
  user's region goes before that, too.

  *Whose news, if headline and tags don't say?* (`whoseNews`.) Of the country the **teaser** names — a German outlet's "Attacks before
  the truce" is about Ukraine; only places and politics count there, not the nationality of a witness. Else of
  the outlet's own, by its address (`countryOfOutlet`). Services that pass on what others publish like endings that complete a word: `youtu.be`
  is not Belgian, `redd.it` not Italian. So an ending counts only if the story is in the language mostly spoken there, or its page has declared itself
  an article (La Presse writes French under `.ca`); never at a bridge, an archive, a shortener or a network the app knows as such for other
  reasons. There is no list of hosts for this. Only two *endings* joined those that everybody uses (`genericTlds`: `.ms`, `.gy`). An English link
  under `.ms` would pass otherwise: English is spoken on Montserrat. Many have none (`npr.org`, `netzpolitik.org`): then the outlet's **language** is noted instead
  (`filed.language`), and the story is home news where most people speak it. So npr.org is news from abroad in Germany, and netzpolitik.org isn't.
  The same goes for a story its page calls "Politik" and no more (`openPolitics`). And the last thing asked of a story
  nothing else places: a headline that names places of **two countries or more** is about what is between them
  (`sectionBetween`: "Poland welcomes Germany's new rules at the border"), unless it names a subject beside them, or
  nothing but countries — that is a match.

  These rules place, or place better, 112 of 7272 different stories of the cached timelines. Read one by one, for a reader in
  Germany: 84 rightly, 19 acceptably, 9 wrongly. Of 201 places such stories (politics, crime, war, disasters) had under "More news" in 134 editions 1 is
  left. (Counted for 0.9.6 before the topics had to agree.) Three rules were tried and left out, as they cost more than they won: a single country in a headline that says something
  else as well ("From Ulm to California": a local paper's series on emigrants); an outlet's habit of writing about its own
  country, with the language in place of the address (npr.org writes about football, too); a rubric's word at the head of a headline
  ("Unwetter: …"), which is 1 story in 1154. What stays under "More news" ("Vermischtes" in German) has no topic at all, or one the dictionary files nowhere.

  **How good is that?** On 160 stories no rule had seen, filed by topics or words alone and labelled before looking, 81 % were
  right, 6 % acceptable, **13 % wrong**; the rules before put 16 % of those they placed wrongly and left 29 of the 160 out. On all 644 such stories labelled so
  far, most of which the rules were made with, it is 7 % (12 % before): that flatters them. The mistakes left are no longer one kind: a tag beside the point
  that is the only one, a picture in the headline ("an escape like in a film" is culture), a timeless piece that passes for news of a country. No
  threshold parts them from the others; a stricter one lost two or three right stories for each wrong one.
  Of 1070 stories without a section 122 have one now, and 97 lost one that rested on a doubtful topic. "More news" is about as long as before.

  No answer beats a wrong one: 91 % of the 370 hand-labelled stories in `fixtures/supply` get a
  section, 96 % of those a right one; `sections.test.mjs` holds the line. Without the topics it was 75 % and 97 %:
  they place 31 stories more, 27 of them rightly. On 160 stories drawn from three sets of real timelines and judged blind (would a
  reader look for it there?), 82 % of those placed were right, 16 % acceptable, 3 % wrong; 24 % had no
  section, of which 15 of 41 rightly.
- **`flags`** — `{ opinion?, satire?, paywalled?, live?, form? }` (`StoryFlagger`,
  `pipeline.storyFlagger`), each only there if something says so. They don't touch the ranking;
  they are there to keep such stories out of the top block and from being a big picture
  (`BIG_STORY_RULES` in `ui/editionLogic`). A live format, and what has a `form` — an interview, a
  feature, an appeal, a digest: anything but the report of an event —, may be in the top block. Two forms are apart. A headline that is a quote and nothing
  else but a kicker (`statement`: "Criticism of X: “He never talks about home”") is an interview or a portrait nine times in ten, but it doesn't say so; it counts as
  one unless two newsrooms have the event. And a **plea** (`plea`) is no story at all: an outlet asks for subscribers, members or donations for itself, or tells of its own
  members or missing money. It is not in the top block, no big picture, not among the videos, and waits behind the line at the end of its section. There are two kinds:
  - *A post*, mostly a clip, with no article behind it (`statusLinks.isPlea`, by the words of `pleaPatterns`; a clip that links to such a page never gets in, `isAppeal`). The
    words address the reader at the beginning of a sentence, so "Germany supports us" isn't one. Of 4004 cached posts without an article 22 are caught, all of them read, none of them news.
  - *A page of the outlet* (`stages/ownAdvert`, by `storyFlagger.ownAdvert`). Only headline and teaser as the site itself wrote them count (its page, its card, or a post by its own
    account), never what somebody who shares it adds. A page speaks for the site it is on, so "we need your donation" there is the outlet's own; so is a headline that has the outlet's name
    in it, next to its club, its subscription or "needs your support". What is in quotation marks somebody else said, and a site that carries what others publish (`carrierHosts`) speaks for nobody.
    An appeal for a charity, a party's donations, a club's members name that one, and stay news. Of 11,209 cached pages 9 are caught, all of them read, none of them news. What
    gets through asks without such words: a present for subscribers, a year in numbers. Pages that are nothing but the form (`/abo`, `/subscribe`, `/donate`) are no stories at all (`noNewsAddresses.appeal`).
  `paywalled` goes by what the page declares. spiegel.de declares every one of its articles
  not free, so that claim is ignored (`paywallClaimIgnoredHosts`) and only the mark its pages
  carry for subscriber stories counts; without its page a Spiegel story passes for free.
- **`claim`** — what the page declared itself to be: `news | article | page`, or absent if
  nobody could read it and its card says nothing either (`sources/pageClaim`).
- **`publishedAt`** — when the article came out, by its page's or its card's word. A story's age
  counts from it (`util/age.cameOutAt`), so that an old article shared again isn't news. Where it is missing the post's date counts (one story in five).
- **`sensitive`** — a post that shares it hides its picture or carries a content warning, and
  no followed account posted it without. The page shows such a story without its picture, never
  large and never among the videos.
- **Outlet identity** — `outletDomain` (host without `www.`) and
  `sharers[id].acct` (`user@instance` of the account that posted it, for a boost
  the original author). `outletIdentity(item)` gives both, `matchesOutlet(identity,
  ids)` compares them with a list: an account id matches exactly, a domain also
  covers its subdomains.
- **Outlet lists** (`app/OutletListStore`, PROFILE, in the profile file) —
  `primarySources(storage)` (order = preference), `regionalOutlets(storage)` — the user's own
  word for outlets of the user's region; the app names none — and
  `SatireSources` (next point).
  The lists are read at the start of every pipeline run; `StatsUpdater` and, before every
  edition, `EditionDesk` apply later changes to stories already in the pool (`applyOutletLists`).
- **Satire** is invented, and to a reader who doesn't doubt it nothing on the page could do more harm. Satire
  outlets play newspapers, profile and pages included ("Ehrliche Nachrichten – unabhängig, schnell"; JSON-LD
  `NewsArticle`), so nothing they say gives them away. The app is therefore shipped with **data from an open database**:
  the outlets Wikidata has as satire, 140 with 147 domains and 4 accounts (`public/topics/satire.txt`,
  `sources/satireData`), read from there when the topic dictionary is built, by rules and without a name chosen by
  hand ([TOPICS.md](TOPICS.md) §12). Nobody is asked while the page is in use. `isSatire` (`StoryClassifier`) goes by, in this order:
  1. *Somebody says it is none*: unticked under *Settings → Sources → Main sources and satire*. That goes before everything else.
  2. *The site* is known: by that data, by the catalogue Discover has stored (the same, more recent), or ticked there.
  3. *The account* that posted it is, by the same, or speaks for such a site (`SourceBook.voiceOf`) — unless the
     site's own account posted the story as well: a joker passing on a newspaper's article doesn't make that a joke.
  4. *The page* says so after all (JSON-LD `SatiricalArticle`, a rubric "Satire").

  **What becomes of it** (`editionLogic`): it says "Satire" beside the outlet's name; it stands under *More news*
  and nowhere else — not on the overview, in no section, not among the videos —, never large; it counts as no newsroom, and a
  joke about an event is none of its reports ("Also in …"). Its section's list with the label would have been
  possible, too; but under "Germany", between two real stories, a label is quickly overlooked. For a pool with two satire accounts among six, five
  editions: before, up to two inventions on the overview of four of them, others under the country's name, one the big picture of *Science*;
  now all 31 under *More news*. `satire.test.mjs` holds that, from the raw timeline to the edition.

  **What it doesn't cover**: outlets Wikidata doesn't have (of the 17 websites the app used to list, one); satire
  shows that are a page of their broadcaster's website (heute-show, extra 3), unless Discover or somebody marks their account; what was founded
  after the last build. And Wikidata calls some satirical that also report, Le Canard enchaîné and Private Eye among
  them: for these there is the way to say no.
- **`outletName`** — what the outlet calls itself (`pipeline/outletName`): of `og:site_name`, the
  publisher in the JSON-LD and the card's name the first that fits its address ("Kölner Stadt-Anzeiger",
  ksta.de); else an account called exactly like the site ("taz", "NDR"); else the address, tidied. A
  name that doesn't fit comes last, as programmes ("Die Nachrichten" for deutschlandfunk.de), software ("Blogger") and
  companies stand there, too. That replaces 45 names written by hand. Checked on 221 sites of the cached pools and
  667 of all cached posts and pages: on 47 sites another name than before, most of them better ("Quanta Magazine" for
  "Quantamagazine"). Worse: "netzpolitik" without its ".org" if only its staff, not its account, is
  followed; "Youtube" for a link without a card. Outlets in capitals stay in capitals ("DER SPIEGEL").

- **`lang`** — the language of headline and teaser (next section); absent when it
  couldn't be determined.

### Where the user is at home

Two sections depend on who is reading: a country's own affairs are home news to some and the
world to others, and "from the region" means nothing without saying which. A story therefore only
notes what it says of itself, once, in the pipeline — `filed` (its section, and the country if the
section rests on one: an Austrian paper's "Inland" is `{ national, AT }`) and `near` (the places of the
region it names) —, and `HomeDesk.settleSections` works `section` out from that for every edition.
Moving house, or opening the same news in Vienna and in Berlin, needs no story to be read again.

**The country** is that of the region, if one is set; else of the town the weather is for (the place
search names it, `Intl` knows its code); else the one most followed outlets are from, by their
addresses (`home.minShare`); else the one the browser's language says (`de-AT`), or is mostly spoken
in. The outlets go before the browser, since many people here use an English one. The section and its tab
bear the country's own name, from `Intl.DisplayNames` (`ui/viewNames`, the only place that reads those
texts); an edition keeps the country it was made for, and one that doesn't know it says "Home news".

**The user's region** is the first-level unit below the country — a Land, a canton, a région — that
their town is in. **Without one there is no regional section**, no tab, and nobody is asked
anything: a page's "Regional" says nothing if it is somebody else's region. Such stories stand
wherever else their labels and places put them, or nowhere.

*Setting it.* The user types a town or village (setup, or Settings → *Sources* → *Your region*; the
weather's town stands there already) and confirms what was found. `RegionFinder` asks Open-Meteo's
place search, which has GeoNames' data: it knows villages without a number of inhabitants, and gives the
unit *and its GeoNames number*, the same in every language. Wikidata has that number as well (P1566), so
**no name is ever compared to find the region**, and none is written down in the app. The setting
(`homeRegion`: town, unit, country, number) is PROFILE and moves with the settings file.
Weather and region are two settings on purpose: the weather keeps no more than a rounded
position, may be off, or be for somewhere else. The service lists namesakes in an order of its own (for "Bamberg" the
one in South Carolina first), so a town called exactly so in the country of the user's language goes to the top — if it is among the
matches at all: 50 are asked for (`askMatches`, and `askPlaces` for the weather), 8 and 5 offered.

*Its places.* The topic dictionary knows some 550 places, a handful in each Land; local news is about
the others. So `GazetteerClient` fetches the region's places once from Wikidata (CC0): whatever lies in
it, directly or not (P131), has inhabitants (P1082) and an article in three Wikipedias, with its German
and English names, the best known 3500 at most; then which of these names are also a surname, an
ambiguous word or a place elsewhere. (The main village of a municipality often has an item of its own, with the same
name; lying in it, it is no place elsewhere.) That is 130 names (3 KB) for a small Land, 3500 (87 KB) for the largest;
3 to 7 requests and 2 to 40 seconds, up to a minute for Bavaria. They are kept in CACHE for half a
year. The query service was reached 45 times in half an hour for nine regions and refused once
(502); large regions come near its limit of 60 seconds, and then it sends half an answer with "200 OK", or an
error (500), as for Bavaria, whose places took 65 seconds in all on 27 December 2026 (`scripts/fixtures/region` has the answers). So
every row is checked, a broken or empty answer counts as none, and the second try goes by the official
subdivisions (P150), which is quicker and finds 88 to 100 % of the same. All questions together get two
and a half minutes (`region.gazetteer.maxRunMs`). If all fails the region holds with what the dictionary
has, and a refresh cycle asks again after an hour. That cycle waits for the answer only at its very end,
when the news are stored and the other tabs told, so a slow service never makes them late. As the number of the region says
roughly where somebody lives, Firefox's consent for the location is needed for it, too (`RegionService.needsConsent`).

*Seeing it.* Closing the settings makes a new edition, usually before the names are there — and without them a large
region has next to no stories (the table below). A page being looked at never changes by itself, so it says
that the region is still being set up (`FrontPageController.sayRegion`), and offers the edition with the names once they have come;
a tab in the background, or the next one opened, simply has it. The same when they come with a later refresh, also one of the
background: the edition made without them is outdated (`onRegionPlaces`). With all names there and still fewer stories
than a section takes (`ui.edition.section.minStories`, those in the overview not counted), the page says that, and what helps, until the next step. All of this follows from what is
stored and what is on the page — a region set, its names there or not, a section for it or none —, so a reload and a new tab say the same. Only that there are too few stories is
said once per edition on a device (`EditionStore.saveRegionTold`, noted when somebody could see it): nothing can be done about it at once, and it would stand there on each new tab for days. What a section takes
always stands in the region's window in the settings. If the browser hasn't been asked yet whether the names may be fetched, the page asks for that instead.

*Is a story from there?* (`region/regionMatcher`; pure.) A name counts if it is written like one and
means the place: what the dictionary takes the word for goes first (Sachsen-Anhalt isn't Sachsen),
and a name that is doubtful — "Wald", "Mitte", "Neustadt" — needs a second sign.

| Sign | A story is from the region if |
|---|---|
| Headline | it names a place, or its adjective ("Innsbrucker"), that isn't doubtful; or a doubtful one beside another place |
| Address | a folder is called like a place, under the same condition |
| Tags | they name two places, or one that the teaser names, too. A single tag isn't enough: papers tag national politics "Berlin" |
| Outlet | it is from the region *and* the page calls the story local (`localLabels`), whatever the headline says; a doubtful name or a single tag is enough then |

An outlet is from the region if the user says so (*Outlets from your region*), or **if its own local
pages show it**: they name well-known towns of the region, or many different places of it
(`homeMinPlaces`), and hardly any elsewhere. One village won't do, however often it is named: it
may have a namesake in the next Land, and for a while a paper from the one passed for one from the other. The marks
are left for the first day, when an outlet has shown little, and for sites whose pages never say
"local". Sport stays under sport (a town is a team there), and what the page files under "abroad" there.

*Measured* on 2057 German stories of 7½ days (22 outlets), with hand labels: which of them
would somebody living there look for under this heading?

| Land | labelled | dictionary only | with its places from Wikidata |
|---|---|---|---|
| Berlin (a city) | 169, 36 of them regional | right 83 %, found 83 % | right 82 %, found 86 % |
| Baden-Württemberg (large; with local papers) | 216, 142 | 64 %, **5 %** | 95 %, **97 %** |
| Saxony (smaller; one local site) | 105, 45 | 95 %, 93 % | 95 %, 93 % |
| North Rhine-Westphalia, looked at after the rules were made | 90 of the 119 found, 29 others | | 94 %; none missed among the others |
| Bavaria, the same | all 82 found, 70 others | | 98 %, 98 % |

The first three made the rules, so they flatter them. The last two were to check them, and found two
faults: a village with a namesake, and a national broadcaster with a page for every Land. Their figures are from
after that repair, so they aren't quite unseen either. **Known
mistakes:** the capital, where "Berlin" stands for the federal government or for where the reporter
sat; the courts in Karlsruhe; a column about a ruling; a district called like a word. **Known gaps:** a
local story with no place in headline, address or tags from an outlet that isn't known to be from
there; states abroad whose places Wikidata has only in other languages.

*Coarse or fine?* A Land is large: "from Bavaria" is little to somebody in one of its villages. It
works because the section fills with what the *followed* sources write, and a local paper writes about its
district. The next smaller unit (the Landkreis) is in the same chain of P131 and could be a second
setting; nobody needs it as long as those sources are few.

The reason stands in the explanation of the ranking ("the headline names “…”, a place in your region").

*And an event several outlets report?* (`editionLogic.isEventRegional`.) It takes more than one of them having it under its region:
regional papers and broadcasters file there whatever their readers should know. Advice of the European Central Bank opened the section for Bavaria because one
of its reports stood under `/nachrichten/bayern/`. So where the reports' own sections would make an event regional, it is only
if one of them **names a place of the region** in headline, tags or teaser (else `regional.filedOnly`), or most of the outlets have it there. "Fine for a tomato
thrown at Söder", filed at the same address, stays: its teaser names Upper Bavaria. The rule can only take events out, and among those 2057 stories
and the cached timelines it touches none: the table holds for every Land. Three events that wrongly passed for Saxony's went with a repair ("Sachsen-Anhalts" in the genitive).

### What the app still knows by list

The rule is that no list written by hand says which brands, outlets or places matter. Until
0.9.3 there were six that did (regional papers, German Länder and towns, places abroad, names of outlets, their
sections, satire); they are gone. Two files are **generated data from open databases**, not such lists: the topic dictionary
(`public/topics/topics.txt`: Wikidata, Wikipedia, IPTC; 3371 concepts and 5600 places) and the satire outlets
(`public/topics/satire.txt`: Wikidata; 140 entries). Rules decide who is in them, written down with their results in
[TOPICS.md](TOPICS.md) §9, §11 and §12; whoever finds a mistake corrects it there, for everybody. This is what remains, in `public/config.json` unless
said otherwise. "Named" means that single outlets or brands stand in it.

| List | Size | What it holds | Why it is acceptable, or what would replace it |
|---|---|---|---|
| `sources.noNewsHosts`, `.noNewsAddresses` | 70 hosts, 5 patterns | encyclopedias, archives, shops, petitions, social networks …: hosts that publish no news of their own. **Named** | Kinds of host, never an outlet. Wikidata's classes could replace part of it |
| `sources.carrierHosts`, `.hostingHosts`, `statusLinks.ignoredHosts`, `url.shortenerHosts` | 14 + 12 + 29 + 15 | platforms where everybody publishes, blog hosts, links that are no story, link shorteners. **Named** | They say how an address is to be read, not whether it is good |
| `videoResolver.embedRules` | 7 | players that may be embedded. **Named** | A security decision per provider; it has to be a list |
| `storyFlagger.paywall…`, `metadataEnricher.tagLists` | 5 outlets, 7 entries | how spiegel.de, welt.de and heise.de mark subscriber stories, and where the BBC and netzpolitik.org put their tags. **Named** | Repairs for pages that declare it wrongly or not at all; without them these stories pass as free, or with fewer topics. Nothing general would do it |
| `storyFlagger.liveTitlePatterns`, `edition.lead.formatPatterns`, `storyClusterer.formatPatterns` | 7 + 9 + 12 patterns | headlines of recurring formats; four broadcasts by name ("tagesschau in 100 Sekunden"). **Named** in part | The general ones do most; the names could go if formats were learned from headlines that repeat |
| `sectionClassifier.aliases` and labels | 222 + 56 | rubrics: "Inland", "Panorama", "Lokales", and for which of six they stand | The vocabulary of newspapers, not a choice among them. A few were seen at one outlet only ("ejz-sport") |
| `sectionClassifier.tagHints`, `.institutions` | 80 + 20 | words that name a subject. A few brands and clubs among them ("netflix", "fc-bayern"). **Named** in part | The topic dictionary could replace it: its concepts have a subject |
| `storyFlagger.forms`, `.opinion…` | some 80 labels and patterns | how interviews, features, comments call themselves | Vocabulary, like the rubrics |
| `statusLinks.pleaPatterns` | 12 patterns | how an outlet asks its readers for money, in German and English | General words ("Spende jetzt", "subscribe today"), no outlet and no slogan of one |
| `storyFlagger.ownAdvert` | 12 patterns | the same in the headline or teaser of an outlet's own page, in German and English | General words; the outlet's name comes from the page (`{outlet}`), none is in the list |
| `storyClusterer.languages`, `language.detector.words`, `topics.text.notTopics` | some 1200, 17 KB, 230 | common words of 2 and 18 languages, words that are no topic | Language, not content |
| `hashtagFollow.specificity.stoplist` | 35 | hashtags too general to follow ("news", "politik") | A shortcut; the app's own counts exclude most of them anyway |
| `discovery.wikidata.classes`, `.languages` | 54 classes, 6 languages with 27 countries | which kinds of Wikidata item are news outlets, and which countries a language is looked for in | Classes, not outlets |
| `discovery.publisherInstances` | 3 servers | ard.social, zdf.social, social.heise.de: servers whose accounts are the publisher's own. **Named** | Only a place to look, shown as suggestions. It could be found by comparing a server's address with its outlets' websites |
| `scripts/dev/topics/curated.mjs` | some 1000 entries | corrections to the topic dictionary at build time: what is the same, which subjects are roots, what is filed where, 422 words too general for a topic. **Named** in part | Read against 200 random links ([TOPICS.md](TOPICS.md)); it decides what topics are called, never what is shown |

### Whose stories

A timeline isn't a news feed. On a personal one, half of what people pass on is no
journalism: encyclopedia articles, shops, petitions, blogs, music videos. Every CMS writes
`og:type=article` over all of that, so the declaration alone decides nothing. Which outlets
are newsrooms isn't in the app either: **there is no list of them**, for or against. It is
worked out for each user from their own timeline.

**What never is a story** (`sources/sourceKind`, `pageClaim.noNewsPage`), whoever shares it and
whatever the settings say: pages of encyclopedias, archives, shops, petition platforms, fan
fiction, code hosts, documents and maps, event calendars, appeals for money and social networks — by kinds of host and address
(`pipeline.sources.noNewsHosts`, `.noNewsAddresses`) and by what the page's head says
(MediaWiki as generator, `og:type=product`, a `Product` or `Event` without an article). The
hosts named there publish no news of their own, whoever runs them; an outlet is never added.
An archived copy whose address names the original (`archive.is/2026…/https://…`) becomes the
original's story; one that doesn't is dropped.

**What a page claims** (`pageClaim.claimOf`): `news` is structured data of a *dated* news
article published by an organisation, `article` anything dated, `page` the rest — an "About
us" has no date, a diary names a person as its publisher. Many outlets refuse every reader but
the user's server; for them the preview card counts (`cardClaim`), whose date, author and publisher the
server took from the same declarations. A bare card is no claim.

**Who has to prove what.** Whoever the user follows they chose. An article such an account posts
itself is shown, *whether its page can be read or not*, unless it is of a kind that is never
news: many newspapers answer every program with 403, and the first version of this gate
asked for proof all the same — on an account that follows nothing but outlets one newspaper's
97 stories were gone without a word. Proof is asked for what somebody merely passed on, and for videos, whose page
says nothing about them.

**Who is a newsroom** (`sources/standing`, from the evidence in `SourceBook`):

| Standing | A site has it if |
|---|---|
| `trusted` | the user marked it (main source, outlet from their region); or its pages declare news *and* a followed account vouches for it, or the Discover catalogue lists it, or two followed accounts brought it on two days |
| `probable` | the catalogue lists it; or, with two stories seen, one of these: a followed account vouches for it, its pages declare news, three followed accounts brought it. A single story counts as `probable` if its own page claims `news` |
| `unknown` | nothing speaks for it — or most of its pages declare no dated article at all |
| `none` | a platform (`carrierHosts`), or one of the kinds above |

*A followed account vouches for a site* in one of two ways:

- **It is the site's own**: its profile links the site (or its server is the site's), it goes
  by the site's name, and at least half of its links lead there. The name keeps out the
  journalist whose profile names the paper.
- **It links to hardly anything else**: at least nine in ten of its links, ten or more, on two
  days or more, to addresses that look like articles. So a feed of a newspaper on somebody else's server
  vouches for it though its profile says nothing and nobody can read the pages. A shop's
  feed looks alike; its pages tell (`Product`, no date, `/products/`), and a puzzle's or a ticker's addresses are no articles'.

An account of the first kind, or of the second that goes by the site's name, *speaks* for it:
then its own videos are the newsroom's, too.

Checked on the several hundred accounts of a real personal timeline: 96 % of those that speak
for a site really do, and 21 of the 24 followed newsrooms are vouched for (the others posted
short links, which didn't count then, or link elsewhere as often). The second way adds three accounts: a feed of
tagesschau.de, a magazine with a name unlike its address, and — wrongly — an institute
that posts pages of its state's website; there the pages decide. After two days of
timeline 30 sites stood at `probable` or better, 28 of them newsrooms.

Evidence halves after 30 days (`book.halfLifeMs`); who brought a site is a short hash, enough
to count. What only a hashtag brought is never evidence. The one accessor is
`app/loadStoryGate`: the gate, the lead rule and the hashtag gate (`recognisedOutlets`) all ask it.

**The gate** (`sources/gate`) decides what of the pool the page may show. In the setting
*Shared posts* (`SharedPostsStore`), as shipped:

| | A followed account's own post | Only boosted |
|---|---|---|
| Article | shown | only from a newsroom: by its site's standing, or because the page declares news. Not an undated page, unless the site is trusted |
| Video | only from a newsroom: its site, or the account that posted it | the same |

*None* leaves out everything that was only boosted; *all* leaves out nothing but what is no
story at all. A followed account that posts a story itself takes the "only boosted" off, also
when its post turns up later, further back. Posts that a hashtag the user follows on their own brought count as
followed: Mastodon doesn't say which they are.

Like the languages of stories, the gate works where editions are composed: `EditionDesk` loads
it anew for every edition, the update control doesn't count what it hides, the clusterer
doesn't see it, topic statistics leave it out. The stories stay in the pool, so a changed
setting asks nobody anything; it outdates the edition (`EditionStore.outdate`), and the
next one is made when the settings close. With every story hidden, the page says why.

**Nothing goes missing silently.** *Settings → Sources → What isn't shown* lists the accounts and websites the
gate keeps off the page, with the number of stories and the reason — first those of which nothing is shown at all,
among them followed accounts whose links never led to an article (`sources/leftOut`). The ranking explained has the
same reasons for every single story ([SCORING.md](SCORING.md) §8).

**Measured** — three checks belong together, and all of them after every change here:

*1. A personal timeline*, a holiday and a working day, as a first load finds them; "news" is
journalism as judged by hand:

| | Before | After |
|---|---|---|
| Holiday, all stories | 146, 71 % news | 108, 94 % |
| — only boosted | 60, 52 % | 30, 93 % |
| — posted by followed accounts | 86, 85 % | 78, 94 % |
| — videos | 22, none news | 1 |
| Working day, all stories | 207, 68 % news | 155, 87 % |
| — only boosted | 66, 52 % | 30, 97 % |
| — posted by followed accounts | 141, 75 % | 125, 85 % |
| — videos | 39, 5 % | 3, two of them news |

The price: 3 of 104 and 5 of 140 news stories, all of them only boosted, from outlets nobody
followed that refuse to be read or declare a plain `Article`. No followed account
loses a news story. What still gets through is a dated page of somebody the user follows: a
ministry's leaflet, a library's Christmas greeting, a private blog.

*2. An account that follows nothing but outlets*, "Find news sources" never opened
(`scripts/dev/real-pool.mjs --gate`): 17 German outlets, 308 stories, none left out; 38
outlets in five languages, 615 stories, none left out. *3. The same with the catalogue
stored*: the same.

`sources.test.mjs` builds such a timeline with a paper nobody can read and fails if one of its stories is missing.

**Known limits.** On the first day the evidence is thin: an unreadable outlet's stories are
there, but until its account has posted ten links on two days they can't lead. A short link
(`dlvr.it`) says whose story it is only once it was followed: then post, account and page
count for the site it leads to (`SourceBook.landed`), never for the shortener. A followed company's blog stays, as its
posts are what the user asked for. Two news sites of the same registered domain are one site.

### The language of a story

`pipeline/storyLanguage` answers for the text the user would read, not for the post that
shared it, and asks in this order:

1. **What the article declares**: JSON-LD `inLanguage`, `og:locale`, `<html lang>`,
   `content-language` (`PageMetadata.languages`); before the page is read, or if it can't be,
   `language` of the preview card, which is what the user's server found there. This holds —
   unless the words are overwhelmingly in another language (`overruleLead`) and the headline
   doesn't side with the declaration: templates that say "en" over anything exist, mostly
   on aggregators.
2. Where nothing is declared, **a vote** of the words, a language in the address
   (`/de/`, `es.`), the language set on the post and, if it says more than the headline,
   the post's own words. The best must lead by `minLead`.
3. Else **undetermined** — never a guess.

Another script than Latin leaves only the languages written in it. `languageDetector`
knows 18 languages by a list of common words each (17 KB in `pipeline.language`, written for
this app): listed words count by how common they are, other words by how much their
spelling resembles a list, names hardly at all.

Measured on 622 stories labelled by hand (24–26 December 2026: outlets in five languages,
posts by all sorts of people, videos, short headlines, posts without a card):

| Sign | speaks for | right |
| --- | --- | --- |
| JSON-LD `inLanguage` | 18 % | 100 % |
| `og:locale` | 20 % | 100 % |
| `<html lang>` | 32 % | 98.5 % |
| the card's `language` | 57 % | 98.6 % |
| the address | 8 % | 96.0 % |
| headline, by its words | 90 % | 99.1 % |
| headline and teaser, by their words | 97 % | 99.8 % |
| the language set on the post | 97 % | 91.7 % |
| **all together** | 99 % | 99.7 % |

Of these, 145 were drawn and labelled after the detector was finished: 144 right, one
undetermined. None of the 340 stories in another language passed for German,
and no German one for another. 83 % of 7,496 stories declare a language. The language
set on the post is wrong for whole outlets (derstandard.at posts German as "en") and
whenever somebody shares an article in a language not their own, which is why it only
counts where nothing else does.

**Where it applies.** `StoryLanguageStore.hides(item)` is part of what `EditionDesk` passes to
the composer as `excluded`, so every block, the members of a cluster, follow-ups, stories
from hashtags, "n new stories" and the decision whether a new edition is due all go without
the others. The clusterer still weighs words against the whole pool; it only hands back
allowed stories, and one of them leads. `hasArrivals` leaves them out too.
`HashtagController` learns nothing from them, and `TagGate` lets strangers' stories in only in
an allowed language. **Undetermined stories are hidden**: 16 of 7,496 real ones, 6 of them
German (of 4,983) and 10 foreign or names only. **Not filtered**: past editions, saved
and recently read stories, outlet baselines, and the topic counts as they stand.

**Topics go by it too.** What a headline names is looked up in the story's own language
(`TopicSpotter`, [TOPICS.md](TOPICS.md) §10.3), whether or not any were chosen. And while
some are, a story in another one adds nothing to the topic counts (`Pipeline.topicsOf`):
half of them are never opened and couldn't, and the other half would put topics among the
interests that nothing on the page is ever about. What was counted before the choice isn't
taken out; it fades like everything else.

A changed choice marks the current edition as outdated (`EditionStore.outdate`). When the
settings close, or the next time any page opens, another takes its place, news or not; if
no story is left, there is none, and the page says why. The one before joins the past
editions as it was.

**Pages not opened.** With a choice made, `Pipeline.enrich` doesn't fetch the page of a story
whose card has headline and teaser, whose words leave no doubt that they are in another
language, and where neither card nor address names an allowed one. It stays in the pool with
what the card says, topics included, so the settings can list it and "all languages" brings
it back. For a
German-only page: 1,226 of 7,767 pages (half of all in other languages; the rest have no
card), and no wanted story lost.

**What it takes.** 2–4 ms a story on a computer four times slower than the development machine,
and once per page some 130 ms to take the word lists apart. Neither happens in one go: the lists
are prepared, and the new stories begun with, in slices of `pipeline.language.sliceMs`. Without a
choice the language is only worked out once a page was read.

Known limits: an article's English headline over a German teaser counts as German when the
page says so ("Verlosung: All you can read"); a page in two languages has one; a video called
only by a name goes by the language set on its post; dialects and small languages the
detector doesn't know are taken at their page's word.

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
counted in the pool are recognised by status id (`RunOptions.knownStatuses`), so
the same short link isn't opened twice.

## Refresh & caching

Refreshes fill the **news pool**; the page shows an edition composed from it (below).

- **Saved pool.** `WallCacheStore` persists the pool to the CACHE tier. Opening the
  page doesn't need it — the edition is stored with its stories — so it is read
  after the first paint. Old stories (source post > `cache.maxItemAgeMs`, 36h) are
  removed only *after* a refresh brings fresher content.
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
  the pool, then the timestamp, then posts the delta on `WALL_CHANNEL`
  (`platform/sync/TabChannel`); other tabs merge it (`applyUpdates` +
  `appendItems`) with no network. A tab that missed it merges the saved pool
  when it becomes visible. A dismissal is remembered (`DismissedStore`) and posted
  as `dismissed`, so it holds in every open and future tab. A tab opening reads
  the timestamp *before* the pool and never writes back what it read. The cold load takes
  the same lock (waiting), so two tabs opened on an empty cache don't both fetch.
- **Background refresh — two steps, one request budget.** Each tick creates a
  `RequestBudget(refresh.statsUpdater.requestBudget)` — in the extension background
  the smaller `refresh.background.requestBudget`; timeline pages are bounded
  separately by `pipeline.timelineSource.maxPages`. Then:
  1. **Fetch new items** — `FeedRefresher.refresh()` re-checks due pending-card
     posts (`PendingCardStore`, charged to the budget) and runs the pipeline on a
     **`since_id` delta** from the cursor persisted per feed source (reset on a
     source change or without a saved pool; not advanced past a partial fetch —
     `TimelineSource` keeps earlier pages when a later one fails). URLs already in
     the pool aren't rebuilt or re-folded (no baseline double-count); instead their
     fetched statuses are surfaced as `known` events. New items
     carry every sharer's last counts (`sharers`).
  2. **Update known stories' stats** — `StatsUpdater` is the *sole* updater of
     items already in the pool. Counts from the delta's `known` statuses are free; the rest of
     the budget re-fetches the stalest stored sharers (`GET /api/v1/statuses/:id`)
     — the edition's stories first up to `visibleShare`, the others in rotation. Stale is
     measured against the post's age (`staleness`): with a pool of several hundred
     stories a plain rotation takes hours, too long for a story in its first one. 404/410
     drops a sharer; transient errors keep its counts; a 429 (via the shared
     `RateLimitGate`) ends the tick's re-fetches. Each changed item's buffered
     baseline sample is **overwritten** with its matured `ln(1+E)` (never a second
     insert, so no double-count), and every item's popularity/score is recomputed.
- **Recent first, then the rest of the span.** The pool covers
  `feed.MIN_TIME_WINDOW_MS` (24 h; "How far back"), and keeps what it has
  up to `cache.maxItemAgeMs` (36 h). No fetch does that in one go: a cold load and
  a refresh fetch only the last `pipeline.timelineSource.recentWindowMs` (3 h),
  save it, and then `fillPool` (`RefreshCycle.ts`) pages backwards from
  the older cursor — a skipped stretch (`gap`) first — in steps of
  `refresh.poolBackfill.pagesPerStep` pages, each saved, committed and posted
  (`older`) before the next. A run ends at `maxPagesPerRun` pages or `maxRunMs`;
  the next refresh continues from the cursor. In the extension background these
  pages are paid for from its request budget — at most
  `refresh.background.backfillPages`, set aside before the like counts are read.
  On a covered pool the filling makes no request. A first load without any story searches the span before saying so.
  Cost, measured on real posts of 23 outlets: 8 more timeline pages and about 310
  more article pages, once per cold start; afterwards a refresh costs what it did
  before (1 timeline page, at most 40 status requests).
- **What the page does with it.** `App` tells `FrontPageController.poolChanged`; that
  asks the desk what a new edition would bring (`previewUpdate`, a dry run in
  slices, skipped when fewer than `minNewForLine` stories have arrived at all) and sets
  the update control. Nothing else on the page reacts to a refresh.
- **Further back.** "Look further back" on an empty page:
  `FeedRefresher.loadOlder` pages `max_id` below the persisted older cursor (the end
  of what `fillPool` covered, per feed source; its `gap`, if any, first) for at most
  `pipeline.timelineSource.olderPagesPerClick` pages, under `REFRESH_LOCK` and the
  task deadline; results carry `backfilledAt` (exempt from the age TTL for
  `cache.backfillKeepMs`, never announced as news) and are posted as an `older`
  message. An empty page sets the cursor `exhausted`.
- **Hangs and failures.** API calls time out (`net.apiTimeoutMs` + a hard
  deadline in `NetFacade`); a refresh, or a run for older stories, holding the lock is
  bounded by `refresh.scheduler.taskTimeoutMs` (`withDeadline`: abandoned runs
  can't commit and the lock is released). Failures are `AppError` kinds; the
  scheduler reports runs to `App` (and waits for a rate limit's reset);
  `plainStatus` finds the words for the user, `statusText` the technical ones below.
- **Rebuilds.** A feed-source or time-span change clears the pool (items,
  both cursors, timestamp) and the editions under the lock, posts `reset` (other tabs
  reload settings and follow once the lock frees), cold-loads and composes anew.
- **Profile import.** Loading a saved profile file replaces PROFILE under the
  same lock (account-bound keys kept), clears the pool and the editions, posts
  `profileReplaced` and reloads; every other tab reloads on that message. What
  any of them still wants to store until then builds on the old profile and is
  refused: each replacement (and "delete everything" when signing out) stores a
  new **profile epoch** in the same transaction, a page remembers the epoch it
  started with, and `StorageFacade` lets a PROFILE write through only while that
  is still the stored one — compared inside the write's own transaction. A page
  that missed the message reloads at its first refused write (`main.ts`); the
  extension background starts every run with the current epoch. So a PROFILE write
  can fail with `ProfileReplacedError` at any time: what the page stores on the
  side goes through `util/attempt`.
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
  body `App.refreshFeed` runs) on a `NewsPool` from storage and the
  remembered dismissals, bounded by `refresh.scheduler.taskTimeoutMs`. Without a
  saved pool (an update changed its format) it fetches the recent hours and
  starts on the rest of the time span, as a tab's cold load does — in smaller
  portions (`backfillPages`). A `loggedOut` broadcast aborts it, and it checks that the
  account it started with is still signed in before saving, and once more after:
  a pool that lost that race is dropped while the lock is still held. Result,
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
- **Topic counts are batched.** `TopicTagger` buffers each run's topics;
  `CooccurrenceStore` writes them once per pipeline run (plus a debounce safety
  net) instead of once per item, and they are capped (`cooccurrence.*`) and fade
  (`topics.statistics.halfLifeDays`).
- **A story nobody tagged gets its topics from its headline** (`topics/TopicSpotter`,
  [TOPICS.md](TOPICS.md) §10), in the same step and from the same dictionary:
  0.1–0.2 ms a story, no request.
- **The topic dictionary is read when a refresh needs it** (or the Interests window,
  or a click on a story tagged before a word was known), never to paint a page: a new
  tab reads only the stored names of the topics in use.

## Editions

The front page is *printed in editions*, not re-ranked live: an edition is an
immutable layout composed from the news pool, shown unchanged until the user asks for
a new one or comes back after a real break. The parts are deliberately apart:

- **`ui/editionLogic.ts` decides** — pure functions of the pool, the previous
  edition, a context (`now`, exclusions, primary sources, accessors) and
  `ui.edition` in config. No DOM, storage or clock; every ranking ends in the
  story's address, so the same pool in any order gives the same edition.
- **`app/EditionDesk.ts` provides** that context: *one* `storyMatcher` over what may be shown
  of the pool (languages, "Whose stories") for both `cluster` and `sameStory`, the main
  sources and every source's standing, what was read, dismissed or hidden, and what happened next (`followUpMatcher`). Matching several hundred stories is the
  longest work the page ever does, so it is done in slices (`util/breath`) and kept until
  the pool changes: counting "3 new stories" and showing them match once.
- **`app/EditionStore.ts` remembers** (CACHE) — the current edition and its **page**
  (`ui/editionPage.ts`: a bounded copy of every story, all the views ever need), the
  last `history.max` pages before it, the rest of each edition's sections, `lastSeenAt`, and where the user is on the page.
  Making and storing the next edition takes `EDITION_LOCK`; a tab that finds that
  another was quicker takes that one.
- **`app/FrontPageController.ts` acts**: asks `decideEdition` when the page is opened,
  hidden or shown again, shows the result, sets the update control, and carries out
  what the user does with a story.
- **`ui/FrontPage.ts` draws** the page as views (`frontPageModel.frontViews`). It never
  ranks, and once drawn it changes only by what the user does.

**On the page nothing moves by itself.** The rule, and what keeps it: refreshes reach
the update control only; read marks and editions from other tabs are taken over while
the tab is hidden; a message that comes later than `ui.frontPage.settleMs` after
drawing waits for the next view (offline and signed out show at once if the page is at
its very top, and so does the answer to something the user asked for); a message that is
over leaves its room; every state of a card has its room reserved; and what changes above
the stories all the same scrolls the page along (`FrontPage.steadily`). Coming back after a
break brings a new edition — but once there was any input, the page stays and the control
offers it instead. `verify-front-page.mjs` compares the boxes of all stories before and
after each of these. One exception, below: the edition that couldn't be fetched in time.

What the user has just said holds for the next edition: `EditionDesk` reads hidden
outlets anew (another tab may have hidden one) and has the pool scored by today's
interests (`StatsUpdater.rescore`) before it composes. A store that refuses to write never
costs the page its edition; an action that couldn't be kept is taken back, and says so.

**The first edition** is composed when the first load is done and `fillPool` had at
most `composeWaitMs`. If the pool isn't full by then the edition is `provisional`:
older stories arriving later don't count as news, and it is replaced — not followed —
by a complete one the next time nobody is looking, unless somebody has begun to read it
(`isBegun`): then only after a break. Meanwhile the bar says "Earlier stories are still
being added", never that all is up to date; when the pool is full and somebody is looking,
it offers "Show the full edition". Behind the setup checklist, or in a hidden tab, the full
one just takes its place. On a real account with some 1000 posts a day a first load takes 19
timeline requests and 218 article pages (6.6 MB) in all;
`refresh.poolBackfill.maxPagesPerRun` is 20 so that one run gets to the end (a server keeps
800 posts). For a **due** edition with an old
pool the page waits for `onFetched` (the new stories are there; like counts and older
pages go on behind it), or after `composeWaitMs` takes what has arrived.

**Without a network in the morning.** A computer that wakes up shows the page before it
has a connection, and `navigator.onLine` already says it has one: the first request gets no
answer at all. While the page waits, such a request is repeated (`app/patiently`: every
`composeRetryMs`, at most `composeRetries` times, within the same `composeWaitMs`); an
*answer* — signed out, too many requests, an error of the server, a timeout — is not. If nothing
came by then, the last edition goes back up, saying that it is still that one and that news
are being fetched, and the scheduler goes on trying every `retryMs`. When it succeeds the
edition that was due **comes by itself, once, provided there was no input** since the old one was
put up (`FrontPageController.overdue`): nobody has begun to read. After any input the page
stays, and the button offers the news as always. What the pool held before is no reason to make
one, only a refresh that succeeded since.

**After an update** that has discarded pool, edition and forecast (Rule 4: nothing old is
read), the page waits for its first edition like at the very first start, whenever the last
refresh was; the forecast is fetched beside the news and stands in the top line as soon as it is
there, usually before them.

**Composition** (`compose`). Expired, hidden, excluded and read stories never
enter. Each story is claimed once, in this order:

1. `briefing`, the top block: the lead plus the next most important stories.
   `importance` is the same for everyone — how many newsrooms report it first, then sharers
   and popularity as minority terms, a bonus for the user's primary sources, and age only
   after `briefing.freshMs` ([SCORING.md](SCORING.md) §7). **The lead is what most newsrooms
   report**, from two on (`lead.clusterMinOutlets`); among equals, and where nothing has two, the most
   important. It must come from a newsroom, have a picture and no warning on it, be the report of an
   event (`StoryFlags.form`) and one story (no live blog or recurring format: `StoryFlags.live`,
   `lead.formatPatterns`), no older than `lead.maxAgeMs`, never from `lead.barredSections` (sport), and
   from an eligible section — home, world, region, business and work — or be reported by `lead.anySectionMinOutlets` (2) newsrooms. If none qualifies,
   `Edition.lead` is null and the strongest of the block that may stands there.
   Stories of unknown sources are in this block only if there are too few others.
   Opinion, satire and paywalled stories (`StoryFlags`) stay out of this block, satire out of all but the last. A
   greedy pick with penalties and hard caps keeps outlets and sections mixed; a few
   unread stories of the previous top block may stay (`Story.carriedFrom`).
2. `videos`: what plays in the app. A video may also be in the top block; it is
   then not repeated here.
   **No news of the day** (`Late` in `editionLogic`) — an article older than `oldAfterMs` (a week), however fresh the post about it, or an outlet's plea — is neither here nor
   anywhere else a page shows at first: not a big picture, not among the videos, not "What happened next". It waits behind the line of its section, and an old
   one says its date, with the year. Its place there goes by how much it is shared, as no more than a week is taken off for its age; on the cached timelines half are found with one press, 85 % with two. A subject may
   count one as its fourth story, never for its first row. Of 6700 stories 2 % are older than a week, and hardly any of those was news; between three days and a week there are magazine pieces that still are. On the quietest evening 8 of 76 visible
   stories were older than that, now none. (Where the last section has nothing else it shows them all the same: a line can't stand alone.)
3. `section`s, each with as many stories as it has: which ones there are **follows the news** (`sectionsFor`). Home, the world and the user's region stand as soon as there are
   `section.minStories` stories for a row. A subject becomes a section with `subjectMinStories` (4) besides
   those on the overview; one the edition before had stays with `subjectKeepStories` (3), so that tabs don't come
   and go with a single story. There are at most `section.max` (8), home and the world among them, the region on top; if more would do, the
   largest stay. **Their order is always the same**, that of `TOPIC_ROOTS`, never by size: nobody would find them
   again. The large story at the top is chosen by the same rule as the lead, not
   older than `lead.sectionMaxAgeMs` — and only if two newsrooms report it or its importance is at least
   `lead.sectionMinImportance`: a section with nothing strong is a plain list (`EditionBlock.lead`
   null). An outlet that has all its places on the page yields to another of equal coverage, but
   is never the reason that there is no picture (`section.bigStory` in `Edition.relaxed`). The others go by
   the personal score, decayed. A story belongs where most of its newsrooms put it. **It never loses a section it had**: if the edition has none for its subject, it stands
   where its publisher files it (`homesOf`, `settle`) — a strike that is "Work" by its topics and "Wirtschaft" to the paper is under
   business on a day without enough stories on work, and counts there. Only the word of a publisher does that; a
   subject nobody but the topics named goes to the last block.
4. `continuity`, "What happened next": up to `continuity.max` stories that go on with one
   the user has read (`Story.follows`), if they aren't in the top block anyway.
5. `more`: a section like the others, large story included, for whatever belongs to none of them: stories nobody can place, and
   subjects with too few that no publisher named; satire, too. Not what a full section has no room for. At first it shows no more of one outlet than
   any section does (`more.perOutletMax`: two in the first row, two below), and is shorter then: with outlets only, 16 stories instead of 21, of which the largest had 14 and has 4 now.

**Nothing falls off the page.** A section shows `section.shownSize` stories (9), "More news" `more.shownSize` (21). Everything else that belongs there is the
block's `rest`, in the same order, behind one quiet line at its end: "World: 201 more stories". A press puts the next `restStep` (30) below the others, moves nothing that is above, and asks
nobody; the line goes along and says how many are left, until none are. Fewer than `restMin` (3) are never left behind it, unless they are no news of the day. The rest is several times as much as the page, and seldom looked at, so it
has a **record of its own** for every edition kept (`editionRest:<id>`; `PageBlock.rest` only counts), read when somebody opens it: a page is
drawn as quickly as before. How much was opened in which view is remembered per edition on this device (`openedRests`), so
a new tab, Back and an earlier edition have it open again — **drawn bit by bit** (`ui/SlicedList`), as it can be hundreds of stories: each has its room on the page at once, those on the
screen are drawn with the first picture, the others `restSlice` (12) at a time, first what follows, then what is above, while the page scrolls along so that nothing seems to
move. Hence the place is kept as a story and a distance from it (`Place.near`), not only as a height, which is right only once everything is drawn. The slices stand in small
grids below each other: in a single one the browser would lay out all the others again with each. With 330 stories open, at a quarter of the speed, measured in turn with drawing
them in one go: the first story after 0.3 s instead of 1.2, the longest task 0.1 s instead of 0.9 (`front-page-perf.mjs --only rest`). A view with unopened stories isn't "finished" by reading
what it shows, only by "Next". On the cached timelines 0 of 52,781 stories can't be reached; in 0.9.5 it was 15 % on a holiday, 62 % on
a working day and 73 % with outlets only. Left out on purpose are still what the gate, the languages and the user's own settings hide, further reports of the same event
("Also in …"), and more than a few finds of a hashtag.

Apart from all that, `topics`, "On your topics": what a followed hashtag brought
(`NewsItem.viaTag`), at most `topics.max`, `perTagMax` of one hashtag. Such a story never
competes with the others, adds no weight to a story of the user's own sources, never
counts as news, and goes when its hashtag does ([HASHTAG-FOLLOW.md](HASHTAG-FOLLOW.md) §3).

**What it comes to**, on the replayed timelines of a holiday, a working day and an account that follows outlets only, against 0.9.5: 5, 7 and 8
sections (5, 5 and 6), 17, 14 and 10 % of the stories under "More news" (31, 30 and 23 % had no section); a tab comes or goes in
0.2, 0 and 0.5 of the editions. The names are the dictionary's; they are stored with every edition (`EditionPage.names`), so
that a page is drawn without reading it, and an earlier edition still has a section there is no
longer. As no sentence can know which names there will be, those around them need no article ("Weiter: Kultur", `ui/viewNames`).

**The tabs** are one line, however many there are (twelve at most: overview, home, world, region, six subjects, videos, the rest).
Where they don't fit, the row scrolls sideways, fades where it goes on, and has the current one in view (`Masthead.fitTabs`); with a
mouse, which can't push it, there is a small arrow in the fade. First the quiet "Check for news" gives up its place beside them and
goes into the top line, where it always is in a narrow window: that depends on the names and the
window only, so nothing on the page moves when it has something to say.

The views show a block's `overflow` too, up to `shownSize`; it is only counted apart, because just the
first row makes a story "new" and counts for an outlet's share. `Story` can hold a cluster (`memberUrls`), as
`pipeline/StoryClusterer` finds them (below); without an injected `Clusterer` every item is its own story. No outlet fills more than `outletShareMax` of the visible
page. Caps a thin pool can't keep are relaxed in a fixed order and listed in
`Edition.relaxed`; blocks are never padded, and never empty.

**Explained** ([SCORING.md](SCORING.md) §8). `importance`, popularity and score are totals of
named terms, the conditions for the lead a list of rules (`domain/terms`): whoever adds one
has it explained. Given a `CompositionTrace`, `compose` also notes on the way what it did with
every story — the steps into the top block, why one has no place. It never asks the trace
anything, so the edition is the same without. `EditionDesk` passes one only while the switch is
on, `explain/record` puts it together with the counts, topics and baselines, and
`EditionStore` keeps the last few beside the editions they belong to. A failure there costs
the page nothing. The numbers on the pictures are ready before a page is drawn
(`FrontPageController.readouts` → `PageState`), so nothing appears on it later.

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
event is on the page once, with the other outlets as `memberUrls` ("Also in …").
`EditionDesk` passes both of its answers to `compose` and `previewUpdate` (from
`storyMatcherInSlices`, the same with pauses):

```ts
const main = await primarySources(storage).list();
const stories = storyMatcher(shown, { leadRank: outletRank(main) }); // what the page may show of the pool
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

0. **The same article under a second address** (`copiesOf`) needs none of what follows: the same outlet, headline and teaser, word for word. Outlets
   rename the address of a page they keep up to date, and posts link the old one and the new. This holds for recurring formats, too, which are never compared otherwise ("Die Lage
   am Abend: Hollywoods letzter Titan" stood in a section twice), for unknown languages and after a day. The headline needs `copyMinTitleWords` (4) words of its
   own, without the format's name, and there must be a teaser: "Good morning, …" stands over another text every day. Of 288 pairs with the same outlet and headline in the cached timelines it finds 55 more, all of them right.
1. **Words.** Title, teaser and tags, folded (ä → ae), without stopwords and common
   endings, cut to 8 letters so compounds meet. The language is guessed from the
   stopwords; items in different or unknown languages are never compared.
2. **Weight.** TF-IDF against the stories compared — those the page may show, not the whole
   pool: a hidden article would keep two others apart, one article per outlet —, per language; the title counts double, tags
   half, everyday news words ("police", "Trump") half.
3. **Conditions.** Published within a day; no recurring format in the title (live
   blog, "in 100 Sekunden", weather, comment); not one article before and one after a
   turn of events (`turnPatterns`: a veto, and its override); not the same kind of
   event in two places (`elsewhere`, below); two *facts* in common in the titles — a
   run of neighbouring words is one fact, so two stories about "Alice Weidel" share one.
   One fact is enough if the teasers agree strongly and share five rare words
   (`oneFactSimilarity`, `oneFactRare`).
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

## Followed hashtags

Off until switched on (Settings → Topics, or the setup). The design, the statistics and
their limits are in [HASHTAG-FOLLOW.md](HASHTAG-FOLLOW.md); where it touches the rest:

- **Refresh.** `runRefreshCycle({ hashtags })` calls `HashtagController.evaluate` last, when
  everything else is stored and posted, in a tab and in the Firefox background alike. At
  most once a day, ten requests, never throws. Opening a page asks nobody anything.
- **Timeline.** `TimelineSource` hands each raw page to `TagGate`, which marks or drops what
  only a hashtag brought. Without a followed hashtag that is one storage read a refresh.
- **Pipeline.** A marked story needs its page (a failed fetch drops it), shows nothing of the
  post, and stays out of outlet baselines and topic counts. A followed account sharing it
  takes the mark off (`Pipeline`, `StatsUpdater`).
- **Page.** `FrontPageController` tells `HashtagFeature` what is opened or sent away;
  `ExposureWatcher` tells it what was looked at. The announcement is a notice like the others
  (`tag`), so it waits for a moment when nothing moves.
- **Storage.** `hashtagFollow` in PROFILE is account-bound; the reading diary, answers and counts are CACHE. A PROFILE write can be refused (profile epochs): the
  tag is written down *before* the server is asked, so then nothing is followed.
- **Signing out** keeps the tags when the settings are kept, and unfollows them first when
  they are deleted. Another account on the same record switches it off.

## New tabs and the home page

Whether new tabs and the home page show the news is the user's choice, made in Firefox's
own settings. What an extension can do about it is little (checked in Firefox 162 and its source, December 2026):

- **It can't set them at runtime.** `browserSettings.newTabPageOverride` and `homepageOverride`
  are read-only; `set()` answers `false` and changes nothing. Only the manifest keys
  `chrome_url_overrides.newtab` and `chrome_settings_overrides.homepage` enter a page, and they
  do so on installation. Asking first is what [bug 1368700](https://bugzilla.mozilla.org/show_bug.cgi?id=1368700)
  has wanted since 2017.
- **Firefox asks afterwards,** with a panel over the first new tab and over the first home page: *Keep
  Changes*, or *Manage …*, which opens its settings. Mozilla's
  [policy](https://extensionworkshop.com/documentation/publish/add-on-policies/) counts that as the
  user's consent, provided the description of the add-on names the change (`extDescriptionStartPage`).
- **The user can give each back** under *Settings → Home* while the extension stays on; that survives
  restarts, updates and switching the extension off and on. New tabs have no field for an address of one's own there, the home page has.
- **An extension can't open `about:preferences`,** so the user gets the path and the address
  (`extension.homeSettingsAddress`).

So the manifest claims both, with a page of their own (next section), and the first step of the setup and *Settings → Display* say it, show what is
set — read with the optional permission `browserSettings`, asked for by a click, followed live — and
where to change it (`ui/BrowserPagesSettings`). There is nothing to store: Firefox has the setting. An update that changes the
address in the manifest (0.9.11 did) changes it in Firefox, too — but not for whoever has given the page back.

**Rejected: a listener that sends new tabs to the page.** It could be asked for first (optional permission `tabs`),
but only the manifest's new-tab page gets an empty address bar. Any other address is written into it,
with the cursor in front: typing "wetter" gives `wettermoz-extension://…`. Opening another tab instead takes the
focus from the address bar. Firefox's own page also shows for about 40 ms.

**Chrome** has the button only. Its "Change it back" disables the whole extension, and there is no choice for each.

`scripts/dev/verify-browser-pages.mjs` goes through all of it.

### What a new tab shows

A browser's new tab is there to go somewhere. So the one in Firefox begins with date and weather, a field for a search and the sites visited most, and has
the news below. The **toolbar button** opens the page without them, as every other target has it.

- **Two shells, one app.** `newtab.html` loads the same bundle as `dashboard.html`; `data-page="newtab"` on `#app` is the whole
  difference. `main.ts` sees it and puts the start block (`app/NewTabStart`, `ui/StartBlock`) up before it starts the app. From then on
  the block is never taken off the page (`ui/dom.fillPage`): sign-in, setup and news come and go below it, while somebody may be typing.
- **New tabs and the home page share it,** also for the address bar: that stays empty only at the address set for new tabs.
- **The button** goes to a full page that is open. If there is none and it is pressed on a new tab, that becomes the full page. A new tab
  elsewhere isn't taken for one (`ext/backgroundBase`).
- **The focus stays in the address bar.** In Firefox's own new tab the field is a dummy: it hands click and typing to the address
  bar through a privileged actor (`contentSearchHandoffUI`). No API gives an extension the address bar, so this one is a real field,
  reached with a click or the Tab key: field, sites, the weather, "skip to the stories", the top line, tabs, stories.

**Searching** (`platform/ext/WebSearch`). `search.query({ text, tabId })` hands the text to Firefox, which opens the results of the engine the user
has set — the app knows no engine's address. `search.get()` tells its name for the placeholder (2 to 30 ms); a private window may
have another one, which isn't told, so none is named there. No suggestions: they would send every keystroke somewhere. What is clearly an address opens instead
(`startpage/typedAddress`); whether a name's ending exists Firefox says itself (`publicSuffix`, from 153 on), so there is no list of endings here. Such a name gets
`http://`, as in the address bar: Firefox tries HTTPS first and falls back, whereas `https://` in front of a site that has none is a dead end (tried in 162).

**The sites** (`platform/ext/TopSites`, `startpage/frequentSites`). `topSites.get({ newtab: true, includeFavicon: true })` is Firefox's own list: pinned ones,
the user's names, without what was removed there. Three things about it aren't in the documentation (Firefox 162, its source and tried):

- **Paid tiles are in it, and nothing marks them.** Firefox knows (`sponsored_position`), the API leaves it out. The list without `newtab` is made of the history
  and the pinned sites alone. So a tile is shown only if it is in both. That also drops what Firefox suggests to a new profile; somebody who has
  visited nothing often has no row. Where a paid tile has pushed out a site of the same name, the user's own comes back. The name is the host without its ending, as in
  Firefox (`NewTabUtils.shortURL`): it lists visits to amazon.de as `https://amazon.com`.
- **That second list can't be had with icons:** `includePinned` with `includeFavicon` fails with "An unexpected error occurred" when there is a gap between
  two pinned sites. The icons come with the first; for a site that comes back, from a third list, without the pinned ones, asked for only then (7 ms with 50 sites).
- **There can be nulls in it,** for places left free before a pinned site (`topSitesGroupedPins` off: Firefox 162 has it on and puts pinned sites together, at the front).
- **It can be empty** as long as Firefox hasn't set up its own new tab after a start. Then it is asked for again, for three seconds.

**Is it the same as in Firefox?** The same sites in the same order, with the same names and icons, minus paid tiles and suggestions: `scripts/dev/verify-top-sites.mjs` opens both pages
and compares what is drawn. Both read one list, which Firefox puts in a new order now and then (`RankShortcuts.mjs`); two tabs opened at different times can differ, as two of
its own can. What stays different, by Firefox 162's source:

- **Sites hardly ever visited.** The new tab takes a page from the frecency of 5 visits a month ago (`TopSitesFeed.getLinksWithDefaults`), the list of the user's own from 7
  (`NewTabUtils.getTopFrecentSites`), and `topSites.get` has no option for it. In between are two visits a week or two ago, or three a month ago. Such a site can't be told from a suggested
  or paid one, so it isn't shown. It takes few sites for one to be in the row at all. The permission `history` would tell, but opens the whole history to read and to delete.
- **A few icons.** For some forty well-known sites whose own icon is smaller than 96 px Firefox draws one it has built in (`TippyTopProvider`); `ext-topSites.js` hands over the site's.
  A picture the user has set for a pinned site isn't handed over either.
- **Search shortcuts** ("@google"): the API says `type: "search"`, but nothing lets an extension write into the address bar. The tile opens the site, if the user has been there.
- **Firefox's switches** can't be read. Paid tiles are left out either way. With shortcuts off (`feeds.topsites`) the API goes on listing them (it looks at `feeds.system.topsites`);
  ours have a switch of their own. With more rows the list is longer; we show one.

There is no editing here: `about:newtab`, typed into the address bar, is still Firefox's own page, and what is pinned, renamed or removed there holds here with the next tab.
Icons are `data:` or none (then the first letter); an address of a picture is never loaded. Nothing of the list is stored, exported or used for the news. The permission is optional:
offered in one line, asked for by the click, given back when switched off. Required, it would make Firefox hold back the update until the user agrees.

**The head** (`ui/NewTabHead`) stands where Firefox has its logo and name: the weather's symbol, beside it the date, below that place and temperature. All of it is one button to the
weather view, as the glance in the full page's top line is; the top line here has neither date nor weather. Without weather, and before the sign-in, it is the date alone, in a
row equally high, so nothing below it depends on the weather. The first glance is read from the store with the rest of the block (`NewTabStart`) and so is there with the
first paint; from then on `FrontPage` keeps it up. In the document it comes after the sites, so that the Tab key reaches the field first.

**Layout.** One quiet line (edition, lists) over the room kept for it, so that nothing moves when it comes after the block; head; field; one row of up to eight
tiles; tabs; news. The room between them is five custom properties on `.start` (`styles/new-tab.css`): least between field and sites, which belong together, most before the
tabs, where another thing begins; more of it in windows from 800 px height, less below 600. The line at the top never takes a second row: in windows below 50 rem the lists go into
the menu a narrow window has anyway. At 1366 × 768 the lead's headline is whole on the first screen, at 1920 × 1080 with nearly all of its picture. The tabs stick as ever, but a section opens where they
stick, not at the top of the page, and at the top it opens in place (`FrontPage.top`). A new tab always opens at its top; the place reached in it is stored as the full page would
have it, and only that takes it up.

**Cost.** Measured before the head was added, which reads two more entries from the store: the first paint is as early as in 0.9.10, with field and tiles in it: 149 and 151 ms against 154 and 148 (medians of two series of 40 warm new tabs each, headless on a laptop). The lead
story stands there 4 to 7 ms later (179 and 180 against 175 and 173). No request.

`scripts/dev/verify-new-tab.mjs` goes through it, `scripts/dev/verify-top-sites.mjs` compares the sites.

## Start page services

The extension can be the browser's new-tab page, so it also does a start
page's jobs. They live in `startpage/` without a view; `ui/Masthead` shows the
weather, `ui/SettingsDialog` and
`ui/SetupView` set them up.

- **Never a request at page open.** The page reads storage only. The network is
  used in two places: `services.refresh()` inside the refresh cycle
  (`runRefreshCycle({ startPage })`, so tab and Firefox background alike, once per
  due time for all tabs), and explicit clicks in the settings or the setup. A first load, which is
  no cycle, runs it beside the news. It never
  throws, runs even when the news failed, and does nothing while nothing is
  switched on. Other tabs re-read storage on `refreshed` or `startPage` messages.
- **Weather.** Off until a town is confirmed. The place search is one request per
  click; stored and sent afterwards are the name (stored only) and coordinates
  rounded to `startPage.weather.gridDegrees`. A report holds 72 hours and eight
  days, so `glanceOf` shows the *current* hour and day from an older report
  without asking again. An answer that fails is not asked for again for
  `negativeCacheTtlMs` — unless there was no connection at all, which says nothing about the
  service. **Open-Meteo** was chosen over Bright Sky (DWD): place
  search, daily values and probabilities from one operator in ~6 KB, not only for
  Germany; its price is *non-commercial use only* and the attribution link
  (CC BY 4.0) that must stand next to the data. Another provider is a class behind
  `WeatherProvider`.
- **The weather view.** A click on the glance opens `ui/WeatherDialog`: now, the next four
  parts of the day, seven days, one sentence. It is drawn from the cached report
  (`WeatherService.forecast`) and asks nobody. The data comes in the one request there
  always was; ten variables and two weeks are what the service counts as one call, so an
  eleventh has its price.
  - *Why not a website.* Looked at in December 2026, with what each page loads: meteoblue and
    wetterdienst.de bring advertising and trackers, Merry Sky Google's analytics, wttr.in
    Twitter's scripts; Windy opens on a question about analytics over a map; MeteoSwiss knows
    Switzerland only. By their links alone (their `robots.txt` keeps programs out): the DWD
    has pages for a few stations, Yr no German. Each would learn the place with the click,
    and the app would be choosing a brand.
  - *Parts of the day* roll: always the coming 24 hours, "tomorrow morning" included,
    never what is over. The place's own clock counts (`localTime`): the service keeps one offset
    for the whole answer, so around a clock change its days begin an hour off.
  - *The glance never goes.* It is the only way into the view, so without room beside the date
    it gets shorter (`Masthead.fitWeather`): town, now and tomorrow; town and now; symbol and
    temperature; the symbol. At least 44 px, and always called by its full name.
  - *Rain at night.* A day in the list has the symbol and the chance of its daytime. The night
    after it is told beside them only where the day alone would mislead: "nachts 70 %" when it
    is dry by day, both numbers when rain is likely at night and more so than by day. The night
    belongs to the day before it, as in the parts of the day.
  - *Chance and symbol agree.* The chance comes from many model runs, the weather code from
    one, and the service sums a day up by its worst hour; side by side that gives "sunny,
    90 %". `summedUp` makes both from the same hours of daytime and lets a likely chance show
    in the symbol, going by the rounded number on screen.
  - *The sentence* is the first rule of `outlook.ts` that applies, or none. It reads the
    forecast; official warnings the service doesn't have, and nothing in the view suggests it did.
  - No temperature curve: four numbers with their names say the same, and at the largest text
    the curve would push the days out of the window.
- **Watch all.** `VideoPlayerDialog.openQueue(items)` drives `watchQueue.ts`: a list
  fixed at the start, each step announced for `ui.videoPlayer.queueGapMs` in place of
  the picture, with "Stop" and "Watch now". Iframes can't report their end, so there the queue waits for "Next video" —
  as it does after a failure and while a file is slow to load (until it plays).
  Queue steps don't count as opening a story (nothing is learned from them).
- **Openers.** `Opener.openArticle` is `ReaderOpener` in Firefox
  on a computer: `tabs.create({ openInReaderMode, openerTabId })`, no extra
  permission. The reader dead-ends on pages it can't parse and an extension can't
  look into a reader tab, so the page is read once in parallel and judged by
  `readerVerdict`; without enough running text, on an HTTP error, or when marked
  subscribers-only the tab moves on to the normal page — after its first load,
  because Firefox sometimes drops an address set earlier.
- **Plain messages.** `plainStatus(input)` turns error kind, offline, signed-out and
  the last refresh time into a sentence for the reader and keeps
  `technical: { text, action }`. `FrontPageController.showTrouble`
  places it, with the edition on screen as `editionAt`.
- **Setup.** `SetupStore` records per device which steps are done or skipped —
  wherever they are set, in the settings too — and whether the checklist is running:
  `App` offers it after the first sign-in, and a page that opens meanwhile shows it
  again at the first open step. `SetupView` stands in place of the page (`.is-setup`),
  works with the same `SettingsActions` as the settings, and stores every change at
  once. The page behind it goes on as always; if main sources or a region were chosen
  before anybody saw the first edition, that is made again. `StartPagePrefs.simpleMode`
  leaves Sources, Interests and most settings out of sight.

## The reading view

In the Android app a story opens as text in the app (`ui/ReadingView`). Firefox on a computer keeps its own reader view, the other
targets a new tab.

- **Which target has it** is chosen in `app/Bootstrap.ts`: `InAppReaderOpener` as the `Opener`. It knows nothing of Android. For the
  Chrome extension it would take that, and `vendor/readability` in `scripts/build-extension.mjs`; its CSP allows a script of its own, its
  host permission the request.
- **Asked for when opened, never before.** `NetFacade.page()`: one request to the publisher, without cookies or Referer, past the queue of the pages read in the
  background. The enricher's copy of the page doesn't help: it stops at the metadata. The last `reader.article.keep` articles
  stay in memory, nothing is stored. A page as large as `maxBytes` was cut off somewhere and is not shown: an article without its end, and no word
  about it, would be worse than none.
- **From a stranger's HTML to the page.** The app's page can reach the user's token, so nothing of a publisher's markup may come alive in it:
  1. `DOMParser` makes a document without a window: no script runs, nothing loads.
  2. Readability — a file as published, brought in by a script element with the first article — works on that. Its `serializer` hands over the element; its
     HTML string is never made.
  3. `sanitize` walks it and writes down **plain data**: a tag from the list, text, an `http(s):` address for a link or a picture, whole numbers for sizes. No
     attribute is copied, no class, no style. What isn't on the list loses its element and keeps its text, or goes altogether (scripts,
     frames, input fields, SVG, …). Depth and number of nodes are bounded.
  4. `articleDom` builds new elements from the data with `createElement` and `textContent`. There is no `innerHTML` on the way.

  Links go through the `Opener`; pictures load without a Referer. Should something get past all that, the page's own Content-Security-Policy (`public/android/index.html`) runs no script but the app's, lets no form lead out and no `<base>` bend an address — in a
  parsed document neither, which is why `extract` tells Readability by `baseURI` where a page is from. Hostile cases: `scripts/reader.fixtures.mjs`, in node and in Chrome.
- **What isn't an article** is said, not shown: `paywalled` (as the page declares it), `media` (a video's page), `noText`, `consent` (the site
  led to a question about cookies), `tooLarge`, `offline`, `timeout`, `failed`. Only the last three offer another try. A story known to be for subscribers goes to the browser
  at once: the user may be signed in there.
- **What Readability leaves in** and shouldn't: the headline once more, headings of lists of links with nothing below them (`withoutFrame`),
  the outlet as its own author (`isOutlet`).
- **Boxes that advertise something** — another article, a subscription — are one link around several blocks of text (`isTeaser`), on whichever site: they are left
  out. A link around a picture and its caption, around one paragraph, or around more than `reader.sanitize.maxTeaserChars` (nobody closed it) is not one. On the ten real
  articles this was tried with it took four boxes, all of them of that kind, and no text. Adverts written as ordinary paragraphs stay: telling them from text would need rules per outlet.
- **It is an entry in the browser's history**, like every window, so Back closes it. An article opened from the lists below another leads back to that first, to the paragraph where it was left. The front page behind stays as it was; the story is marked read, and learned from, as anywhere.

## On a phone

- **`data-short`** on `<html>` is set by `ui/phone.ts` while a touch screen is wider than high, and at most `ui.phone.shortMaxHeightPx` high; every rule for it is in
  `styles/phone.css`, with its sizes at the top. A narrow window — a phone held upright, or half a computer's screen — goes by container queries, like the rest of the page
  (`masthead.css`).
- **One line.** Where there is little width, date, weather and menu are one line above the tabs; `Masthead.arrange()` moves it into the bar in short mode, beside the strip with the tabs, which scrolls
  and fades as everywhere. The menu is the same row of buttons, shown as a popover (`is-shown`). "Check for news" is a symbol in the line where there is room for one (short mode, or
  a window of 34 rem and more), else first in the menu; in a wide window it is in words, beside the tabs or, with many of them, above. The bar goes
  after `barHideAfterPx` down and comes back after `barShowAfterPx` up, or when the keyboard gets into it.
- **Turning the phone** changes every height on the page. `FrontPage.holdPlace` remembers the story at the top edge and puts it there again, also far down in the opened rest of a section; the
  reading view does it with the paragraph.
- **Safe areas**: `--sa-top` … in `tokens.css`, from Capacitor's values or `env()`. Whatever touches an edge uses them: bars, windows, menus, the toast, the player.
- **Back** (`FrontPageController.closeTopmost`, then `App.goBack`): menu → window → player → article → the view before → the app in the background. Only the page's own
  history entries are taken back (`Entry.depth`), never one a player's frame has added.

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
minified (Mozilla's reviewers rebuild and diff it). In Firefox the page doubles as the
new-tab page and home page, so its startup must stay free of network
work beyond the refresh protocol. `platform/ext/HostAccess.ts` (the message about missing
pictures), `BrowserPages.ts`, `WebSearch.ts` and `TopSites.ts` beside it ("New tabs and the home page") are the extension-only capabilities the UI
uses; `Bootstrap` hands the other targets `null`. `platform/video/EmbedSupport.ts` is chosen per
target the same way: the extension's variant installs the declarativeNetRequest
session rule that gives YouTube's player its Referer — lazily, on the first
YouTube play, scoped to the tab, removed on close — so startup stays free of it
too (permission `declarativeNetRequestWithHostAccess`, which carries no install
warning).

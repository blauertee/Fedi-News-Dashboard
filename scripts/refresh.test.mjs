/**
 * Refresh safety & performance tests (work package 2). Like the scoring suites
 * these run against the compiled output in `public/dist` (`npm test` builds
 * first) and need no dependencies: the network is a fake `NetBackend` that
 * serves a scripted Mastodon instance, counts every request by kind, and can
 * fail pages or answer 429; storage is an in-memory `StorageBackend` behind the
 * real `StorageFacade`.
 *
 * Covered: per-tick request counts bounded by config (and rotation through the
 * reserve), `since_id` delta fetching, partial-page failure tolerance, 429 /
 * X-RateLimit handling, visibility never triggering an early refresh, Web Locks
 * exclusivity across two simulated tabs, the enricher's byte cap + early stop,
 * pending-card re-checks, separate API/scrape pools, and co-occurrence batching
 * producing exactly the per-item counts.
 *
 * Run: `npm test` (built first).
 */

const B = "../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;

const { getConfig } = await import(`${B}/config/Config.js`);
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);
const { FetchNetBackend } = await import(`${B}/platform/net/FetchNetBackend.js`);
const { RateLimitedError } = await import(`${B}/platform/net/NetErrors.js`);
const { WebLockRunner, LocalLockRunner } = await import(`${B}/platform/sync/LockRunner.js`);
const { SettingsStore } = await import(`${B}/app/SettingsStore.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { CooccurrenceStore } = await import(`${B}/topics/CooccurrenceStore.js`);
const { TopicHierarchy } = await import(`${B}/topics/TopicHierarchy.js`);
const { FeedRefresher } = await import(`${B}/app/FeedRefresher.js`);
const { StatsUpdater } = await import(`${B}/app/StatsUpdater.js`);
const { WallCacheStore } = await import(`${B}/app/WallCacheStore.js`);
const { PendingCardStore } = await import(`${B}/app/PendingCardStore.js`);
const { RequestBudget } = await import(`${B}/app/RequestBudget.js`);
const { RefreshScheduler } = await import(`${B}/app/RefreshScheduler.js`);
const { MetadataEnricher, metadataProbe } = await import(`${B}/pipeline/stages/MetadataEnricher.js`);

// ---- harness ---------------------------------------------------------------

let passed = 0;
const failures = [];
function check(name, cond) {
  if (cond) passed++;
  else failures.push(name);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cfg = getConfig();
const INSTANCE = "inst.example";

function memBackend() {
  const m = new Map();
  return {
    async get(t, k) {
      const v = m.get(t + "\u0001" + k);
      return v === undefined ? null : structuredClone(v);
    },
    async set(t, k, v) {
      m.set(t + "\u0001" + k, structuredClone(v));
    },
    async delete(t, k) {
      m.delete(t + "\u0001" + k);
    },
    async list(t, prefix = "") {
      return [...m.keys()]
        .filter((k) => k.startsWith(t + "\u0001" + prefix))
        .map((k) => k.slice(t.length + 1));
    },
  };
}

/** A scripted Mastodon instance behind the NetBackend seam. */
class FakeInstance {
  constructor() {
    this.statuses = new Map(); // id -> raw status (newest = highest id)
    this.timeline = []; // raw timeline entries (may be boosts), any order
    this.counts = { timeline: 0, status: 0, scrape: 0, other: 0 };
    this.log = []; // { kind, url }
    this.failTimelinePage = null; // 1-based page index to fail with 500
    this.statusHook = null; // (id) => response override | null
    this.headers = {};
  }
  reset() {
    this.counts = { timeline: 0, status: 0, scrape: 0, other: 0 };
    this.log = [];
  }
  add(raw) {
    this.statuses.set(raw.id, raw);
    this.timeline.push(raw);
    return raw;
  }
  async request(req) {
    const u = new URL(req.url);
    if (u.host !== INSTANCE) {
      this.counts.scrape++;
      this.log.push({ kind: "scrape", url: req.url });
      return resp(404, "not found");
    }
    if (u.pathname === "/api/v1/timelines/home") {
      this.counts.timeline++;
      const page = this.log.filter((l) => l.kind === "timeline" && l.run === this.run).length + 1;
      this.log.push({ kind: "timeline", url: req.url, run: this.run, page });
      if (this.failTimelinePage === page) return resp(500, "boom");
      const since = u.searchParams.get("since_id");
      const max = u.searchParams.get("max_id");
      const limit = Number(u.searchParams.get("limit"));
      const out = [...this.timeline]
        .filter((s) => (!since || +s.id > +since) && (!max || +s.id < +max))
        .sort((a, b) => +b.id - +a.id)
        .slice(0, limit);
      return resp(200, out, this.headers);
    }
    const m = u.pathname.match(/^\/api\/v1\/statuses\/(\d+)$/);
    if (m) {
      this.counts.status++;
      this.log.push({ kind: "status", url: req.url, id: m[1] });
      const override = this.statusHook?.(m[1]);
      if (override) return override;
      const s = this.statuses.get(m[1]);
      return s ? resp(200, s, this.headers) : resp(404, { error: "Record not found" });
    }
    this.counts.other++;
    return resp(404, "?");
  }
}

function resp(status, body, headers = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    finalUrl: "",
    status,
    ok: status >= 200 && status < 300,
    headers,
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}

let clock = Date.parse("2026-12-24T12:00:00Z");
function rawStatus(id, { url, fav = 1, reblogs = 0, card = true, content = "", minutesAgo = 5 } = {}) {
  const link = url ?? `https://news${id % 7}.example/story/${id}`;
  return {
    id: String(id),
    uri: `https://${INSTANCE}/users/a/statuses/${id}`,
    url: `https://${INSTANCE}/@a/${id}`,
    created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    content,
    favourites_count: fav,
    reblogs_count: reblogs,
    card: card
      ? { type: "link", url: link, title: "T" + id, description: "", image: null, provider_name: "" }
      : null,
    tags: [],
    reblog: null,
    media_attachments: [],
    account: { id: "1", acct: "a", display_name: "", url: "", followers_count: 0 },
  };
}

async function world() {
  const fake = new FakeInstance();
  const storage = new StorageFacade(memBackend());
  await storage.set("SECRET", "accessToken", "tok", 1);
  const net = new NetFacade(fake, storage, {
    apiConcurrency: cfg.net.apiConcurrency,
    scrapeConcurrency: cfg.net.scrapeConcurrency,
    scrapePerHost: cfg.net.scrapePerHost,
    userAgent: "test",
  });
  const platform = { net, storage, locks: new LocalLockRunner(), channel: () => null };
  const settings = new SettingsStore(storage);
  await settings.load();
  const topicStore = new TopicStore(storage);
  const refresher = new FeedRefresher(platform, settings, topicStore, INSTANCE);
  const stats = new StatsUpdater(platform, topicStore, INSTANCE);
  const wall = new WallCacheStore(storage);
  return { fake, storage, net, platform, refresher, stats, wall, topicStore };
}

/** Cold load: full fetch, collect settled items, persist the wall. */
async function coldLoad(w) {
  w.fake.run = "cold";
  const items = [];
  for await (const ev of w.refresher.stream({ delta: false })) {
    if (ev.type === "settled" && ev.item) items.push(ev.item);
  }
  await w.wall.save(items);
  await w.refresher.commitCursor();
  return items;
}

/** One background tick the way App.refreshFeed runs it. */
async function tick(w, items, label) {
  w.fake.run = label;
  const budget = new RequestBudget(cfg.refresh.statsUpdater.requestBudget);
  const known = new Set(items.map((i) => i.canonicalUrl));
  const { newItems, knownStatuses } = await w.refresher.refresh(known, budget);
  const updated = await w.stats.update(items, knownStatuses, { budget });
  const byUrl = new Map(updated.map((u) => [u.canonicalUrl, u]));
  const next = items.map((i) => byUrl.get(i.canonicalUrl) ?? i).concat(newItems);
  await w.wall.save(next);
  await w.refresher.commitCursor();
  return { items: next, newItems, knownStatuses, budget };
}

// ---- 1. since_id deltas ----------------------------------------------------

{
  const w = await world();
  for (let i = 1001; i <= 1060; i++) w.fake.add(rawStatus(i));
  const items = await coldLoad(w);
  const coldTimeline = w.fake.log.filter((l) => l.kind === "timeline");
  check("cold load fetched every status once (60 tiles)", items.length === 60);
  check("cold load used no since_id", coldTimeline.every((l) => !l.url.includes("since_id")));
  check(
    "cursor saved = newest id",
    (await w.storage.get("CACHE", "timelineCursor", 1))?.sinceId === "1060",
  );

  for (let i = 1061; i <= 1065; i++) w.fake.add(rawStatus(i));
  // A run whose wall never got saved must not advance the cursor.
  for await (const _ of w.refresher.stream({ delta: true })) void _;
  check(
    "cursor is only persisted on commit",
    (await w.storage.get("CACHE", "timelineCursor", 1))?.sinceId === "1060",
  );
  w.fake.reset();
  let r = await tick(w, items, "t1");
  const t1 = w.fake.log.filter((l) => l.kind === "timeline");
  check("delta tick: exactly one timeline request", t1.length === 1);
  check("delta tick: since_id = previous newest", t1[0]?.url.includes("since_id=1060"));
  check("delta tick: only the 5 new statuses became tiles", r.newItems.length === 5);
  check(
    "cursor advanced to 1065",
    (await w.storage.get("CACHE", "timelineCursor", 1))?.sinceId === "1065",
  );

  // A boost of an old post arrives in the delta: its fresh counts reach the
  // existing tile for free (no per-status re-fetch of that id).
  const original = { ...w.fake.statuses.get("1010"), favourites_count: 50, reblogs_count: 7 };
  w.fake.statuses.set("1010", original);
  w.fake.add({ ...rawStatus(1066, { card: false }), reblog: original });
  w.fake.reset();
  r = await tick(w, r.items, "t2");
  const boosted = r.items.find((i) => i.sharers["1010"]);
  check("boosted original's new counts applied", boosted?.engagement.favourites === 50 && boosted?.engagement.reblogs === 7);
  check(
    "boosted original was not re-fetched individually",
    !w.fake.log.some((l) => l.kind === "status" && l.id === "1010"),
  );
  check("boost of a known URL adds no tile", r.newItems.length === 0);

  // Nothing new: one (empty) timeline request, cursor unchanged.
  w.fake.reset();
  r = await tick(w, r.items, "t3");
  check("idle delta: one timeline request", w.fake.counts.timeline === 1);
  check(
    "idle delta: cursor unchanged",
    (await w.storage.get("CACHE", "timelineCursor", 1))?.sinceId === "1066",
  );

  // Switching the feed source resets the cursor (full fetch, no since_id).
  const settings = new SettingsStore(w.storage);
  await settings.load();
  await settings.setFeedSource({ kind: "list", listId: "9" });
  const listRefresher = new FeedRefresher(w.platform, settings, w.topicStore, INSTANCE);
  w.fake.reset();
  const seen = [];
  const listFake = w.fake.request.bind(w.fake);
  w.fake.request = async (req) => {
    seen.push(req.url);
    return listFake({ ...req, url: req.url.replace("/timelines/list/9", "/timelines/home") });
  };
  for await (const _ of listRefresher.stream({ delta: true })) void _;
  w.fake.request = listFake;
  check("source change: no since_id", seen.some((u) => u.includes("/timelines/list/9")) && !seen.some((u) => u.includes("since_id")));

  // Cold cache (empty wall) also ignores the cursor.
  await w.wall.save([]);
  check("cold wall: cursor ignored", (await w.wall.loadCursor("home")) === null);
}

// ---- 2. partial page failure ----------------------------------------------

{
  const w = await world();
  for (let i = 2001; i <= 2100; i++) w.fake.add(rawStatus(i));
  w.fake.failTimelinePage = 2;
  let threw = false;
  let items = [];
  try {
    items = await coldLoad(w);
  } catch {
    threw = true;
  }
  check("page-2 failure doesn't abort the pipeline", !threw);
  check("page-1 results kept (40 tiles)", items.length === 40);
  check("partial fetch does not advance the cursor", (await w.storage.get("CACHE", "timelineCursor", 1)) === null);

  const w2 = await world();
  for (let i = 2001; i <= 2010; i++) w2.fake.add(rawStatus(i));
  w2.fake.failTimelinePage = 1;
  let threw1 = false;
  try {
    await coldLoad(w2);
  } catch {
    threw1 = true;
  }
  check("page-1 failure still fails the run", threw1);
}

// ---- 3. per-tick request budget, priority + rotation ------------------------

{
  const w = await world();
  const BUDGET = 7;
  const saved = cfg.refresh.statsUpdater.requestBudget;
  cfg.refresh.statsUpdater.requestBudget = BUDGET;
  // 30 articles, each shared by 2 statuses (ids i and i+5000) → 60 sharers.
  for (let i = 3001; i <= 3030; i++) {
    const url = `https://outlet.example/a/${i}`;
    w.fake.add(rawStatus(i, { url, fav: i - 3000 }));
    w.fake.add(rawStatus(i + 5000, { url, fav: 1 }));
  }
  let items = await coldLoad(w);
  check("multi-sharer articles collapse to 30 tiles", items.length === 30);
  check("each tile tracks both sharers", items.every((i) => Object.keys(i.sharers).length === 2));

  const fetchedIds = new Set();
  let maxStatus = 0;
  let maxTimeline = 0;
  // Visible tiles (top 20 → 40 sharers) get their share; the reserve (10 tiles
  // → 20 sharers) the rest, so full coverage takes ⌈20 / reserveSlots⌉ ticks.
  const visibleSlots = Math.min(BUDGET - 1, Math.ceil(BUDGET * cfg.refresh.statsUpdater.visibleShare));
  const ticks = Math.ceil(20 / (BUDGET - visibleSlots)) + 1;
  let firstTickIds = [];
  let coveredAt = -1;
  for (let t = 0; t < ticks; t++) {
    w.fake.reset();
    const r = await tick(w, items, "b" + t);
    items = r.items;
    maxStatus = Math.max(maxStatus, w.fake.counts.status);
    maxTimeline = Math.max(maxTimeline, w.fake.counts.timeline);
    const ids = w.fake.log.filter((l) => l.kind === "status").map((l) => l.id);
    if (t === 0) firstTickIds = ids;
    ids.forEach((id) => fetchedIds.add(id));
    if (coveredAt < 0 && fetchedIds.size === 60) coveredAt = t;
    check(`tick ${t}: budget accounting ≤ ${BUDGET}`, r.budget.spent <= BUDGET);
  }
  check(`status re-fetches per tick ≤ budget (${maxStatus} ≤ ${BUDGET})`, maxStatus <= BUDGET);
  check("timeline pages per tick ≤ maxPages", maxTimeline <= cfg.pipeline.timelineSource.maxPages);
  check(`rotation reaches every sharer (all 60 by tick ${coveredAt} of ${ticks})`, coveredAt >= 0);

  // Visible (top-ranked) tiles go first.
  const topUrls = new Set([...items].sort((a, b) => b.score - a.score).slice(0, cfg.refresh.statsUpdater.topItems).map((i) => i.canonicalUrl));
  const idToUrl = new Map(items.flatMap((i) => Object.keys(i.sharers).map((id) => [id, i.canonicalUrl])));
  const firstVisible = firstTickIds.filter((id) => topUrls.has(idToUrl.get(id))).length;
  check(
    `first tick: visible tiles get their share (${firstVisible}/${firstTickIds.length}), reserve the rest`,
    firstTickIds.length === BUDGET && firstVisible === visibleSlots,
  );

  // Explicit visible set is honoured.
  const visible = new Set([items[items.length - 1].canonicalUrl]);
  w.fake.reset();
  await w.stats.update(items, new Map(), { budget: new RequestBudget(4), visibleUrls: visible });
  const ids = w.fake.log.filter((l) => l.kind === "status").map((l) => l.id);
  check(
    "explicit visible set is refreshed first",
    ids.length === 4 && ids.filter((id) => visible.has(idToUrl.get(id))).length === 2,
  );

  // A 404 drops that sharer; a transient 500 keeps its counts.
  const victim = items[0];
  const [goneId, keptId] = Object.keys(victim.sharers);
  w.fake.statusHook = (id) => (id === goneId ? resp(404, {}) : id === keptId ? resp(500, "x") : null);
  const upd = await w.stats.update([victim], new Map(), { budget: new RequestBudget(10) });
  w.fake.statusHook = null;
  check("404 drops the deleted sharer", !(goneId in upd[0].sharers));
  check("transient error keeps the sharer + counts", upd[0].sharers[keptId]?.favourites === victim.sharers[keptId].favourites);
  cfg.refresh.statsUpdater.requestBudget = saved;
}

// ---- 4. rate limits: 429 + X-RateLimit-Remaining ----------------------------

{
  const w = await world();
  for (let i = 4001; i <= 4040; i++) w.fake.add(rawStatus(i, { url: `https://o.example/${i}` }));
  const items = await coldLoad(w);
  const reset = new Date(Date.now() + 120_000).toISOString();
  let served = 0;
  w.fake.statusHook = () => (++served > 3 ? resp(429, {}, { "x-ratelimit-reset": reset }) : null);
  w.fake.reset();
  await w.stats.update(items, new Map(), { budget: new RequestBudget(30) });
  check(
    `429 stops the tick's re-fetches (sent ${w.fake.counts.status} ≤ 3 ok + 429s in flight)`,
    w.fake.counts.status <= 3 + cfg.net.apiConcurrency,
  );
  check("gate closed until X-RateLimit-Reset", w.net.rateLimits.blockedUntil(INSTANCE) === Date.parse(reset));
  w.fake.reset();
  await w.stats.update(items, new Map(), { budget: new RequestBudget(30) });
  check("closed gate: next tick sends nothing", w.fake.counts.status === 0);
  let failFast = false;
  try {
    await w.net.api({ url: `https://${INSTANCE}/api/v1/statuses/4001` });
  } catch (err) {
    failFast = err instanceof RateLimitedError;
  }
  check("closed gate throws RateLimitedError without a request", failFast && w.fake.counts.status === 0);

  // Low remaining → pause until reset, even without a 429.
  const w2 = await world();
  w2.fake.add(rawStatus(4100));
  w2.fake.headers = { "x-ratelimit-remaining": String(cfg.net.rateLimit.minRemaining), "x-ratelimit-reset": reset };
  await w2.net.api({ url: `https://${INSTANCE}/api/v1/statuses/4100` });
  check("reserve reached closes the gate", w2.net.rateLimits.blockedUntil(INSTANCE) === Date.parse(reset));

  // 429 without hints → exponential backoff.
  const w3 = await world();
  w3.fake.statusHook = () => resp(429, {});
  const t0 = Date.now();
  await w3.net.api({ url: `https://${INSTANCE}/api/v1/statuses/1` });
  const until = w3.net.rateLimits.blockedUntil(INSTANCE);
  check("bare 429 backs off ~defaultBackoffMs", until >= t0 + cfg.net.rateLimit.defaultBackoffMs && until <= Date.now() + cfg.net.rateLimit.defaultBackoffMs);
}

// ---- 5. pending link cards -------------------------------------------------

{
  const w = await world();
  const content = '<p>read <a href="https://late.example/story" rel="nofollow">late.example/story</a> <a href="https://inst.example/tags/x" class="mention hashtag" rel="tag">#x</a></p>';
  w.fake.add(rawStatus(5001));
  w.fake.add(rawStatus(5002, { card: false, content }));
  // Mention/hashtag-only post: not a link post.
  w.fake.add(rawStatus(5003, { card: false, content: '<a href="https://inst.example/@b" class="u-url mention">@b</a>' }));
  let items = await coldLoad(w);
  const pending = new PendingCardStore(w.storage);
  check("card-less link post isn't a tile yet", items.length === 1);
  check("…but is remembered as pending", (await pending.load()).map((e) => e.id).join() === "5002");

  // Card appears later; the delta never returns 5002 again, the re-check does.
  w.fake.statuses.set("5002", { ...w.fake.statuses.get("5002"), card: rawStatus(5002).card });
  w.fake.reset();
  const r = await tick(w, items, "p1");
  check("re-check admits it once the card exists", r.newItems.length === 1 && r.newItems[0].canonicalUrl.includes("news"));
  check("re-check cost one status request", w.fake.log.filter((l) => l.kind === "status" && l.id === "5002").length === 1);
  check("resolved entry removed", (await pending.load()).length === 0);

  // A card that never comes: bounded attempts, bounded per tick.
  const w2 = await world();
  const saved = { ...cfg.refresh.pendingCards };
  cfg.refresh.pendingCards.maxPerTick = 3;
  for (let i = 5100; i < 5110; i++) w2.fake.add(rawStatus(i, { card: false, content }));
  items = await coldLoad(w2);
  let maxRechecks = 0;
  let totalRechecks = 0;
  for (let t = 0; t < cfg.refresh.pendingCards.maxAttempts * 5; t++) {
    w2.fake.reset();
    await tick(w2, items, "q" + t);
    maxRechecks = Math.max(maxRechecks, w2.fake.counts.status);
    totalRechecks += w2.fake.counts.status;
  }
  check("re-checks per tick ≤ maxPerTick", maxRechecks <= 3);
  check(
    `each post re-checked exactly maxAttempts times (${totalRechecks} total)`,
    totalRechecks === 10 * cfg.refresh.pendingCards.maxAttempts,
  );
  check(
    "exhausted entries are no longer due",
    (await new PendingCardStore(w2.storage).due()).length === 0,
  );
  const old = await new PendingCardStore(w2.storage);
  await old.update({}, Date.now() + cfg.refresh.pendingCards.maxAgeMs);
  check("entries age out after maxAgeMs", (await old.load()).length === 0);
  Object.assign(cfg.refresh.pendingCards, saved);
}

// ---- 6. scheduler: visibility never refreshes early -------------------------

function fakeVisibility(hidden = false) {
  const subs = new Set();
  return {
    state: { hidden },
    hidden() {
      return this.state.hidden;
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    fire(hiddenNow) {
      this.state.hidden = hiddenNow;
      subs.forEach((fn) => fn());
    },
  };
}

{
  const INTERVAL = 60_000;
  let last = Date.now() - INTERVAL / 2;
  let runs = 0;
  const vis = fakeVisibility(false);
  const sched = new RefreshScheduler({
    locks: new LocalLockRunner(),
    lastRefreshAt: async () => last,
    visibility: vis,
  });
  const task = async () => {
    runs++;
    last = Date.now();
  };
  await sched.start(INTERVAL, task);
  check("start within interval: no refresh", runs === 0);
  vis.fire(true);
  vis.fire(false);
  await sleep(10);
  check("tab-visible within interval: no refresh", runs === 0);
  last = Date.now() - INTERVAL - 1;
  vis.fire(true);
  await sleep(10);
  check("hidden tab doesn't refresh even when due", runs === 0);
  vis.fire(false);
  await sleep(10);
  check("tab-visible after interval elapsed: one refresh", runs === 1);
  vis.fire(true);
  vis.fire(false);
  await sleep(10);
  check("immediately visible again: no second refresh", runs === 1);

  // Failure backoff: a failing task isn't retried on every visibility change.
  last = Date.now() - INTERVAL - 1;
  let fails = 0;
  await sched.start(INTERVAL, async () => {
    fails++;
    throw new Error("offline");
  });
  vis.fire(true);
  vis.fire(false);
  await sleep(10);
  check("failed refresh backs off (no retry on visibility)", fails === 1);
  sched.stop();

  // Timer fires exactly when due.
  let timed = 0;
  let last2 = Date.now() - INTERVAL + 40;
  const s2 = new RefreshScheduler({
    locks: new LocalLockRunner(),
    lastRefreshAt: async () => last2,
    visibility: fakeVisibility(false),
  });
  await s2.start(INTERVAL, async () => {
    timed++;
    last2 = Date.now();
  });
  check("not due yet at start", timed === 0);
  await sleep(120);
  check("armed timer refreshes when the interval elapses", timed === 1);
  s2.stop();
}

// ---- 7. two tabs, one lock --------------------------------------------------

/** Web Locks semantics (exclusive, queued, ifAvailable) for one origin. */
function fakeLockManager() {
  const held = new Set();
  const queues = new Map();
  return {
    async request(name, options, cb) {
      if (held.has(name)) {
        if (options.ifAvailable) return cb(null);
        await new Promise((r) => (queues.get(name) ?? queues.set(name, []).get(name)).push(r));
      }
      held.add(name);
      try {
        return await cb({ name });
      } finally {
        held.delete(name);
        queues.get(name)?.shift()?.();
      }
    },
  };
}

{
  const manager = fakeLockManager();
  const INTERVAL = 60_000;
  let last = null; // never refreshed
  let runs = 0;
  let inside = 0;
  let maxInside = 0;
  const task = async () => {
    inside++;
    maxInside = Math.max(maxInside, inside);
    runs++;
    await sleep(30);
    last = Date.now();
    inside--;
  };
  const tab = () =>
    new RefreshScheduler({
      locks: new WebLockRunner(manager),
      lastRefreshAt: async () => last,
      visibility: fakeVisibility(false),
    });
  const a = tab();
  const b = tab();
  await Promise.all([a.start(INTERVAL, task), b.start(INTERVAL, task)]);
  check("two tabs due at once: exactly one refresh", runs === 1);
  check("never two refreshes inside the lock", maxInside === 1);
  await b.check();
  check("second tab re-checks after the holder finished: skips", runs === 1);

  // Queued (waiting) acquisition re-checks the timestamp inside the lock.
  last = Date.now() - INTERVAL - 1;
  runs = 0;
  const c = tab();
  const d = tab();
  const waitBoth = Promise.all([
    new WebLockRunner(manager).run("fedi-news:refresh", async () => {
      await sleep(20); // a third context (e.g. a background refresher) holds the lock
      last = Date.now();
    }),
    sleep(5).then(() => c.start(INTERVAL, task)),
    sleep(5).then(() => d.start(INTERVAL, task)),
  ]);
  await waitBoth;
  check("lock held elsewhere: tabs don't refresh on top of it", runs === 0);
  [a, b, c, d].forEach((s) => s.stop());

  // Fallback runner (no Web Locks) is still exclusive within a context.
  const local = new LocalLockRunner();
  let held = 0;
  let maxHeld = 0;
  await Promise.all(
    [1, 2, 3].map(() =>
      local.run("x", async () => {
        held++;
        maxHeld = Math.max(maxHeld, held);
        await sleep(5);
        held--;
      }),
    ),
  );
  check("LocalLockRunner serializes", maxHeld === 1);
  const busy = await Promise.all([
    local.run("y", () => sleep(10)),
    local.run("y", async () => 1, { ifAvailable: true }),
  ]);
  check("LocalLockRunner ifAvailable reports busy", busy[1].acquired === false);
}

// ---- 8. enricher byte cap + early stop --------------------------------------

{
  const CHUNK = 16 * 1024;
  /** Stub fetch: an HTML body streamed in chunks; counts bytes actually pulled. */
  function stubFetch(head, bodyFiller, totalBytes, tail = "") {
    const stats = { pulled: 0 };
    globalThis.fetch = async (url) => {
      const enc = new TextEncoder();
      const start = enc.encode(head);
      const end = enc.encode(tail);
      let sent = 0;
      const stream = new ReadableStream(
        {
          pull(ctrl) {
            let chunk;
            if (sent === 0) chunk = start;
            else if (sent >= totalBytes) {
              if (end.length && !stats.tailSent) {
                stats.tailSent = true;
                chunk = end;
              } else {
                ctrl.close();
                return;
              }
            } else chunk = enc.encode(bodyFiller.repeat(Math.ceil(CHUNK / bodyFiller.length)).slice(0, CHUNK));
            sent += chunk.length;
            stats.pulled += chunk.length;
            ctrl.enqueue(chunk);
          },
        },
        { highWaterMark: 0 },
      );
      return new Response(stream, { status: 200, headers: { "content-type": "text/html" } });
    };
    return stats;
  }
  let parsed = "";
  globalThis.DOMParser = class {
    parseFromString(text) {
      parsed = text;
      return { querySelectorAll: () => [], querySelector: () => null };
    }
  };
  const storage = new StorageFacade(memBackend());
  const net = new NetFacade(new FetchNetBackend(), storage, {
    apiConcurrency: 2,
    scrapeConcurrency: 2,
    scrapePerHost: 1,
    userAgent: "t",
  });
  const enricher = new MetadataEnricher(net);
  const savedCap = cfg.pipeline.metadataEnricher.maxBytes;
  const CAP = 256 * 1024;
  cfg.pipeline.metadataEnricher.maxBytes = CAP;

  // (a) No JSON-LD at all: read stops at the cap, never the full 5 MB.
  let st = stubFetch("<html><head><title>x</title></head><body>", "<p>lorem ipsum</p>", 5 * 1024 * 1024);
  await enricher.enrich("https://big.example/a");
  check(`cap: parsed ≤ maxBytes (${parsed.length})`, new TextEncoder().encode(parsed).length <= CAP);
  check(`cap: download stopped near the cap (${st.pulled} bytes pulled)`, st.pulled <= CAP + 2 * CHUNK);

  // (b) Head carries a topical NewsArticle: stop right after </head>.
  const ld = JSON.stringify({ "@context": "https://schema.org", "@type": "NewsArticle", headline: "H", keywords: "a, b" });
  st = stubFetch(`<html><head><script type="application/ld+json">${ld}</script></head><body>`, "<p>x</p>", 5 * 1024 * 1024);
  await enricher.enrich("https://head.example/a");
  check(`early stop after head JSON-LD (${st.pulled} bytes pulled)`, st.pulled <= 3 * CHUNK && parsed.includes("NewsArticle"));

  // (c) JSON-LD only in the body, ~100 KB in: kept, then the read stops.
  const bodyLd = `<script type="application/ld+json">${ld}</script>`;
  st = stubFetch("<html><head><title>x</title></head><body>", "<div>y</div>", 100 * 1024, bodyLd + "<p>" + "z".repeat(CAP) + "</p>");
  await enricher.enrich("https://body.example/a");
  check("body JSON-LD within the cap is kept", parsed.includes('"NewsArticle"'));

  // (d) Probe: an article node without section/keywords waits for a breadcrumb.
  const probe = metadataProbe();
  const bare = JSON.stringify({ "@type": "NewsArticle", headline: "H" });
  const crumbs = JSON.stringify({ "@type": "BreadcrumbList", itemListElement: [] });
  let html = `<html><head><script type="application/ld+json">${bare}</script></head><body>`;
  check("probe: bare article in head keeps reading", probe(html) === false);
  html += `<p>…</p><script type="application/ld+json">${crumbs}</script>`;
  check("probe: …until the breadcrumb arrives", probe(html) === true);
  const probe2 = metadataProbe();
  check("probe: no stop before </head>", probe2(`<html><head><script type="application/ld+json">${ld}</script>`) === false);
  check("probe: split </head> across chunks", probe2(`<html><head><script type="application/ld+json">${ld}</script></he`) === false && probe2(`<html><head><script type="application/ld+json">${ld}</script></head>`) === true);
  cfg.pipeline.metadataEnricher.maxBytes = savedCap;
}

// ---- 9. separate API / scrape pools + per-host cap --------------------------

{
  let apiDone = false;
  const inflight = new Map();
  let maxPerHost = 0;
  const slow = {
    async request(req) {
      const host = new URL(req.url).host;
      if (host === INSTANCE) {
        return resp(200, {});
      }
      inflight.set(host, (inflight.get(host) ?? 0) + 1);
      maxPerHost = Math.max(maxPerHost, inflight.get(host));
      await sleep(40);
      inflight.set(host, inflight.get(host) - 1);
      return resp(200, "");
    },
  };
  const storage = new StorageFacade(memBackend());
  const net = new NetFacade(slow, storage, { apiConcurrency: 2, scrapeConcurrency: 4, scrapePerHost: 2, userAgent: "t" });
  const scrapes = Array.from({ length: 12 }, (_, i) => net.scrape({ url: `https://h${i % 2}.example/${i}` }));
  let anyScrapeDone = false;
  scrapes.forEach((p) => p.then(() => (anyScrapeDone = true)));
  await net.api({ url: `https://${INSTANCE}/api/v1/statuses/1` });
  apiDone = !anyScrapeDone; // answered while every scrape slot was still busy
  await Promise.all(scrapes);
  check("API call doesn't queue behind saturated scrapes", apiDone);
  check(`per-host scrape cap honoured (max ${maxPerHost})`, maxPerHost <= 2);
}

// ---- 10. co-occurrence batching == per-item counts ---------------------------

{
  // Deterministic fixture: 300 items over a 40-tag vocabulary.
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const vocab = Array.from({ length: 40 }, (_, i) => "tag" + i);
  const fixture = Array.from({ length: 300 }, () => {
    const k = 1 + Math.floor(rand() * 6);
    return Array.from({ length: k }, () => vocab[Math.floor(rand() * (rand() < 0.5 ? 6 : 40))]);
  });
  // The old per-item algorithm, verbatim: one read-modify-write per item.
  const ref = { n: 0, df: {}, co: {} };
  for (const topics of fixture) {
    const uniq = [...new Set(topics)].filter(Boolean);
    if (uniq.length === 0) continue;
    ref.n += 1;
    for (const t of uniq) ref.df[t] = (ref.df[t] ?? 0) + 1;
    for (let i = 0; i < uniq.length; i++)
      for (let j = i + 1; j < uniq.length; j++) {
        const key = CooccurrenceStore.pairKeyFor(uniq[i], uniq[j]);
        ref.co[key] = (ref.co[key] ?? 0) + 1;
      }
  }
  const sameCounts = (a, b) =>
    a.n === b.n &&
    Object.keys(a.df).length === Object.keys(b.df).length &&
    Object.entries(a.df).every(([k, v]) => b.df[k] === v) &&
    Object.keys(a.co).length === Object.keys(b.co).length &&
    Object.entries(a.co).every(([k, v]) => b.co[k] === v);

  const fa = new StorageFacade(memBackend());
  const perItem = new CooccurrenceStore(fa);
  for (const t of fixture) {
    await perItem.observe(t);
    await perItem.flush();
  }
  const fb = new StorageFacade(memBackend());
  const batched = new CooccurrenceStore(fb);
  await Promise.all(fixture.map((t) => batched.observe(t)));
  const beforeFlush = await batched.snapshot();
  const storedBefore = await fb.get("CACHE", "cooccurrence", 3);
  await batched.flush();
  const afterFlush = await new CooccurrenceStore(fb).snapshot();

  check("batched: nothing written before flush", storedBefore === null);
  check("batched snapshot (pending) == per-item counts", sameCounts(beforeFlush, ref));
  check("batched flush == per-item counts", sameCounts(afterFlush, ref));
  check("flush-per-item == per-item counts", sameCounts(await perItem.snapshot(), ref));

  // Same counts ⇒ same derived tree.
  const tree = async (facade) => {
    const ts = new TopicStore(facade);
    await new TopicHierarchy(ts, new CooccurrenceStore(facade), cfg.topics).recompute();
    const t = await ts.getTree();
    return JSON.stringify(Object.keys(t).sort().map((k) => [k, t[k].parents, t[k].df]));
  };
  check("identical topic tree from both", (await tree(fa)) === (await tree(fb)));

  // Two flushes (split batches) are still exact.
  const fc = new StorageFacade(memBackend());
  const split = new CooccurrenceStore(fc);
  for (const t of fixture.slice(0, 150)) await split.observe(t);
  const f1 = split.flush();
  for (const t of fixture.slice(150)) await split.observe(t); // during the first write
  await f1;
  await split.flush();
  check("overlapping flushes lose nothing", sameCounts(await split.snapshot(), ref));

  // A run's own store reads once and ends up with the same counts, in storage too.
  const memory = memBackend();
  let reads = 0;
  const fe = new StorageFacade({ ...memory, get: (t, k) => (k === "cooccurrence" && reads++, memory.get(t, k)) });
  await fe.set("CACHE", "cooccurrence", await fb.get("CACHE", "cooccurrence", 3), 3);
  await fe.set("CACHE", "cooccurrencePairs", await fb.get("CACHE", "cooccurrencePairs", 1), 1);
  const run = new CooccurrenceStore(fe, Date.now, { forOneRun: true });
  const before = { ...(await run.snapshot()).df };
  for (const t of fixture.slice(0, 150)) await run.observe(t);
  await run.flush();
  for (const t of fixture.slice(150)) await run.observe(t);
  const seen = await run.snapshot();
  const plain = new CooccurrenceStore(fb);
  for (const t of fixture) await plain.observe(t);
  await plain.flush();
  check("a run's store: same counts as one that reads every time", sameCounts(seen, await plain.snapshot()) && JSON.stringify(before) !== JSON.stringify(seen.df));
  check("…stored", sameCounts(await new CooccurrenceStore(fe).snapshot(), seen));
  check("…read from storage once by the run", reads === 2, reads); // and once by the check above

  // Bounded pruning.
  const savedCo = { ...cfg.cooccurrence };
  Object.assign(cfg.cooccurrence, { maxTags: 20, maxPairs: 60, pruneToFraction: 0.5 });
  const fd = new StorageFacade(memBackend());
  const pruned = new CooccurrenceStore(fd);
  for (const t of fixture) await pruned.observe(t);
  await pruned.flush();
  const p = await pruned.snapshot();
  const tags = Object.keys(p.df);
  check(`pruned tags ≤ maxTags (${tags.length})`, tags.length <= 20);
  check(`pruned pairs ≤ maxPairs (${Object.keys(p.co).length})`, Object.keys(p.co).length <= 60);
  const topRef = Object.entries(ref.df).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k]) => k);
  check("most frequent tags survive with exact df", topRef.every((t) => p.df[t] === ref.df[t]));
  check("no orphan pairs after pruning", Object.keys(p.co).every((k) => k.split("\u0000").every((t) => t in p.df)));
  check("N is never reduced", p.n === ref.n);
  Object.assign(cfg.cooccurrence, savedCo);
}

// ---- report ----------------------------------------------------------------

if (failures.length) {
  console.error(`refresh tests: ${failures.length} FAILED, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`refresh tests: ${passed} checks passed`);

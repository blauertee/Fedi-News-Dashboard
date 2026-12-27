/**
 * Extension background refresh tests. Two parts, both against the compiled
 * output in `public/dist` (`npm test` builds first), no dependencies:
 *
 *  1. `app/BackgroundPolicy` — the pure scheduling rules: due / not due (and
 *     the `refresh.background.minIntervalMs` floor), turned off (setting or
 *     interval 0), signed out, offline, away/locked, back-off after failures
 *     (doubling, capped, never before a 429's reset), a rejected sign-in
 *     parking the background until a refresh succeeds elsewhere, and when the
 *     next alarm is set.
 *  2. `app/BackgroundRefresher` end to end over a fake Mastodon instance and an
 *     in-memory storage: a due tick runs the tab's cycle on a headless wall and
 *     writes wall + cursor + timestamp + broadcast; a tick that isn't due, a
 *     held refresh lock, a disabled setting, a back-off, a rejected sign-in all
 *     make **zero requests**; a logout mid-run — announced or not, before or
 *     during the writes — keeps nothing; dismissed stories stay away; a quiet
 *     refresh doesn't age stories off; a story's video survives.
 *
 * A run that is stopped or past its deadline neither stores nor fetches anything
 * more; one cut off after any write leaves a state the next run repairs.
 *
 * Run: `npm test` (built first).
 */

const B = "../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;

const { getConfig } = await import(`${B}/config/Config.js`);
const P = await import(`${B}/app/BackgroundPolicy.js`);
const { BackgroundRefresher } = await import(`${B}/app/BackgroundRefresher.js`);
const { NewsPool } = await import(`${B}/app/NewsPool.js`);
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);
const { LocalLockRunner } = await import(`${B}/platform/sync/LockRunner.js`);
const { SettingsStore } = await import(`${B}/app/SettingsStore.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { WallCacheStore } = await import(`${B}/app/WallCacheStore.js`);
const { DismissedStore } = await import(`${B}/app/DismissedStore.js`);
const { runRefreshCycle } = await import(`${B}/app/RefreshCycle.js`);

let passed = 0;
const failures = [];
function check(name, cond) {
  if (cond) passed++;
  else failures.push(name);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cfg = getConfig();
const BG = cfg.refresh.background;
const MIN = 60_000;
const NOW = Date.parse("2026-12-25T09:00:00Z");

// ---- 1. policy -------------------------------------------------------------

const base = (over = {}) => ({
  now: NOW,
  enabled: true,
  signedIn: true,
  intervalMs: 10 * MIN,
  lastRefreshAt: NOW - BG.minIntervalMs - MIN,
  online: true,
  idle: "active",
  state: { ...P.INITIAL_STATE },
  ...over,
});
const reason = (i) => {
  const d = P.decide(i);
  return d.run ? "run" : d.reason;
};

{
  check("due: last refresh older than the interval runs", reason(base()) === "run");
  check("never refreshed: runs", reason(base({ lastRefreshAt: null })) === "run");
  check("not due: refreshed 3 min ago", reason(base({ lastRefreshAt: NOW - 3 * MIN })) === "notDue");
  check(
    "a short user interval is floored at minIntervalMs",
    reason(base({ intervalMs: 1 * MIN, lastRefreshAt: NOW - BG.minIntervalMs + MIN })) === "notDue" &&
      reason(base({ intervalMs: 1 * MIN, lastRefreshAt: NOW - BG.minIntervalMs })) === "run",
  );
  check(
    "a long user interval is respected",
    reason(base({ intervalMs: 60 * MIN, lastRefreshAt: NOW - 45 * MIN })) === "notDue",
  );
  check("refreshed by a tab 20 min ago: the background leaves it", reason(base({ lastRefreshAt: NOW - 20 * MIN })) === "notDue");
  check("setting off: skip", reason(base({ enabled: false })) === "disabled");
  check("refresh interval 0 (turned off): skip", reason(base({ intervalMs: 0 })) === "intervalOff");
  check("signed out: skip", reason(base({ signedIn: false })) === "signedOut");
  check("offline: skip", reason(base({ online: false })) === "offline");
  check("idle: skip", reason(base({ idle: "idle" })) === "away");
  check("screen locked: skip", reason(base({ idle: "locked" })) === "away");
  check("no idle API (Android): runs", reason(base({ idle: null })) === "run");
  check(
    "not due wins over away (no need to ask the OS)",
    reason(base({ lastRefreshAt: NOW, idle: "idle" })) === "notDue",
  );

  // next alarm
  const notDue = base({ lastRefreshAt: NOW - 3 * MIN });
  check(
    "not due: next check exactly when due",
    P.nextCheckAt(notDue, P.decide(notDue)) === NOW - 3 * MIN + BG.minIntervalMs,
  );
  const almost = base({ lastRefreshAt: NOW - BG.minIntervalMs + 1000 });
  check(
    "next check never sooner than minAlarmDelayMs",
    P.nextCheckAt(almost, P.decide(almost)) === NOW + BG.minAlarmDelayMs,
  );
  for (const over of [{ enabled: false }, { intervalMs: 0 }, { signedIn: false }]) {
    const i = base(over);
    check(`${reason(i)}: only the fallback alarm`, P.nextCheckAt(i, P.decide(i)) === null);
  }
  const away = base({ idle: "idle" });
  check("away: look again after the fallback period", P.nextCheckAt(away, P.decide(away)) === NOW + BG.alarmPeriodMinutes * MIN);

  // back-off
  const fail = (state, kind = "network", retryAt = null, now = NOW) =>
    P.afterRun(state, { type: "failed", kind, retryAt }, now, 10 * MIN);
  let r = fail(P.INITIAL_STATE);
  check("1st failure: back off retryBaseMs", r.state.failures === 1 && r.state.retryAfter === NOW + BG.retryBaseMs);
  check("1st failure: next check at the back-off end", r.next === NOW + BG.retryBaseMs);
  const during = base({ state: r.state, now: NOW + 1000 });
  check("during back-off: skip even though due", reason(during) === "backoff");
  check("during back-off: next check at its end", P.nextCheckAt(during, P.decide(during)) === NOW + BG.retryBaseMs);
  check("after back-off: runs", reason(base({ state: r.state, now: NOW + BG.retryBaseMs })) === "run");
  r = fail(r.state);
  check("2nd failure doubles", r.state.retryAfter === NOW + 2 * BG.retryBaseMs);
  let s = P.INITIAL_STATE;
  for (let k = 0; k < 20; k++) s = fail(s).state;
  check("back-off is capped at retryMaxMs", s.retryAfter === NOW + BG.retryMaxMs);
  const reset = NOW + BG.retryBaseMs + 7 * MIN;
  r = fail(P.INITIAL_STATE, "rateLimited", reset);
  check("429: never before the server's reset", r.state.retryAfter === reset && r.next === reset);
  r = fail(P.INITIAL_STATE, "rateLimited", NOW + 1000);
  check("429 with an early reset: still the minimum back-off", r.state.retryAfter === NOW + BG.retryBaseMs);
  // Times written while the clock was wrong (as in the tab's scheduler).
  check("a last refresh in the future doesn't count: runs", reason(base({ lastRefreshAt: NOW + 400 * 24 * 60 * MIN })) === "run");
  check(
    "a back-off far in the future is ignored",
    reason(base({ state: { ...P.INITIAL_STATE, failures: 1, retryAfter: NOW + 400 * 24 * 60 * MIN } })) === "run",
  );
  check(
    "a sign-in rejection from the future is ignored",
    reason(base({ state: { ...P.INITIAL_STATE, failures: 1, authRejectedAt: NOW + 400 * 24 * 60 * MIN } })) === "run",
  );
  const out = P.afterRun({ failures: 3, retryAfter: NOW + MIN, authRejectedAt: 0 }, { type: "signedOut" }, NOW, 10 * MIN);
  check("signed out mid-run: clean slate, fallback alarm only", out.state.failures === 0 && out.state.retryAfter === 0 && out.next === null);
  const ok = P.afterRun(s, { type: "ran", at: NOW }, NOW, 10 * MIN);
  check("success clears the back-off", ok.state.failures === 0 && ok.state.retryAfter === 0);
  check("success: next check one interval later", ok.next === NOW + BG.minIntervalMs);
  const busy = P.afterRun(P.INITIAL_STATE, { type: "busy" }, NOW, 10 * MIN);
  check("lock busy: no failure counted, look again soon", busy.state.failures === 0 && busy.next === NOW + BG.minAlarmDelayMs);

  // rejected sign-in
  r = fail(P.INITIAL_STATE, "auth");
  check("401: parked (fallback alarm only)", r.next === null && r.state.authRejectedAt === NOW);
  check(
    "401: stays quiet while no refresh succeeded since",
    reason(base({ state: r.state, now: NOW + 5 * 60 * MIN, lastRefreshAt: NOW - 11 * MIN })) === "authRejected",
  );
  check(
    "401: resumes once a tab refreshed after signing in again",
    reason(base({ state: r.state, now: NOW + 60 * MIN, lastRefreshAt: NOW + 15 * MIN })) === "run",
  );
}

// ---- 2. BackgroundRefresher end to end -------------------------------------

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
    async replaceProfile(entries, keep) {
      for (const k of await this.list("PROFILE")) if (!keep.includes(k)) await this.delete("PROFILE", k);
      for (const [k, v] of entries) await this.set("PROFILE", k, v);
    },
    async list(t, prefix = "") {
      return [...m.keys()].filter((k) => k.startsWith(t + "\u0001" + prefix)).map((k) => k.slice(t.length + 1));
    },
  };
}

function resp(status, body, headers = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return { finalUrl: "", status, ok: status >= 200 && status < 300, headers, text: async () => text, json: async () => JSON.parse(text) };
}

function rawStatus(id) {
  return {
    id: String(id),
    uri: `https://${INSTANCE}/users/a/statuses/${id}`,
    url: `https://${INSTANCE}/@a/${id}`,
    created_at: new Date(Date.now() - 5 * MIN).toISOString(),
    content: "",
    favourites_count: 1,
    reblogs_count: 0,
    card: { type: "link", url: `https://news${id % 5}.example/s/${id}`, title: "T" + id, description: "", image: null, provider_name: "" },
    tags: [],
    reblog: null,
    media_attachments: [],
    account: { id: "1", acct: "a", display_name: "", url: "", followers_count: 0 },
  };
}

/** A scripted instance; `mode` makes the timeline answer 401 / 429. */
class FakeInstance {
  constructor() {
    this.timeline = [];
    this.requests = 0;
    this.refetched = 0; // statuses asked for one by one (likes and boosts)
    this.mode = "ok";
    this.onTimeline = null;
  }
  async request(req) {
    this.requests++;
    const u = new URL(req.url);
    if (u.host !== INSTANCE) return resp(503, "down");
    if (u.pathname === "/api/v1/timelines/home") {
      await this.onTimeline?.();
      if (this.mode === "401") return resp(401, { error: "The access token is invalid" });
      if (this.mode === "429") {
        return resp(429, { error: "Too many requests" }, { "x-ratelimit-reset": new Date(Date.now() + 10 * MIN).toISOString() });
      }
      const since = u.searchParams.get("since_id");
      const out = this.timeline.filter((s) => (!since || +s.id > +since) && (!u.searchParams.has("max_id") || +s.id < +u.searchParams.get("max_id"))).sort((a, b) => +b.id - +a.id).slice(0, Number(u.searchParams.get("limit")));
      return resp(200, out);
    }
    const m = u.pathname.match(/^\/api\/v1\/statuses\/(\d+)$/);
    if (m) {
      this.refetched++;
      const s = this.timeline.find((x) => x.id === m[1]);
      return s ? resp(200, s) : resp(404, {});
    }
    return resp(404, "?");
  }
}

/** A BroadcastChannel stand-in: records posts, lets the test inject messages. */
function bus() {
  const handlers = new Set();
  const posted = [];
  return {
    posted,
    emit: (msg) => handlers.forEach((h) => h(msg)),
    channel: () => ({
      post: (m) => posted.push(m),
      subscribe: (h) => (handlers.add(h), () => handlers.delete(h)),
    }),
  };
}

async function world({ signedIn = true } = {}) {
  const fake = new FakeInstance();
  for (let i = 1001; i <= 1020; i++) fake.timeline.push(rawStatus(i));
  const storage = new StorageFacade(memBackend());
  if (signedIn) {
    await storage.set("SECRET", "accessToken", "tok", 1);
    await storage.set("SECRET", "instance", INSTANCE, 1);
  }
  const net = new NetFacade(fake, storage, {
    apiConcurrency: cfg.net.apiConcurrency,
    scrapeConcurrency: cfg.net.scrapeConcurrency,
    scrapePerHost: cfg.net.scrapePerHost,
    userAgent: "test",
  });
  const b = bus();
  const locks = new LocalLockRunner();
  const platform = { net, storage, locks, channel: b.channel, locationConsent: { granted: async () => true, request: async () => true } };
  let idle = "active";
  let clock = Date.now();
  const bg = new BackgroundRefresher({
    platform,
    idleState: async () => idle,
    online: () => true,
    now: () => clock,
  });
  return {
    fake,
    storage,
    bus: b,
    locks,
    bg,
    wall: new WallCacheStore(storage),
    settings: new SettingsStore(storage),
    setIdle: (s) => (idle = s),
    advance: (ms) => (clock += ms),
    get now() {
      return clock;
    },
  };
}

{
  // A due tick (cold cache) refreshes exactly like a tab, then broadcasts.
  const w = await world();
  let t = await w.bg.tick("test");
  check("cold cache, signed in: background runs", t.outcome?.type === "ran");
  const items = await w.wall.load();
  check("wall cache written (20 stories)", items.length === 20);
  check("timestamp written = run time", (await w.wall.loadLastFetch()) === t.outcome.at);
  check("delta cursor committed", (await w.storage.get("CACHE", "timelineCursor", 1))?.sinceId === "1020");
  const msg = w.bus.posted.at(-1);
  check(
    "posted `refreshed` on WALL_CHANNEL with the delta",
    msg?.type === "refreshed" && msg.at === t.outcome.at && msg.newItems.length === 20,
  );
  check("next check one interval later", t.next === t.outcome.at + P.backgroundIntervalMs(cfg.progressive.REFRESH_INTERVAL_MS));

  // Right after: not due — no request at all.
  w.fake.requests = 0;
  t = await w.bg.tick("test");
  check("not due: skipped with zero requests", t.decision.reason === "notDue" && w.fake.requests === 0);

  // Due again with 3 new statuses: a since_id delta, merged into the wall.
  for (let i = 1021; i <= 1023; i++) w.fake.timeline.push(rawStatus(i));
  w.advance(P.backgroundIntervalMs(cfg.progressive.REFRESH_INTERVAL_MS));
  w.fake.requests = 0;
  t = await w.bg.tick("test");
  check("due again: runs a delta", t.outcome?.type === "ran" && (await w.wall.load()).length === 23);
  check("delta broadcast carries only the new stories", w.bus.posted.at(-1).newItems.length === 3);
  check(
    `of the 20 known stories only the background's share is asked for again (${w.fake.refetched})`,
    w.fake.refetched === BG.requestBudget && BG.requestBudget < 20,
  );

  // Away from the machine: no request.
  w.advance(P.backgroundIntervalMs(cfg.progressive.REFRESH_INTERVAL_MS));
  w.setIdle("locked");
  w.fake.requests = 0;
  t = await w.bg.tick("test");
  check("screen locked: skipped with zero requests", t.decision.reason === "away" && w.fake.requests === 0);
  w.setIdle("active");

  // A tab holds the refresh lock: the background never refreshes concurrently.
  let release;
  const held = w.locks.run("fedi-news:refresh", () => new Promise((r) => (release = r)));
  await sleep(1);
  w.fake.requests = 0;
  t = await w.bg.tick("test");
  check("lock held by a tab: busy, zero requests", t.outcome?.type === "busy" && w.fake.requests === 0);
  check("lock busy: look again after minAlarmDelayMs", t.next === w.now + BG.minAlarmDelayMs);
  // The tab finishes its refresh (writes the timestamp) and releases.
  await w.wall.saveLastFetch(w.now);
  release();
  await held;
  w.fake.requests = 0;
  t = await w.bg.tick("test");
  check("after the tab refreshed: not due, zero requests", t.decision.reason === "notDue" && w.fake.requests === 0);

  // Setting turned off: nothing.
  w.advance(P.backgroundIntervalMs(cfg.progressive.REFRESH_INTERVAL_MS));
  await w.settings.setBackgroundRefresh(false);
  w.fake.requests = 0;
  t = await w.bg.tick("test");
  check("setting off: skipped with zero requests", t.decision.reason === "disabled" && w.fake.requests === 0);
  await w.settings.setBackgroundRefresh(true);
  await w.settings.setRefreshIntervalMs(0);
  t = await w.bg.tick("test");
  check("refresh interval 0: skipped with zero requests", t.decision.reason === "intervalOff" && w.fake.requests === 0);
}

{
  // The names of the region's places come with a background run, after an edition was made without them.
  const w = await world();
  await w.storage.set("PROFILE", "homeRegion", { place: "Alpbach", name: "Tirol", country: "AT", id: 2763586 }, 1);
  const own = w.fake.request.bind(w.fake);
  const row = (q, name) => `<http://www.wikidata.org/entity/Q${q}>\t"${name}"@de\n`;
  w.fake.request = (req) => {
    if (!req.url.startsWith(cfg.region.gazetteer.endpoint)) return own(req);
    const query = new URLSearchParams(req.body).get("query");
    const text = /VALUES/.test(query) ? "?name\t?d\n" : /P1566/.test(query) ? `?r\t?name\n${row(42880, "Tirol")}` : `?p\t?name\n${row(660585, "Alpbach")}`;
    return Promise.resolve({ ok: true, status: 200, headers: {}, finalUrl: req.url, text: async () => text, json: async () => null });
  };
  await w.bg.tick("test");
  const isOutdated = () => w.storage.get("CACHE", "editionOutdated", 1);
  check("the region's places have come: the edition is to be made anew, and open tabs hear of it", (await isOutdated()) === true && w.bus.posted.filter((m) => m.type === "region").length === 1, w.bus.posted.map((m) => m.type));
  await w.storage.delete("CACHE", "editionOutdated");
  w.advance(P.backgroundIntervalMs(cfg.progressive.REFRESH_INTERVAL_MS));
  await w.bg.tick("test");
  check("…once", (await isOutdated()) === null && w.bus.posted.filter((m) => m.type === "region").length === 1);
}

{
  // 429: quiet failure, persisted back-off until the reset, no retry before.
  const w = await world();
  w.fake.mode = "429";
  let t = await w.bg.tick("test");
  check("429: failed quietly as rateLimited", t.outcome?.type === "failed" && t.outcome.kind === "rateLimited");
  check("429: nothing written", (await w.wall.load()).length === 0 && (await w.wall.loadLastFetch()) === null);
  check("429: no broadcast", w.bus.posted.length === 0);
  check("429: next check not before the server's reset", t.next >= w.now + 10 * MIN - 5000);
  w.fake.mode = "ok";
  w.fake.requests = 0;
  w.advance(BG.retryBaseMs + 3 * MIN);
  t = await w.bg.tick("test");
  check("429: still backing off before the reset, zero requests", t.decision.reason === "backoff" && w.fake.requests === 0);
}

{
  // 401: parked until a refresh succeeds elsewhere.
  const w = await world();
  w.fake.mode = "401";
  let t = await w.bg.tick("test");
  check("401: failed quietly as auth", t.outcome?.type === "failed" && t.outcome.kind === "auth");
  w.fake.requests = 0;
  w.advance(5 * 60 * MIN);
  t = await w.bg.tick("test");
  check("401: hours later still quiet, zero requests", t.decision.reason === "authRejected" && w.fake.requests === 0);
  // The user signs in again in a tab, which refreshes.
  w.fake.mode = "ok";
  await w.wall.saveLastFetch(w.now - BG.minIntervalMs - MIN);
  t = await w.bg.tick("test");
  check("401: resumes after a tab's successful refresh", t.outcome?.type === "ran");
}

{
  // Signed out: nothing.
  const w = await world({ signedIn: false });
  const t = await w.bg.tick("test");
  check("signed out: skipped with zero requests", t.decision.reason === "signedOut" && w.fake.requests === 0);
}

{
  // A logout in a tab while the background is fetching: nothing is written back.
  const w = await world();
  w.fake.onTimeline = async () => w.bus.emit({ type: "loggedOut" });
  const t = await w.bg.tick("test");
  check("logout mid-run: run abandoned, not a failure", t.outcome?.type === "signedOut" && t.next === null);
  check(
    "logout mid-run: no wall, cursor or timestamp written",
    (await w.wall.load()).length === 0 &&
      (await w.wall.loadLastFetch()) === null &&
      (await w.storage.get("CACHE", "timelineCursor", 1)) === null,
  );
  check("logout mid-run: no broadcast", w.bus.posted.length === 0);
}

{
  // The same logout when the message is late: the stored session decides.
  const w = await world();
  w.fake.onTimeline = () => w.storage.wipeSession();
  const t = await w.bg.tick("test");
  check("logout without its message: abandoned", t.outcome?.type === "signedOut");
  check(
    "logout without its message: nothing written back, no broadcast",
    (await w.wall.load()).length === 0 && (await w.wall.loadLastFetch()) === null && w.bus.posted.length === 0,
  );

  // …or signing in to another account on the same server meanwhile.
  const v = await world();
  v.fake.onTimeline = () => v.storage.set("SECRET", "accessToken", "someone-else", 1);
  const t2 = await v.bg.tick("test");
  check("another account signed in mid-run: nothing kept", t2.outcome?.type === "signedOut" && (await v.wall.load()).length === 0);

  // The logout lands between two writes: they are taken back under the lock.
  const x = await world();
  const set = x.storage.set.bind(x.storage);
  x.storage.set = async (tier, key, value, rev) => {
    await set(tier, key, value, rev);
    if (key === "wallItems" && value.length > 0) await x.storage.delete("SECRET", "accessToken");
  };
  const t3 = await x.bg.tick("test");
  check("logout during the writes: reported", t3.outcome?.type === "signedOut");
  check(
    "logout during the writes: wall, cursor and timestamp taken back",
    (await x.wall.load()).length === 0 &&
      (await x.wall.loadLastFetch()) === null &&
      (await x.storage.get("CACHE", "timelineCursor", 1)) === null,
  );
}

{
  // Stories sent away in a tab stay away: earlier ones, and one while it runs.
  const w = await world();
  const urlOf = (id) => `https://news${id % 5}.example/s/${id}`;
  await new DismissedStore(w.storage).add(urlOf(1005));
  let asked = 0;
  w.fake.onTimeline = async () => {
    if (!asked++) w.bus.emit({ type: "dismissed", url: urlOf(1006), dismissed: true });
  };
  await w.bg.tick("test");
  const urls = (await w.wall.load()).map((i) => i.canonicalUrl);
  check("dismissed earlier: not on the background's wall", urls.length > 0 && !urls.includes(urlOf(1005)));
  check("dismissed while it runs: not on the background's wall", !urls.includes(urlOf(1006)));
  check("dismissed: the rest is there", urls.length === 18);
}

{
  // A refresh without new stories ages nothing off (rather yesterday's than none)…
  const w = await world();
  await w.bg.tick("test");
  const items = await w.wall.load();
  const video = { kind: "file", src: "https://news.example/clip.mp4", poster: null, width: 0, height: 0, durationSec: 5, provider: "", rule: "" };
  items[0].video = video;
  for (const i of items) i.sourcePostCreatedAt = new Date(Date.now() - cfg.cache.maxItemAgeMs - 60 * MIN).toISOString();
  await w.wall.save(items);
  w.advance(P.backgroundIntervalMs(cfg.progressive.REFRESH_INTERVAL_MS));
  let t = await w.bg.tick("test");
  const kept = await w.wall.load();
  check("quiet refresh: old stories stay", t.outcome?.type === "ran" && kept.length === 20);
  check("a cached story's video survives the re-score", kept.some((i) => i.video?.src === video.src));
  // …until fresher ones arrive.
  w.fake.timeline.push(rawStatus(1021));
  w.advance(P.backgroundIntervalMs(cfg.progressive.REFRESH_INTERVAL_MS));
  t = await w.bg.tick("test");
  check("fresh story in: the old ones age off", (await w.wall.load()).length === 1);
}

{
  // The saved wall is gone (an update changed its shape), the cursor isn't: the
  // background must rebuild the whole wall, not add a delta to nothing.
  const w = await world();
  await w.bg.tick("test");
  await w.storage.set("CACHE", "wallItems", [{ old: true }], 1);
  check("a wall in another revision counts as not saved", (await w.wall.isSaved()) === false);
  w.advance(P.backgroundIntervalMs(cfg.progressive.REFRESH_INTERVAL_MS));
  await w.bg.tick("test");
  check("discarded wall: rebuilt in full", (await w.wall.load()).length === 20 && (await w.wall.isSaved()));
}

{
  // The shared cycle, driven directly: progress of an abandoned run is dropped.
  const abort = new AbortController();
  const seen = [];
  let threw = false;
  const deps = {
    refresher: {
      refresh: async (_known, _budget, onProgress) => {
        onProgress(1, 2);
        abort.abort();
        onProgress(2, 2);
        return { newItems: [], knownStatuses: new Map() };
      },
    },
  };
  await runRefreshCycle(deps, new NewsPool([], () => false), {
    signal: abort.signal,
    onProgress: (done) => seen.push(done),
  }).catch(() => (threw = true));
  check("abandoned run: no more progress reported", seen.length === 1 && seen[0] === 1);
  check("abandoned run: throws before any write", threw);
}

{
  // The pool's rules, the same in a tab and here.
  const item = (url, extra = {}) => ({
    canonicalUrl: url,
    outletDomain: new URL(url).hostname,
    sourcePostCreatedAt: new Date().toISOString(),
    interestSignal: 0,
    sharers: {},
    ...extra,
  });
  const wall = new NewsPool(
    [item("https://a.example/1"), item("https://blocked.example/1"), item("https://a.example/hidden", { interestSignal: -1 })],
    (d) => d === "blocked.example",
  );
  check("pool: blocked outlets don't join; what the interests hide stays for the composer to leave out", wall.currentItems.length === 2 && !wall.knownUrls().has("https://blocked.example/1"));
  wall.appendItems([item("https://a.example/1"), item("https://a.example/2"), item("https://blocked.example/2")]);
  check("pool: append skips known + blocked", wall.knownUrls().size === 3);
  wall.currentItems[0].read = true;
  wall.applyUpdates([item("https://a.example/1", { score: 9 }), item("https://a.example/2", { interestSignal: -1 })]);
  check("pool: an update keeps `read`", wall.currentItems[0].read === true && wall.currentItems[0].score === 9);
  check("pool: marking read reports whether anything changed", wall.markRead(["https://a.example/2", "https://gone.example/"]) === true && wall.markRead(["https://a.example/2"]) === false);
  wall.dismiss("https://a.example/hidden");
  wall.appendItems([item("https://a.example/hidden")]);
  check("pool: a dismissed story leaves and never comes back", wall.currentItems.length === 2 && wall.knownUrls().has("https://a.example/hidden"));
  wall.appendItems([item("https://a.example/old", { sourcePostCreatedAt: new Date(Date.now() - cfg.cache.maxItemAgeMs - MIN).toISOString() })]);
  wall.pruneExpired();
  check("pool: aged-off items are pruned", wall.currentItems.length === 2);
}

{
  // "Sign out and delete everything" in a tab while the background fetches: the
  // tab announces it, then wipes. The run must not write anything after that —
  // not the topics of the old account's posts either — nor fetch another page.
  const w = await world();
  await new TopicStore(w.storage).setInterest("politics", 0.5);
  for (const s of w.fake.timeline) s.tags = [{ name: "politics" }];
  w.fake.onTimeline = async () => {
    w.bus.emit({ type: "stopBackground" });
    await w.storage.wipeSession();
    await w.storage.wipeProfile();
  };
  await w.bg.tick("test");
  check("sign-out mid-run: the wiped profile stays empty", (await w.storage.list("PROFILE")).length === 0);
  const left = (await w.storage.list("CACHE")).filter((k) => k !== "backgroundRefreshState" && k !== "wallItems");
  check(`sign-out mid-run: nothing of the account in the cache (${left})`, left.length === 0 && (await w.wall.load()).length === 0);
  check(`sign-out mid-run: no request after it (${w.fake.requests})`, w.fake.requests === 1);
}

{
  // Switched off in Settings while article pages are being fetched: those still
  // waiting their turn are not fetched any more.
  const w = await world();
  let pages = 0;
  const request = w.fake.request.bind(w.fake);
  w.fake.request = async (req) => {
    const res = await request(req);
    if (!req.url.includes(INSTANCE)) {
      pages++;
      w.bus.emit({ type: "stopBackground" });
      await sleep(5);
    }
    return res;
  };
  await w.bg.tick("test");
  check(`switched off mid-run: queued article pages are not fetched (${pages} of 20)`, pages > 0 && pages <= cfg.net.scrapeConcurrency);
  check("switched off mid-run: no wall written", (await w.wall.load()).length === 0);
}

{
  // A run past its deadline gave up the lock: whatever it still does is dropped.
  const w = await world();
  const limit = cfg.refresh.scheduler.taskTimeoutMs;
  let answer;
  w.fake.onTimeline = () => new Promise((r) => (answer = r));
  cfg.refresh.scheduler.taskTimeoutMs = 20;
  const t = await w.bg.tick("test");
  cfg.refresh.scheduler.taskTimeoutMs = limit;
  check("deadline: reported as a failure", t.outcome?.type === "failed" && t.outcome.kind === "timeout");
  const before = JSON.stringify([await w.storage.list("PROFILE"), await w.storage.list("CACHE")]);
  answer();
  await sleep(50);
  check("deadline: the abandoned run stores nothing more", JSON.stringify([await w.storage.list("PROFILE"), await w.storage.list("CACHE")]) === before);
  check(`deadline: …and fetches nothing more (${w.fake.requests})`, w.fake.requests === 1);
}

{
  // Firefox may suspend the page at any moment. Cut a refresh off after every
  // single write and check what the next wake-up or tab finds: never a cursor
  // past stories the wall doesn't have, never a timestamp without its cursor —
  // and the next run completes the wall.
  const wallKeys = ["wallItems", "timelineCursor", "olderCursor", "lastFetchAt"];
  const order = [];
  let cuts = 0;
  let bad = [];
  for (let allowed = 0; ; allowed++) {
    const w = await world();
    await w.bg.tick("test"); // 20 stories, cursor 1020
    const firstAt = await w.wall.loadLastFetch();
    for (let i = 1021; i <= 1023; i++) w.fake.timeline.push(rawStatus(i));
    w.advance(P.backgroundIntervalMs(cfg.progressive.REFRESH_INTERVAL_MS));
    const set = w.storage.set.bind(w.storage);
    let writes = 0;
    let suspended = false;
    w.storage.set = async (tier, key, value, rev) => {
      if (writes++ >= allowed) suspended = true;
      if (suspended) throw new Error("page gone (simulated)");
      if (wallKeys.includes(key)) order[allowed] = [...(order[allowed] ?? []), key];
      return set(tier, key, value, rev);
    };
    await w.bg.tick("test");
    w.storage.set = set;
    const urls = (await w.wall.load()).length;
    const cursor = (await w.storage.get("CACHE", "timelineCursor", 1))?.sinceId;
    const at = await w.wall.loadLastFetch();
    if (cursor === "1023" && urls !== 23) bad.push(`${allowed}: cursor without the stories`);
    if (at !== firstAt && cursor !== "1023") bad.push(`${allowed}: timestamp without the cursor`);
    if (!suspended) break;
    cuts++;
    w.advance(BG.retryMaxMs);
    await w.bg.tick("test");
    if ((await w.wall.load()).length !== 23) bad.push(`${allowed}: not repaired by the next run`);
  }
  check(`cut off after each of ${cuts} writes: always consistent, always repaired (${bad.join("; ")})`, cuts > 4 && bad.length === 0);
  check(`committed in order: wall, cursor, timestamp (${order.at(-1)})`, order.at(-1)?.join() === "wallItems,timelineCursor,lastFetchAt");
}

if (failures.length) {
  console.error(`background tests: ${failures.length} FAILED of ${passed + failures.length}`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`background tests: ${passed} checks passed`);

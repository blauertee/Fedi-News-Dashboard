/**
 * Wall-completion tests (work package 3). Like the other suites these run
 * against the compiled output in `public/dist` (`npm test` builds first) and
 * need no dependencies: the network is a fake `NetBackend` serving a scripted
 * Mastodon instance, storage an in-memory `StorageBackend` behind the real
 * `StorageFacade`, and the strings are the real `public/lang/en-US.json`.
 *
 * Covered: the visible-window growth invariants ("Show more" only appends the
 * best of the reserve, never moves what's shown, never shows excluded items);
 * "Load older" paging (max_id cursor, bounded pages per click, partial pages,
 * the end state, the fallback cursor, the backfilled-item TTL and ordering);
 * the error taxonomy (status → kind, network/timeout normalisation, the API
 * timeout freeing its pool slot, typed OAuth/API throws, kind → message +
 * action); the update-pill decision; and the scheduler's hang backstop,
 * rate-limit backoff and manual refresh.
 *
 * Run: `npm test` (built first).
 */
import { readFileSync } from "node:fs";

const B = "../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;

globalThis.__APP_STRINGS__ = {
  "en-US": JSON.parse(readFileSync(new URL("../public/lang/en-US.json", import.meta.url), "utf8")),
};
const { loadStrings, getStrings } = await import(`${B}/lang/Strings.js`);
await loadStrings();

const { getConfig } = await import(`${B}/config/Config.js`);
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);
const Errors = await import(`${B}/platform/net/NetErrors.js`);
const { LocalLockRunner } = await import(`${B}/platform/sync/LockRunner.js`);
const { withDeadline } = await import(`${B}/platform/sync/Deadline.js`);
const { SettingsStore } = await import(`${B}/app/SettingsStore.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { FeedRefresher } = await import(`${B}/app/FeedRefresher.js`);
const { WallCacheStore } = await import(`${B}/app/WallCacheStore.js`);
const { RefreshScheduler } = await import(`${B}/app/RefreshScheduler.js`);
const { MastodonApi } = await import(`${B}/mastodon/MastodonApi.js`);
const { OAuthClient } = await import(`${B}/auth/OAuthClient.js`);
const W = await import(`${B}/ui/wallLogic.js`);
const T = await import(`${B}/ui/statusText.js`);
const { isItemExpired } = await import(`${B}/util/age.js`);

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
const HOUR = 3600_000;

/** Deterministic PRNG so property tests are reproducible. */
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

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

function item(i, over = {}) {
  return {
    canonicalUrl: `https://n.example/${i}`,
    postUrl: null,
    sharers: { [String(1000 + i)]: { favourites: 1, reblogs: 0, at: 0 } },
    sourcePostCreatedAt: new Date(Date.now() - 60_000).toISOString(),
    kind: "article",
    title: `T${i}`,
    description: "",
    imageUrl: null,
    outletDomain: "n.example",
    tags: [],
    topics: [],
    engagement: { favourites: 1, reblogs: 0 },
    popularity: 0.5,
    score: 0.5,
    interestSignal: 0,
    gatingTopic: null,
    read: false,
    ...over,
  };
}

/** A scripted home timeline: `count` statuses, newest id highest, 5 min apart. */
class FakeTimeline {
  constructor(count, { firstId = 1000, stepMin = 5 } = {}) {
    this.statuses = [];
    for (let k = 0; k < count; k++) {
      const id = firstId + k;
      this.statuses.push({
        id: String(id),
        uri: `https://${INSTANCE}/s/${id}`,
        url: `https://${INSTANCE}/@a/${id}`,
        created_at: new Date(Date.now() - (count - k) * stepMin * 60_000).toISOString(),
        content: "",
        favourites_count: 1,
        reblogs_count: 0,
        card: { type: "link", url: `https://news.example/story/${id}`, title: "T" + id, description: "", image: null, provider_name: "" },
        tags: [],
        reblog: null,
        media_attachments: [],
        account: { id: "1", acct: "a", display_name: "", url: "", followers_count: 0 },
      });
    }
    this.requests = []; // timeline request URLs
    this.failPage = null; // fail the n-th timeline request of the current run (1-based)
    this.runRequests = 0;
  }
  startRun() {
    this.runRequests = 0;
  }
  async request(req) {
    const u = new URL(req.url);
    if (u.host !== INSTANCE) return resp(404, "not found"); // scrapes
    if (u.pathname !== "/api/v1/timelines/home") return resp(404, "?");
    this.requests.push(req.url);
    this.runRequests++;
    if (this.failPage === this.runRequests) return resp(500, "boom");
    const since = u.searchParams.get("since_id");
    const max = u.searchParams.get("max_id");
    const limit = Number(u.searchParams.get("limit"));
    const out = [...this.statuses]
      .filter((s) => (!since || +s.id > +since) && (!max || +s.id < +max))
      .sort((a, b) => +b.id - +a.id)
      .slice(0, limit);
    return resp(200, out);
  }
}

async function world(backend) {
  const storage = new StorageFacade(memBackend());
  await storage.set("SECRET", "accessToken", "tok", 1);
  const net = new NetFacade(backend, storage, {
    apiConcurrency: 4,
    scrapeConcurrency: 4,
    scrapePerHost: 2,
    userAgent: "t",
    apiTimeoutMs: cfg.net.apiTimeoutMs,
    deadlineGraceMs: cfg.net.deadlineGraceMs,
  });
  const platform = { net, storage, locks: new LocalLockRunner(), channel: () => null };
  const settings = new SettingsStore(storage);
  await settings.load();
  const refresher = new FeedRefresher(platform, settings, new TopicStore(storage), INSTANCE);
  const wall = new WallCacheStore(storage);
  return { storage, net, settings, refresher, wall };
}

async function coldLoad(w) {
  const items = [];
  for await (const ev of w.refresher.stream({ delta: false })) {
    if (ev.type === "settled" && ev.item) items.push(ev.item);
  }
  await w.wall.save(items);
  await w.refresher.commitCursor();
  return items;
}

// ---- 1. visible-window growth ("Show more") --------------------------------

{
  const rand = rng(42);
  let ok = { prefix: true, best: true, excluded: true, grows: true, dupes: true, bounded: true, all: true };
  for (let trial = 0; trial < 200; trial++) {
    const n = 5 + Math.floor(rand() * 120);
    const items = Array.from({ length: n }, (_, i) =>
      item(i, {
        score: Math.round(rand() * 1000) / 1000,
        interestSignal: rand() < 0.1 ? -0.99 : 0, // ~10% hidden
        ...(rand() < 0.15 ? { backfilledAt: Date.now() } : {}),
      }),
    );
    const excluded = (it) => it.interestSignal < -0.9;
    const batch = 1 + Math.floor(rand() * 15);
    // Start: the top `maxVisible` by wall rank are shown.
    const initial = items.filter((i) => !excluded(i)).sort(W.byWallRank).slice(0, 20);
    let shown = initial.map((i) => i.canonicalUrl);
    let windowSize = 20;
    for (let step = 0; step < 300; step++) {
      const visible = new Set(shown);
      const reserve = W.reserveOf(items, (u) => visible.has(u), excluded);
      const plan = W.planShowMore(windowSize, shown.length, reserve, batch);
      const next = [...shown, ...plan.append.map((i) => i.canonicalUrl)];
      if (next.slice(0, shown.length).join() !== shown.join()) ok.prefix = false;
      if (plan.append.map((i) => i.canonicalUrl).join() !== reserve.slice(0, plan.append.length).map((i) => i.canonicalUrl).join()) ok.best = false;
      if (plan.append.some(excluded)) ok.excluded = false;
      if (plan.windowSize < windowSize) ok.grows = false;
      if (new Set(next).size !== next.length) ok.dupes = false;
      if (plan.append.length > batch + Math.max(0, windowSize - shown.length)) ok.bounded = false;
      if (reserve.length === 0 && plan.append.length !== 0) ok.bounded = false;
      shown = next;
      windowSize = plan.windowSize;
    }
    const reachable = items.filter((i) => !excluded(i)).length;
    if (shown.length !== reachable) ok.all = false;
  }
  check("show more never moves what is already shown", ok.prefix);
  check("show more appends the best of the reserve, in wall order", ok.best);
  check("show more never reveals an excluded (blocked/hidden) item", ok.excluded);
  check("the window never shrinks", ok.grows);
  check("no item is shown twice", ok.dupes);
  check("each step adds at most batch (+ free room); nothing from an empty reserve", ok.bounded);
  check("repeated show more reaches every non-excluded item", ok.all);

  const live = item(1, { score: 0.1 });
  const old = item(2, { score: 0.9, backfilledAt: Date.now() });
  check("byWallRank: a 'Load older' item sorts after live ones, whatever its score", W.byWallRank(live, old) < 0);

  const fs = (o) => W.footerState({ wallHasState: false, reserveCount: 0, loadingOlder: false, olderExhausted: false, ...o });
  check("footer: show more while the reserve holds anything", fs({ reserveCount: 3 }) === "showMore");
  check("footer: load older once the reserve is empty", fs({}) === "loadOlder");
  check("footer: loading line while it runs", fs({ loadingOlder: true }) === "loadingOlder");
  check("footer: end state once the timeline is exhausted", fs({ olderExhausted: true }) === "end");
  check("footer: hidden behind a loading/empty state", fs({ wallHasState: true, reserveCount: 5 }) === "hidden");
  check("auto reveal only from the reserve, below the limit", W.shouldAutoReveal("showMore", 20, 68) && !W.shouldAutoReveal("showMore", 68, 68) && !W.shouldAutoReveal("loadOlder", 20, 68));
}

// ---- 2. "Load older" paging --------------------------------------------------

{
  const tl = new FakeTimeline(200); // ids 1000..1199, 5 min apart (~16.6 h)
  const w = await world(tl);
  const pageLimit = cfg.mastodon.timelinePageLimit; // 40
  const perClick = cfg.pipeline.timelineSource.olderPagesPerClick; // 2
  tl.startRun();
  let wall = await coldLoad(w);
  // 40 statuses span 200 min ≥ the 3 h window: one page.
  check("cold load: one page covers the time window", tl.requests.length === 1 && wall.length === pageLimit);
  const c0 = await w.storage.get("CACHE", "olderCursor", 3);
  check("cold load stages+commits the older cursor at its oldest id", c0?.maxId === "1160" && c0.exhausted === false);
  check("older cursor not exhausted after a windowed fetch", (await w.refresher.olderExhausted()) === false);

  tl.requests = [];
  tl.startRun();
  let r = await w.refresher.loadOlder(wall);
  check(`load older: at most ${perClick} pages per click`, tl.requests.length === perClick);
  check("load older pages with max_id = the cursor", tl.requests[0].includes("max_id=1160") && !tl.requests[0].includes("since_id"));
  check("load older returns the next older statuses as items", r.newItems.length === perClick * pageLimit);
  check("load older items are marked backfilledAt", r.newItems.every((i) => typeof i.backfilledAt === "number"));
  check("load older items are older than the wall", r.newItems.every((i) => i.sourcePostCreatedAt < wall.at(-1).sourcePostCreatedAt));
  check("cursor not persisted before commit", (await w.storage.get("CACHE", "olderCursor", 3))?.maxId === "1160");
  wall = wall.concat(r.newItems);
  await w.wall.save(wall);
  await w.refresher.commitOlderCursor();
  check("cursor advanced on commit", (await w.storage.get("CACHE", "olderCursor", 3))?.maxId === "1080");

  // Known URLs are never rebuilt: re-adding the same statuses adds nothing.
  tl.statuses.push({ ...tl.statuses[5], id: "999" }); // an older share of an article already on the wall
  tl.requests = [];
  tl.startRun();
  r = await w.refresher.loadOlder(wall);
  check("second click continues below the new cursor", tl.requests[0].includes("max_id=1080"));
  check("second click: last 80 statuses, full last page → not exhausted yet", r.newItems.length === 80 && r.exhausted === false);
  wall = wall.concat(r.newItems);
  await w.wall.save(wall);
  await w.refresher.commitOlderCursor();

  tl.requests = [];
  tl.startRun();
  r = await w.refresher.loadOlder(wall);
  check("bottom of the timeline: exhausted, nothing new", r.exhausted === true && r.newItems.length === 0);
  check("…the last page held only an older share of a known article — no tile for it", tl.requests[0].includes("max_id=1000") && tl.requests.length === 2);
  await w.refresher.commitOlderCursor();
  check("exhausted state persisted", (await w.refresher.olderExhausted()) === true);
  tl.requests = [];
  r = await w.refresher.loadOlder(wall);
  check("an exhausted cursor makes no request", tl.requests.length === 0 && r.exhausted);
}

{
  // Partial page: page 2 failing keeps page 1 and continues from there next time.
  const tl = new FakeTimeline(200);
  const w = await world(tl);
  tl.startRun();
  const wall = await coldLoad(w);
  tl.failPage = 2;
  tl.startRun();
  const r = await w.refresher.loadOlder(wall);
  await w.refresher.commitOlderCursor();
  check("partial: page 1's items kept", r.newItems.length === cfg.mastodon.timelinePageLimit);
  check("partial: cursor moves to page 1's oldest, not exhausted", (await w.storage.get("CACHE", "olderCursor", 3))?.maxId === "1120" && !r.exhausted);
  // Page 1 failing fails the click and leaves the cursor alone.
  tl.failPage = 1;
  tl.startRun();
  let threw = false;
  try {
    await w.refresher.loadOlder(wall.concat(r.newItems));
  } catch (err) {
    threw = err instanceof Errors.AppError && err.kind === "server";
  }
  await w.refresher.commitOlderCursor();
  check("page 1 failing throws a typed server error", threw);
  check("…and the cursor stays put", (await w.storage.get("CACHE", "olderCursor", 3))?.maxId === "1120");
}

{
  // No stored cursor (wall predates it / other source): page below the oldest sharer id.
  const tl = new FakeTimeline(100);
  const w = await world(tl);
  const wall = [item(1, { sharers: { "1090": { favourites: 0, reblogs: 0, at: 0 }, "1050": { favourites: 0, reblogs: 0, at: 0 } } })];
  await w.wall.save(wall);
  tl.startRun();
  await w.refresher.loadOlder(wall);
  check("fallback cursor = the oldest sharer id on the wall", tl.requests[0]?.includes("max_id=1050"));
  await w.settings.setFeedSource({ kind: "list", listId: "7" });
  check("another feed source has no older cursor", (await w.wall.loadOlderCursor("list:7")) === null);
}

{
  const day = 24 * HOUR;
  const now = Date.now();
  const oldIso = new Date(now - 3 * day).toISOString();
  check("a plain 3-day-old item is expired", isItemExpired({ sourcePostCreatedAt: oldIso }, now));
  check("a 3-day-old 'Load older' item is kept for backfillKeepMs", !isItemExpired({ sourcePostCreatedAt: oldIso, backfilledAt: now - HOUR }, now));
  check("…and ages out after it", isItemExpired({ sourcePostCreatedAt: oldIso, backfilledAt: now - cfg.cache.backfillKeepMs - 1 }, now));
}

// ---- 3. error taxonomy ---------------------------------------------------------

{
  const table = [[401, "auth"], [403, "auth"], [404, "notFound"], [410, "notFound"], [429, "rateLimited"], [500, "server"], [503, "server"], [400, "rejected"], [422, "rejected"]];
  check("HTTP status → kind table", table.every(([s, k]) => Errors.kindForStatus(s) === k && new Errors.HttpError("x", s).kind === k));
  check("fetch TypeError → network", Errors.toAppError(new TypeError("Failed to fetch")).kind === "network");
  const abort = new Error("aborted");
  abort.name = "AbortError";
  check("AbortError → timeout", Errors.toAppError(abort).kind === "timeout");
  check("anything else → unknown", Errors.toAppError(new Error("bug")).kind === "unknown" && Errors.toAppError("x").kind === "unknown");
  const rl = new Errors.RateLimitedError("h", 12345);
  check("RateLimitedError is kind rateLimited with retryAt", rl.kind === "rateLimited" && Errors.retryAtOf(rl) === 12345 && Errors.isRateLimited(rl));
  check("typed errors pass through toAppError", Errors.toAppError(rl) === rl);
  check("isGone only for 404/410", Errors.isGone(new Errors.HttpError("x", 410)) && !Errors.isGone(new Errors.HttpError("x", 500)));
}

{
  // The API timeout: a hung backend is abandoned and its pool slot freed.
  const storage = new StorageFacade(memBackend());
  let calls = 0;
  const backend = {
    async request(req) {
      calls++;
      if (req.url.includes("hang")) return new Promise(() => {}); // never answers, ignores timeouts
      if (req.url.includes("offline")) throw new TypeError("Failed to fetch");
      return resp(200, { ok: true });
    },
  };
  const net = new NetFacade(backend, storage, {
    apiConcurrency: 1, // one slot: a leaked slot would block the next call forever
    scrapeConcurrency: 1,
    scrapePerHost: 1,
    userAgent: "t",
    apiTimeoutMs: 40,
    deadlineGraceMs: 10,
  });
  const t0 = Date.now();
  let kind = null;
  try {
    await net.api({ url: "https://h.example/hang" });
  } catch (err) {
    kind = err.kind;
  }
  check("a hung API call fails with kind timeout", kind === "timeout");
  check("…within timeout + grace", Date.now() - t0 < 500);
  const next = await Promise.race([net.api({ url: "https://h.example/ok" }).then((r) => r.status), sleep(500).then(() => "stuck")]);
  check("the pool slot is freed for the next call", next === 200);
  kind = null;
  try {
    await net.request({ url: "https://h.example/offline" });
  } catch (err) {
    kind = err instanceof Errors.NetworkError ? err.kind : null;
  }
  check("a backend network failure surfaces as NetworkError(network)", kind === "network");
  let seenTimeout;
  const probe = { async request(req) { seenTimeout = req.timeoutMs; return resp(200, {}); } };
  await new NetFacade(probe, storage, { apiConcurrency: 1, scrapeConcurrency: 1, scrapePerHost: 1, userAgent: "t", apiTimeoutMs: 1234, deadlineGraceMs: 1 }).api({ url: "https://h.example/x" });
  check("instance calls default to net.apiTimeoutMs", seenTimeout === 1234);
}

{
  // MastodonApi / OAuthClient throw typed errors.
  const storage = new StorageFacade(memBackend());
  await storage.set("SECRET", "accessToken", "tok", 1);
  const reset = new Date(Date.now() + 10 * 60_000).toISOString();
  let status = 401;
  const backend = { async request() { return resp(status, { error: "x" }, status === 429 ? { "x-ratelimit-reset": reset } : {}); } };
  const net = new NetFacade(backend, storage, { apiConcurrency: 2, scrapeConcurrency: 1, scrapePerHost: 1, userAgent: "t", apiTimeoutMs: 1000, deadlineGraceMs: 10 });
  const api = new MastodonApi(net, INSTANCE);
  const kindOf = async (p) => p.then(() => "ok", (e) => (e instanceof Errors.AppError ? e : e));
  let e = await kindOf(api.timeline({ kind: "home" }));
  check("401 from the API → HttpError kind auth", e instanceof Errors.HttpError && e.kind === "auth");
  status = 429;
  e = await kindOf(api.verifyCredentials());
  check("429 from the API → RateLimitedError carrying the gate's reopen time", e instanceof Errors.RateLimitedError && Math.abs(e.retryAt - Date.parse(reset)) < 1000);
  e = await kindOf(api.lists());
  check("while the gate is closed, calls fail fast as rateLimited", e.kind === "rateLimited");

  const oauth = new OAuthClient(net, storage);
  e = await kindOf(oauth.completeLogin({ code: "code", state: "s" }, "https://app/"));
  check("completeLogin without a pending login → kind signIn", e.kind === "signIn");
  check("pendingInstance is null without a pending login", (await oauth.pendingInstance()) === null);
  status = 400;
  await storage.set("SECRET", "oauthInstance", "other.example", 1);
  await storage.set("SECRET", "client:other.example", { instance: "other.example", clientId: "a", clientSecret: "b", redirectUri: "https://app/", scopes: cfg.auth.scopes, registeredAt: 0 }, 3);
  await storage.set("SECRET", "pkceVerifier", "v", 1);
  await storage.set("SECRET", "oauthState", "s", 1);
  e = await kindOf(oauth.completeLogin({ code: "code", state: "s" }, "https://app/"));
  check("a refused token exchange → HttpError kind rejected (not raw text)", e instanceof Errors.HttpError && e.kind === "rejected");
  check("pendingInstance names the instance for the error message", (await oauth.pendingInstance()) === "other.example");
}

{
  // Kind → message + action.
  const kinds = ["auth", "signIn", "network", "timeout", "server", "rateLimited", "notFound", "rejected", "unknown", "offline"];
  const s = getStrings().errors;
  check("every error kind has an en-US message", kinds.every((k) => typeof s[T.errorView(k).message] === "string" && s[T.errorView(k).message].length > 0));
  check("auth → Sign in again", T.errorView("auth").action === "signIn");
  check("network / timeout / server → Try again", ["network", "timeout", "server"].every((k) => T.errorView(k).action === "retry"));
  check("rate limit → no button (it retries by itself)", T.errorView("rateLimited").action === null);
  check("offline → no button", T.errorView("offline").action === null);
  const at = new Date(2026, 11, 25, 14, 5).getTime();
  const text = T.errorText("rateLimited", { instance: "m.example", retryAt: at }).text;
  check("rate-limit text names the instance and the retry time", text.includes("m.example") && text.includes(T.clockTime(at)) && !text.includes("{"));
  check("no raw placeholders left in any message", kinds.every((k) => !T.errorText(k, { instance: "m.example", retryAt: at }).text.includes("{")));
  check("action labels", T.actionLabel("signIn") === s.signInAgain && T.actionLabel("retry") === s.tryAgain);

  const now = Date.now();
  const ago = (ms) => T.updatedAgo(now - ms, now);
  check("updatedAgo: never / just now", T.updatedAgo(null, now).unit === "never" && ago(30_000).unit === "justNow");
  check("updatedAgo: 1 minute / 5 minutes", ago(61_000).unit === "minute" && ago(61_000).count === 1 && ago(5 * 60_000 + 1).count === 5);
  check("updatedAgo: 1 hour / 3 hours / days", ago(HOUR + 1).unit === "hour" && ago(3 * HOUR + 1).count === 3 && ago(25 * HOUR).unit === "day" && ago(49 * HOUR).count === 2);
  check("updatedText fills the count", T.updatedText(now - 5 * 60_000 - 1, now) === "Updated 5 minutes ago");
  check("updatedText: one minute / one hour / yesterday", T.updatedText(now - 61_000, now) === "Updated 1 minute ago" && T.updatedText(now - HOUR - 1, now) === "Updated 1 hour ago" && T.updatedText(now - 25 * HOUR, now) === "Updated yesterday");
}

// ---- 4. the update pill decision ---------------------------------------------

{
  const d = (o) => W.decideUpdate({ newCount: 0, outOfOrder: false, atTop: true, hidden: false, idle: true, autoApply: true, ...o });
  check("nothing new, order fine → nothing", d({}) === "none");
  check("new stories, at top and idle → applied in place", d({ newCount: 2 }) === "apply");
  check("new stories while scrolled down → pill", d({ newCount: 2, atTop: false }) === "pill");
  check("new stories while reading (not idle) → pill", d({ newCount: 2, idle: false }) === "pill");
  check("new stories, tab hidden at the top → applied", d({ newCount: 2, idle: false, hidden: true }) === "apply");
  check("new stories, tab hidden but scrolled → pill", d({ newCount: 2, hidden: true, atTop: false }) === "pill");
  check("a drifted order alone is never rebuilt on its own → pill", d({ outOfOrder: true }) === "pill");
  check("auto-apply disabled → pill", d({ newCount: 1, autoApply: false }) === "pill");

  const items = [
    item(1, { score: 0.9 }), item(2, { score: 0.8 }), item(3, { score: 0.7 }),
    item(4, { score: 0.95 }), // fresh, ranks first, not shown
    item(5, { score: 0.1 }), // fresh but ranks below the limit
    item(6, { score: 0.99, interestSignal: -0.99 }), // fresh but hidden
    item(7, { score: 0.85 }), // in the top, not shown, but not fresh (old reserve)
  ];
  const visible = new Set(["https://n.example/1", "https://n.example/2", "https://n.example/3"]);
  const fresh = new Set(["https://n.example/4", "https://n.example/5", "https://n.example/6"]);
  const urls = W.newTopUrls(items, (u) => visible.has(u), fresh, 4, (i) => i.interestSignal < -0.9);
  check("new top stories: fresh, within the wall's places, not shown, not excluded", urls.join() === "https://n.example/4");
}

// ---- 5. scheduler: hang backstop, rate-limit backoff, manual refresh ---------

{
  const saved = { ...cfg.refresh.scheduler };
  cfg.refresh.scheduler.taskTimeoutMs = 60;
  cfg.refresh.scheduler.retryMs = 1000;
  const locks = new LocalLockRunner();
  let last = null;
  const events = [];
  const visibility = { hidden: () => false, subscribe: () => () => {} };
  const sched = new RefreshScheduler({ locks, lastRefreshAt: async () => last, visibility, onEvent: (e) => events.push(e) });
  let aborted = false;
  const hung = (signal) =>
    new Promise(() => {
      signal.addEventListener("abort", () => (aborted = true));
    });
  const t0 = Date.now();
  const outcome = await sched.runNow(hung);
  check("a hung refresh fails after taskTimeoutMs", outcome === "failed" && Date.now() - t0 < 1000);
  check("…its signal is aborted (it can no longer commit)", aborted);
  check("…with a timeout error reported", events.at(-1)?.type === "finished" && events.at(-1).error?.kind === "timeout");
  const after = await locks.run("fedi-news:refresh", async () => "free", { ifAvailable: true });
  check("…and the refresh lock is released", after.acquired && after.value === "free");
  check("a started event precedes the run", events.some((e) => e.type === "started"));
  sched.stop();

  // Rate limit: back off until the server's reset, not just retryMs.
  const retryAt = Date.now() + 60 * 60_000;
  const sched2 = new RefreshScheduler({ locks, lastRefreshAt: async () => null, visibility });
  await sched2.start(10 * 60_000, async () => {
    throw new Errors.RateLimitedError(INSTANCE, retryAt);
  });
  check("rate-limited failure backs off until the server's reset", Math.abs(sched2["retryAfter"] - retryAt) < 50);
  sched2.stop();

  // Manual refresh: adopts a refresh another tab finished while we waited.
  let release;
  const held = locks.run("fedi-news:refresh", () => new Promise((r) => (release = r)));
  let ran = 0;
  last = 1;
  const sched3 = new RefreshScheduler({ locks, lastRefreshAt: async () => last, visibility });
  await sched3.start(0, async () => {
    ran++;
  });
  const pending = sched3.refreshNow();
  await sleep(10);
  last = 2; // the other tab's refresh lands, then it releases the lock
  release();
  await held;
  check("manual refresh skips if another tab refreshed while it waited", (await pending) === "skipped" && ran === 0);
  check("manual refresh runs when nothing changed", (await sched3.refreshNow()) === "ran" && ran === 1);
  sched3.stop();

  // withDeadline passes a value through untouched.
  check("withDeadline returns the result in time", (await withDeadline(500, async () => 7)) === 7);
  Object.assign(cfg.refresh.scheduler, saved);
}

// ---- report ----------------------------------------------------------------

if (failures.length) {
  console.error(`wall tests: ${failures.length} FAILED, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`wall tests: ${passed} checks passed`);

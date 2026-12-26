/**
 * Regression tests for defects found in review — each block reproduces one
 * concrete failure (it failed before its fix). Like the other suites these run
 * against the compiled output in `public/dist` with no dependencies: a fake
 * `NetBackend`, an in-memory `StorageBackend` behind the real `StorageFacade`.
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
const { loadStrings } = await import(`${B}/lang/Strings.js`);
await loadStrings();
const { getConfig } = await import(`${B}/config/Config.js`);
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { RateLimitGate } = await import(`${B}/platform/net/RateLimitGate.js`);
const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);
const { readCapped } = await import(`${B}/platform/net/FetchNetBackend.js`);
const { OAuthClient, normalizeInstance } = await import(`${B}/auth/OAuthClient.js`);
const { ExtensionAuthFlow, WebRedirectAuthFlow } = await import(`${B}/auth/AuthFlow.js`);
const { WebOpener } = await import(`${B}/platform/open/Opener.js`);
const { LocalLockRunner } = await import(`${B}/platform/sync/LockRunner.js`);
const { SettingsStore } = await import(`${B}/app/SettingsStore.js`);
const { FeedRefresher } = await import(`${B}/app/FeedRefresher.js`);
const { DismissedStore } = await import(`${B}/app/DismissedStore.js`);
const { WallCacheStore } = await import(`${B}/app/WallCacheStore.js`);
const { RefreshScheduler } = await import(`${B}/app/RefreshScheduler.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { CooccurrenceStore } = await import(`${B}/topics/CooccurrenceStore.js`);
const { TopicHierarchy } = await import(`${B}/topics/TopicHierarchy.js`);
const { TagNormalizer } = await import(`${B}/topics/TagNormalizer.js`);

// ---- harness ---------------------------------------------------------------

let passed = 0;
const failures = [];
function check(name, cond, detail = "") {
  if (cond) passed++;
  else failures.push(name + (detail ? ` — ${detail}` : ""));
}
const cfg = getConfig();

/** In-memory storage with IndexedDB's rules: values are structured clones. */
function memBackend({ delay = 0 } = {}) {
  const m = new Map();
  const key = (t, k) => t + "\u0001" + k;
  const wait = () => (delay ? new Promise((r) => setTimeout(r, delay)) : Promise.resolve());
  return {
    async get(t, k) {
      await wait();
      const v = m.get(key(t, k));
      return v === undefined ? null : structuredClone(v);
    },
    async set(t, k, v) {
      const copy = structuredClone(v);
      await wait();
      m.set(key(t, k), copy);
    },
    async delete(t, k) {
      m.delete(key(t, k));
    },
    async list(t, prefix = "") {
      return [...m.keys()].filter((k) => k.startsWith(key(t, prefix))).map((k) => k.slice(t.length + 1));
    },
  };
}

const INSTANCE = "inst.example";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function resp(status, body, headers = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return { finalUrl: "", status, ok: status >= 200 && status < 300, headers, text: async () => text, json: async () => JSON.parse(text) };
}

function rawStatus(id, minutesAgo) {
  return {
    id: String(id),
    uri: `https://${INSTANCE}/s/${id}`,
    url: `https://${INSTANCE}/@a/${id}`,
    created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    content: "",
    favourites_count: 1,
    reblogs_count: 0,
    card: { type: "link", url: `https://news.example/story/${id}`, title: `T${id}`, description: "", image: null, provider_name: "" },
    tags: [],
    reblog: null,
    media_attachments: [],
    account: { id: "1", acct: "a", display_name: "", url: "", followers_count: 0 },
  };
}

/** The app's refresh units over a scripted home timeline (`statuses`, any order). */
async function world() {
  const w = { statuses: [], requests: [], hold: null };
  const backend = {
    async request(req) {
      const u = new URL(req.url);
      if (u.host !== INSTANCE) return resp(404, "");
      if (w.hold) await w.hold;
      w.requests.push(u);
      const since = u.searchParams.get("since_id");
      const max = u.searchParams.get("max_id");
      return resp(
        200,
        w.statuses
          .filter((s) => (!since || +s.id > +since) && (!max || +s.id < +max))
          .sort((a, b) => +b.id - +a.id)
          .slice(0, Number(u.searchParams.get("limit"))),
      );
    },
  };
  w.storage = new StorageFacade(memBackend());
  const net = new NetFacade(backend, w.storage, {
    apiConcurrency: 4, scrapeConcurrency: 8, scrapePerHost: 8, userAgent: "t", apiTimeoutMs: 5000, deadlineGraceMs: 100,
  });
  const settings = new SettingsStore(w.storage);
  await settings.load();
  const platform = { net, storage: w.storage, locks: new LocalLockRunner(), channel: () => null };
  w.refresher = new FeedRefresher(platform, settings, new TopicStore(w.storage), INSTANCE);
  w.cache = new WallCacheStore(w.storage);
  w.wall = [];
  w.known = () => new Set(w.wall.map((i) => i.canonicalUrl));
  /** One refresh (or cold load) as the App runs it: fetch, save the wall, commit. */
  w.refresh = async (delta = true) => {
    const items = [];
    for await (const ev of w.refresher.stream({ delta, knownUrls: w.known() })) {
      if (ev.type === "settled" && ev.item) items.push(ev.item);
    }
    w.wall = w.wall.concat(items);
    await w.cache.save(w.wall);
    await w.refresher.commitCursor();
    return items;
  };
  w.older = async () => {
    const r = await w.refresher.loadOlder(w.wall);
    w.wall = w.wall.concat(r.newItems);
    await w.cache.save(w.wall);
    await w.refresher.commitOlderCursor();
    return r;
  };
  return w;
}

// ---- topics: tags named like built-in object properties ------------------------

{
  // "#constructor" (or a page keyword) used to read Object.prototype.constructor
  // as an existing tree node; storing it threw and failed the whole refresh.
  const storage = new StorageFacade(memBackend());
  const topics = new TopicStore(storage);
  const co = new CooccurrenceStore(storage);
  const ids = new TagNormalizer().normalizeAll(["#constructor", "valueOf", "toString", "__proto__", "Politik"]);
  let error = null;
  try {
    await co.observe(ids);
    await co.flush();
    await topics.observeMany([ids]);
    await new TopicHierarchy(topics, co, cfg.topics).recompute();
  } catch (err) {
    error = err;
  }
  check("a #constructor tag doesn't break tagging", error === null, String(error));
  const { df } = await co.snapshot();
  check("every df is a number", Object.values(df).every((n) => typeof n === "number"), JSON.stringify(df));
  check("ordinary tags are unaffected", ids.includes("politik") && df.politik === 1);
}

// ---- topics: recompute walks co-occurring pairs only ---------------------------

{
  let seed = 11;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const storage = new StorageFacade(memBackend());
  const topics = new TopicStore(storage);
  const co = new CooccurrenceStore(storage);
  // Nested vocabularies, so real parent/child relations emerge.
  for (let i = 0; i < 400; i++) {
    const a = Math.floor(rand() * 4);
    const b = Math.floor(rand() * 4);
    const tags = [`root${a}`];
    if (rand() < 0.7) tags.push(`root${a}Mid${b}`);
    if (rand() < 0.4) tags.push(`root${a}Mid${b}Leaf${Math.floor(rand() * 3)}`);
    if (rand() < 0.3) tags.push(`noise${Math.floor(rand() * 20)}`);
    await co.observe(tags);
  }
  await co.flush();
  const tree = await new TopicHierarchy(topics, co, cfg.topics).recompute();
  // Reference: subsumption over every pair of the vocabulary (the definition).
  const { df, co: pairs } = await co.snapshot();
  const vocab = Object.keys(df).filter((t) => df[t] >= cfg.topics.MIN_TAG_DF);
  const subsumes = (a, c) => {
    const n = pairs[CooccurrenceStore.pairKeyFor(a, c)] ?? 0;
    return df[a] > df[c] && n / df[c] >= cfg.topics.SUBSUMPTION_MIN && n / df[c] > n / df[a];
  };
  const hasAny = new Set(vocab.filter((c) => vocab.some((a) => a !== c && subsumes(a, c))));
  check("the fixture has a real hierarchy", hasAny.size > 5, String(hasAny.size));
  check("exactly the subsumed topics get a parent", vocab.every((t) => (tree[t].parents.length === 1) === hasAny.has(t)));
  check("every chosen parent subsumes its child", vocab.every((t) => tree[t].parents.every((p) => subsumes(p, t))));
}

// ---- topics: an interest set while the tree is recomputed survives ---------------

{
  const storage = new StorageFacade(memBackend({ delay: 2 }));
  const topics = new TopicStore(storage);
  const co = new CooccurrenceStore(storage);
  for (let i = 0; i < 5; i++) await co.observe(["politik", "wahl"]);
  await co.flush();
  const hierarchy = new TopicHierarchy(topics, co, cfg.topics);
  let lost = 0;
  for (let i = 0; i < 12; i++) {
    const value = i % 2 ? 1 : -1;
    const run = hierarchy.recompute();
    await new Promise((r) => setTimeout(r, i)); // land at different points of the run
    await Promise.all([topics.setInterest("wahl", value), run]);
    if ((await topics.getInterest("wahl")) !== value) lost++;
  }
  check("setInterest during a recompute is never lost", lost === 0, `${lost} of 12 lost`);
}

// ---- rate-limit gate: reset formats and wrong clocks -----------------------------

{
  const now = Date.parse("2026-12-25T12:00:00Z");
  const { defaultBackoffMs, maxBackoffMs, minRemaining } = cfg.net.rateLimit;
  const closedFor = (headers, status = 429) => {
    const gate = new RateLimitGate(() => now);
    gate.observe("h", { status, headers });
    const until = gate.blockedUntil("h");
    return until ? until - now : 0;
  };
  const iso = (offsetMs) => new Date(now + offsetMs).toISOString();
  check("ISO reset", closedFor({ "x-ratelimit-reset": iso(120_000) }) === 120_000);
  check("delta-seconds reset (not the year 1960)", closedFor({ "x-ratelimit-reset": "60" }) === 60_000);
  check("epoch-seconds reset", closedFor({ "x-ratelimit-reset": String(now / 1000 + 90) }) === 90_000);
  check("epoch-milliseconds reset", closedFor({ "x-ratelimit-reset": String(now + 90_000) }) === 90_000);
  // Our clock an hour fast: the server's reset looks long past.
  check("429 with a reset in the past still pauses", closedFor({ "x-ratelimit-reset": iso(-3600_000) }) === defaultBackoffMs);
  check(
    "…until the real reset when the Date header shows the skew",
    closedFor({ date: new Date(now - 3600_000).toUTCString(), "x-ratelimit-reset": iso(-3600_000 + 200_000) }) === 200_000,
  );
  // Our clock a day slow: the reset looks a day away.
  check("a far-future reset closes for at most maxBackoffMs", closedFor({ "x-ratelimit-reset": iso(86_400_000) }) === maxBackoffMs);
  check(
    "…also for the low-remaining pause",
    closedFor({ "x-ratelimit-remaining": String(minRemaining), "x-ratelimit-reset": iso(86_400_000) }, 200) === maxBackoffMs,
  );
}

// ---- pages in other charsets, split anywhere -------------------------------------

{
  const latin1 = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
  const utf8 = (text) => new TextEncoder().encode(text);
  /** A response streaming `bytes` in chunks of `size`. */
  const page = (bytes, contentType, size) => {
    let at = 0;
    const body = new ReadableStream({
      pull(ctrl) {
        if (at >= bytes.length) return ctrl.close();
        ctrl.enqueue(bytes.slice(at, at + size));
        at += size;
      },
    });
    return new Response(body, { headers: contentType ? { "content-type": contentType } : {} });
  };
  const html = (meta, filler = 0) => `<html><head>${meta}<title>Müller grüßt Köln</title></head><body>${"x".repeat(filler)}Äpfel</body>`;
  const read = async (bytes, type, size, cap = 1 << 20, until) => readCapped(page(bytes, type, size), cap, until);
  const good = (text) => text.includes("Müller grüßt Köln") && !text.includes("\ufffd");

  check("charset from the Content-Type header", good(await read(latin1(html("")), "text/html; charset=ISO-8859-1", 7)));
  check("charset from <meta charset>", good(await read(latin1(html('<meta charset="windows-1252">')), "text/html", 7)));
  check(
    "charset from <meta http-equiv>",
    good(await read(latin1(html('<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-15">', 5000)), "text/html", 700)),
  );
  check("the header wins over a wrong <meta>", good(await read(utf8(html('<meta charset="iso-8859-1">')), "text/html; charset=utf-8", 5)));
  check("UTF-8 by default, multi-byte characters split across chunks", good(await read(utf8(html("", 3000)), "text/html", 1)));
  check("an unknown charset label falls back to UTF-8", good(await read(utf8(html("")), "text/html; charset=bogus", 100)));
  const capped = await read(utf8(html("", 5000)), "text/html", 500, 2000);
  check("the byte cap still holds", capped.length <= 2000 && good(capped));
  const early = await read(utf8(html("", 50_000)), "text/html", 2000, 1 << 20, (soFar) => soFar.includes("</head>"));
  check("the early stop still works", early.length < 5000 && good(early));
}

// ---- the scrape caps cover the download, not just the headers ----------------------

{
  let reading = 0;
  let maxReading = 0;
  const backend = {
    async request() {
      return {
        finalUrl: "", status: 200, ok: true, headers: {},
        async text() {
          maxReading = Math.max(maxReading, ++reading);
          await new Promise((r) => setTimeout(r, 5));
          reading--;
          return "{}";
        },
        json: async () => ({}),
      };
    },
  };
  const net = new NetFacade(backend, new StorageFacade(memBackend()), {
    apiConcurrency: 1, scrapeConcurrency: 3, scrapePerHost: 3, userAgent: "t", apiTimeoutMs: 1000, deadlineGraceMs: 10,
  });
  const bodies = await Promise.all(
    Array.from({ length: 12 }, (_, i) => net.scrape({ url: `https://h${i}.example/` }).then((r) => r.text())),
  );
  check("at most scrapeConcurrency pages download at once", maxReading === 3, `max ${maxReading}`);
  check("the page text is handed on", bodies.every((b) => b === "{}"));
}

// ---- a night away: what one delta doesn't fetch stays reachable ----------------------

{
  const w = await world();
  // Yesterday evening: 60 posts, five minutes apart.
  for (let i = 0; i < 60; i++) w.statuses.push(rawStatus(1000 + i, 16 * 60 + (60 - i) * 5));
  await w.refresh(false);
  const evening = w.wall.length;
  // Overnight: 190 more, up to now. One refresh covers the time window (3 h).
  for (let i = 0; i < 190; i++) w.statuses.push(rawStatus(2000 + i, (190 - i) * 5));
  w.requests.length = 0;
  const morning = await w.refresh();
  check("the morning refresh stops at the time window", morning.length < 190 && w.requests.length < 5, `${morning.length} items`);
  check("the skipped stretch counts as something older", (await w.refresher.olderExhausted()) === false);
  const ids = () => new Set(w.wall.map((i) => Number(i.canonicalUrl.split("/").pop())));
  let clicks = 0;
  const night = Array.from({ length: 190 }, (_, i) => 2000 + i);
  while (clicks < 10 && !night.every((id) => ids().has(id))) {
    await w.older();
    clicks++;
  }
  check(`"Load older" reaches every story of the night (${clicks} clicks)`, night.every((id) => ids().has(id)));
  check("…newest first, before anything older than yesterday's wall", w.wall.length <= evening + 190 + 40);
  let last;
  for (let i = 0; i < 10 && !last?.exhausted; i++) last = await w.older();
  check("…then goes on below yesterday's wall, to the end", last?.exhausted === true && w.wall.length === 250, `${w.wall.length}`);
  check("no story is on the wall twice", ids().size === w.wall.length);
}

{
  // Two nights in a row without "Load older": one joined gap, nothing lost.
  const w = await world();
  for (let i = 0; i < 40; i++) w.statuses.push(rawStatus(1000 + i, 3000 + (40 - i) * 5));
  await w.refresh(false);
  for (let i = 0; i < 100; i++) w.statuses.push(rawStatus(2000 + i, 1500 + (100 - i) * 5));
  await w.refresh();
  for (let i = 0; i < 100; i++) w.statuses.push(rawStatus(3000 + i, (100 - i) * 5));
  await w.refresh();
  for (let i = 0; i < 12; i++) if ((await w.older()).exhausted) break;
  check("gaps of several refreshes are all filled", w.wall.length === 240, `${w.wall.length} of 240`);
}

// ---- a run abandoned at its deadline can't move the cursors later ---------------------

{
  const w = await world();
  for (let i = 0; i < 10; i++) w.statuses.push(rawStatus(1000 + i, 60 - i));
  await w.refresh(false);
  w.statuses.push(rawStatus(1100, 2));
  // Run A hangs in its fetch; it is abandoned, and run B starts and finishes.
  let release;
  w.hold = new Promise((r) => (release = r));
  const abandoned = w.refresher.refresh(w.known());
  await sleep(5);
  w.hold = null;
  w.wall = w.wall.concat((await w.refresher.refresh(w.known())).newItems);
  // Now A completes (its items go nowhere) while B is still saving its wall.
  w.statuses.push(rawStatus(1200, 1));
  release();
  await abandoned;
  await w.cache.save(w.wall);
  await w.refresher.commitCursor();
  check("the committed cursor is the newer run's own", (await w.cache.loadCursor("home")) === "1100", await w.cache.loadCursor("home"));
  check("so the story only the abandoned run saw still arrives", (await w.refresh()).length === 1);
}

// ---- scheduler: restarts, wrong clocks, very long intervals ----------------------------

{
  const visibility = { hidden: () => false, subscribe: () => () => {} };
  const make = (lastRefreshAt) => new RefreshScheduler({ locks: new LocalLockRunner(), lastRefreshAt, visibility });

  // The refresh interval changes in Settings while a refresh is running.
  let last = null;
  let runs = 0;
  const task = async () => {
    runs++;
    await sleep(30);
    last = Date.now();
  };
  const s1 = make(async () => last);
  const first = s1.start(60_000, task);
  await sleep(10);
  await s1.start(50, task);
  await first;
  await sleep(150);
  check("changing the interval during a refresh keeps the loop alive", runs >= 2, `${runs} runs`);
  s1.stop();
  const stoppedAt = runs;
  await sleep(120);
  check("stop() still stops it", runs === stoppedAt);

  // The last refresh was recorded while the PC's clock was a year ahead.
  let ran = 0;
  const s2 = make(async () => (ran ? Date.now() : Date.now() + 365 * 86_400_000));
  await s2.start(60_000, async () => void ran++);
  check("a last-refresh time in the future doesn't stop refreshing", ran === 1);
  s2.stop();

  // 40 days exceed setTimeout's range, where it fires immediately.
  let reads = 0;
  const s3 = make(async () => (reads++, Date.now()));
  await s3.start(40 * 86_400_000, async () => {});
  await sleep(40);
  check("a very long interval doesn't spin", reads <= 2, `${reads} checks in 40 ms`);
  s3.stop();
}

// ---- dismissed stories are remembered, within bounds ------------------------------------

{
  const storage = new StorageFacade(memBackend());
  const day = 86_400_000;
  const now = Date.now();
  const store = new DismissedStore(storage);
  await store.add("https://a.example/1", now - cfg.cache.dismissedKeepMs - day);
  await Promise.all([store.add("https://a.example/2", now), store.add("https://a.example/3", now)]);
  const urls = await new DismissedStore(storage).load(now);
  check("another page sees them, old ones are forgotten", urls.join() === "https://a.example/2,https://a.example/3", urls.join());
  const saved = cfg.cache.dismissedMax;
  cfg.cache.dismissedMax = 3;
  for (let i = 0; i < 6; i++) await store.add(`https://b.example/${i}`, now);
  check("the list is capped, newest kept", (await store.load(now)).join() === [3, 4, 5].map((i) => `https://b.example/${i}`).join());
  cfg.cache.dismissedMax = saved;
}

// ---- signing in ----------------------------------------------------------------------

{
  const typed = {
    "mastodon.social": "mastodon.social",
    " https://Mastodon.Social/ ": "mastodon.social",
    "@oma@mastodon.social": "mastodon.social",
    "oma@mastodon.social": "mastodon.social",
    "https://mastodon.social/@oma?x=1": "mastodon.social",
    "mastodon.social/deck": "mastodon.social",
    "social.example:8443": "social.example:8443",
    "localhost:3000": "localhost:3000",
    "münchen.social": "xn--mnchen-3ya.social",
  };
  for (const [input, want] of Object.entries(typed)) check(`server address from "${input}"`, normalizeInstance(input) === want);
  for (const input of ["", "mastodon", "mein mastodon", "@oma", "https://"]) {
    let kind = null;
    try {
      normalizeInstance(input);
    } catch (err) {
      kind = err.kind;
    }
    check(`"${input}" is refused as not a server`, kind === "notFound", String(kind));
  }
}

{
  const storage = new StorageFacade(memBackend());
  const sent = [];
  let apps = 0;
  let appsAnswer = () => resp(200, { client_id: `id${++apps}`, client_secret: "sec" });
  const backend = {
    async request(req) {
      sent.push(req);
      if (req.url.endsWith("/api/v1/apps")) return appsAnswer();
      if (req.url.endsWith("/oauth/token")) return resp(200, { access_token: "tok" });
      return resp(404, "");
    },
  };
  const net = new NetFacade(backend, storage, { apiConcurrency: 2, scrapeConcurrency: 1, scrapePerHost: 1, userAgent: "t", apiTimeoutMs: 1000, deadlineGraceMs: 10 });
  const oauth = new OAuthClient(net, storage);
  const kindOf = (p) => p.then(() => "ok", (e) => e.kind);
  const redirect = "https://app.example/";
  const url = new URL(await oauth.beginLogin("@me@m.example", redirect));
  const state = url.searchParams.get("state");
  check("the authorize URL is on the user's server, with a state", url.host === "m.example" && (state?.length ?? 0) >= 40);
  check("an answer with a foreign state is refused", (await kindOf(oauth.completeLogin({ code: "attacker", state: "x" }, redirect))) === "signIn");
  check("…as is one without a state", (await kindOf(oauth.completeLogin({ code: "attacker", state: null }, redirect))) === "signIn");
  check("…before anything is sent", !sent.some((r) => r.url.endsWith("/oauth/token")));
  check("the matching answer signs in", (await kindOf(oauth.completeLogin({ code: "c", state }, redirect))) === "ok" && (await oauth.currentSession())?.instance === "m.example");
  check("the state is used up", (await kindOf(oauth.completeLogin({ code: "c", state }, redirect))) === "signIn");
  const clientId = async () => new URL(await oauth.beginLogin("m.example", redirect)).searchParams.get("client_id");
  check("trying again soon needs no new app registration (servers allow few)", (await clientId()) === "id1");
  cfg.auth.scopes += " write:bookmarks";
  check("a changed scope does", (await clientId()) === "id2");
  const kept = await storage.get("SECRET", "client:m.example", 3);
  await storage.set("SECRET", "client:m.example", { ...kept, registeredAt: Date.now() - cfg.auth.registrationReuseMs - 1 }, 3);
  check("an old registration isn't trusted either", (await clientId()) === "id3");
  appsAnswer = () => resp(200, "<html>some website</html>");
  check("a website that isn't a Fediverse server → notFound", (await kindOf(oauth.beginLogin("shop.example", redirect))) === "notFound");

  // The extension's sign-in window: saying no there, or closing it, must end the attempt.
  let answer = async () => "https://x.extensions.allizom.org/?error=access_denied&state=s";
  globalThis.browser = { storage: { local: {} }, identity: { launchWebAuthFlow: () => answer(), getRedirectURL: () => redirect } };
  const flow = new ExtensionAuthFlow();
  check("denying access in the window fails the sign-in", (await kindOf(flow.authorize("https://m.example/"))) === "signIn");
  answer = async () => {
    throw new Error("User cancelled or denied access.");
  };
  check("so does closing the window", (await kindOf(flow.authorize("https://m.example/"))) === "signIn");
  answer = async () => "https://x.extensions.allizom.org/?code=abc&state=s";
  const ok = await flow.authorize("https://m.example/");
  check("a granted answer carries code and state", ok.code === "abc" && ok.state === "s");
  delete globalThis.browser;
}

// ---- servers that refuse the write scopes: signed in for reading ---------------------------

{
  const redirect = "https://app.example/";
  const { scopes: all, readOnlyScopes: read } = cfg.auth;
  const kindOf = (p) => p.then(() => "ok", (e) => e.kind);
  /** A server: `apps(scopes)` answers a registration; the token has the scope it was asked for. */
  const server = (apps, tokenScope = (asked) => asked) => {
    const storage = new StorageFacade(memBackend());
    const s = { storage, registered: [], exchanged: [] };
    const backend = {
      async request(req) {
        if (req.url.endsWith("/api/v1/apps")) {
          const { scopes } = JSON.parse(req.body);
          s.registered.push(scopes);
          return apps(scopes, s.registered.length);
        }
        if (req.url.endsWith("/oauth/token")) {
          const asked = new URLSearchParams(req.body).get("scope");
          s.exchanged.push(asked);
          const scope = tokenScope(asked);
          return resp(200, { access_token: "tok", ...(scope ? { scope } : {}) });
        }
        return resp(404, "");
      },
    };
    s.oauth = new OAuthClient(new NetFacade(backend, storage, { apiConcurrency: 2, scrapeConcurrency: 1, scrapePerHost: 1, userAgent: "t", apiTimeoutMs: 1000, deadlineGraceMs: 10 }), storage);
    return s;
  };
  const app = (n) => resp(200, { client_id: `id${n}`, client_secret: "sec" });
  const paramsOf = (url) => new URL(url).searchParams;

  // Refused when the app is registered — in whatever language the server speaks.
  const strict = server((scopes, n) => (scopes === read ? app(n) : resp(422, { error: "Gültigkeitsprüfung fehlgeschlagen: Befugnisse stimmen nicht" })));
  const url = await strict.oauth.beginLogin("strict.example", redirect);
  check("registration refused: registered again for reading only", strict.registered.join("|") === `${all}|${read}`);
  check("…and only that is asked for on the authorize page", paramsOf(url).get("scope") === read);
  const state = paramsOf(url).get("state");
  check("…with the state checked as ever", (await kindOf(strict.oauth.completeLogin({ code: "c", state: "foreign" }, redirect))) === "signIn" && strict.exchanged.length === 0);
  await strict.oauth.completeLogin({ code: "c", state }, redirect);
  check("…signed in, following not allowed", (await strict.oauth.currentSession())?.instance === "strict.example" && (await strict.oauth.canFollow()) === false);
  await strict.oauth.beginLogin("strict.example", redirect); // "Allow following"
  check("asking for more later tries all scopes again, and reuses the reading registration", strict.registered.join("|") === `${all}|${read}|${all}`);

  // The server learned the scopes meanwhile: the upgrade works.
  let learned = false;
  const updated = server((scopes, n) => (learned || scopes === read ? app(n) : resp(400, { error: "invalid_scope" })));
  await updated.oauth.beginLogin("updated.example", redirect);
  learned = true;
  check("a server that knows them by then grants them", paramsOf(await updated.oauth.beginLogin("updated.example", redirect)).get("scope") === all);

  // Refusals that have nothing to do with scopes stay what they are.
  const closed = server(() => resp(422, { error: "Validation failed: Redirect URI must be an absolute URI" }));
  check("refused either way: the first answer is reported", (await closed.oauth.beginLogin("closed.example", redirect).catch((e) => e.status)) === 422 && closed.registered.length === 2);
  for (const status of [401, 403, 404, 429, 500, 503]) {
    const down = server(() => resp(status, "no"));
    await kindOf(down.oauth.beginLogin("down.example", redirect));
    check(`HTTP ${status} on registration isn't retried`, down.registered.length === 1);
  }

  // Refused on the authorize page.
  const window_ = (answers) => {
    const opened = [];
    globalThis.browser = { storage: { local: {} }, identity: { getRedirectURL: () => redirect, launchWebAuthFlow: async ({ url }) => (opened.push(url), answers(paramsOf(url), opened.length)) } };
    return opened;
  };
  const refusing = (p) => (p.get("scope") === read ? `${redirect}?code=c&state=${p.get("state")}` : `${redirect}?error=invalid_scope&state=${p.get("state")}`);
  const lax = server((_, n) => app(n), () => undefined); // doesn't say what it granted
  let opened = window_(refusing);
  const asked = await lax.oauth.beginLogin("lax.example", redirect);
  const answer = await new ExtensionAuthFlow().authorize(asked);
  check("authorize page refuses the scopes: asked once more, for reading", opened.length === 2 && paramsOf(opened[1]).get("scope") === read);
  check("…otherwise the same request", (() => { const [a, b] = opened.map(paramsOf); a.delete("scope"); b.delete("scope"); return a.toString() === b.toString(); })());
  await lax.oauth.completeLogin(answer, redirect);
  check("…exchanged and recorded as read-only", lax.exchanged.join() === read && (await lax.oauth.canFollow()) === false);

  opened = window_((p) => `${redirect}?error=access_denied&state=${p.get("state")}`);
  check("a no from the user isn't asked again", (await kindOf(new ExtensionAuthFlow().authorize(asked))) === "signIn" && opened.length === 1);
  opened = window_(() => `${redirect}?error=invalid_scope&state=foreign`);
  check("nor an answer that isn't to our request", (await kindOf(new ExtensionAuthFlow().authorize(asked))) === "signIn" && opened.length === 1);
  opened = window_((p) => `${redirect}?error=invalid_scope&state=${p.get("state")}`);
  check("refused for reading too: that's it", (await kindOf(new ExtensionAuthFlow().authorize(asked))) === "signIn" && opened.length === 2);
  delete globalThis.browser;

  // The dev page leaves for the instance and comes back as a new page.
  const went = [];
  const at = (href) => (globalThis.location = { origin: "https://app.example", href, assign: (u) => went.push(u) });
  const storage = new StorageFacade(memBackend());
  const web = () => new WebRedirectAuthFlow(storage);
  const settle = () => new Promise((r) => setTimeout(r, 5));
  at(redirect);
  check("dev page: an ordinary load is no answer", (await web().codeFromReturn()) === null);
  void web().authorize(asked);
  await settle();
  at(refusing(paramsOf(went[0])));
  void web().codeFromReturn();
  await settle();
  check("dev page: refused scopes send it back for reading only", went.length === 2 && paramsOf(went[1]).get("scope") === read);
  at(refusing(paramsOf(went[1])));
  const back = await web().codeFromReturn();
  check("dev page: …and then there is an answer", back?.code === "c" && back.scopes === read && (await storage.list("SECRET")).length === 0, JSON.stringify(back));
  delete globalThis.location;
}

// ---- only web addresses leave the app ----------------------------------------------------

{
  const opened = [];
  globalThis.window = { open: (url) => opened.push(url) };
  const opener = new WebOpener();
  for (const url of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "nonsense"]) opener.open(url);
  check("javascript:, data:, file: and junk are never opened", opened.length === 0, opened.join());
  opener.open("https://news.example/a");
  check("http(s) links are", opened.join() === "https://news.example/a");
  delete globalThis.window;
}

// ---- report ----------------------------------------------------------------

if (failures.length) {
  console.error(`regression tests: ${failures.length} FAILED, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`regression tests: ${passed} checks passed`);

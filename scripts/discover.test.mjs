/**
 * Discover tests (work package 1F). Run against the compiled output in
 * `public/dist` (`npm test` builds first) with no dependencies: the network is
 * a fake `NetBackend` routing by host + path that logs every request (and
 * whether it was an authenticated instance call or an anonymous third-party
 * one), storage is an in-memory backend behind the real `StorageFacade`.
 * Fixtures: a trimmed real Wikidata answer (scripts/fixtures/discover/
 * sparql-de.json, plus three synthetic edge rows) and Mastodon entities
 * (accounts.json: a real public lookup, a moved / suspended / inactive
 * account, search, relationships, 403 "outside the authorized scopes").
 *
 * Covered: address normalisation; SPARQL parsing (dedup by address, category
 * priority, countries, logos, bad rows dropped) and the query text; the
 * Wikidata cache (hit, TTL, 429); publisher directories (qualified addresses,
 * partial failure); profile lookups (positive / negative cache, errors not
 * remembered, WebFinger fallback, moved qualified); the discovery stream
 * (merge, suspended dropped, moved / inactive / verified flags, provider
 * failure); following (follow-then-list order, locked accounts, resolve cache,
 * 403 insufficient scope, 429, search → lookup fallback, following pages
 * bounded); seeding (request budget, account cap, old posts skipped); OAuth
 * scopes (re-registration, granted scopes, legacy tokens read-only).
 *
 * Run: `npm test` (or `tsc && node scripts/discover.test.mjs`).
 */
import { readFileSync } from "node:fs";

const B = "../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;

// Run against the shipped config (the full news-class list, publisher servers),
// the way the standalone build injects it.
globalThis.__APP_CONFIG__ = JSON.parse(readFileSync(new URL("../public/config.json", import.meta.url), "utf8"));
const { getConfig, loadConfig } = await import(`${B}/config/Config.js`);
await loadConfig();
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);
const Errors = await import(`${B}/platform/net/NetErrors.js`);
const { LocalLockRunner } = await import(`${B}/platform/sync/LockRunner.js`);
const { MastodonApi } = await import(`${B}/mastodon/MastodonApi.js`);
const { mapProfile, nextMaxId } = await import(`${B}/mastodon/accounts.js`);
const { parseAcct, acctKey, qualifyAcct, sameAcct } = await import(`${B}/mastodon/acct.js`);
const { WikidataClient, parseBindings, buildQuery } = await import(`${B}/discovery/WikidataClient.js`);
const { DirectoryProvider } = await import(`${B}/discovery/DirectoryProvider.js`);
const { ProfileLookup } = await import(`${B}/discovery/ProfileLookup.js`);
const { SourceDiscovery, mergeCandidates, activityOf, isVerified } = await import(`${B}/discovery/SourceDiscovery.js`);
const { FollowService } = await import(`${B}/discovery/FollowService.js`);
const { TtlCache, TtlMap } = await import(`${B}/discovery/TtlCache.js`);
const { SourceSeeder } = await import(`${B}/app/SourceSeeder.js`);
const { FeedRefresher } = await import(`${B}/app/FeedRefresher.js`);
const { SettingsStore } = await import(`${B}/app/SettingsStore.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { OAuthClient, coversFollow } = await import(`${B}/auth/OAuthClient.js`);

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/discover/${name}`, import.meta.url), "utf8"));
const SPARQL = fixture("sparql-de.json");
const ACCOUNTS = fixture("accounts.json");

// ---- harness ---------------------------------------------------------------

let passed = 0;
const failures = [];
function check(name, cond, detail = "") {
  if (cond) passed++;
  else failures.push(detail ? `${name} — ${detail}` : name);
}
const cfg = getConfig();
const INSTANCE = "home.example";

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
      return [...m.keys()].filter((k) => k.startsWith(t + "\u0001" + prefix)).map((k) => k.slice(t.length + 1));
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

/**
 * A fake internet: `routes` maps "host path" prefixes (or functions) to
 * handlers `(url, req) => response`. Every request is logged with whether it
 * carried the bearer token (an instance `api()` call) or not.
 */
class FakeNet {
  constructor() {
    this.routes = [];
    this.log = [];
  }
  on(match, handler) {
    this.routes.unshift({ match, handler });
    return this;
  }
  count(pred) {
    return this.log.filter(pred).length;
  }
  async request(req) {
    const url = new URL(req.url);
    const authed = !!req.headers?.Authorization;
    this.log.push({ method: req.method ?? "GET", url, authed, headers: req.headers ?? {}, body: req.body });
    const key = `${url.host}${url.pathname}`;
    for (const { match, handler } of this.routes) {
      if (typeof match === "function" ? match(url, req) : key.startsWith(match)) return handler(url, req);
    }
    return resp(404, { error: "Record not found" });
  }
}

async function world() {
  const fake = new FakeNet();
  const storage = new StorageFacade(memBackend());
  await storage.set("SECRET", "accessToken", "tok", 1);
  const net = new NetFacade(fake, storage, {
    apiConcurrency: 4,
    scrapeConcurrency: 8,
    scrapePerHost: 2,
    userAgent: "test-agent",
    apiTimeoutMs: 1000,
    deadlineGraceMs: 50,
  });
  const api = new MastodonApi(net, INSTANCE);
  return { fake, storage, net, api, platform: { net, storage, locks: new LocalLockRunner(), channel: () => null } };
}

const caught = (p) => p.then(() => null, (e) => e);
const WD_HOST = new URL(cfg.discovery.wikidata.endpoint).host;

// ---- addresses -------------------------------------------------------------

{
  check("parse @user@domain", parseAcct("@ZDF@zdf.social") === "ZDF@zdf.social");
  check("parse user@domain, domain lower-cased", parseAcct("tagesschau@ARD.Social") === "tagesschau@ard.social");
  check("parse acct: URI", parseAcct("acct:heiseonline@social.heise.de") === "heiseonline@social.heise.de");
  check("parse profile URL /@user", parseAcct("https://mastodon.social/@tazgetroete") === "tazgetroete@mastodon.social");
  check("parse profile URL /users/user", parseAcct("https://zdf.social/users/ZDF/") === "ZDF@zdf.social");
  check("parse remote profile URL /@user@other", parseAcct("https://mastodon.social/@NPR@press.coop") === "NPR@press.coop");
  check("@user alone is not an address", parseAcct("@ZDF") === null);
  check("garbage is not an address", parseAcct("not an address") === null && parseAcct("") === null);
  check("qualify a local acct", qualifyAcct("ZDF", "zdf.social") === "ZDF@zdf.social" && qualifyAcct("a@b.c", "x.y") === "a@b.c");
  check("acctKey is case-insensitive and qualified", acctKey("ZDF", "Zdf.Social") === "zdf@zdf.social");
  check("sameAcct across forms", sameAcct("ZDF@zdf.social", "zdf@ZDF.social", INSTANCE) && sameAcct("me", `me@${INSTANCE}`, INSTANCE));
  check("Link header next max_id", nextMaxId('<https://h/api/v1/accounts/1/following?max_id=42>; rel="next", <https://h/x?since_id=9>; rel="prev"') === "42");
  check("no next link → null", nextMaxId('<https://h/x?since_id=9>; rel="prev"') === null && nextMaxId(undefined) === null);
}

// ---- SPARQL parsing + query ----------------------------------------------------

const DE = cfg.discovery.wikidata.languages.de;
{
  // The fixture's classes come from public/config.json; the in-code default list is shorter.
  const classes = JSON.parse(readFileSync(new URL("../public/config.json", import.meta.url), "utf8")).discovery.wikidata.classes;
  const out = parseBindings(SPARQL.results.bindings, "de", DE, classes, 96);
  const by = (acct) => out.find((c) => c.acct === acct);
  check("one candidate per address (NDR's two items merged)", out.filter((c) => c.acct === "NDR@ard.social").length === 1);
  check("the better-known item wins a shared address", by("NDR@ard.social")?.sitelinks === 31 && by("NDR@ard.social")?.name === "Norddeutscher Rundfunk");
  check("malformed address dropped", !out.some((c) => c.name === "not an address" || c.wikidataId === "Q999001"));
  check("non-news class dropped", !out.some((c) => c.acct.startsWith("someapp")));
  check("URL-form address normalised", by("urlform@example.social")?.name === "Url Form News");
  check("ZDF is a public broadcaster", by("ZDF@zdf.social")?.category === "publicBroadcaster");
  check("FAZ is press", by("FAZ@hessen.social")?.category === "press");
  check("countries mapped to ISO (Der Standard → AT)", JSON.stringify(by("derStandard@derstandard.at")?.countries) === '["AT"]');
  check("a country outside the language's list is dropped", JSON.stringify(by("urlform@example.social")?.countries) === "[]");
  check("logo → https Commons thumbnail", /^https:\/\/commons\.wikimedia\.org\/wiki\/Special:FilePath\/.+\?width=96$/.test(by("ZDF@zdf.social")?.logo ?? ""));
  check("website kept", by("ZDF@zdf.social")?.website === "https://zdf.de/");
  check("wikidata id kept", by("FAZ@hessen.social")?.wikidataId === "Q10184");
  check("sorted by notability", out.every((c, i) => i === 0 || out[i - 1].sitelinks >= c.sitelinks));
  check("every candidate says where it came from", out.every((c) => c.sources.includes("wikidata")));

  const q = buildQuery(DE, "de");
  check("query asks for P4033 first, optimizer off", /hint:optimizer "None"[\s\S]*wdt:P4033/.test(q));
  check("query filters by language or country", q.includes("wd:Q188") && q.includes("wd:Q183") && q.includes("wd:Q40"));
  check("query matches the configured classes", Object.keys(cfg.discovery.wikidata.classes).every((c) => q.includes(`wd:${c}`)));
  check("query is capped", q.includes(`LIMIT ${cfg.discovery.wikidata.maxCandidates}`));
  check("label language is sanitised", buildQuery(DE, 'x") } DROP').includes('LANG(?l1) = "en"'));
}

// ---- Wikidata client: request, cache, TTL, 429 ----------------------------------

{
  const w = await world();
  w.fake.on(`${WD_HOST}/sparql`, () => resp(200, SPARQL));
  const client = new WikidataClient(w.net, w.storage);
  const first = await client.candidates("de", "de");
  const req = w.fake.log[0];
  check("wikidata: candidates returned", first.length >= 8, `got ${first.length}`);
  check("wikidata: one anonymous GET", w.fake.log.length === 1 && req.method === "GET" && !req.authed);
  check("wikidata: sends Api-User-Agent + JSON accept", req.headers["Api-User-Agent"] === cfg.app.userAgent && /sparql-results\+json/.test(req.headers.Accept));
  await client.candidates("de", "de");
  check("wikidata: second call served from cache", w.fake.log.length === 1);
  await client.candidates("de", "en");
  check("wikidata: another label language is another query", w.fake.log.length === 2);
  const ttl = cfg.discovery.wikidata.cacheTtlMs;
  cfg.discovery.wikidata.cacheTtlMs = -1;
  await client.candidates("de", "de");
  cfg.discovery.wikidata.cacheTtlMs = ttl;
  check("wikidata: expired cache asks again", w.fake.log.length === 3);
  check("wikidata: unknown language → no request", (await client.candidates("xx", "de")).length === 0 && w.fake.log.length === 3);

  const w2 = await world();
  w2.fake.on(`${WD_HOST}/sparql`, () => resp(429, "slow down", { "retry-after": "30" }));
  const e = await caught(new WikidataClient(w2.net, w2.storage).candidates("de", "de"));
  check("wikidata: 429 → RateLimitedError ~30 s out", e instanceof Errors.RateLimitedError && Math.abs(e.retryAt - Date.now() - 30_000) < 2000);
  const w3 = await world();
  w3.fake.on(`${WD_HOST}/sparql`, () => resp(500, "<html>timeout</html>"));
  const e3 = await caught(new WikidataClient(w3.net, w3.storage).candidates("de", "de"));
  check("wikidata: 500 → HttpError kind server", e3 instanceof Errors.HttpError && e3.kind === "server");
  check("wikidata: a failure is not cached", (await w3.storage.list("CACHE")).length === 0);
}

// ---- publisher directories ---------------------------------------------------------

const PUBLISHERS = [
  { host: "ard.social", languages: ["de"], countries: ["DE"], category: "publicBroadcaster" },
  { host: "down.example", languages: ["de"], countries: ["DE"], category: "press" },
  { host: "en.example", languages: ["en"], countries: ["GB"], category: "press" },
];
{
  const saved = cfg.discovery.publisherInstances;
  cfg.discovery.publisherInstances = PUBLISHERS;
  const w = await world();
  w.fake.on("ard.social/api/v1/directory", () => resp(200, ACCOUNTS.directoryArd));
  w.fake.on("down.example/", () => resp(503, "down"));
  const dir = new DirectoryProvider(w.net, w.storage);
  const out = await dir.candidates("de");
  check("directory: accounts become candidates", out.length === 2);
  check("directory: addresses qualified with the server", out.some((c) => c.acct === "tagesschau@ard.social"));
  check("directory: profile carried (no lookup needed)", out.every((c) => c.profile && c.profile.followersCount > 0));
  check("directory: category + countries from config", out.every((c) => c.category === "publicBroadcaster" && c.countries[0] === "DE"));
  check("directory: bio as plain text", out[0].description.includes("tagesschau.de") && !out[0].description.includes("<p>"));
  check("directory: only servers for the language, anonymous", !w.fake.log.some((l) => l.url.host === "en.example") && w.fake.log.every((l) => !l.authed));
  check("directory: asks for local accounts", w.fake.log.find((l) => l.url.host === "ard.social")?.url.searchParams.get("local") === "true");
  const n = w.fake.log.length;
  await dir.candidates("de");
  check("directory: cached (the failed server is asked again)", w.fake.log.length === n + 1);
  const w2 = await world();
  w2.fake.on("ard.social/", () => resp(500, "x"));
  w2.fake.on("down.example/", () => resp(500, "x"));
  check("directory: every server failing throws", (await caught(new DirectoryProvider(w2.net, w2.storage).candidates("de"))) instanceof Errors.HttpError);
  cfg.discovery.publisherInstances = saved;
}

// ---- profile lookups -------------------------------------------------------------

{
  const w = await world();
  w.fake.on("zdf.social/api/v1/accounts/lookup", () => resp(200, ACCOUNTS.zdfLookup));
  w.fake.on("mastodon.social/api/v1/accounts/lookup", (u) =>
    u.searchParams.get("acct") === "oldnews" ? resp(200, ACCOUNTS.movedLookup) : resp(404, { error: "Record not found" }),
  );
  w.fake.on("flaky.example/", () => resp(502, "bad gateway"));
  w.fake.on("example.com/.well-known/webfinger", () => resp(200, ACCOUNTS.webfinger));
  w.fake.on("social.example.com/api/v1/accounts/lookup", (u) =>
    u.searchParams.get("acct") === "news" ? resp(200, { ...ACCOUNTS.zdfLookup, id: "9", username: "news", acct: "news" }) : resp(404, {}),
  );
  const lookup = new ProfileLookup(w.net, w.storage);
  const zdf = await lookup.lookup("ZDF@zdf.social");
  check("profile: followers + last post", zdf?.followersCount === 39609 && zdf?.lastStatusAt === "2026-12-25");
  check("profile: address qualified", zdf?.acct === "ZDF@zdf.social");
  check("profile: emoji shortcode stripped from the name", zdf?.displayName === "ZDF");
  check("profile: only verified links kept", JSON.stringify(zdf?.verifiedLinks) === '["https://www.zdf.de"]');
  check("profile: anonymous request to the home server", w.fake.log.every((l) => !l.authed) && w.fake.log[0].url.host === "zdf.social");
  const moved = await lookup.lookup("oldnews@mastodon.social");
  check("profile: moved target qualified", moved?.movedTo === "news@newhome.social");

  const before = w.fake.log.length;
  check("profile: 404 → null", (await lookup.lookup("nobody@mastodon.social")) === null);
  const afterMiss = w.fake.log.length;
  await lookup.lookup("nobody@mastodon.social");
  check("profile: a definite miss is remembered", w.fake.log.length === afterMiss && afterMiss > before);
  await lookup.lookup("ZDF@zdf.social");
  check("profile: a hit is remembered", w.fake.log.length === afterMiss);
  await lookup.lookup("x@flaky.example");
  const afterFlaky = w.fake.log.length;
  await lookup.lookup("x@flaky.example");
  check("profile: a 5xx is not remembered", w.fake.log.length > afterFlaky);
  const delegated = await lookup.lookup("news@example.com");
  check("profile: WebFinger finds the real server", delegated?.id === "9" && w.fake.log.some((l) => l.url.host === "social.example.com"));
  check("profile: the published address is kept", delegated?.acct === "news@example.com");
  await lookup.flush();
  const stored = await w.storage.get("CACHE", "discover:profiles", 1);
  check("profile: cache persisted on flush", stored && Object.keys(stored).includes("zdf@zdf.social") && stored["nobody@mastodon.social"].value === null);
  const reloaded = new ProfileLookup(w.net, w.storage);
  const n = w.fake.log.length;
  await reloaded.lookup("ZDF@zdf.social");
  check("profile: a new session reuses the stored cache", w.fake.log.length === n);
}

// ---- TTL helpers -------------------------------------------------------------------

{
  const storage = new StorageFacade(memBackend());
  let now = 1_000_000;
  const cache = new TtlCache(storage, "k", 1, () => now);
  await cache.set([1, 2]);
  now += 500;
  check("ttl: fresh value returned", JSON.stringify(await cache.get(1000)) === "[1,2]");
  now += 1000;
  check("ttl: stale value ignored", (await cache.get(1000)) === null);
  check("ttl: wrong revision reads as missing", (await new TtlCache(storage, "k", 2, () => now).get(1e9)) === null);
  const map = new TtlMap(storage, "m", 1, () => now);
  await map.set("a", "x");
  await map.set("b", null);
  now += 200;
  check("ttl map: positive within ttl", (await map.get("a", 1000, 100)) === "x");
  check("ttl map: negative past its shorter ttl → unknown", (await map.get("b", 1000, 100)) === undefined);
  await map.set("c", "y");
  await map.flush(2);
  const kept = await storage.get("CACHE", "m", 1);
  check("ttl map: capped to the newest entries", Object.keys(kept).length === 2 && "c" in kept);
}

// ---- discovery stream ----------------------------------------------------------------

function candidate(acct, extra = {}) {
  return {
    acct,
    name: acct.split("@")[0],
    description: "",
    language: "de",
    countries: ["DE"],
    category: "press",
    website: null,
    logo: null,
    sitelinks: 1,
    wikidataId: null,
    sources: ["wikidata"],
    ...extra,
  };
}

{
  const merged = mergeCandidates([
    [candidate("NDR@ard.social", { sitelinks: 31, website: "https://www.ndr.de/", description: "Rundfunk" })],
    [candidate("ndr@ARD.social", { sources: ["publisher"], profile: mapProfile(ACCOUNTS.directoryArd[1]), countries: ["AT"] })],
  ]);
  check("merge: same account from two providers is one", merged.length === 1);
  check("merge: both sources, best notability, directory profile", merged[0].sources.join() === "wikidata,publisher" && merged[0].sitelinks === 31 && merged[0].profile?.followersCount === 30384);
  check("merge: countries united", merged[0].countries.join() === "DE,AT");

  const now = Date.parse("2026-12-25T12:00:00Z");
  check("activity: recent post → active", activityOf(mapProfile(ACCOUNTS.zdfLookup), now) === "active");
  check("activity: no post for > inactiveAfterDays → inactive", activityOf(mapProfile(ACCOUNTS.inactiveLookup), now) === "inactive");
  check("activity: moved", activityOf(mapProfile(ACCOUNTS.movedLookup), now) === "moved");
  check("activity: no profile → unknown", activityOf(null, now) === "unknown");
  check("activity: no date but posts → unknown", activityOf(mapProfile({ id: "1", acct: "a", statuses_count: 5 }), now) === "unknown");
  check("verified: link to the website's domain", isVerified(mapProfile(ACCOUNTS.zdfLookup), "https://zdf.de/"));
  check("verified: unrelated website", !isVerified(mapProfile(ACCOUNTS.zdfLookup), "https://example.org/"));

  // A stream over fake providers + a scripted lookup.
  const profiles = {
    "zdf@zdf.social": mapProfile(ACCOUNTS.zdfLookup),
    "gone@mastodon.social": mapProfile(ACCOUNTS.suspendedLookup),
    "oldnews@mastodon.social": { ...mapProfile(ACCOUNTS.movedLookup), movedTo: "news@newhome.social" },
    "sleepy@mastodon.social": mapProfile(ACCOUNTS.inactiveLookup),
    "zdf@alias.example": mapProfile(ACCOUNTS.zdfLookup),
  };
  const looked = [];
  const fakeLookup = {
    async lookup(acct) {
      looked.push(acct);
      return profiles[acctKey(acct)] ?? null;
    },
    async flush() {},
  };
  const wikidata = {
    id: "wikidata",
    async candidates() {
      return [
        candidate("ZDF@zdf.social", { website: "https://zdf.de/", category: "publicBroadcaster" }),
        candidate("gone@mastodon.social"),
        candidate("oldnews@mastodon.social"),
        candidate("sleepy@mastodon.social"),
        candidate("unknown@nowhere.example"),
        candidate("tagesschau@ard.social", { sitelinks: 0 }),
        candidate("ZDF@alias.example"),
      ];
    },
  };
  const directory = {
    id: "publisher",
    async candidates() {
      return [candidate("tagesschau@ard.social", { sources: ["publisher"], profile: mapProfile(ACCOUNTS.directoryArd[0]) })];
    },
  };
  const disc = new SourceDiscovery([wikidata, directory], fakeLookup, () => now);
  const events = [];
  for await (const e of disc.discover("de", "de")) events.push(e);
  const outlets = events.filter((e) => e.type === "outlet").map((e) => e.outlet);
  const get = (a) => outlets.find((o) => o.acct === a);
  check("stream: candidates first, done last", events[0].type === "candidates" && events[0].count === 7 && events.at(-1).type === "done");
  check("stream: suspended account dropped", !get("gone@mastodon.social"));
  check("stream: a second address of the same account dropped", !get("ZDF@alias.example") && events.at(-1).dropped === 2);
  check("stream: moved flagged with its target", get("oldnews@mastodon.social")?.activity === "moved" && get("oldnews@mastodon.social")?.movedTo === "news@newhome.social");
  check("stream: inactive flagged", get("sleepy@mastodon.social")?.activity === "inactive");
  check("stream: unreachable profile kept as unknown", get("unknown@nowhere.example")?.activity === "unknown" && get("unknown@nowhere.example")?.profile === null);
  check("stream: verified ZDF", get("ZDF@zdf.social")?.verified === true);
  check("stream: directory profile used, no lookup for it", get("tagesschau@ard.social")?.profile?.followersCount === 96148 && !looked.includes("tagesschau@ard.social"));
  check("stream: merged sources", get("tagesschau@ard.social")?.sources.join() === "wikidata,publisher");

  const broken = { id: "publisher", async candidates() { throw new Errors.HttpError("down", 503); } };
  const ev2 = [];
  for await (const e of new SourceDiscovery([wikidata, broken], fakeLookup, () => now).discover("de", "de")) ev2.push(e);
  check("stream: a failing provider is reported, the rest still stream", ev2[0].failed.join() === "publisher" && ev2.some((e) => e.type === "outlet"));
  const failAll = await caught((async () => {
    for await (const _ of new SourceDiscovery([broken], fakeLookup).discover("de", "de")) void _;
  })());
  check("stream: every provider failing throws (panel offers retry)", failAll instanceof Errors.HttpError);
}

// ---- following -------------------------------------------------------------------

function instanceRoutes(fake, opts = {}) {
  const followed = new Set();
  fake.on(`${INSTANCE}/api/v2/search`, (u) => {
    if (opts.searchMissing) return resp(404, { error: "not found" });
    const q = u.searchParams.get("q");
    if (q === "@ZDF@zdf.social") return resp(200, ACCOUNTS.searchResult);
    if (q === "@locked@x.example") return resp(200, { accounts: [{ id: "778", acct: "locked@x.example", username: "locked" }] });
    return resp(200, { accounts: [], statuses: [], hashtags: [] });
  });
  fake.on(`${INSTANCE}/api/v1/accounts/lookup`, (u) =>
    u.searchParams.get("acct") === "ZDF@zdf.social" ? resp(200, ACCOUNTS.searchResult.accounts[0]) : resp(404, {}),
  );
  fake.on((u, r) => u.host === INSTANCE && /\/api\/v1\/accounts\/\w+\/follow$/.test(u.pathname) && r.method === "POST", (u) => {
    if (opts.scope403) return resp(403, ACCOUNTS.insufficientScope);
    if (opts.limited) return resp(429, { error: "Too many requests" }, { "x-ratelimit-reset": new Date(Date.now() + 120_000).toISOString() });
    const id = u.pathname.split("/")[4];
    followed.add(id);
    return resp(200, id === "778" ? ACCOUNTS.relationshipRequested : { ...ACCOUNTS.relationshipFollowing, id });
  });
  fake.on((u, r) => u.host === INSTANCE && u.pathname.endsWith("/unfollow") && r.method === "POST", () => resp(200, ACCOUNTS.relationshipNone));
  fake.on((u, r) => u.host === INSTANCE && /\/api\/v1\/lists\/\w+\/accounts$/.test(u.pathname) && r.method === "POST", (u, r) => {
    const ids = JSON.parse(r.body).account_ids;
    // Mastodon: listing an account you don't follow is refused.
    return ids.every((id) => followed.has(id)) ? resp(200, {}) : resp(422, { error: "not followed" });
  });
  fake.on((u, r) => u.host === INSTANCE && u.pathname === "/api/v1/lists" && r.method === "POST", (u, r) => resp(200, { id: "L9", title: JSON.parse(r.body).title }));
  fake.on((u, r) => u.host === INSTANCE && u.pathname === "/api/v1/lists" && (r.method ?? "GET") === "GET", () => resp(200, [{ id: "L1", title: "Nachrichten" }]));
  fake.on(`${INSTANCE}/api/v1/accounts/verify_credentials`, () => resp(200, { id: "1", acct: "me", display_name: "", url: "", followers_count: 0 }));
  return followed;
}

{
  const w = await world();
  instanceRoutes(w.fake);
  const fs = new FollowService(w.api, w.storage, INSTANCE);
  const r = await fs.follow("ZDF@zdf.social", "L1");
  const kinds = w.fake.log.map((l) => `${l.method} ${l.url.pathname}`);
  check("follow: resolve → follow → add to list, in that order",
    kinds.join(" | ") === "GET /api/v2/search | POST /api/v1/accounts/777/follow | POST /api/v1/lists/L1/accounts", kinds.join(" | "));
  check("follow: authenticated instance calls", w.fake.log.every((l) => l.authed));
  check("follow: search resolves remote accounts", w.fake.log[0].url.searchParams.get("resolve") === "true");
  check("follow: result reports following + listed", r.relationship.following && r.addedToList && r.id === "777");
  check("follow: list body carries the id", JSON.parse(w.fake.log[2].body).account_ids[0] === "777");
  w.fake.log.length = 0;
  await fs.unfollow("zdf@ZDF.social");
  check("follow: resolution cached (unfollow costs one request)", w.fake.log.length === 1 && w.fake.log[0].url.pathname.endsWith("/unfollow"));
  w.fake.log.length = 0;
  const locked = await fs.follow("locked@x.example", "L1");
  check("follow: locked account → requested, not listed", locked.relationship.requested && !locked.addedToList && !w.fake.log.some((l) => l.url.pathname.includes("/lists/")));
  const nf = await caught(fs.follow("nobody@nowhere.example"));
  check("follow: unknown address → notFound", nf?.kind === "notFound");

  const w2 = await world();
  instanceRoutes(w2.fake, { scope403: true });
  const e403 = await caught(new FollowService(w2.api, w2.storage, INSTANCE).follow("ZDF@zdf.social"));
  check("follow: read-only token → HttpError 403 (insufficient scope)", e403 instanceof Errors.HttpError && e403.status === 403);

  const w3 = await world();
  instanceRoutes(w3.fake, { limited: true });
  const e429 = await caught(new FollowService(w3.api, w3.storage, INSTANCE).follow("ZDF@zdf.social"));
  check("follow: 429 → RateLimitedError", e429 instanceof Errors.RateLimitedError);
  const afterLimit = w3.fake.log.length;
  const e2 = await caught(new FollowService(w3.api, w3.storage, INSTANCE).follow("ZDF@zdf.social"));
  check("follow: while paused, nothing is sent", e2?.kind === "rateLimited" && w3.fake.log.length === afterLimit);

  const w4 = await world();
  instanceRoutes(w4.fake, { searchMissing: true });
  const viaLookup = await w4.api.resolveAccount("ZDF@zdf.social");
  check("resolve: search unavailable → lookup fallback", viaLookup?.id === "777" && w4.fake.log.some((l) => l.url.pathname === "/api/v1/accounts/lookup"));

  const w5 = await world();
  instanceRoutes(w5.fake);
  const own = new FollowService(w5.api, w5.storage, INSTANCE);
  const list1 = await own.ensureOwnList("News", []);
  const list2 = await own.ensureOwnList("News", [list1]);
  check("own list: created once, then reused", list1.id === "L9" && list2.id === "L9" && w5.fake.count((l) => l.method === "POST" && l.url.pathname === "/api/v1/lists") === 1);
}

{
  // following(): pages bounded by config, Link-header paging, keys qualified.
  const w = await world();
  instanceRoutes(w.fake);
  let pages = 0;
  w.fake.on(`${INSTANCE}/api/v1/accounts/1/following`, (u) => {
    pages++;
    const max = Number(u.searchParams.get("max_id") ?? 1000);
    const accounts = [{ id: String(max), acct: pages === 1 ? "localfriend" : `a${max}@far.example` }];
    return resp(200, accounts, { link: `<https://${INSTANCE}/api/v1/accounts/1/following?max_id=${max - 1}>; rel="next"` });
  });
  const saved = cfg.discovery.following.maxPages;
  cfg.discovery.following.maxPages = 3;
  const snap = await new FollowService(w.api, w.storage, INSTANCE).following();
  cfg.discovery.following.maxPages = saved;
  check("following: stops at maxPages", pages === 3 && snap.complete === false);
  check("following: local accounts qualified with the instance", snap.keys.has(`localfriend@${INSTANCE}`));
  check("following: limit from config", w.fake.log.find((l) => l.url.pathname.endsWith("/following"))?.url.searchParams.get("limit") === String(cfg.discovery.following.pageLimit));
  const w2 = await world();
  instanceRoutes(w2.fake);
  w2.fake.on(`${INSTANCE}/api/v1/accounts/1/following`, () => resp(200, [{ id: "5", acct: "x@y.example" }]));
  const snap2 = await new FollowService(w2.api, w2.storage, INSTANCE).following();
  check("following: no next link → complete", snap2.complete && snap2.keys.has("x@y.example"));
}

// ---- seeding the wall --------------------------------------------------------------

function rawStatus(id, minutesAgo, accountId) {
  return {
    id: String(id),
    uri: `https://x/${id}`,
    url: `https://x/@a/${id}`,
    created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    content: "",
    favourites_count: 1,
    reblogs_count: 0,
    card: { type: "link", url: `https://news${accountId}.example/story/${id}`, title: `T${id}`, description: "", image: null, provider_name: "" },
    tags: [],
    reblog: null,
    media_attachments: [],
    account: { id: String(accountId), acct: `src${accountId}`, display_name: "", url: "", followers_count: 0 },
  };
}

{
  const w = await world();
  const asked = [];
  w.fake.on((u) => u.host === INSTANCE && /\/api\/v1\/accounts\/\d+\/statuses$/.test(u.pathname), (u) => {
    const id = Number(u.pathname.split("/")[4]);
    asked.push(id);
    // Two fresh posts and one older than the wall keeps.
    return resp(200, [rawStatus(id * 10 + 1, 30, id), rawStatus(id * 10 + 2, 90, id), rawStatus(id * 10 + 3, 60 * 48, id)]);
  });
  const settings = new SettingsStore(w.storage);
  await settings.load();
  const refresher = new FeedRefresher(w.platform, settings, new TopicStore(w.storage), INSTANCE);
  const seeder = new SourceSeeder(w.api, refresher);
  const saved = { ...cfg.discovery.seed };
  cfg.discovery.seed.maxAccounts = 5;
  cfg.discovery.seed.requestBudget = 3;
  const ids = ["11", "12", "13", "14", "15", "16", "17"];
  const items = await seeder.seed(ids, new Set([`https://news11.example/story/111`]));
  check("seed: requests bounded by the budget", asked.length === 3, `asked ${asked.length}`);
  check("seed: limit from config", w.fake.log.find((l) => l.url.pathname.endsWith("/statuses"))?.url.searchParams.get("limit") === String(cfg.discovery.seed.statusesPerAccount));
  check("seed: replies excluded", w.fake.log.find((l) => l.url.pathname.endsWith("/statuses"))?.url.searchParams.get("exclude_replies") === "true");
  check("seed: old posts skipped, known URLs not rebuilt", items.length === 5 && !items.some((i) => i.canonicalUrl.endsWith("/111") || i.canonicalUrl.endsWith("3")));
  check("seed: items are ranked news items", items.every((i) => typeof i.score === "number" && i.outletDomain.startsWith("news")));
  cfg.discovery.seed.requestBudget = 50;
  asked.length = 0;
  await seeder.seed(ids, new Set());
  check("seed: accounts capped by maxAccounts", asked.length === 5);
  Object.assign(cfg.discovery.seed, saved);
}

// ---- OAuth scopes --------------------------------------------------------------------

{
  check("scopes: write:follows / write / follow cover following", coversFollow(["read", "write:follows"]) && coversFollow(["write"]) && coversFollow(["follow"]));
  check("scopes: read-only doesn't", !coversFollow(["read", "read:follows"]));
  check("config asks for the follow + list scopes", /\bwrite:follows\b/.test(cfg.auth.scopes) && /\bwrite:lists\b/.test(cfg.auth.scopes));

  const w = await world();
  let registered = 0;
  let grant = "read write:follows write:lists";
  w.fake.on(`${INSTANCE}/api/v1/apps`, (u, r) => {
    registered++;
    return resp(200, { client_id: `c${registered}`, client_secret: "s", scopes: JSON.parse(r.body).scopes });
  });
  w.fake.on(`${INSTANCE}/oauth/token`, () => resp(200, { access_token: "new", scope: grant }));
  const oauth = new OAuthClient(w.net, w.storage);
  // A pre-Discover session: read-only registration (old revision) + token, no scope record.
  await w.storage.set("SECRET", `client:${INSTANCE}`, { instance: INSTANCE, clientId: "old", clientSecret: "s" }, 1);
  await w.storage.set("SECRET", "instance", INSTANCE, 1);
  check("scopes: a legacy session can't follow", (await oauth.canFollow()) === false);
  const url = new URL(await oauth.beginLogin(INSTANCE, "https://app/"));
  check("scopes: legacy registration replaced by a new one", registered === 1 && url.searchParams.get("client_id") === "c1");
  check("scopes: authorize asks for the configured scopes", url.searchParams.get("scope") === cfg.auth.scopes);
  check("scopes: registration sent the scopes", JSON.parse(w.fake.log.find((l) => l.url.pathname === "/api/v1/apps").body).scopes === cfg.auth.scopes);
  const answer = (u) => ({ code: "code", state: u.searchParams.get("state") });
  await oauth.completeLogin(answer(url), "https://app/");
  check("scopes: granted scopes stored, following allowed", (await oauth.canFollow()) === true);
  const again = new URL(await oauth.beginLogin(INSTANCE, "https://app/"));
  check("scopes: a matching registration is reused", registered === 1);
  grant = "read";
  await oauth.completeLogin(answer(again), "https://app/");
  check("scopes: a server granting read only → can't follow", (await oauth.canFollow()) === false);

  // A recent registration for fewer scopes can't grant following: register again.
  const key = `client:${INSTANCE}`;
  const reg = await w.storage.get("SECRET", key, 3);
  check("scopes: the registration remembers scopes, redirect and time", reg?.scopes === cfg.auth.scopes && reg.redirectUri === "https://app/" && reg.registeredAt > 0);
  await w.storage.set("SECRET", key, { ...reg, scopes: "read" }, 3);
  await oauth.beginLogin(INSTANCE, "https://app/");
  check("scopes: a registration for fewer scopes is replaced", registered === 2);
  // Revision 2 was written in two shapes; neither is trusted.
  await w.storage.set("SECRET", key, { instance: INSTANCE, clientId: "rev2", clientSecret: "s", scopes: cfg.auth.scopes }, 2);
  await oauth.beginLogin(INSTANCE, "https://app/");
  check("scopes: a revision-2 registration is replaced", registered === 3);
}

// ---- config sanity -----------------------------------------------------------------

{
  const json = JSON.parse(readFileSync(new URL("../public/config.json", import.meta.url), "utf8")).discovery;
  const cats = new Set(["publicBroadcaster", "broadcast", "press", "online", "agency"]);
  check("config: every class maps to a known category", Object.values(json.wikidata.classes).every((c) => cats.has(c)));
  check("config: classes are Wikidata ids", Object.keys(json.wikidata.classes).every((q) => /^Q\d+$/.test(q)));
  check("config: every publisher server's language is offered", json.publisherInstances.every((p) => p.languages.every((l) => l in json.wikidata.languages) && cats.has(p.category)));
  check("config: language scopes are Wikidata ids", Object.values(json.wikidata.languages).every((s) => /^Q\d+$/.test(s.language) && Object.values(s.countries).every((q) => /^Q\d+$/.test(q))));
  check("config: follow batch is bounded", json.follow.maxBatch > 0 && json.follow.maxBatch <= 50);
  check("config: seeding is bounded", json.seed.requestBudget > 0 && json.seed.maxAccounts > 0);
}

// ---- report ---------------------------------------------------------------------------

if (failures.length) {
  console.log(`discover tests: ${failures.length} FAILED, ${passed} passed`);
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`discover tests: ${passed} checks passed`);

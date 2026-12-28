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
 * remembered, WebFinger fallback, moved qualified, no private hosts); the
 * discovery stream (merge, suspended dropped, moved / inactive / confirmed /
 * suspiciously new, satire, people apart from outlets, provider failure,
 * bounded lookups that end with the stream); following (follow-then-list order,
 * locked accounts, resolve cache, 403 insufficient scope vs refused, 429, lost
 * answers, only ever the account asked for, search → lookup fallback, following
 * pages bounded); seeding (request budget, account cap, old posts skipped); OAuth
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
const { MastodonApi, FollowRefusedError } = await import(`${B}/mastodon/MastodonApi.js`);
const { mapProfile, nextMaxId } = await import(`${B}/mastodon/accounts.js`);
const { parseAcct, acctKey, qualifyAcct, sameAcct } = await import(`${B}/mastodon/acct.js`);
const { WikidataClient, parseBindings, buildQuery, parseKinds, buildKindsQuery } = await import(`${B}/discovery/WikidataClient.js`);
const { DirectoryProvider } = await import(`${B}/discovery/DirectoryProvider.js`);
const { ProfileLookup } = await import(`${B}/discovery/ProfileLookup.js`);
const { SourceDiscovery, mergeCandidates, activityOf, isVerified, confirmationOf } = await import(`${B}/discovery/SourceDiscovery.js`);
const { FollowService } = await import(`${B}/discovery/FollowService.js`);
const { TtlCache, TtlMap } = await import(`${B}/discovery/TtlCache.js`);
const { isPublicHost, stripBidiControls } = await import(`${B}/util/url.js`);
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
  check("a non-ASCII domain is shown in its ASCII form", parseAcct("@news@sp\u0456egel.example") === "news@xn--spegel-qvf.example", parseAcct("@news@sp\u0456egel.example"));
  check("garbage is not an address", parseAcct("not an address") === null && parseAcct("") === null);
  check("qualify a local acct", qualifyAcct("ZDF", "zdf.social") === "ZDF@zdf.social" && qualifyAcct("a@b.c", "x.y") === "a@b.c");
  check("acctKey is case-insensitive and qualified", acctKey("ZDF", "Zdf.Social") === "zdf@zdf.social");
  check("sameAcct across forms", sameAcct("ZDF@zdf.social", "zdf@ZDF.social", INSTANCE) && sameAcct("me", `me@${INSTANCE}`, INSTANCE));
  check("Link header next max_id", nextMaxId('<https://h/api/v1/accounts/1/following?max_id=42>; rel="next", <https://h/x?since_id=9>; rel="prev"') === "42");
  check("no next link → null", nextMaxId('<https://h/x?since_id=9>; rel="prev"') === null && nextMaxId(undefined) === null);
}

// ---- hosts and names from other people's data ----------------------------------

{
  const suffixes = cfg.discovery.privateHostSuffixes;
  for (const host of ["mastodon.social", "social.heise.de", "xn--mnchen-3ya.example", "awp.news"]) {
    check(`public host: ${host}`, isPublicHost(host, suffixes));
  }
  for (const host of ["127.0.0.1", "192.168.0.1", "10.1", "[::1]", "::1", "localhost", "router", "nas.local", "x.internal", "fritz.box", "www.fritz.box", "1.0.168.192.in-addr.arpa", ""]) {
    check(`not a public host: "${host}"`, !isPublicHost(host, suffixes));
  }
  const called = (display_name) => mapProfile({ ...ACCOUNTS.zdfLookup, display_name }).displayName;
  check("brackets left empty by a custom emoji go, others stay", called("Radio Nord [:bot:]") === "Radio Nord" && called("Radio (:a: :b:) Nord") === "Radio Nord" && called("Radio Nord [Bot]") === "Radio Nord [Bot]", [called("Radio Nord [:bot:]"), called("Radio (:a: :b:) Nord")]);
  check("bidi controls removed", stripBidiControls("a\u202eb\u2066c") === "abc");
  const p = mapProfile({ id: "1", acct: "a", display_name: `\u202e${"x".repeat(5000)}`, note: "y".repeat(50000), last_status_at: null });
  check("profile: name and bio are cut to size", p.displayName === "x".repeat(cfg.discovery.profiles.nameMaxChars) && p.note.length === cfg.discovery.profiles.noteMaxChars);
}

// ---- SPARQL parsing + query ----------------------------------------------------

const DE = cfg.discovery.wikidata.languages.de;
{
  // The fixture's classes come from public/config.json; the in-code default list is shorter.
  const wikidataCfg = JSON.parse(readFileSync(new URL("../public/config.json", import.meta.url), "utf8")).discovery.wikidata;
  const out = parseBindings(SPARQL.results.bindings, "de", DE, wikidataCfg);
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

  // Satire, people and journals, several languages, hosts that aren't on the internet.
  const uri = (q) => `http://www.wikidata.org/entity/${q}`;
  const row = (acct, extra) => ({
    item: { value: uri("Q7") }, acct: { value: acct }, sitelinks: { value: "3" }, label: { value: "N" },
    ...Object.fromEntries(Object.entries({ classes: "Q11032", ...extra }).map(([k, v]) => [k, { value: v }])),
  });
  const one = (acct, extra) => parseBindings([row(acct, extra)], "de", DE, wikidataCfg)[0];
  check("satire: news satire class (Der Postillon)", one("a@b.example", { classes: "Q1002697 Q2943864" })?.satire === true);
  check("satire: only a satire class still counts as an outlet", one("a@b.example", { classes: "Q111914189" })?.satire === true);
  check("satire: by genre", one("a@b.example", { satire: uri("Q128758") })?.satire === true);
  check("satire: a newspaper isn't", one("a@b.example")?.satire === false);
  check("an academic journal is dropped", !one("a@b.example", { classes: "Q1002697 Q737498" }));
  check("investigative newsrooms count by field of work (ProPublica)", one("a@b.example", { classes: "Q1127717" })?.category === "online");
  check("multilingual outlet from another country dropped (Le Monde)", !one("a@b.example", { languages: "2", countries: "Q142" }));
  check("multilingual outlet from one of the countries kept (watson)", !!one("a@b.example", { languages: "2", countries: "Q39" }));
  check("one language, another country kept (Japan Times)", !!one("a@b.example", { languages: "1", countries: "Q17" }));
  check("addresses in a home network dropped", !one("a@192.168.0.1") && !one("a@nas.local"));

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

  // After a 429 nothing is sent until the time it named, however often "Try again" is clicked.
  const c2 = new WikidataClient(w2.net, w2.storage);
  await caught(c2.candidates("de", "de"));
  const sent = w2.fake.log.length;
  const again = await caught(c2.candidates("en", "de"));
  check("wikidata: a 429 pauses every query", again?.kind === "rateLimited" && w2.fake.log.length === sent);

  // An expired list beats none; an empty answer isn't kept for a week.
  const w4 = await world();
  let answer = () => resp(200, SPARQL);
  w4.fake.on(`${WD_HOST}/sparql`, () => answer());
  const c4 = new WikidataClient(w4.net, w4.storage);
  const fresh = await c4.candidates("de", "de");
  cfg.discovery.wikidata.cacheTtlMs = -1;
  answer = () => resp(503, "busy");
  check("wikidata: down → the older list", (await c4.candidates("de", "de")).length === fresh.length);
  cfg.discovery.wikidata.cacheTtlMs = ttl;
  answer = () => resp(200, { results: { bindings: [] } });
  await c4.candidates("en", "de");
  const before = w4.fake.log.length;
  await c4.candidates("en", "de");
  check("wikidata: an empty answer is asked for again", w4.fake.log.length === before + 1);
}

// ---- publisher directories ---------------------------------------------------------

const PUBLISHERS = [
  { host: "ard.social", languages: ["de"], countries: ["DE"], category: "publicBroadcaster", staffAccounts: false },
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

  // A server with staff accounts: only what something identifies is an outlet.
  cfg.discovery.publisherInstances = [{ host: "staff.example", languages: ["de"], countries: ["DE"], category: "press", staffAccounts: true }];
  const w3 = await world();
  w3.fake.on("staff.example/api/v1/directory", () => resp(200, ["paper", "Jane", "bot", "someone"].map((u, i) => ({ id: String(i), acct: u, display_name: u, followers_count: 1, bot: u === "bot" }))));
  const kinds = parseKinds([
    { acct: { value: "paper@staff.example" } },
    { acct: { value: "jane@staff.example" }, human: { value: "http://www.wikidata.org/entity/Q5" } },
    { acct: { value: "Jane@staff.example" } },
  ]);
  const kindOf = async (provider) => Object.fromEntries((await provider.candidates("de")).map((c) => [c.name, c.kind]));
  const seen = [];
  check("kinds: Wikidata and the automated flag identify outlets, humans are people, the rest is unclear",
    JSON.stringify(await kindOf(new DirectoryProvider(w3.net, w3.storage, async (h) => (seen.push(...h), kinds)))) ===
      '{"paper":"outlet","Jane":"person","bot":"outlet","someone":"unclear"}');
  check("kinds: asked for servers with staff accounts only", seen.join() === "staff.example");
  const noKinds = await kindOf(new DirectoryProvider(w3.net, w3.storage, async () => { throw new Error("down"); }));
  check("kinds: without an answer nobody is taken for an outlet", noKinds.Jane === "unclear" && noKinds.paper === "unclear");
  const kq = buildKindsQuery(["social.heise.de", 'x") } DROP']);
  check("kinds: query is limited to the hosts, bad ones left out", kq.includes('"@social.heise.de"') && !kq.includes("DROP"));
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
  let down = 0;
  w.fake.on("dead.example/", () => { down++; throw new TypeError("Failed to fetch"); });
  check("profile: a dead server → null, asked once (no WebFinger)", (await lookup.lookup("x@dead.example")) === null && down === 1);
  check("profile: a home-network address is never contacted", (await lookup.lookup("x@192.168.0.1")) === null && (await lookup.lookup("x@nas.local")) === null && !w.fake.log.some((l) => /192\.168|nas/.test(l.url.host)));
  w.fake.on("evil.example/api/", () => resp(404, {}));
  w.fake.on("evil.example/.well-known/webfinger", () => resp(200, { links: [{ rel: "self", type: "application/activity+json", href: "https://127.0.0.1/users/x" }] }));
  await lookup.lookup("x@evil.example");
  check("profile: …nor by way of WebFinger", !w.fake.log.some((l) => l.url.host.startsWith("127.")));
  w.fake.on("numeric.example/.well-known/webfinger", () => resp(200, { links: [{ rel: "self", type: "application/activity+json", href: "https://real.example/ap/users/115" }] }));
  w.fake.on("real.example/api/v1/accounts/lookup", (u) => (u.searchParams.get("acct") === "news" ? resp(200, { id: "115", acct: "news" }) : resp(404, {})));
  check("profile: WebFinger with a numeric actor id", (await lookup.lookup("news@numeric.example"))?.id === "115");
  const afterFlaky = w.fake.log.length;
  await lookup.lookup("x@flaky.example");
  check("profile: a 5xx is not remembered", w.fake.log.length > afterFlaky);
  const delegated = await lookup.lookup("news@example.com");
  check("profile: WebFinger finds the real server", delegated?.id === "9" && w.fake.log.some((l) => l.url.host === "social.example.com"));
  check("profile: the published address is kept", delegated?.acct === "news@example.com");
  await lookup.flush();
  const stored = await w.storage.get("CACHE", "discover:profiles", 2);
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
    kind: "outlet",
    satire: false,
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

  check("merge: the publisher's own name for the account wins", merged[0].name === "ndr");
  const kindMerge = (a, b) => mergeCandidates([[candidate("x@y.example", { kind: a })], [candidate("x@y.example", { kind: b })]])[0].kind;
  check("merge: a person is never an outlet, an outlet settles unclear", kindMerge("outlet", "person") === "person" && kindMerge("unclear", "outlet") === "outlet");
  check("merge: satire sticks", mergeCandidates([[candidate("x@y.example", { satire: true })], [candidate("x@y.example")]])[0].satire);

  const now = Date.parse("2026-12-25T12:00:00Z");
  check("activity: recent post → active", activityOf(mapProfile(ACCOUNTS.zdfLookup), now) === "active");
  check("activity: no post for > inactiveAfterDays → inactive", activityOf(mapProfile(ACCOUNTS.inactiveLookup), now) === "inactive");
  check("activity: moved", activityOf(mapProfile(ACCOUNTS.movedLookup), now) === "moved");
  check("activity: no profile → unknown", activityOf(null, now) === "unknown");
  check("activity: no date but posts → unknown", activityOf(mapProfile({ id: "1", acct: "a", statuses_count: 5 }), now) === "unknown");
  check("activity: the server says it has no post → inactive", activityOf(mapProfile({ id: "1", acct: "a", statuses_count: 5, last_status_at: null }), now) === "inactive");
  const zdf = mapProfile(ACCOUNTS.zdfLookup);
  const by = (acct, extra, profile = zdf) => JSON.stringify(confirmationOf(candidate(acct, extra), profile));
  check("confirmed: on the outlet's own domain", by("news@social.zdf.de", { website: "https://www.zdf.de/" }) === '{"by":"ownServer","domain":"zdf.de"}');
  check("confirmed: on a publisher's server", by("x@ard.social", { sources: ["publisher"] }) === '{"by":"ownServer","domain":"ard.social"}');
  check("confirmed: by a verified link", by("ZDF@mastodon.social", { website: "https://zdf.de/" }) === '{"by":"link","domain":"zdf.de"}');
  check("confirmed: not by a look-alike domain", by("news@notzdf.de", { website: "https://zdf.de/" }, mapProfile({ id: "1", acct: "news" })) === "null");
  check("confirmed: never a person's account", by("x@ard.social", { sources: ["publisher"], kind: "person" }) === "null");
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
  check("stream: verified ZDF", get("ZDF@zdf.social")?.confirmation?.by === "link");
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

{
  // Impostors, moved duplicates, names, and how much runs at once.
  const now = Date.parse("2026-12-25T12:00:00Z");
  const run = async (list, lookup, opts = {}) => {
    const events = [];
    const provider = { id: "wikidata", async candidates() { return list; } };
    const disc = new SourceDiscovery([provider], { lookup, async flush() {} }, () => now);
    for await (const e of disc.discover("de", "de")) {
      events.push(e);
      if (opts.stopAfter && events.length >= opts.stopAfter) break;
    }
    return events.filter((e) => e.type === "outlet").map((e) => e.outlet);
  };
  const prof = (acct, extra = {}) => mapProfile({ id: "1", acct, url: `https://x/${acct}`, display_name: `D ${acct}`, last_status_at: "2026-12-24", created_at: "2022-01-01T00:00:00Z", ...extra });

  const fresh = { created_at: "2026-12-20T00:00:00Z" };
  const link = { fields: [{ value: '<a href="https://zeitung.example">z</a>', verified_at: "2026-12-21" }] };
  const [impostor, confirmed, old] = await run(
    [candidate("spiegel@mastodon.social"), candidate("neu@mastodon.social", { website: "https://zeitung.example" }), candidate("alt@mastodon.social")],
    async (a) => prof(a, a.startsWith("alt") ? {} : { ...fresh, ...(a.startsWith("neu") ? link : {}) }),
  );
  check("new account nothing confirms → suspicious", impostor.suspiciouslyNew === true);
  check("new but confirmed, or old → not", !confirmed.suspiciouslyNew && !old.suspiciouslyNew);

  const moved = await run([candidate("alt@a.example"), candidate("neu@b.example")], async (a) => prof(a, a.startsWith("alt") ? { moved: { id: "2", acct: "neu@b.example" } } : {}));
  // `movedTo` is qualified by the lookup; both rows name the same account.
  check("moved: dropped when its new address is listed", moved.map((o) => o.acct).join() === "neu@b.example");

  const named = await run([candidate("a@a.example", { name: "c't" }), candidate("b@b.example", { name: "c't" }), candidate("c@c.example", { name: "taz" })], async (a) => prof(a));
  check("several accounts of one outlet show their own names", named.map((o) => o.name).sort().join() === "D a@a.example,D b@b.example,taz");

  let active = 0;
  let most = 0;
  let asked = 0;
  const hosts = new Map();
  let mostPerHost = 0;
  const slow = async (a) => {
    const host = a.split("@")[1];
    asked++;
    most = Math.max(most, ++active);
    hosts.set(host, (hosts.get(host) ?? 0) + 1);
    mostPerHost = Math.max(mostPerHost, hosts.get(host));
    await new Promise((r) => setTimeout(r, 2));
    active--;
    hosts.set(host, hosts.get(host) - 1);
    return prof(a);
  };
  const many = Array.from({ length: 60 }, (_, i) => candidate(`u${i}@h${i % 20}.example`));
  check("lookups: all done", (await run(many, slow)).length === 60 && asked === 60);
  check("lookups: at most `profiles.concurrency` at once, below the shared pool", most === cfg.discovery.profiles.concurrency && most < cfg.net.scrapeConcurrency, `most ${most}`);
  check("lookups: spread over servers", mostPerHost <= cfg.net.scrapePerHost, `per host ${mostPerHost}`);
  asked = 0;
  await run(many, slow, { stopAfter: 3 });
  await new Promise((r) => setTimeout(r, 30));
  check("lookups: ending the stream ends the traffic", asked < 15, `asked ${asked}`);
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
    if (opts.refused) return resp(403, { error: "This action is not allowed" });
    if (opts.lost) {
      if (opts.lost === "done") followed.add(u.pathname.split("/")[4]);
      throw new TypeError("Failed to fetch");
    }
    if (opts.limited) return resp(429, { error: "Too many requests" }, { "x-ratelimit-reset": new Date(Date.now() + 120_000).toISOString() });
    const id = u.pathname.split("/")[4];
    followed.add(id);
    return resp(200, id === "778" ? ACCOUNTS.relationshipRequested : { ...ACCOUNTS.relationshipFollowing, id });
  });
  fake.on((u, r) => u.host === INSTANCE && u.pathname.endsWith("/unfollow") && r.method === "POST", () => resp(200, ACCOUNTS.relationshipNone));
  fake.on((u, r) => u.host === INSTANCE && /\/api\/v1\/lists\/\w+\/accounts$/.test(u.pathname) && r.method === "POST", (u, r) => {
    const ids = JSON.parse(r.body).account_ids;
    // Mastodon: listing an account you don't follow is refused.
    if (opts.listDown) return resp(500, {});
    if (!ids.every((id) => followed.has(id))) return resp(404, { error: "Record not found" });
    return opts.alreadyListed ? resp(422, { error: "Validation failed: Account has already been taken" }) : resp(200, {});
  });
  fake.on((u, r) => u.host === INSTANCE && u.pathname === "/api/v1/lists" && r.method === "POST", (u, r) => resp(200, { id: "L9", title: JSON.parse(r.body).title }));
  fake.on((u, r) => u.host === INSTANCE && u.pathname === "/api/v1/lists" && (r.method ?? "GET") === "GET", () => resp(200, [{ id: "L1", title: "Nachrichten" }]));
  fake.on(`${INSTANCE}/api/v1/accounts/relationships`, (u) => resp(200, u.searchParams.getAll("id[]").map((id) => ({ id, following: followed.has(id), requested: false }))));
  fake.on(`${INSTANCE}/api/v1/accounts/verify_credentials`, () => resp(200, { id: "1", acct: "me", display_name: "", url: "", followers_count: 0 }));
  return followed;
}

{
  const w = await world();
  instanceRoutes(w.fake);
  const fs = new FollowService(w.api, w.storage, INSTANCE);
  const r = await fs.follow({ acct: "ZDF@zdf.social" }, "L1");
  const kinds = w.fake.log.map((l) => `${l.method} ${l.url.pathname}`);
  check("follow: resolve → follow → add to list, in that order",
    kinds.join(" | ") === "GET /api/v2/search | POST /api/v1/accounts/777/follow | POST /api/v1/lists/L1/accounts", kinds.join(" | "));
  check("follow: authenticated instance calls", w.fake.log.every((l) => l.authed));
  check("follow: search resolves remote accounts", w.fake.log[0].url.searchParams.get("resolve") === "true");
  check("follow: result reports following + listed", r.relationship.following && r.list === "added" && r.id === "777");
  check("follow: list body carries the id", JSON.parse(w.fake.log[2].body).account_ids[0] === "777");
  w.fake.log.length = 0;
  await fs.unfollow({ acct: "zdf@ZDF.social" });
  check("follow: resolution cached (unfollow costs one request)", w.fake.log.length === 1 && w.fake.log[0].url.pathname.endsWith("/unfollow"));
  w.fake.log.length = 0;
  const locked = await fs.follow({ acct: "locked@x.example" }, "L1");
  check("follow: locked account → requested, not listed", locked.relationship.requested && locked.list === "none" && !w.fake.log.some((l) => l.url.pathname.includes("/lists/")));
  const nf = await caught(fs.follow({ acct: "nobody@nowhere.example" }));
  check("follow: unknown address → notFound", nf?.kind === "notFound");

  const w2 = await world();
  instanceRoutes(w2.fake, { scope403: true });
  const e403 = await caught(new FollowService(w2.api, w2.storage, INSTANCE).follow({ acct: "ZDF@zdf.social" }));
  check("follow: read-only token → HttpError 403 (insufficient scope)", e403 instanceof Errors.HttpError && e403.status === 403);

  const w3 = await world();
  instanceRoutes(w3.fake, { limited: true });
  const e429 = await caught(new FollowService(w3.api, w3.storage, INSTANCE).follow({ acct: "ZDF@zdf.social" }));
  check("follow: 429 → RateLimitedError", e429 instanceof Errors.RateLimitedError);
  const afterLimit = w3.fake.log.length;
  const e2 = await caught(new FollowService(w3.api, w3.storage, INSTANCE).follow({ acct: "ZDF@zdf.social" }));
  check("follow: while paused, nothing is sent", e2?.kind === "rateLimited" && w3.fake.log.length === afterLimit);

  const w4 = await world();
  instanceRoutes(w4.fake, { searchMissing: true });
  const viaLookup = await w4.api.resolveAccount("ZDF@zdf.social");
  check("resolve: search unavailable → lookup fallback", viaLookup?.id === "777" && w4.fake.log.some((l) => l.url.pathname === "/api/v1/accounts/lookup"));

  const w5 = await world();
  instanceRoutes(w5.fake);
  const own = new FollowService(w5.api, w5.storage, INSTANCE);
  // Two follows clicked in quick succession.
  const [list1, list2] = await Promise.all([own.ensureOwnList("News"), own.ensureOwnList("News")]);
  check("own list: created once, also for two follows at once", list1.id === "L9" && list2.id === "L9" && w5.fake.count((l) => l.method === "POST" && l.url.pathname === "/api/v1/lists") === 1);
  const later = await new FollowService(w5.api, new StorageFacade(memBackend()), INSTANCE).ensureOwnList("Nachrichten");
  check("own list: after signing out, the one of that title is used again", later.id === "L1");
}

{
  // What the server refuses, forgets, or answers into the void.
  const service = async (opts) => {
    const w = await world();
    instanceRoutes(w.fake, opts);
    return { w, fs: new FollowService(w.api, w.storage, INSTANCE) };
  };
  const ZDF = { acct: "ZDF@zdf.social" };
  const refused = await caught((await service({ refused: true })).fs.follow(ZDF));
  check("follow: a blocked account's 403 isn't a missing permission", refused instanceof FollowRefusedError && !(refused instanceof Errors.HttpError));

  const listDown = await (await service({ listDown: true })).fs.follow(ZDF, "L1");
  check("follow: a failed list step is reported, the follow stands", listDown.relationship.following && listDown.list === "failed");
  check("follow: already in the list is fine", (await (await service({ alreadyListed: true })).fs.follow(ZDF, "L1")).list === "added");

  const lost = await service({ lost: "done" });
  const settled = await lost.fs.follow(ZDF, "L1");
  check("follow: answer lost but done → the server is asked, then the list", settled.relationship.following && settled.list === "added" && lost.w.fake.count((l) => l.url.pathname.endsWith("/follow")) === 1);
  check("follow: answer lost and not done → an error", (await caught((await service({ lost: "no" })).fs.follow(ZDF)))?.kind === "network");

  // A remembered id the server dropped: looked up afresh once.
  const { w, fs } = await service({});
  await fs.follow(ZDF);
  w.fake.on(`${INSTANCE}/api/v1/accounts/777/follow`, () => resp(404, { error: "Record not found" }));
  w.fake.on(`${INSTANCE}/api/v2/search`, () => resp(200, { accounts: [{ ...ACCOUNTS.searchResult.accounts[0], id: "900" }] }));
  check("follow: a stale id is replaced", (await fs.follow(ZDF)).id === "900");

  // Never another account than the one shown.
  const w2 = await world();
  const other = { id: "1", acct: "zdf@evil.example", username: "zdf", url: "https://evil.example/@zdf" };
  w2.fake.on(`${INSTANCE}/api/v2/search`, () => resp(200, { accounts: [other] }));
  const nf = await caught(new FollowService(w2.api, w2.storage, INSTANCE).follow({ acct: "ZDF@zdf.social", profileUrl: "https://zdf.social/@ZDF" }));
  check("follow: a search answering with another account is not followed", nf?.kind === "notFound" && !w2.fake.log.some((l) => l.method === "POST"));
  w2.fake.on(`${INSTANCE}/api/v2/search`, () => resp(404, {}));
  w2.fake.on(`${INSTANCE}/api/v1/accounts/lookup`, () => resp(200, other));
  check("follow: …nor a lookup doing so", (await caught(new FollowService(w2.api, w2.storage, INSTANCE).follow(ZDF)))?.kind === "notFound");
  w2.fake.on(`${INSTANCE}/api/v2/search`, () => resp(200, { accounts: [other, { id: "5", acct: "ZDF@zdf.de", url: "https://zdf.social/@ZDF" }] }));
  check("resolve: the same profile page under the account's other address", (await w2.api.resolveAccount("ZDF@zdf.social", "https://zdf.social/@zdf"))?.id === "5");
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

// ---- satire is remembered when it is followed --------------------------------------

{
  const { DiscoverController } = await import(`${B}/app/DiscoverController.js`);
  const { SatireSources, loadOutletLists } = await import(`${B}/app/OutletListStore.js`);
  const { loadStrings } = await import(`${B}/lang/Strings.js`);
  globalThis.__APP_STRINGS__ = { "en-US": JSON.parse(readFileSync(new URL("../public/lang/en-US.json", import.meta.url), "utf8")) };
  await loadStrings("en-US");
  const storage = new StorageFacade(memBackend());
  const controller = new DiscoverController({ platform: { storage }, api: null, instance: INSTANCE, settings: { feedSource: { kind: "home" } } });
  const rows = new Map();
  controller.panel = { row: (k) => rows.get(k), patch: (k, p) => Object.assign(rows.get(k), p) };
  let relationship = { following: true, requested: false };
  controller.follows = { follow: async (t) => ({ id: "1", relationship, list: "none", target: t }) };
  const offer = (acct, over = {}) => {
    const outlet = { acct, satire: false, activity: "active", movedTo: null, profile: null, website: "https://www.zdf.example/", ...over };
    controller.outlets.set(acctKey(acct), outlet);
    rows.set(acctKey(acct), { acct, name: acct, follow: "no" });
    return controller.follow(acctKey(acct));
  };
  const satire = async () => (await loadOutletLists(storage)).satire;
  await offer("Postillon@news.example", { satire: true });
  check("follow satire: its account is on the satire list", (await satire()).has("postillon@news.example"));
  check("follow satire: …its website isn't (it may be a broadcaster's)", !(await satire()).has("zdf.example"));
  await offer("Zeitung@news.example");
  check("follow news: not on the satire list", !(await satire()).has("zeitung@news.example"));
  await offer("alt@news.example", { satire: true, activity: "moved", movedTo: "neu@news.example" });
  check("follow moved satire: the account that is followed", (await satire()).has("neu@news.example") && !(await satire()).has("alt@news.example"));
  relationship = { following: false, requested: false };
  await offer("nicht@news.example", { satire: true });
  check("follow that didn't go through: nothing remembered", !(await satire()).has("nicht@news.example"));
  check("…and no others", (await new SatireSources(storage).ids()).size === 2);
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
  w.fake.on((u) => /^news\d+\.example$/.test(u.host), () => resp(503, "down")); // the articles' pages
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
  const { items, left } = await seeder.seed(ids, new Set([`https://news11.example/story/111`]));
  check("seed: what wasn't fetched is returned for later", left.join() === "14,15,16,17", left.join());
  check("seed: requests bounded by the budget", asked.length === 3, `asked ${asked.length}`);
  check("seed: limit from config", w.fake.log.find((l) => l.url.pathname.endsWith("/statuses"))?.url.searchParams.get("limit") === String(cfg.discovery.seed.statusesPerAccount));
  check("seed: replies excluded", w.fake.log.find((l) => l.url.pathname.endsWith("/statuses"))?.url.searchParams.get("exclude_replies") === "true");
  check("seed: old posts skipped, known URLs not rebuilt", items.length === 5 && !items.some((i) => i.canonicalUrl.endsWith("/111") || i.canonicalUrl.endsWith("3")));
  check("seed: items are ranked news items", items.every((i) => typeof i.score === "number" && i.outletDomain.startsWith("news")));
  cfg.discovery.seed.requestBudget = 50;
  asked.length = 0;
  await seeder.seed(ids, new Set());
  check("seed: accounts capped by maxAccounts", asked.length === 5);
  w.fake.on(`${INSTANCE}/api/v1/accounts/12/statuses`, () => resp(500, {}));
  w.fake.on(`${INSTANCE}/api/v1/accounts/13/statuses`, () => resp(404, {}));
  const partly = await seeder.seed(["11", "12", "13"], new Set());
  check("seed: one failing leaves the others; a gone account isn't asked again", partly.items.length > 0 && partly.left.join() === "12");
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
  check("config: satire, exclusions and fields of work are Wikidata ids", [...json.wikidata.satireClasses, ...json.wikidata.excludedClasses, ...Object.keys(json.wikidata.fieldsOfWork)].every((q) => /^Q\d+$/.test(q)));
  check("config: every publisher server says whether staff have accounts there", json.publisherInstances.every((p) => typeof p.staffAccounts === "boolean"));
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

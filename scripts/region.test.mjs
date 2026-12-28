/**
 * The user's region and country (docs/ARCHITECTURE.md, "Where the user is at home"): finding the
 * region of a village, fetching its places from Wikidata — and what happens when that fails —, which
 * stories are from there, and what the sections are for somebody without a region. Runs in Node
 * against public/dist with the shipped config and dictionary, no network (`npm test` builds first).
 */
import { readFileSync } from "node:fs";

const B = "../public/dist";
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
globalThis.__APP_CONFIG__ = JSON.parse(read("public/config.json"));
globalThis.__APP_TOPICS__ = read("public/topics/topics.txt");
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 7;
const { loadConfig, getConfig, DEFAULT_CONFIG } = await import(`${B}/config/Config.js`);
await loadConfig();
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { HOME_REGION, WEATHER_PLACE } = await import(`${B}/platform/storage/keys.js`);
const { parseRegions, RegionFinder } = await import(`${B}/region/RegionFinder.js`);
const { NetworkError } = await import(`${B}/platform/net/NetErrors.js`);
const { runRefreshCycle } = await import(`${B}/app/RefreshCycle.js`);
const { createStartPageServices } = await import(`${B}/startpage/services.js`);
const { GazetteerClient, parseRows } = await import(`${B}/region/GazetteerClient.js`);
const { RegionService } = await import(`${B}/region/RegionService.js`);
const { RegionPlaces, nearMark, regionalStories } = await import(`${B}/region/regionMatcher.js`);
const { isHomeRegion } = await import(`${B}/region/region.js`);
const { settleSections, countryOfOutlets } = await import(`${B}/app/HomeDesk.js`);
const { countryByName, countryName, countryOfLocale } = await import(`${B}/lang/countries.js`);
const { regionalOutlets } = await import(`${B}/app/OutletListStore.js`);
const { ProfileTransfer } = await import(`${B}/app/ProfileTransfer.js`);
const { EntityIndex } = await import(`${B}/topics/EntityIndex.js`);
const { PlaceGate } = await import(`${B}/ui/placeGate.js`);
const dictionary = EntityIndex.parse(globalThis.__APP_TOPICS__);

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)}`);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const HOUR = 3_600_000;

function memBackend() {
  const m = new Map();
  const key = (t, k) => `${t}\u0001${k}`;
  return {
    m,
    async get(t, k) { const v = m.get(key(t, k)); return v === undefined ? null : structuredClone(v); },
    async set(t, k, v) { m.set(key(t, k), structuredClone(v)); },
    async delete(t, k) { m.delete(key(t, k)); },
    async replaceProfile(entries, keep) {
      for (const k of [...m.keys()]) if (k.startsWith(key("PROFILE", "")) && !keep.some((x) => key("PROFILE", x) === k)) m.delete(k);
      for (const [k, v] of entries) m.set(key("PROFILE", k), structuredClone(v));
    },
    async list(t, prefix = "") { return [...m.keys()].filter((k) => k.startsWith(key(t, prefix))).map((k) => k.slice(t.length + 1)); },
  };
}

check("config.json and the defaults agree on region and home", same(getConfig().region, DEFAULT_CONFIG.region) && same(getConfig().home, DEFAULT_CONFIG.home));

// ---- a village is enough ------------------------------------------------------------------------------

const answer = {
  results: [
    { id: 1, name: "Alpbach", feature_code: "PPLA3", country_code: "AT", admin1_id: 2763586, admin1: "Tirol", admin2: "Politischer Bezirk Kufstein", admin3: "Alpbach", country: "Österreich", latitude: 47.4, longitude: 11.9 },
    { id: 2, name: "Alpbach", feature_code: "STM", country_code: "AT", admin1_id: 2763586, admin1: "Tirol", country: "Österreich" },
    { id: 3, name: "Alpbach", feature_code: "PPL", country_code: "CH", admin1_id: 2661551, admin1: "Kanton Bern", admin2: "Interlaken-Oberhasli", country: "Schweiz" },
    { id: 4, name: "Alpbach", feature_code: "PPL", country_code: "AT", country: "Österreich" },
    { id: 5, name: "Alp‮bach", feature_code: "PPL", country_code: "xx9", admin1_id: "7", admin1: "?" },
  ],
};
{
  const found = parseRegions(answer);
  check("a village: the Land or canton it is in, by number", found.length === 2 && same(found[0], { place: "Alpbach", name: "Tirol", country: "AT", id: 2763586, detail: "Österreich" }), found);
  check("…of two countries, told apart", found[1].detail === "Interlaken-Oberhasli, Schweiz" && found[1].country === "CH", found[1]);
  check("nothing found is no error; nonsense is", parseRegions({}).length === 0 && (() => { try { parseRegions(null); return false; } catch { return true; } })());
  for (const bad of [null, {}, { place: "A", name: "B", country: "de", id: 1 }, { place: "A", name: "B", country: "DE", id: 1.5 }, { place: "A", name: "B", country: "DE", id: 1, more: 1 }, { place: "", name: "B", country: "DE", id: 1 }]) check(`refused: ${JSON.stringify(bad)}`, !isHomeRegion(bad));
}

{
  // What the service really said: the town's namesake abroad first, an airfield and a hill among them, no `admin3` in some countries.
  const live = JSON.parse(read("scripts/fixtures/region/open-meteo.bamberg.json"));
  const found = parseRegions(live);
  check("a real answer is read: towns with their regions, no airfield, no hill", found.length === 6 && found.every((f) => isHomeRegion({ place: f.place, name: f.name, country: f.country, id: f.id })) && !found.some((f) => /Flugplatz|Hill/.test(f.place)), found);
  const net = { scrape: async () => ({ ok: true, status: 200, json: async () => live }) };
  const firsts = async (query, language) => (await new RegionFinder(net).search(query, language)).map((f) => `${f.place} ${f.country}`);
  {
    const { askMatches, maxMatches } = getConfig().region, town = (country_code, i) => ({ name: "Neustadt", feature_code: "PPL", country_code, admin1_id: i + 1, admin1: `Region ${i}`, admin2: `Kreis ${i}` });
    const many = [...Array.from({ length: 30 }, (_, i) => town("US", i)), town("DE", 40)];
    const far = new RegionFinder({ scrape: async ({ url }) => ({ ok: true, status: 200, json: async () => ({ results: many.slice(0, Number(new URL(url).searchParams.get("count"))) }) }) });
    const offered = await far.search("Neustadt", "de");
    check("the town at home is found far down the service's list, and only a few are offered", askMatches > many.length && askMatches <= 100 && offered.length === maxMatches && offered[0].country === "DE", offered);
  }
  const german = await firsts(" bamberg", "de");
  check("the town in the country of the language stands before its namesakes; a longer name doesn't", german.slice(0, 4).join() === "Bamberg DE,Bamberg US,Bamberg AT,Bambergen DE", german);
  const had = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { languages: ["en-US", "de-AT", "de"] }, configurable: true });
  const austrian = await firsts("Bamberg", "de");
  check("…of the browser's, if it says one for the page's language", austrian[0] === "Bamberg AT" && austrian.length === 6, austrian);
  if (had) Object.defineProperty(globalThis, "navigator", had);
  else delete globalThis.navigator;
}

// ---- Wikidata ---------------------------------------------------------------------------------------------

const Q = (n) => `<http://www.wikidata.org/entity/Q${n}>`;
const table = (head, rows) => `${head}\n${rows.map((r) => r.join("\t")).join("\n")}\n`;
/** A service that knows one made-up region, and may be in trouble. */
function wikidata({ fail = () => null } = {}) {
  const asked = [];
  const net = {
    async scrape({ url, body = "", method, headers, timeoutMs, maxBytes, signal }) {
      if (method !== "POST") return { ok: true, status: 200, headers: {}, json: async () => answer, text: async () => "" };
      const query = new URLSearchParams(body).get("query");
      const kind = /P1566/.test(query) ? "region" : /VALUES/.test(query) ? "namesakes" : /P150\*/.test(query) ? "subdivisions" : "places";
      asked.push({ kind, query, url, headers, timeoutMs, signal });
      const trouble = fail(kind, asked.filter((a) => a.kind === kind).length);
      if (trouble instanceof Error) throw trouble;
      if (trouble === "silent") { await new Promise((r) => setTimeout(r, timeoutMs)); throw new NetworkError("no answer in time", "timeout"); }
      if (typeof trouble === "number") return { ok: false, status: trouble, headers: {}, text: async () => "" };
      const places = [[Q(501), '"Alpbach"@de'], [Q(502), '"Innerwald"@de'], [Q(503), '"Wald"@de'], [Q(504), '"Kirchberg in Tirol"@de'], [Q(505), '"Oberhof"@de'], [Q(1735), '"Innsbruck"@de'], [Q(1735), '"Innsbruck"@en'], [Q(506), '"Sankt \\"Anton\\""@mul']];
      const text = {
        region: table("?r\t?name", [[Q(42880), '"Tirol"@de'], [Q(42880), '"Tyrol"@en']]),
        places: table("?p\t?name", places),
        subdivisions: table("?p\t?name", places.slice(0, 2)),
        namesakes: table("?name\t?d", [['"Wald"@de', Q(900)], ['"Oberhof"@de', Q(901)], ['"Innsbruck"@de', Q(1735)], ['"Alpbach"@de', Q(501)]]),
      }[kind];
      if (trouble === "empty") return { ok: true, status: 200, headers: {}, text: async () => `${text.split("\n")[0]}\n` };
      // Longer than allowed: the reader stops there, in the middle of a row.
      if (trouble === "endless") return { ok: true, status: 200, headers: {}, text: async () => (text + `${Q(1)}\t"x"@de\n`.repeat(maxBytes / 20)).slice(0, maxBytes) };
      return { ok: true, status: 200, headers: {}, text: async () => (trouble === "half" ? `${text}java.util.concurrent.TimeoutException\n\tat x` : text) };
    },
  };
  return { net, asked };
}
getConfig().region.gazetteer.retryAfterMs = 0;
{
  const { net, asked } = wikidata();
  const g = await new GazetteerClient(net).fetch(2763586);
  const of = (name) => g.names.find((n) => n[0] === name);
  check("three questions: which region, what is in it, what else has these names", same(asked.map((a) => a.kind), ["region", "places", "namesakes"]));
  check("the region with its names, then its places", g.region === 42880 && of("Tyrol")[1] === 42880 && of("Alpbach")[1] === 501, g);
  check("a name another place, a surname or a word has as well is doubtful", of("Wald")[2] === 1 && of("Oberhof")[2] === 1 && of("Alpbach")[2] === 0 && of("Innsbruck")[2] === 0, g.names);
  check("…quotes in a name survive", of('Sankt "Anton"') !== undefined);
  check("all it says is the region's number", asked[0].query.includes('"2763586"') && !asked.slice(1).some((a) => a.query.includes("2763586")) && !JSON.stringify(asked[0]).includes("Alpbach"));
  check("half an answer is none, whatever its status says", (() => { try { parseRows('?a\n"x"@de\njava.lang.Error', ["text"]); return false; } catch { return true; } })() && (() => { try { parseRows("<html>", ["text"]); return false; } catch { return true; } })());
}
{
  // What it really said for a large region (scripts/fixtures/region): an error with status 500 after a minute, then all of it by the subdivisions.
  const live = JSON.parse(read("scripts/fixtures/region/wikidata.bayern.json"));
  const asked = [];
  const net = { scrape: async ({ body }) => {
    const query = new URLSearchParams(body).get("query");
    const kind = /P1566/.test(query) ? "region" : /VALUES/.test(query) ? "namesakes" : /P150\*/.test(query) ? "subdivisions" : "places";
    asked.push([kind, query]);
    return { ok: kind !== "places", status: kind === "places" ? 500 : 200, headers: {}, text: async () => live[kind] };
  } };
  const g = await new GazetteerClient(net).fetch(2951839);
  const of = (name) => g.names.find((n) => n[0] === name);
  check("Wikidata's real answers for Bavaria are read, the error passed over", asked.map((a) => a[0]).join() === "region,places,subdivisions,namesakes" && g.region === 980 && of("Freistaat Bayern")[1] === 980 && of("Scheßlitz")[1] === 238951 && of("Nuremberg")[1] === 2090, [asked.map((a) => a[0]), g.names.length]);
  check("…a village with namesakes elsewhere is doubtful, one whose main village has an item of its own isn't", of("Hausen")[2] === 1 && of("Gmund am Tegernsee")[2] === 0 && /NOT EXISTS \{ \?d wdt:P131 \?in \. \?in rdfs:label \?name \}/.test(asked[3][1]), [of("Hausen"), of("Gmund am Tegernsee")]);
  const places = new RegionPlaces(g, dictionary);
  const named = (title) => nearMark({ canonicalUrl: "https://blatt.example/a/1-x", title, description: "", tags: [], lang: "de" }, places, "t").sure === true;
  check("…and stories that name one of them are from there", ["Scheßlitz baut eine Brücke", "Streit in Bamberg", "Fest in Gmund am Tegernsee"].every(named) && !["Markt in Hausen", "Hallstadt baut eine Brücke", "Brücke gesperrt"].some(named));
}
{
  const slow = wikidata({ fail: (kind) => (kind === "places" ? "half" : null) });
  const g = await new GazetteerClient(slow.net).fetch(1);
  check("too much for the service: by the region's subdivisions instead", same(slow.asked.map((a) => a.kind), ["region", "places", "subdivisions", "namesakes"]) && g.names.length === 4, slow.asked.map((a) => a.kind));
  const busy = wikidata({ fail: (kind, n) => (kind === "namesakes" && n === 1 ? 502 : null) });
  await new GazetteerClient(busy.net).fetch(1);
  check("busy for a moment: asked once more", busy.asked.filter((a) => a.kind === "namesakes").length === 2);
  const enough = wikidata({ fail: () => 429 });
  const err = await new GazetteerClient(enough.net).fetch(1).catch((e) => e);
  check("too many requests: not one more", err.kind === "rateLimited" && enough.asked.length === 1, [err.kind, enough.asked.length]);
}
{
  // The ways a public service fails, one by one: the first question too much for it, the quicker one answers.
  const g = getConfig().region.gazetteer;
  const usual = { timeoutMs: g.timeoutMs, maxRunMs: g.maxRunMs, maxBytes: g.maxBytes };
  Object.assign(g, { timeoutMs: 20, maxRunMs: 10_000, maxBytes: 20_000 });
  for (const [name, trouble] of [["no answer in time", "silent"], ["502", 502], ["an answer too long to be read to its end", "endless"], ["an empty one", "empty"]]) {
    const w = wikidata({ fail: (kind) => (kind === "places" ? trouble : null) });
    const found = await new GazetteerClient(w.net).fetch(1);
    check(`${name}: asked the quicker way, once`, same(w.asked.map((a) => a.kind), ["region", "places", "subdivisions", "namesakes"]) && found.names.some((n) => n[0] === "Alpbach"), w.asked.map((a) => a.kind));
  }
  const none = wikidata({ fail: (kind) => (/places|subdivisions/.test(kind) ? "empty" : null) });
  check("a region with nothing in it either way: its own name is what there is", same((await new GazetteerClient(none.net).fetch(1)).names.map((n) => n[0]), ["Tirol", "Tyrol"]) && none.asked.length === 3, none.asked.length);
  const nowhere = wikidata({ fail: () => "empty" });
  check("a number nobody knows is a failure, not an empty region", (await new GazetteerClient(nowhere.net).fetch(1).catch((e) => e.kind)) === "notFound" && nowhere.asked.length === 1);

  Object.assign(g, { timeoutMs: 60, maxRunMs: 100 });
  const deaf = wikidata({ fail: (kind) => (kind === "region" ? null : "silent") });
  const at = Date.now();
  const late = await new GazetteerClient(deaf.net).fetch(1).catch((e) => e);
  check("no answer at all: given up when the time for all questions is over, however many are left", late.kind === "timeout" && Date.now() - at < 160 && deaf.asked.length === 3 && deaf.asked.at(-1).timeoutMs < 60, [late.kind, Date.now() - at, deaf.asked.map((a) => a.timeoutMs)]);
  Object.assign(g, usual);
  check("…which is well before a refresh is called off", g.maxRunMs + getConfig().net.deadlineGraceMs < getConfig().refresh.scheduler.taskTimeoutMs - 20_000);
}

// ---- set, kept, cleared -------------------------------------------------------------------------------------

const tirol = { place: "Alpbach", name: "Tirol", country: "AT", id: 2763586 };
/** What a click on a match does. */
const choose = async (region, match) => { await region.save(match); return region.fetchPlaces(match); };
function world({ fail, consent = true } = {}) {
  const backend = memBackend();
  const storage = new StorageFacade(backend);
  const service = wikidata({ fail });
  const clock = { now: Date.parse("2026-12-22T18:00:00Z") };
  const region = new RegionService({ storage, consent: { granted: async () => (typeof consent === "function" ? consent() : consent), request: async () => (typeof consent === "function" ? consent() : consent) }, finder: new RegionFinder(service.net), places: new GazetteerClient(service.net), now: () => clock.now });
  return { backend, storage, region, clock, asked: service.asked };
}
{
  const w = world();
  check("none at first, and nothing asked in the refresh cycle", (await w.region.places()) === null && (await w.region.region()) === null && !(await w.region.refreshIfDue()) && w.asked.length === 0);
  const found = await w.region.search(" Alpbach ", "de");
  check("the search answers with the regions", found.length === 2);
  check("one letter is no search", (await w.region.search("A", "de")).length === 0);
  check("chosen: kept, its places fetched", (await choose(w.region, found[0])) && same(await w.region.region(), tirol) && w.asked.length === 3);
  const asked = w.asked.length;
  await w.region.refreshIfDue();
  await choose(w.region, { ...tirol, place: "Kufstein" });
  check("…once: not in the next refresh, nor for the next village", w.asked.length === asked);
  w.clock.now += getConfig().region.gazetteer.ttlMs + HOUR;
  check("…and again after half a year", (await w.region.refreshIfDue()) && w.asked.length === asked + 3);

  const file = await new ProfileTransfer(w.storage).exportFile();
  const other = world();
  const plan = new ProfileTransfer(other.storage).parse(file.text);
  await new ProfileTransfer(other.storage).apply(plan.plan);
  check("it moves with the settings file, its places are fetched there", same(await other.region.region(), { ...tirol, place: "Kufstein" }) && !file.text.includes("Innerwald") && (await other.region.refreshIfDue()));
  const hostile = JSON.parse(file.text);
  hostile.entries[HOME_REGION.key].value.name = "<img>\n";
  check("…a damaged one is refused", !new ProfileTransfer(other.storage).parse(JSON.stringify(hostile)).ok);

  await w.region.clear();
  check("cleared: nothing about it is left", (await w.region.region()) === null && ![...w.backend.m.keys()].some((k) => /egion/.test(k)), [...w.backend.m.keys()]);
}
{
  const refused = world({ consent: false });
  check("the browser's consent refused: nothing is sent", (await refused.region.search("Alpbach", "de")) === null);
  let broken = true;
  const w = world({ fail: () => (broken ? 503 : null) });
  const trying = choose(w.region, tirol);
  check("while they are being asked for it says so", (await new Promise((r) => { const look = async () => { const state = await w.region.places(); return state === "asking" ? r(state) : setTimeout(look, 0); }; void look(); setTimeout(() => r("never"), 500); })) === "asking");
  check("the service is down: the region holds, its places come later", !(await trying) && (await w.region.places()) === "missing" && same(await w.region.region(), tirol));
  const asked = w.asked.length;
  await w.region.refreshIfDue();
  check("…not asked for at once", w.asked.length === asked);
  broken = false;
  w.clock.now += getConfig().region.gazetteer.negativeTtlMs + 1;
  check("…but after a while", (await w.region.refreshIfDue()) && (await w.region.places()) === "here");
}
{
  // Places that come with a refresh cycle, after the edition was made: whoever makes editions has to hear of it — once.
  const backend = memBackend(), storage = new StorageFacade(backend), told = [];
  let broken = true;
  const clock = { now: Date.parse("2026-12-22T18:00:00Z") }, { net } = wikidata({ fail: () => (broken ? 503 : null) });
  const services = createStartPageServices({ net, storage, locationConsent: { granted: async () => true, request: async () => true }, now: () => clock.now, onRegionPlaces: async () => void told.push(await services.region.places()) });
  await services.refreshRegion();
  await services.region.save(tirol);
  await services.refreshRegion();
  check("no region, or no answer: nothing to tell", told.length === 0);
  broken = false;
  clock.now += getConfig().region.gazetteer.negativeTtlMs + 1;
  await services.refreshRegion();
  check("the places came with a later refresh: told, when they are stored", told.join() === "here", told);
  await services.refreshRegion();
  clock.now += getConfig().region.gazetteer.ttlMs + HOUR;
  await services.refreshRegion();
  check("…not again, nor when they are renewed after half a year", told.length === 1, told);
}
{
  // Whatever goes wrong, once an hour is enough, and the region holds.
  const hour = getConfig().region.gazetteer.negativeTtlMs;
  check("asked again after an hour", hour === HOUR);
  const g = getConfig().region.gazetteer;
  const usual = { timeoutMs: g.timeoutMs, maxRunMs: g.maxRunMs, maxBytes: g.maxBytes };
  Object.assign(g, { timeoutMs: 5, maxRunMs: 40, maxBytes: 20_000 });
  for (const trouble of ["silent", 502, 429, "endless", "half"]) {
    const w = world({ fail: () => trouble });
    await choose(w.region, tirol);
    const asked = w.asked.length;
    for (let i = 1; i <= 3; i++) { w.clock.now += hour / 4; await w.region.refreshIfDue(); }
    const quiet = w.asked.length === asked;
    w.clock.now += hour / 4 + 1;
    await w.region.refreshIfDue();
    check(`${trouble}: not asked again within the hour, then once`, quiet && w.asked.length > asked && same(await w.region.region(), tirol), [asked, w.asked.length]);
  }
  Object.assign(g, usual);
  let broken = true;
  const click = world({ fail: () => (broken ? 502 : null) });
  await choose(click.region, tirol);
  broken = false;
  check("chosen once more: asked at once, as it is a click", await choose(click.region, tirol));

  // Firefox's consent: a settings file doesn't bring it along, and it can be taken back.
  let consent = false;
  const moved = world({ consent: () => consent });
  await moved.storage.set("PROFILE", HOME_REGION.key, tirol, HOME_REGION.rev);
  check("without the browser's consent nobody is asked", !(await moved.region.refreshIfDue()) && moved.asked.length === 0 && (await moved.region.needsConsent()));
  check("…refused again: still nobody", !(await moved.region.allow()) && moved.asked.length === 0);
  consent = true;
  check("…given: the places are fetched", (await moved.region.allow()) && moved.asked.length === 3 && !(await moved.region.needsConsent()));
}
{
  // The refresh of the news goes on while Wikidata is thinking.
  const backend = memBackend(), storage = new StorageFacade(backend);
  await storage.set("PROFILE", HOME_REGION.key, tirol, HOME_REGION.rev);
  let answers;
  const thinking = new Promise((r) => (answers = r)), order = [], service = wikidata();
  const net = { scrape: async (req) => { order.push("asked"); await thinking; return service.net.scrape(req); } };
  const yes = { granted: async () => true, request: async () => true };
  const deps = {
    refresher: { refresh: async () => ({ newItems: [], knownStatuses: new Map() }), commitCursor: async () => {}, needsBackfill: async () => false },
    statsUpdater: { update: async () => [] }, wallCache: { save: async () => {}, saveLastFetch: async () => order.push("stored") }, channel: { post: () => order.push("told") },
    startPage: createStartPageServices({ net, storage, locationConsent: yes }),
  };
  const run = runRefreshCycle(deps, { currentItems: [], knownUrls: () => new Set(), applyUpdates() {}, appendItems() {}, pruneExpired() {} });
  await new Promise((r) => setTimeout(r, 30));
  const before = [...order];
  answers();
  await run;
  check("a slow service holds up neither the news nor the other tabs", same([...before].sort(), ["asked", "stored", "told"]), before);
  check("…and the cycle ends with the places there", (await storage.get("CACHE", "regionPlaces", 1))?.value?.region === 42880);
}

// ---- which stories are from there -------------------------------------------------------------------------------

const gazetteer = await new GazetteerClient(wikidata().net).fetch(2763586);
const places = new RegionPlaces(gazetteer, dictionary);
let serial = 0;
const story = (title, { url = `https://blatt.example/news/${++serial}-x`, tags = [], description = "", section, country, by, lang = "de" } = {}) => ({
  canonicalUrl: url, title, description, tags, lang, outletDomain: new URL(url).hostname, sharers: {},
  ...(section || country ? { filed: { ...(section ? { section } : {}), ...(country ? { country } : {}), ...(by ? { by } : {}) } } : {}),
});
const marked = (item) => Object.assign(item, { near: nearMark(item, places, "t") });
const why = (item, isMarked = () => false) => regionalStories([marked(item)], (s) => s === "t", isMarked).get(item.canonicalUrl) ?? null;
{
  const yes = [
    ["the region itself", story("Neue Bahn durch Tirol geplant")],
    ["…in English", story("New railway for Tyrol", { lang: "en" })],
    ["a village nobody else has", story("Alpbach bekommt eine Schule")],
    ["…in the genitive", story("Alpbachs Schule wird größer")],
    ["a town everybody knows", story("Innsbruck feiert")],
    ["…and what is its own", story("Innsbrucker Rathaus gesperrt")],
    ["…before a hyphen", story("Innsbruck-Wahl: drei Bewerber")],
    ["a name shared with others, beside another place", story("Brand in Oberhof", { tags: ["Alpbach"] })],
    ["a folder of the address", story("Schule wird größer", { url: "https://blatt.example/alpbach/schule-x" })],
    ["two tags", story("Schule wird größer", { tags: ["Alpbach", "Innsbruck"] })],
    ["a tag the teaser names, too", story("Schule wird größer", { tags: ["Alpbach"], description: "In Alpbach wird gebaut." })],
    ["whatever its page files it under", story("Oper in Innsbruck eröffnet", { section: "culture" })],
    ["whatever its topics come to: only the publisher's own word keeps a story elsewhere", story("Innsbruck baut ein Stadion", { section: "sports", by: "topics" })],
    ["…or home news", story("Rat in Innsbruck stimmt zu", { section: "world", by: "topics" })],
  ];
  for (const [name, item] of yes) check(`from there: ${name}`, why(item) !== null, item.near);
  const no = [
    ["a village that is a word", story("Der Wald leidet unter der Hitze")],
    ["…or has a namesake elsewhere", story("Rodeln in Oberhof")],
    ["a single tag", story("Minister tritt zurück", { tags: ["Innsbruck"] })],
    ["a people that sounds like it", story("Alpen: viel Schnee")],
    ["written small", story("ein alpbach im gebirge")],
    ["sport: a town is a team there", story("Innsbruck schlägt Salzburg", { section: "sports" })],
    ["what its page files under abroad", story("Außenminister treffen sich in Innsbruck", { section: "world" })],
    ["a longer name with the region's in it", story("Osttirol-Haus in Tirolersdorf")],
  ];
  for (const [name, item] of no) check(`not from there: ${name}`, why(item) === null, [item.near, why(item)]);
  check("the reason names the place and where it stands", same(why(yes[2][1]), { by: "title", place: "Alpbach" }) && same(why(yes[8][1]), { by: "address", place: "alpbach", filedOnly: true }));
  const under = (title, description = "") => why(story(title, { url: `https://blatt.example/alpbach/${++serial}-x`, description }));
  check("only filed there, or does it say so itself: headline or teaser name the place, or another of the region", under("Schule wird größer").filedOnly === true && under("Schule wird größer", "Der Rat von Alpbach stimmte zu.").filedOnly === undefined && under("Schule wird größer", "In Innsbruck fiel die Entscheidung.").filedOnly === undefined && under("Schule wird größer", "In Berlin fiel die Entscheidung.").filedOnly === true);
  const land = new RegionPlaces({ region: 1202, names: [["Sachsen", 1202, 0]] }, dictionary);
  const inLand = (title) => nearMark(story(title), land, "t").place;
  check("Sachsen-Anhalt isn't Sachsen", inLand("Sachsen-Anhalt spart") === undefined && inLand("Sachsen spart") === "Sachsen");
  check("…nor is it in the genitive", inLand("Sachsen-Anhalts Justizminister tritt an") === undefined && inLand("Sachsens Justizminister tritt an") === "Sachsens", inLand("Sachsen-Anhalts Justizminister tritt an"));
  check("…a town of the dictionary is in its Land, without a list of places", nearMark(story("Leipzig baut"), new RegionPlaces({ region: 1202, names: [["Leipzig", 2079, 0]] }, dictionary), "t").sure === true);
  const wort = new RegionPlaces({ region: 1, names: [["Wört", 7, 0]] }, dictionary);
  check("Wört is no Wort", nearMark(story("Das letzte Wort"), wort, "t").place === undefined && nearMark(story("Fest in Wört"), wort, "t").place === "Wört");
}

// An outlet's own area.
{
  const local = (host, titles, folder = "lokales") => titles.map((t, i) => marked(story(t, { url: `https://${host}/${folder}/${i}-x` })));
  const names = ["Alpbach", "Innerwald", "Kirchberg in Tirol", "Oberhof"];
  const paper = local("bote.example", [...names.map((n) => `Fest in ${n}`), "Neue Bänke für den Park", "Der Wald braucht Regen"]);
  const found = (items, isMarked) => regionalStories(items, (s) => s === "t", isMarked ?? (() => false));
  const own = found(paper);
  check("a paper whose local pages name many places of the region is from there: its local pages count", own.size === 6 && same(own.get(paper[4].canonicalUrl), { by: "outlet", filedOnly: true }), [...own.values()]);
  const far = local("fern.example", ["Fest in Oberhof", "Markt in Oberhof", "Unfall in Oberhof", "Schule in Oberhof", "Neue Bänke für den Park"]);
  check("one village with a namesake makes no paper of the region, however often it is named", found(far).size === 0);
  const wide = [...local("sender.example", ["a1", "a2", "a3"], "regional/tirol"), ...local("sender.example", ["b1", "b2", "b3"], "regional/salzburg"), ...local("sender.example", ["b4", "b5"], "regional/bayern"), ...local("sender.example", ["Neue Bänke"], "regional")];
  check("a broadcaster with a page for every Land isn't, only its page for this one", same([...found(wide).keys()].map((u) => u.split("/")[4]), ["tirol", "tirol", "tirol"]), [...found(wide).keys()]);
  const chosen = local("neu.example", ["Neue Bänke für den Park"]);
  const plain = marked(story("Chor sucht Stimmen", { url: "https://neu.example/a/x-y" }));
  const filed = marked(story("Zinsen steigen", { url: "https://neu.example/a/z-y", section: "business" }));
  check("the user's word holds from the first story: local pages, and those without a section", found([...chosen, plain, filed], (i) => i.outletDomain === "neu.example").size === 2);
}

// ---- the sections, for whoever reads them ------------------------------------------------------------------------

{
  const w = world();
  const day = () => [
    story("Bahn durch Tirol gesperrt", { section: "national", country: "AT" }), story("Bundestag stimmt zu", { section: "national", country: "DE" }), story("Gipfel endet", { section: "world" }),
    story("Oper in Innsbruck", { section: "culture" }), story("Neue Bänke für den Park", { url: "https://bote.example/lokales/1-x" }),
  ];
  const sections = (items) => items.map((i) => i.section ?? null);
  await w.storage.set("PROFILE", WEATHER_PLACE.key, { name: "Linz", region: "Oberösterreich, Österreich", lat: 48.3, lon: 14.3 }, WEATHER_PLACE.rev);
  let items = day();
  let home = await settleSections(w.storage, items);
  check("no region set: no regional section; stories stand where they belong otherwise", home.region === null && same(sections(items), ["national", "world", "world", "culture", null]), sections(items));
  check("…home by the town the weather is for", home.country === "AT");
  await regionalOutlets(w.storage).add("bote.example");
  await settleSections(w.storage, (items = day()));
  check("…not even for an outlet marked as regional", !sections(items).includes("region"));

  await choose(w.region, tirol);
  home = await settleSections(w.storage, items);
  check("with a region: what is from there, of any section", home.country === "AT" && same(sections(items), ["region", "world", "world", "region", "region"]), sections(items));
  check("…and why", items[0].regional.place === "Tirol" && items[4].regional.by === "outlet" && items[1].regional === undefined);
  const before = JSON.stringify(items);
  await settleSections(w.storage, items);
  check("asked again, nothing changes", JSON.stringify(items) === before);
  await w.region.clear();
  await settleSections(w.storage, items);
  check("cleared: everything as before", same(sections(items), ["national", "world", "world", "culture", null]) && items.every((i) => i.regional === undefined));

  const cold = world({ fail: () => 503 });
  await choose(cold.region, tirol);
  await settleSections(cold.storage, (items = day()));
  check("without the names of its places the region still has its own", items[0].section === "region", sections(items));
}

// ---- the country ---------------------------------------------------------------------------------------------------

{
  const inLanguage = (lang) => (...domains) => countryOfOutlets(domains.map((outletDomain) => ({ outletDomain, lang })));
  const of = inLanguage("de");
  check("most outlets are from there", of("a.at", "b.at", "c.de", "d.com", "e.at", "a.at") === "AT");
  check("…too few, or divided: no telling", of("a.at", "b.com") === null && of("a.at", "b.at", "c.de", "d.de") === null && of("a.tv", "b.io", "c.com") === null);
  check("British addresses end on something else", inLanguage("en")("a.co.uk", "b.co.uk", "c.org.uk") === "GB");
  check("…services whose names only end like a country's count for none", of("youtu.be", "a.be", "b.be", "redd.it") === null && of("a.at", "b.at", "c.at", "youtu.be", "redd.it", "bsky.brid.gy") === "AT");
  check("a language says a country, by itself or by where it is mostly spoken", countryOfLocale(["de-AT", "en"]) === "AT" && countryOfLocale(["de"]) === "DE" && countryOfLocale(["x!"]) === null);
  check("a country by its name in either language", countryByName("Österreich") === "AT" && countryByName("Switzerland") === "CH" && countryByName("Tirol") === null);
  // The browser's data name countries that are no more by today's names: DD, FX, SU, CS, UK, VD.
  for (const [name, code] of [["Deutschland", "DE"], ["Germany", "DE"], ["Frankreich", "FR"], ["Russland", "RU"], ["Serbien", "RS"], ["United Kingdom", "GB"], ["Vietnam", "VN"]]) check(`${name} is ${code}, by the code in use`, countryByName(name) === code, countryByName(name));
  const w = world();
  await w.storage.set("PROFILE", WEATHER_PLACE.key, { name: "Kassel", region: "Hessen, Deutschland", lat: 51.3, lon: 9.5 }, WEATHER_PLACE.rev);
  const items = [story("Bundestag stimmt zu", { section: "national", country: "DE" }), story("Nationalrat stimmt zu", { section: "national", country: "AT" })];
  const home = await settleSections(w.storage, items);
  check("the weather for a town in Germany, no region: German politics is home news, Austrian isn't", home.country === "DE" && same(items.map((i) => i.section), ["national", "world"]), [home, items.map((i) => i.section)]);
  check("…and called by it", countryName("CH", "de-DE") === "Schweiz" && countryName("AT", "en-US") === "Austria");
}

// ---- place fields: text that was not picked is never dropped --------------------------------------------------------

{
  // A field and its search, as the pickers wire them: text typed, "Next" pressed.
  const field = (text) => {
    const f = { text, searched: 0 };
    f.gate = new PlaceGate();
    f.gate.attach(() => f.text, () => f.searched++);
    return f;
  };
  const typed = field("Halle");
  check("typed text, 'Next': stays and runs the search", typed.gate.allowsLeaving() === false && typed.searched === 1);
  const blank = field("");
  check("empty field, 'Next': goes on (skips), no search", blank.gate.allowsLeaving() === true && blank.searched === 0);
  const spaces = field("   ");
  check("only blanks count as empty", spaces.gate.allowsLeaving() === true && spaces.searched === 0);
  // After a choice the picker empties its field; editing it again makes the choice unconfirmed.
  const chosen = field("");
  check("after a choice (field emptied) nothing is unconfirmed", chosen.gate.hasUnconfirmed() === false);
  chosen.text = "Hallo";
  check("edited after the choice: unconfirmed again, search on 'Next'", chosen.gate.hasUnconfirmed() === true && chosen.gate.allowsLeaving() === false && chosen.searched === 1);
  check("a picker without gate attached lets go on", new PlaceGate().allowsLeaving() === true);
}

// ---- report ---------------------------------------------------------------------------------------------------------

if (failures.length) {
  console.error(`region tests: ${failures.length} FAILED, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`region tests: ${passed} checks passed`);

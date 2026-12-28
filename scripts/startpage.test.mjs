/**
 * The start page's services: weather, setup state, small settings, and the plain messages. Runs against `public/dist` (`npm
 * test` builds first) with no dependencies: storage is in memory behind the real
 * `StorageFacade`, the network a fake `NetBackend` behind the real `NetFacade`.
 * The answers in `fixtures/startpage/` are real ones (December 2026).
 */
import { readFileSync } from "node:fs";
import { isDeepStrictEqual as same } from "node:util";

process.env.TZ = "Europe/Berlin"; // the messages speak of "yesterday evening"
const B = "../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;

const { getConfig, DEFAULT_CONFIG } = await import(`${B}/config/Config.js`);
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);
const { forgetRetired, ProfileTransfer } = await import(`${B}/app/ProfileTransfer.js`);
const { runRefreshCycle } = await import(`${B}/app/RefreshCycle.js`);
const { createStartPageServices } = await import(`${B}/startpage/services.js`);
const { SetupStore, SETUP_STEPS } = await import(`${B}/startpage/SetupStore.js`);
const { StartPagePrefs } = await import(`${B}/startpage/StartPagePrefs.js`);
const W = await import(`${B}/startpage/weather/weather.js`);
const O = await import(`${B}/startpage/weather/OpenMeteoProvider.js`);
const P = await import(`${B}/ui/plainStatus.js`);
const L = await import(`${B}/lang/Strings.js`);

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const fixture = (name) => read(`scripts/fixtures/startpage/${name}`);

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)}`);
}

const HOUR = 3600_000;

function memStorage() {
  const m = new Map();
  const k = (t, key) => `${t}|${key}`;
  const backend = {
    m,
    get: async (t, key) => structuredClone(m.get(k(t, key)) ?? null),
    set: async (t, key, v) => void m.set(k(t, key), structuredClone(v)),
    delete: async (t, key) => void m.delete(k(t, key)),
    replaceProfile: async (entries, keep) => {
      for (const x of [...m.keys()]) if (x.startsWith(k("PROFILE", "")) && !keep.some((key) => k("PROFILE", key) === x)) m.delete(x);
      for (const [key, v] of entries) m.set(k("PROFILE", key), structuredClone(v));
    },
    list: async (t, prefix = "") => [...m.keys()].filter((x) => x.startsWith(k(t, prefix))).map((x) => x.slice(t.length + 1)),
  };
  return new StorageFacade(backend);
}

/** A NetFacade over `route(url, req)` → { status, body } (string or object) or an Error; records URLs. */
function fakeNet(storage, route) {
  const urls = [];
  const backend = {
    async request(req) {
      urls.push(req.url);
      const r = route(req.url, req);
      if (r instanceof Error) throw r;
      const { status = 200, body = "" } = r ?? { status: 404 };
      const text = typeof body === "string" ? body : JSON.stringify(body);
      return {
        finalUrl: req.url, status, ok: status < 300, headers: {},
        text: async () => (req.maxBytes ? text.slice(0, req.maxBytes) : text),
        json: async () => JSON.parse(text),
      };
    },
  };
  const net = new NetFacade(backend, storage, {
    apiConcurrency: 2, scrapeConcurrency: 4, scrapePerHost: 2, userAgent: "test", apiTimeoutMs: 1000, deadlineGraceMs: 100,
  });
  return { net, urls };
}

const yes = { granted: async () => true, request: async () => true };

{
  const json = JSON.parse(read("public/config.json"));
  check("config.json matches DEFAULT_CONFIG: startPage", same(json.startPage, DEFAULT_CONFIG.startPage));
  check("config.json matches DEFAULT_CONFIG: extension, queue gap", same(json.extension, DEFAULT_CONFIG.extension) && json.ui.videoPlayer.queueGapMs === DEFAULT_CONFIG.ui.videoPlayer.queueGapMs);
}

// ---- weather: parsing, rounding, the glance -------------------------------------------------
const forecast = JSON.parse(fixture("open-meteo.forecast.json"));
const places = JSON.parse(fixture("open-meteo.places.json"));
{
  check("rounding to 0.1°", W.roundToGrid(51.96236, 0.1) === 52 && W.roundToGrid(7.62571, 0.1) === 7.6 && W.roundToGrid(-0.04, 0.1) === 0);
  check("rounding: other grids", W.roundToGrid(51.96236, 0.25) === 52 && W.roundToGrid(47.42164, 0.05) === 47.4);
  const found = O.parsePlaces(places);
  check("places: name, region, coarse coordinates", same(found[0], { name: "Münster", region: "Nordrhein-Westfalen, Deutschland", lat: 52, lon: 7.6 }), found[0]);
  check("places: every match valid and coarse", found.length === 5 && found.every(W.isWeatherPlace), found);
  check("places: two towns of one name in one region can be told apart", new Set(found.map((p) => `${p.name}|${p.region}`)).size === 5, found);
  // Really asked: the service has the namesake in South Carolina first.
  const bamberg = JSON.parse(readFileSync(new URL("fixtures/region/open-meteo.bamberg.json", import.meta.url), "utf8"));
  const regions = (asked) => O.parsePlaces(bamberg, asked).map((p) => `${p.name}, ${p.region}`);
  check("places: the town in the user's own country stands first, as for the region", regions({ query: "bamberg ", language: "de" })[0] === "Bamberg, Bayern, Deutschland" && regions({ query: "Bamberg", language: "en" })[0] === "Bamberg, South Carolina, Vereinigte Staaten", regions({ query: "bamberg ", language: "de" }));
  // Many namesakes: the one at home is far down the service's list.
  const { askPlaces, maxPlaces } = getConfig().startPage.weather, town = (country_code, country, i) => ({ name: "Neustadt", latitude: 40 + i / 5, longitude: 9, country_code, country, admin1: `Region ${i}` });
  const many = [...Array.from({ length: 30 }, (_, i) => town("US", "USA", i)), town("DE", "Deutschland", 40)], sent = [];
  const provider = new O.OpenMeteoProvider({ scrape: async ({ url }) => { const count = Number(new URL(url).searchParams.get("count")); sent.push(count); return { ok: true, status: 200, json: async () => ({ results: many.slice(0, count) }) }; } });
  const offered = await provider.searchPlaces("Neustadt", "de");
  check("places: enough are asked for to find the town at home, and only a few offered", sent[0] === askPlaces && askPlaces > many.length && askPlaces <= 100 && offered.length === maxPlaces && offered[0].region === "Region 40, Deutschland", [sent, offered]);
  check("places: …the others keep their order, and none is lost", regions({ query: "Bamberg", language: "de" }).length === regions().length && regions({ query: "Bamberg", language: "de" }).slice(1).join("|") === regions().filter((r) => r !== "Bamberg, Bayern, Deutschland").join("|"));
  check("places: …a longer name isn't what was asked for", regions({ query: "Bamb", language: "de" }).join() === regions().join());
  check("places: no match", same(O.parsePlaces({ generationtime_ms: 0.08 }), []));
  check("places: junk entries skipped", same(O.parsePlaces({ results: [null, { name: "X" }, { name: "Y", latitude: 200, longitude: 0 }, { name: "‮", latitude: 1, longitude: 1 }] }), []));
  for (const bad of [null, [], { ...found[0], lat: 51.96 }, { ...found[0], lat: NaN }, { ...found[0], lon: 181 }, { ...found[0], name: "" }, { ...found[0], exact: 1 }]) {
    check(`stored place refused: ${JSON.stringify(bad)?.slice(0, 60)}`, !W.isWeatherPlace(bad));
  }

  const report = O.parseForecast(forecast);
  check("forecast: 72 hours, 3 days", report.hours.length === 72 && report.days.length === 3);
  check("forecast: a day", same(report.days[0], { start: 1798153200000, min: 10, max: 12, condition: "drizzle", precipitation: 1, night: null }), report.days[0]);
  const place = found[0];
  const noon = report.days[0].start + 12.5 * HOUR;
  const g = W.glanceOf(place, report, noon - HOUR, noon);
  check("glance: the current hour's forecast", same(g.now, { temperature: report.hours[12].temperature, condition: report.hours[12].condition, isDay: true }), g.now);
  check("glance: today and tomorrow", g.today === report.days[0] && g.tomorrow === report.days[1]);
  const next = W.glanceOf(place, report, noon, noon + 24 * HOUR);
  check("glance a day later from the same report: tomorrow is today", next.today === report.days[1] && next.now.temperature === report.hours[36].temperature);
  check("glance: last day has no tomorrow", W.glanceOf(place, report, noon, noon + 48 * HOUR).tomorrow === null);
  check("glance: report too old → nothing", W.glanceOf(place, report, noon, noon + 72 * HOUR) === null);
  check("glance: before the report → nothing", W.glanceOf(place, report, noon, noon - 48 * HOUR) === null);

  check("conditions: every WMO code maps to a known condition", Array.from({ length: 100 }, (_, i) => O.conditionOf(i)).every((x) => W.WEATHER_CONDITIONS.includes(x)));
  const codes = { 0: "clear", 2: "partlyCloudy", 3: "cloudy", 45: "fog", 53: "drizzle", 63: "rain", 67: "freezingRain", 73: "snow", 77: "snow", 81: "showers", 86: "snow", 95: "thunderstorm" };
  for (const [code, want] of Object.entries(codes)) check(`WMO ${code} = ${want}`, O.conditionOf(Number(code)) === want);
  for (const bad of [null, "x", {}, { daily: { time: [1] } }, { daily: "x", hourly: [] }]) {
    let threw = false;
    try { O.parseForecast(bad); } catch (e) { threw = e.kind === "server"; }
    check(`malformed forecast refused: ${JSON.stringify(bad)}`, threw);
  }
  const holes = structuredClone(forecast);
  holes.hourly.temperature_2m[3] = null;
  holes.daily.precipitation_probability_max = undefined;
  const h = O.parseForecast(holes);
  check("gaps: the hour is left out, the probability unknown", h.hours.length === 71 && h.days[0].precipitation === null);
}

// ---- weather: when it asks ---------------------------------------------------------------------
{
  const { cacheTtlMs, negativeCacheTtlMs } = getConfig().startPage.weather;
  check("config: at most one forecast per hour", cacheTtlMs >= HOUR && negativeCacheTtlMs >= 10 * 60_000);
  let now = forecast.daily.time[0] * 1000 + 10 * HOUR;
  let mode = "ok";
  const storage = memStorage();
  const { net, urls } = fakeNet(storage, (url) =>
    mode === "offline" ? new TypeError("offline") : typeof mode === "number" ? { status: mode } : { body: url.includes("geocoding") ? places : forecast });
  let consent = true;
  const services = createStartPageServices({ net, storage, now: () => now, locationConsent: { granted: async () => consent, request: async () => consent } });
  const { weather } = services;

  await services.refresh();
  check("nothing switched on: a refresh makes no request", urls.length === 0);
  check("off: no glance", (await weather.state()) === "off" && (await weather.glance()) === null);

  consent = false;
  check("nothing typed: nothing asked, not even for consent", same(await weather.searchPlaces(" M ", "de"), []));
  check("consent refused: no search", (await weather.searchPlaces("Münster", "de")) === null && urls.length === 0);
  consent = true;
  check("too short: no request", same(await weather.searchPlaces(" M ", "de"), []) && urls.length === 0);
  const [munster] = await weather.searchPlaces("Münster", "de");
  check("search asks once, with name and language", urls.length === 1 && new URL(urls[0]).searchParams.get("name") === "Münster" && new URL(urls[0]).searchParams.get("language") === "de");
  await weather.choosePlace({ ...munster, lat: 51.96236, lon: 7.62571 });
  check("choosing fetches the first forecast", urls.length === 2);
  const q = new URL(urls[1]).searchParams;
  check("only coarse coordinates are sent, and no name", q.get("latitude") === "52" && q.get("longitude") === "7.6" && !urls[1].includes("nster"));
  check("only coarse coordinates are stored", same(await services.prefs.weatherPlace(), munster));
  check("glance after choosing", (await weather.glance())?.placeName === "Münster");

  await services.refresh();
  now += cacheTtlMs - 1;
  await services.refresh();
  check("fresh: no further request", urls.length === 2);
  now += 1;
  await services.refresh();
  check("due: one request", urls.length === 3);

  now += cacheTtlMs;
  mode = "offline";
  await services.refresh();
  await services.refresh();
  check("without any connection nobody was asked: the next refresh may at once", urls.length === 5 && (await weather.glance()) !== null);
  urls.length = 3;
  mode = 503;
  await services.refresh();
  check("a failure is remembered…", urls.length === 4);
  now += negativeCacheTtlMs - 1;
  await services.refresh();
  check("…so it isn't asked again at once", urls.length === 4);
  check("the last forecast stays up meanwhile", (await weather.glance()) !== null);
  check("choosing the town again asks at once all the same, and says it didn't work", (await weather.choosePlace(munster)) === false && urls.length === 5);
  urls.length = 4;
  now += negativeCacheTtlMs;
  mode = 429;
  await services.refresh();
  check("then once more; 429 is a failure too", urls.length === 5);
  now += negativeCacheTtlMs;
  mode = "ok";
  await services.refresh();
  check("and works again", urls.length === 6 && (await weather.glance()).fetchedAt === now);

  now -= 10 * HOUR; // the clock was corrected backwards
  await services.refresh();
  check("a time from the future doesn't block the next fetch", urls.length === 7);
  now += 10 * HOUR;

  consent = false;
  now += cacheTtlMs;
  await services.refresh();
  check("consent withdrawn: nothing is sent", urls.length === 7 && (await weather.state()) === "needsConsent");
  consent = true;

  const aborted = new AbortController();
  aborted.abort();
  now += 24 * HOUR;
  await services.refresh(aborted.signal);
  check("an abandoned run doesn't start", urls.length === 7);

  await weather.turnOff();
  await services.refresh();
  check("off again: nothing kept, nothing asked", urls.length === 7 && (await weather.glance()) === null && (await storage.list("PROFILE")).length === 0 && !(await storage.list("CACHE")).includes("weather"));
}
{
  // Switched off while the forecast was on its way: the answer isn't kept.
  const storage = memStorage();
  const prefs = new StartPagePrefs(storage);
  await prefs.setWeatherPlace({ name: "X", region: "", lat: 1, lon: 1 });
  const { net } = fakeNet(storage, () => ({ body: forecast }));
  const services = createStartPageServices({ net, storage, locationConsent: yes });
  const run = services.weather.refreshIfDue();
  await prefs.setWeatherPlace(null);
  await run;
  check("an answer after switching off is dropped", !(await storage.list("CACHE")).includes("weather"));
}

// ---- the refresh cycle carries them -------------------------------------------------------------------------
{
  const order = [];
  const deps = (refresh) => ({
    refresher: { refresh, commitCursor: async () => {}, needsBackfill: async () => false },
    statsUpdater: { update: async () => [] },
    wallCache: { save: async () => {}, saveLastFetch: async () => {} },
    channel: { post: () => order.push("posted") },
    startPage: { refresh: async () => { await new Promise((r) => setTimeout(r, 20)); order.push("extras"); } },
  });
  const wall = { currentItems: [], knownUrls: () => new Set(), applyUpdates() {}, appendItems() {}, pruneExpired() {} };
  await runRefreshCycle(deps(async () => ({ newItems: [], knownStatuses: new Map() })), wall);
  check("cycle: the weather is stored before the other tabs are told", same(order, ["extras", "posted"]), order);
  order.length = 0;
  let threw = false;
  await runRefreshCycle(deps(async () => { throw new Error("instance down"); }), wall).catch(() => (threw = true));
  check("cycle: it is refreshed even when the news fail (and the failure is reported)", threw && same(order, ["extras"]), order);
}

// ---- small settings, setup state, export ---------------------------------------------------------------------
{
  const storage = memStorage();
  const prefs = new StartPagePrefs(storage);
  check("defaults", (await prefs.readerView()) === true && (await prefs.simpleMode()) === false && (await prefs.weatherPlace()) === null);
  check("defaults of a new tab: the field, and the sites not decided", (await prefs.newTabSearch()) === true && (await prefs.newTabSites()) === null);
  await prefs.setNewTabSearch(false);
  await prefs.setNewTabSites(true);
  check("…each kept as chosen", (await prefs.newTabSearch()) === false && (await prefs.newTabSites()) === true);
  await prefs.setReaderView(false);
  await prefs.setSimpleMode(true);
  await prefs.setWeatherPlace({ name: "Münster", region: "", lat: 52, lon: 7.6 });
  check("round trip", (await prefs.readerView()) === false && (await prefs.simpleMode()) === true);

  const setup = new SetupStore(storage);
  let p = await setup.progress();
  check("setup: everything open", p.settled === 0 && p.total === SETUP_STEPS.length && p.next === "signedIn");
  await Promise.all([setup.mark("signedIn"), setup.mark("browserPages"), setup.mark("sources"), setup.mark("languages"), setup.mark("town", "skipped"), setup.mark("primarySources")]);
  p = await setup.progress();
  check("setup: done and skipped both settle a step", p.settled === 6 && p.next === "sharedPosts" && p.steps.find((x) => x.step === "town").state === "skipped", p);
  await setup.mark("primarySources", "open");
  await setup.mark("sharedPosts");
  check("setup: a step can be taken back", (await setup.progress()).next === "primarySources");
  await setup.resetAccountSteps();
  check("setup: signing out reopens the account's steps only", same((await setup.progress()).steps.filter((s) => s.state !== "open").map((s) => s.step), ["browserPages", "languages", "sharedPosts", "town"]));
  check("setup: not shown unless offered", !(await setup.isRunning()));
  await setup.offer();
  check("setup: offered after the first sign-in", await setup.isRunning());
  await setup.setRunning(false);
  await setup.offer();
  check("setup: …only once", !(await setup.isRunning()));
  await setup.setRunning(true);
  check("setup: opened again when asked for, with the steps as they were", (await new SetupStore(storage).isRunning()) && (await setup.progress()).settled === 4);
  for (const step of SETUP_STEPS) await setup.mark(step);
  check("setup: finished", (await setup.progress()).next === null);
  const older = memStorage();
  await older.set("PROFILE", "setupState", { steps: { signedIn: "done", regionalOutlets: "done", town: "done" }, running: false, offered: true }, 3);
  check("setup: gone through with the steps of before, it starts anew and is offered once more", (await new SetupStore(older).progress()).settled === 0 && (await new SetupStore(older).offer(), await new SetupStore(older).isRunning()));

  const transfer = new ProfileTransfer(storage);
  const { text } = await transfer.exportFile();
  const file = JSON.parse(text);
  check("exported: the choices, not the setup state", same(Object.keys(file.entries).sort(), ["newTabSearch", "newTabSites", "readerView", "simpleMode", "weatherPlace"]), Object.keys(file.entries));
  check("exported of the most visited sites: that they are wanted, nothing else", file.entries.newTabSites.value === true);
  const other = memStorage();
  await new SetupStore(other).mark("signedIn");
  const plan = transfer.parse(text);
  await new ProfileTransfer(other).apply(plan.plan);
  const moved = new StartPagePrefs(other);
  check("imported on another computer", (await moved.weatherPlace()).name === "Münster");
  check("…whose own setup state stays", (await new SetupStore(other).progress()).settled === 1);
  const evil = [
    ["weatherPlace", { name: "X", region: "", lat: 51.96236, lon: 7.62571 }],
    ["readerView", "x".repeat(500)],
    ["simpleMode", 1],
    ["newTabSearch", "yes"],
    ["newTabSites", [{ url: "https://a.example/", title: "A" }]],
  ];
  for (const [key, value] of evil) {
    const r = transfer.parse(JSON.stringify({ ...file, entries: { ...file.entries, [key]: { rev: 1, value } } }));
    check(`import refused: ${key} ${JSON.stringify(value).slice(0, 60)}`, !r.ok && r.problem === "damaged", r);
  }
  const old = transfer.parse(JSON.stringify({ ...file, entries: { ...file.entries, dailyClip: { rev: 1, value: "x" }, shortcuts: { rev: 1, value: [{ url: "javascript:1" }] } } }));
  check("a file from the time of shortcuts and clips loads, without them", old.ok && !old.plan.entries.has("shortcuts") && !old.plan.entries.has("dailyClip") && old.plan.skipped.length === 0, old);
  // Until 0.9.6 the settings had a name to ask for when something is wrong.
  const named = transfer.parse(JSON.stringify({ ...file, entries: { ...file.entries, helperName: { rev: 1, value: "Anna" } } }));
  check("a file that still has the name of somebody to ask loads, without it", named.ok && !named.plan.entries.has("helperName") && named.plan.skipped.length === 0 && named.plan.entries.size === Object.keys(file.entries).length, named);
  const left = memStorage();
  await left.set("PROFILE", "helperName", "Anna", 1);
  await left.set("PROFILE", "simpleMode", true, 1);
  await forgetRetired(left);
  check("…and what is stored of it on this device is deleted, nothing else", same(await left.list("PROFILE"), ["simpleMode"]), await left.list("PROFILE"));
}

// ---- new tabs, the home page and the toolbar button (the extension) ------------------------------------------------
{
  const { FirefoxPages, selectBrowserPages } = await import(`${B}/platform/ext/BrowserPages.js`);
  const { installBaseListeners } = await import(`${B}/ext/backgroundBase.js`);
  const OWN = "moz-extension://abc/";
  const event = () => {
    const cbs = new Set();
    return { addListener: (cb) => cbs.add(cb), removeListener: (cb) => cbs.delete(cb), fire: (...a) => [...cbs].forEach((cb) => cb(...a)), size: () => cbs.size };
  };
  const browserSettings = (newTabs, home) => ({ newTabPageOverride: { get: async () => ({ value: newTabs }), onChange: event() }, homepageOverride: { get: async () => ({ value: home }), onChange: event() } });
  const manifest = { chrome_url_overrides: { newtab: `${OWN}newtab.html` } };
  const permissions = { allowed: false, asked: [], contains: async () => permissions.allowed, request: async (p) => (permissions.asked.push(p), permissions.allowed), onAdded: event(), onRemoved: event() };
  const ext = { permissions, runtime: { getURL: (p) => OWN + p, getManifest: () => manifest } };
  globalThis.browser = ext;
  const pages = new FirefoxPages();
  check("pages: not looked at without the permission", (await pages.now()) === null);
  let told = 0;
  const stop = pages.watch(() => told++);
  permissions.allowed = true;
  ext.browserSettings = browserSettings(`${OWN}dashboard.html`, "about:home");
  permissions.onAdded.fire({});
  check("pages: allowed later, that is noticed", told === 1);
  check("pages: each on its own", same(await pages.now(), { newTabs: true, home: false }), await pages.now());
  ext.browserSettings.homepageOverride.onChange.fire();
  check("pages: …and so is a change in the browser", told === 2);
  stop();
  check("pages: nothing is left listening", [permissions.onAdded, permissions.onRemoved, ext.browserSettings.homepageOverride.onChange, ext.browserSettings.newTabPageOverride.onChange].every((e) => e.size() === 0));
  ext.browserSettings = browserSettings("about:newtab", `https://a.example/ | ${OWN}dashboard.html`);
  check("pages: entered by hand as one of several home pages", same(await pages.now(), { newTabs: false, home: true }));
  await pages.request();
  check("pages: asks for that one permission", same(permissions.asked, [{ permissions: ["browserSettings"] }]));
  check("pages: only in Firefox on a computer, where the manifest has them", selectBrowserPages(true) !== null && selectBrowserPages(false) === null);
  delete manifest.chrome_url_overrides;
  check("pages: …not in a build without them", selectBrowserPages(true) === null);
  delete globalThis.browser;

  const world = (contexts) => {
    const did = [];
    const w = { did, click: event(), installed: event() };
    installBaseListeners({
      runtime: { getURL: (p) => OWN + p, onInstalled: w.installed, ...(contexts ? { getContexts: async () => contexts.map((c) => ({ incognito: false, documentUrl: `${OWN}dashboard.html`, ...c })) } : {}) },
      action: { onClicked: w.click },
      tabs: { create: async ({ url }) => void did.push(`create ${url}`), update: async (id, p) => (id === 99 ? Promise.reject(new Error("gone")) : void did.push(`tab ${id} ${JSON.stringify(p)}`)) },
      windows: { update: async (id) => void did.push(`window ${id}`) },
    });
    return w;
  };
  const clicked = async (contexts, tab = { id: 1, windowId: 1, incognito: false }) => {
    const w = world(contexts);
    w.click.fire(tab);
    await new Promise((r) => setTimeout(r, 5));
    return w.did.join(", ");
  };
  const NEW = `create ${OWN}dashboard.html`;
  const SHOW = '{"active":true}';
  check("button: opens the page", (await clicked([])) === NEW && (await clicked(undefined)) === NEW);
  check("button: goes to the one that is open, here first", (await clicked([{ tabId: 7, windowId: 2 }, { tabId: 8, windowId: 1 }])) === `tab 8 ${SHOW}`);
  check("button: …else in another window", (await clicked([{ tabId: 7, windowId: 2 }])) === `tab 7 ${SHOW}, window 2`);
  check("button: on the page itself it stays", (await clicked([{ tabId: 7, windowId: 1 }, { tabId: 1, windowId: 1 }])) === `tab 1 ${SHOW}`);
  check("button: a page in no tab, or in a private window, isn't one", (await clicked([{ tabId: -1, windowId: 1 }, { tabId: 7, windowId: 2, incognito: true }])) === NEW);
  check("button: closed in this very moment, a new one", (await clicked([{ tabId: 99, windowId: 1 }])) === NEW);
  const newTab = (tabId, windowId = 1) => ({ tabId, windowId, documentUrl: `${OWN}newtab.html` });
  check("button: on a new tab, that becomes the full page", (await clicked([newTab(1)])) === `tab 1 {"url":"${OWN}dashboard.html"}`, await clicked([newTab(1)]));
  check("button: …unless the full page is open already: then it goes there", (await clicked([newTab(1), { tabId: 8, windowId: 1 }])) === `tab 8 ${SHOW}`);
  check("button: another new tab isn't the full page, and stays as it is", (await clicked([newTab(7), newTab(8, 2)])) === NEW);
  for (const [reason, want] of [["install", NEW], ["update", ""], ["browser_update", ""]]) {
    const w = world([]);
    w.installed.fire({ reason });
    await new Promise((r) => setTimeout(r, 5));
    check(`page opened by itself after "${reason}": ${want ? "once" : "no"}`, w.did.join() === want, w.did);
  }
}

// ---- plain messages -----------------------------------------------------------------------------------------------
{
  globalThis.__APP_STRINGS__ = { "en-US": JSON.parse(read("public/lang/en-US.json")), "de-DE": JSON.parse(read("public/lang/de-DE.json")) };
  const at = (day, h, m = 0) => new Date(2026, 11, day, h, m).getTime();
  const now = at(25, 10);
  const base = { error: null, offline: false, signedIn: true, lastRefreshAt: at(25, 9, 50), now, instance: "mastodon.social" };
  const text = (over) => P.plainStatus({ ...base, ...over })?.text ?? null;

  await L.loadStrings("de-DE");
  const cases = [
    ["all is well", {}, null],
    ["token rejected", { error: "auth", lastRefreshAt: at(24, 17, 25) }, "Seit gestern 17 Uhr kommen keine neuen Nachrichten. Bitte melden Sie sich neu an."],
    ["signed out, never refreshed", { signedIn: false, lastRefreshAt: null }, "Im Moment kommen keine neuen Nachrichten. Bitte melden Sie sich neu an."],
    ["offline", { offline: true, lastRefreshAt: at(24, 20) }, "Keine Internetverbindung. Sie sehen die Ausgabe von gestern Abend."],
    ["offline beats a rejected token", { offline: true, error: "auth", lastRefreshAt: at(25, 8) }, "Keine Internetverbindung. Sie sehen die Ausgabe von heute Morgen."],
    ["offline with nothing saved", { offline: true, lastRefreshAt: null }, "Keine Internetverbindung. Sobald sie wieder da ist, kommen die Nachrichten von selbst."],
    ["offline since Monday", { offline: true, lastRefreshAt: at(21, 20) }, "Keine Internetverbindung. Sie sehen die Ausgabe von Montag."],
    ["offline for weeks", { offline: true, lastRefreshAt: at(3, 20) }, "Keine Internetverbindung. Sie sehen die Ausgabe vom 3. Dezember."],
    ["a short hiccup isn't mentioned", { error: "server", lastRefreshAt: at(25, 9) }, null],
    ["server trouble for hours", { error: "timeout", lastRefreshAt: at(25, 6) }, "Seit heute 6 Uhr kommen keine neuen Nachrichten. Die Seite versucht es von selbst weiter."],
    ["server trouble for days", { error: "network", lastRefreshAt: at(21, 8) }, "Seit Montag 8 Uhr kommen keine neuen Nachrichten. Das ist ungewöhnlich lange."],
    ["server trouble from the start", { error: "network", lastRefreshAt: null }, "Im Moment kommen keine neuen Nachrichten."],
    ["a wrong clock isn't an outage", { error: "server", lastRefreshAt: at(26, 9) }, null],
  ];
  for (const [name, over, want] of cases) check(`plain (de): ${name}`, text(over) === want, text(over));
  // With editions the message names the one on screen, not the last refresh.
  const offline = (h, d, over = {}) => text({ offline: true, lastRefreshAt: at(25, 9), editionAt: at(d, h, 30), ...over });
  const seen = (what) => `Keine Internetverbindung. Sie sehen die Ausgabe ${what}.`;
  for (const [h, d, what] of [[17, 24, "von gestern Abend"], [8, 25, "von heute Morgen"], [16, 24, "von gestern Mittag"], [1, 25, "von gestern Abend"], [17, 22, "von Dienstag"], [2, 22, "von Montag"], [17, 3, "vom 3. Dezember"]]) {
    check(`plain (de): the edition of ${d} December, ${h}:30`, offline(h, d) === seen(what), offline(h, d));
  }
  check("plain (de): also when no refresh is known", offline(8, 25, { lastRefreshAt: null }) === seen("von heute Morgen"));
  const t = P.plainStatus({ ...base, error: "auth" });
  check("the technical message and action stay available", t.situation === "signIn" && t.technical.action === "signIn" && t.technical.text.includes("mastodon.social"), t);
  check("signed out: the action is signing in", P.plainStatus({ ...base, signedIn: false }).technical.action === "signIn");
  const kinds = ["auth", "signIn", "network", "timeout", "server", "rateLimited", "notFound", "rejected", "unknown"];
  check("every error kind has words after a day", kinds.every((error) => text({ error, lastRefreshAt: at(23, 9) })?.endsWith(["auth", "signIn"].includes(error) ? "Bitte melden Sie sich neu an." : "Das ist ungewöhnlich lange.")));
  check("no technical words for the reader", kinds.every((error) => !/server|token|mastodon|http/i.test(text({ error, lastRefreshAt: at(23, 9) }))));

  await L.loadStrings("en-US");
  const en = (over) => text(over)?.replace(/ /g, " ");
  check("plain (en): rejected", en({ error: "auth", lastRefreshAt: at(24, 17) }) === "There have been no new stories since 5 PM yesterday. Please sign in again.", en({ error: "auth", lastRefreshAt: at(24, 17) }));
  check("plain (en): offline", en({ offline: true, lastRefreshAt: at(24, 20) }) === "No internet connection. You are seeing yesterday evening's edition.");
}

if (failures.length) {
  console.error(`start page: ${failures.length} failed, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`start page tests: ${passed} checks passed`);

/**
 * The start page's services: "My pages", weather, the daily clip, setup state,
 * small settings, and the plain messages. Runs against `public/dist` (`npm
 * test` builds first) with no dependencies: storage is in memory behind the real
 * `StorageFacade`, the network a fake `NetBackend` behind the real `NetFacade`.
 * The answers in `fixtures/startpage/` are real ones (December 2026; the 20 Uhr
 * feed cut to two editions).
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
const { FetchNetBackend } = await import(`${B}/platform/net/FetchNetBackend.js`);
const { ProfileTransfer } = await import(`${B}/app/ProfileTransfer.js`);
const { runRefreshCycle } = await import(`${B}/app/RefreshCycle.js`);
const { createStartPageServices } = await import(`${B}/startpage/services.js`);
const { ShortcutStore } = await import(`${B}/startpage/ShortcutStore.js`);
const { SetupStore, SETUP_STEPS } = await import(`${B}/startpage/SetupStore.js`);
const { StartPagePrefs } = await import(`${B}/startpage/StartPagePrefs.js`);
const S = await import(`${B}/startpage/shortcuts.js`);
const I = await import(`${B}/startpage/imageData.js`);
const { fetchSiteIcon, iconCandidates } = await import(`${B}/startpage/SiteIcon.js`);
const W = await import(`${B}/startpage/weather/weather.js`);
const O = await import(`${B}/startpage/weather/OpenMeteoProvider.js`);
const C = await import(`${B}/startpage/clip/dailyClip.js`);
const { parsePodcast } = await import(`${B}/startpage/clip/PodcastClipProvider.js`);
const { revalidate } = await import(`${B}/pipeline/VideoResolver.js`);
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

/** A NetFacade over `route(url, req)` → { status, body } (string, object or bytes) or an Error; records URLs. */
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
        bytes: async () => (body instanceof Uint8Array ? body : new TextEncoder().encode(text)).subarray(0, req.maxBytes),
      };
    },
  };
  const net = new NetFacade(backend, storage, {
    apiConcurrency: 2, scrapeConcurrency: 4, scrapePerHost: 2, userAgent: "test", apiTimeoutMs: 1000, deadlineGraceMs: 100,
  });
  return { net, urls };
}

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9]);
const yes = { granted: async () => true, request: async () => true };

{
  const json = JSON.parse(read("public/config.json"));
  check("config.json matches DEFAULT_CONFIG: startPage", same(json.startPage, DEFAULT_CONFIG.startPage));
  check("config.json matches DEFAULT_CONFIG: extension, queue gap", same(json.extension, DEFAULT_CONFIG.extension) && json.ui.videoPlayer.queueGapMs === DEFAULT_CONFIG.ui.videoPlayer.queueGapMs);
}

// ---- shortcut addresses ------------------------------------------------------------
{
  const ok = [
    ["https://www.bahn.de", "https://www.bahn.de/"],
    ["www.bahn.de", "https://www.bahn.de/"],
    ["  bahn.de/fahrplan?x=1  ", "https://bahn.de/fahrplan?x=1"],
    ["HTTPS://Bahn.DE/", "https://bahn.de/"],
    ["example.org:8443/x", "https://example.org:8443/x"],
    ["https://müller.de/", "https://xn--mller-kva.de/"],
  ];
  for (const [raw, url] of ok) check(`address ok: ${raw}`, same(S.checkShortcutUrl(raw), { ok: true, url }), S.checkShortcutUrl(raw));
  const bad = [
    ["", "noUrl"], ["   ", "noUrl"],
    ["http://bahn.de", "notHttps"],
    ["javascript:alert(1)", "notHttps"], ["JavaScript:alert(1)//bahn.de", "notHttps"], [" \tjavascript:alert(1)", "notHttps"],
    ["java\nscript:alert(1)", "badUrl"],
    ["data:text/html,<script>alert(1)</script>", "notHttps"],
    ["file:///etc/passwd", "notHttps"], ["about:config", "notHttps"], ["blob:https://a.b/x", "notHttps"],
    ["moz-extension://abc/dashboard.html", "notHttps"], ["view-source:https://a.b", "notHttps"],
    ["https://bahn.de@evil.example/", "badUrl"], ["https://user:pw@bahn.de/", "badUrl"], ["bahn.de@evil.example", "badUrl"],
    ["https://", "badUrl"], ["https://localhost/", "badUrl"], ["bahn", "badUrl"], ["zwei wörter.de", "badUrl"],
    [`https://a.example/${"x".repeat(3000)}`, "tooLong"],
  ];
  for (const [raw, problem] of bad) {
    const r = S.checkShortcutUrl(raw);
    check(`address refused: ${raw.slice(0, 50)}`, !r.ok && r.problem === problem, r);
  }
}

// ---- shortcut store ------------------------------------------------------------------
{
  const storage = memStorage();
  const store = new ShortcutStore(storage);
  check("no shortcuts at first", same(await store.list(), []));
  const a = await store.add({ label: "  Die ‮ Bahn ", url: "bahn.de", symbol: "🚆" });
  check("add: tidied label, https address, symbol", a.ok && same(a.list.map(({ id, ...s }) => s), [{ label: "Die Bahn", url: "https://bahn.de/", symbol: "🚆" }]), a);
  const b = await store.add({ label: "Wikipedia – die freie Enzyklopädie", url: "https://de.wikipedia.org/" });
  check("add: a long label is cut to the limit", b.ok && [...b.list[1].label].length <= getConfig().startPage.shortcuts.maxLabelChars, b.list?.[1]);
  const c = await store.add({ label: "ZDF", url: "https://www.zdf.de/" });
  check("refused: duplicate", (await store.add({ label: "x", url: "https://bahn.de" })).problem === "duplicate");
  check("refused: no label", (await store.add({ label: " ​ ", url: "https://a.example" })).problem === "noLabel");
  check("refused: script address", (await store.add({ label: "x", url: "javascript:alert(1)" })).problem === "notHttps");
  check("refusals store nothing", (await store.list()).length === 3);

  const order = async () => (await store.list()).map((s) => s.id);
  await store.move(c.id, 0);
  check("move to the front", same(await order(), [c.id, a.id, b.id]));
  await store.move(c.id, 99);
  check("move past the end is clamped", same(await order(), [a.id, b.id, c.id]));
  check("move of an unknown id", (await store.move("nope", 0)).problem === "gone");

  const icon = I.toImageDataUrl(PNG, 100);
  await store.setIcon(a.id, "https://bahn.de/", icon);
  check("icon attached", (await store.list())[0].icon === icon);
  check("icon for an address that changed meanwhile is dropped", (await store.setIcon(a.id, "https://other.example/", icon)).problem === "gone");
  await store.update(a.id, { label: "Bahn", url: "https://bahn.de/reise" });
  check("update keeps the icon on the same site, drops the symbol", same((await store.list())[0], { id: a.id, label: "Bahn", url: "https://bahn.de/reise", icon }), (await store.list())[0]);
  await store.update(a.id, { label: "Bus", url: "https://bus.example/" });
  check("update to another site drops the icon", !("icon" in (await store.list())[0]));
  check("update may keep its own address", (await store.update(a.id, { label: "Bus 2", url: "https://bus.example/" })).ok);
  check("update to another entry's address refused", (await store.update(a.id, { label: "x", url: "https://www.zdf.de/" })).problem === "duplicate");
  await store.remove(b.id);
  check("remove", same(await order(), [a.id, c.id]));
  check("remove twice", (await store.remove(b.id)).problem === "gone");

  // Clicks in quick succession: none lost, limit held.
  const max = getConfig().startPage.shortcuts.maxShortcuts;
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => store.add({ label: `S${i}`, url: `https://s${i}.example/` })));
  check("never more than maxShortcuts", (await store.list()).length === max);
  check("the rest is refused as full", results.filter((r) => r.problem === "full").length === 12 - (max - 2));
  check("ids are unique", new Set(await order()).size === max);

  await storage.set("PROFILE", "shortcuts", [{ id: "x", label: "x", url: "javascript:alert(1)" }], 1);
  check("a tampered stored list isn't used", same(await store.list(), []));
}
check("symbol: the label's first character", S.symbolOf({ label: "über uns" }) === "Ü" && S.symbolOf({ label: "👩‍🚒 Wache" }) === "👩‍🚒");

// ---- pictures as data URLs, site icons -----------------------------------------------------
{
  check("sniff: png / jpeg", I.sniffImageType(PNG) === "image/png" && I.sniffImageType(JPG) === "image/jpeg");
  check("sniff: svg and html aren't pictures", ["<svg xmlns='http://www.w3.org/2000/svg'/>", "<!doctype html>"].every((t) => I.sniffImageType(new TextEncoder().encode(t)) === null));
  check("too large: null", I.toImageDataUrl(new Uint8Array(200).fill(1).map((x, i) => PNG[i] ?? x), 100) === null);
  const data = I.toImageDataUrl(PNG, 100);
  check("data URL accepted", I.isImageDataUrl(data, 100));
  for (const v of ["data:image/svg+xml;base64,PHN2Zy8+", "data:text/html;base64,PGI+", 'data:image/png;base64,AA" onerror="x', "https://a.example/x.png", 5, `data:image/png;base64,${"A".repeat(1000)}`]) {
    check(`data URL refused: ${String(v).slice(0, 40)}`, !I.isImageDataUrl(v, 100));
  }
  const html = `<head><link rel="shortcut icon" href="/s.ico"><link rel=icon sizes="96x96" href="/i96.png?a=1&amp;b=2"><link rel="icon" type="image/svg+xml" href="/i.svg">
    <link rel="apple-touch-icon" href="https://static.zdf.de/t.png"><link rel="icon" sizes="96x96" href="https://cdn.tracker.example/i.png"><link rel="stylesheet" href="/x.css">`;
  check("icon candidates: the site's own, near 96 px first, favicon.ico last", same(iconCandidates(html, "https://www.zdf.de/a/b"), ["https://www.zdf.de/i96.png?a=1&b=2", "https://www.zdf.de/s.ico", "https://www.zdf.de/favicon.ico"]), iconCandidates(html, "https://www.zdf.de/a/b"));
  check("icon candidates: http base falls away", iconCandidates('<link rel="icon" href="/a.png">', "nonsense").length === 0);

  const net = fakeNet(memStorage(), (url) => (url.endsWith("/favicon.ico") ? { body: PNG } : url.endsWith(".png") ? { status: 404 } : { body: '<link rel="icon" href="/a.png"></head>' }));
  check("fetchSiteIcon falls back to favicon.ico", (await fetchSiteIcon(net.net, "https://zdf.de/")) === data, net.urls);
  check("…asking only the site itself", net.urls.every((u) => u.startsWith("https://zdf.de/")));
  const down = fakeNet(memStorage(), () => new TypeError("offline"));
  check("fetchSiteIcon: site down → null", (await fetchSiteIcon(down.net, "https://zdf.de/")) === null);
}
{
  // The fetch backend's bounded byte reads, on real Response objects.
  const realFetch = globalThis.fetch;
  let cancelled = false;
  globalThis.fetch = async () => new Response(new ReadableStream({
    pull: (c) => c.enqueue(new Uint8Array(10).fill(7)),
    cancel: () => void (cancelled = true),
  }));
  const res = await new FetchNetBackend().request({ url: "https://a.example/", maxBytes: 25, responseType: "bytes" });
  check("bytes(): stops at maxBytes and cancels the download", (await res.bytes()).length === 25 && cancelled);
  globalThis.fetch = realFetch;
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
  check("places: no match", same(O.parsePlaces({ generationtime_ms: 0.08 }), []));
  check("places: junk entries skipped", same(O.parsePlaces({ results: [null, { name: "X" }, { name: "Y", latitude: 200, longitude: 0 }, { name: "‮", latitude: 1, longitude: 1 }] }), []));
  for (const bad of [null, [], { ...found[0], lat: 51.96 }, { ...found[0], lat: NaN }, { ...found[0], lon: 181 }, { ...found[0], name: "" }, { ...found[0], exact: 1 }]) {
    check(`stored place refused: ${JSON.stringify(bad)?.slice(0, 60)}`, !W.isWeatherPlace(bad));
  }

  const report = O.parseForecast(forecast);
  check("forecast: 72 hours, 3 days", report.hours.length === 72 && report.days.length === 3);
  check("forecast: a day", same(report.days[0], { start: 1798153200000, min: 10, max: 12, condition: "drizzle", precipitation: 1 }), report.days[0]);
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
  const codes = { 0: "clear", 2: "partlyCloudy", 3: "cloudy", 45: "fog", 53: "drizzle", 63: "rain", 67: "sleet", 73: "snow", 77: "snow", 81: "showers", 86: "snow", 95: "thunderstorm" };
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
    mode === "down" ? new TypeError("offline") : mode === 429 ? { status: 429 } : { body: url.includes("geocoding") ? places : forecast });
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
  mode = "down";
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

// ---- daily clip -------------------------------------------------------------------------------------
const [ts100, ts20] = getConfig().startPage.dailyClip.clips;
const feed100 = fixture("tagesschau-100s.podcast.xml");
const feed20 = fixture("tagesschau-20h.podcast.xml");
{
  const clip = parsePodcast(feed100, ts100);
  check("100 Sekunden: parsed", clip && clip.title === "tagesschau in 100 Sekunden" && clip.durationSec === 151 && clip.publishedAt === Date.parse("2026-12-25T19:30:00Z"), clip);
  check("100 Sekunden: the feed's mp4, playable by the player as it is", clip.video.kind === "file" && clip.video.src.endsWith(".webxl.h264.mp4") && revalidate(clip.video)?.src === clip.video.src);
  check("100 Sekunden: a small still, not 3000 px", clip.poster.endsWith("?width=512"), clip.poster);
  check("100 Sekunden: links the edition's page", clip.sourceUrl === "https://www.tagesschau.de/tagesschau_in_100_sekunden/video-1706868.html");
  const evening = parsePodcast(feed20, ts20);
  check("20 Uhr: the newest of several", evening?.title === "tagesschau 20:00 Uhr, 25.12.2026" && evening.durationSec === 534, evening);
  check("20 Uhr: entities in the still's address decoded", !evening.poster.includes("&amp;") && new URL(evening.poster).searchParams.get("width") === "512");
  check("order in the feed doesn't matter", parsePodcast(feed20.replace("25 Dec 2026 20:00", "01 Dec 2026 20:00"), ts20)?.title === "tagesschau 20:00 Uhr, 24.12.2026");
  check("another programme's title isn't taken", parsePodcast(feed20, ts100) === null);
  check("a feed cut off mid-entry keeps the complete ones", parsePodcast(feed20.slice(0, feed20.lastIndexOf("</item>") - 50), ts20)?.durationSec === 534);
  check("not a feed at all", parsePodcast("<html>Wartung</html>", ts100) === null && parsePodcast("", ts100) === null);
  const file = clip.video.src;
  for (const src of ["http://a.example/x.mp4", "javascript:alert(1)", "https://a.example/x.m3u8", ""]) {
    check(`enclosure refused: ${src}`, parsePodcast(feed100.replace(file, src).replace('type="video/mp4"', 'type="x"'), ts100) === null);
  }
  check("markup in a title stays text", parsePodcast(feed100.replace("<item>\n      <title>tagesschau in 100 Sekunden", "<item>\n      <title>tagesschau in 100 Sekunden &lt;img src=x&gt;"), ts100)?.title === "tagesschau in 100 Sekunden <img src=x>");
  check("a bad page link falls back to the programme's page", parsePodcast(feed100.replace("<link>https://www.tagesschau.de/tagesschau_in_100_sekunden/video", "<link>javascript:video"), ts100)?.sourceUrl === ts100.homeUrl);

  const item = C.clipAsNewsItem(clip);
  check("as a player item: a video without topics or post", item.kind === "video" && item.video === clip.video && item.topics.length === 0 && item.postUrl === null);
  check("offered when stories of the outlet are on the wall", C.clipsToOffer({ outletDomains: ["news.example", "tagesschau.de"] })[0] === ts100);
  check("offered when its account is followed", C.clipsToOffer({ accts: ["@tagesschau@ARD.social"] })[0] === ts100);
  check("not offered otherwise", C.clipsToOffer({ outletDomains: ["nottagesschau.de", "zdf.de"] }).length === 0);
}
{
  const cfg = getConfig().startPage.dailyClip;
  check("config: far below 60 requests an hour", cfg.minRefreshMs >= 15 * 60_000 && cfg.negativeCacheTtlMs >= 10 * 60_000);
  let now = Date.parse("2026-12-25T20:00:00Z");
  let mode = "ok";
  const storage = memStorage();
  const { net, urls } = fakeNet(storage, (url) =>
    mode === "down" ? { status: 503 } : url.includes("images.tagesschau") ? { body: JPG } : { body: url === ts20.feedUrl ? feed20 : feed100 });
  const services = createStartPageServices({ net, storage, now: () => now, locationConsent: yes });
  const { clip } = services;
  const evidence = { outletDomains: ["tagesschau.de"] };

  check("offered, not fetched", (await clip.offered(evidence)).length === 2 && (await clip.current()) === null);
  await services.refresh();
  check("not chosen: a refresh makes no request", urls.length === 0);
  await clip.choose(ts100.id);
  check("choosing reads the feed and the still", same(urls.length, 2) && urls[0] === ts100.feedUrl && urls[1].includes("width=512"), urls);
  check("the still comes as data", (await clip.current()).posterData === I.toImageDataUrl(JPG, 100));
  check("chosen: no longer offered", (await clip.offered(evidence)).length === 0);
  now += cfg.minRefreshMs - 1;
  await services.refresh();
  check("not due: no request", urls.length === 2);
  now += 1;
  await services.refresh();
  check("due: only the feed, the same still isn't loaded again", urls.length === 3 && (await clip.current()).posterData !== null);
  mode = "down";
  now += cfg.minRefreshMs;
  await services.refresh();
  check("server trouble: the last edition stays", urls.length === 4 && (await clip.current()) !== null);
  now += cfg.negativeCacheTtlMs - 1;
  await services.refresh();
  check("…and it isn't asked again at once", urls.length === 4);
  now = Date.parse("2026-12-25T19:30:00Z") + cfg.maxAgeMs + 1;
  check("an old edition is no longer shown", (await clip.current()) === null);
  mode = "ok";
  now = Date.parse("2026-12-25T21:00:00Z");
  await clip.choose(ts20.id);
  check("changing the clip fetches the other one", (await clip.current())?.clipId === ts20.id);
  await clip.choose(null);
  const n = urls.length;
  now += 24 * HOUR;
  await services.refresh();
  check("off: nothing shown, asked or offered", urls.length === n && (await clip.current()) === null && (await clip.offered(evidence)).length === 0);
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
  check("cycle: weather and clip are stored before the other tabs are told", same(order, ["extras", "posted"]), order);
  order.length = 0;
  let threw = false;
  await runRefreshCycle(deps(async () => { throw new Error("instance down"); }), wall).catch(() => (threw = true));
  check("cycle: they are refreshed even when the news fail (and the failure is reported)", threw && same(order, ["extras"]), order);
}

// ---- small settings, setup state, export ---------------------------------------------------------------------
{
  const storage = memStorage();
  const prefs = new StartPagePrefs(storage);
  check("defaults", (await prefs.readerView()) === true && (await prefs.simpleMode()) === false && (await prefs.helperName()) === "" && (await prefs.dailyClip()) === null && (await prefs.weatherPlace()) === null);
  await prefs.setReaderView(false);
  await prefs.setSimpleMode(true);
  check("helper name tidied", (await prefs.setHelperName("  Anna\n Lena‮ ")) === "Anna Lena" && (await prefs.helperName()) === "Anna Lena");
  await prefs.setDailyClip("tagesschau100");
  await prefs.setWeatherPlace({ name: "Münster", region: "", lat: 52, lon: 7.6 });
  await new ShortcutStore(storage).add({ label: "Bahn", url: "bahn.de" });
  check("round trip", (await prefs.readerView()) === false && (await prefs.simpleMode()) === true && (await prefs.dailyClip()) === "tagesschau100");

  const setup = new SetupStore(storage);
  let p = await setup.progress();
  check("setup: everything open", p.settled === 0 && p.total === SETUP_STEPS.length && p.next === "signedIn");
  await Promise.all([setup.mark("signedIn"), setup.mark("sources"), setup.mark("town", "skipped"), setup.mark("shortcuts")]);
  p = await setup.progress();
  check("setup: done and skipped both settle a step", p.settled === 4 && p.next === "primarySources" && p.steps[2].state === "skipped", p);
  await setup.mark("shortcuts", "open");
  check("setup: a step can be taken back", (await setup.progress()).next === "shortcuts");
  await setup.resetAccountSteps();
  check("setup: signing out reopens the account's steps only", same((await setup.progress()).steps.filter((s) => s.state !== "open").map((s) => s.step), ["town"]));
  for (const step of SETUP_STEPS) await setup.mark(step);
  check("setup: finished", (await setup.progress()).next === null);

  const transfer = new ProfileTransfer(storage);
  const { text } = await transfer.exportFile();
  const file = JSON.parse(text);
  check("exported: the choices, not the setup state", same(Object.keys(file.entries).sort(), ["dailyClip", "helperName", "readerView", "shortcuts", "simpleMode", "weatherPlace"]), Object.keys(file.entries));
  const other = memStorage();
  await new SetupStore(other).mark("signedIn");
  const plan = transfer.parse(text);
  await new ProfileTransfer(other).apply(plan.plan);
  const moved = new StartPagePrefs(other);
  check("imported on another computer", (await moved.helperName()) === "Anna Lena" && (await moved.weatherPlace()).name === "Münster" && (await new ShortcutStore(other).list())[0].label === "Bahn");
  check("…whose own setup state stays", (await new SetupStore(other).progress()).settled === 1);
  const evil = [
    ["shortcuts", [{ id: "a", label: "x", url: "javascript:alert(1)" }]],
    ["shortcuts", [{ id: "a", label: "x", url: "http://a.example/" }]],
    ["shortcuts", [{ id: "a", label: "x", url: "https://a.example/", icon: "https://tracker.example/i.png" }]],
    ["shortcuts", [{ id: "a", label: "x", url: "https://a.example/", onclick: "x" }]],
    ["shortcuts", Array.from({ length: 20 }, (_, i) => ({ id: `a${i}`, label: "x", url: `https://a${i}.example/` }))],
    ["shortcuts", { length: 0 }],
    ["weatherPlace", { name: "X", region: "", lat: 51.96236, lon: 7.62571 }],
    ["helperName", "x".repeat(500)],
    ["helperName", ""],
    ["dailyClip", { id: "x" }],
    ["simpleMode", 1],
  ];
  for (const [key, value] of evil) {
    const r = transfer.parse(JSON.stringify({ ...file, entries: { ...file.entries, [key]: { rev: 1, value } } }));
    check(`import refused: ${key} ${JSON.stringify(value).slice(0, 60)}`, !r.ok && r.problem === "damaged", r);
  }
  const unknown = transfer.parse(JSON.stringify({ ...file, entries: { dailyClip: { rev: 1, value: "someFutureClip" } } }));
  check("a clip this version doesn't have: file accepted…", unknown.ok);
  await new ProfileTransfer(other).apply(unknown.plan);
  check("…and nothing chosen", (await moved.dailyClip()) === null);
}

// ---- plain messages -----------------------------------------------------------------------------------------------
{
  globalThis.__APP_STRINGS__ = { "en-US": JSON.parse(read("public/lang/en-US.json")), "de-DE": JSON.parse(read("public/lang/de-DE.json")) };
  const at = (day, h, m = 0) => new Date(2026, 11, day, h, m).getTime();
  const now = at(25, 10);
  const base = { error: null, offline: false, signedIn: true, lastRefreshAt: at(25, 9, 50), now, helperName: "Anna", instance: "mastodon.social" };
  const text = (over) => P.plainStatus({ ...base, ...over })?.text ?? null;

  await L.loadStrings("de-DE");
  const cases = [
    ["all is well", {}, null],
    ["token rejected", { error: "auth", lastRefreshAt: at(24, 17, 25) }, "Seit gestern 17 Uhr kommen keine neuen Nachrichten. Bitte sagen Sie Anna Bescheid."],
    ["token rejected, no helper named", { error: "auth", lastRefreshAt: at(24, 17), helperName: "" }, "Seit gestern 17 Uhr kommen keine neuen Nachrichten. Bitte sagen Sie der Person Bescheid, die diese Seite eingerichtet hat."],
    ["signed out, never refreshed", { signedIn: false, lastRefreshAt: null }, "Im Moment kommen keine neuen Nachrichten. Bitte sagen Sie Anna Bescheid."],
    ["offline", { offline: true, lastRefreshAt: at(24, 20) }, "Keine Internetverbindung. Sie sehen die Ausgabe von gestern Abend."],
    ["offline beats a rejected token", { offline: true, error: "auth", lastRefreshAt: at(25, 8) }, "Keine Internetverbindung. Sie sehen die Ausgabe von heute Morgen."],
    ["offline with nothing saved", { offline: true, lastRefreshAt: null }, "Keine Internetverbindung. Sobald sie wieder da ist, kommen die Nachrichten von selbst."],
    ["offline since Monday", { offline: true, lastRefreshAt: at(21, 20) }, "Keine Internetverbindung. Sie sehen die Ausgabe von Montag."],
    ["offline for weeks", { offline: true, lastRefreshAt: at(3, 20) }, "Keine Internetverbindung. Sie sehen die Ausgabe vom 3. Dezember."],
    ["a short hiccup isn't mentioned", { error: "server", lastRefreshAt: at(25, 9) }, null],
    ["server trouble for hours", { error: "timeout", lastRefreshAt: at(25, 6) }, "Seit heute 6 Uhr kommen keine neuen Nachrichten. Die Seite versucht es von selbst weiter."],
    ["server trouble for days", { error: "network", lastRefreshAt: at(21, 8) }, "Seit Montag 8 Uhr kommen keine neuen Nachrichten. Bitte sagen Sie Anna Bescheid."],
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
  check("the technical message and action stay available", t.situation === "askHelper" && t.technical.action === "signIn" && t.technical.text.includes("mastodon.social"), t);
  check("signed out: the action is signing in", P.plainStatus({ ...base, signedIn: false }).technical.action === "signIn");
  const kinds = ["auth", "signIn", "network", "timeout", "server", "rateLimited", "notFound", "rejected", "unknown"];
  check("every error kind has words after a day", kinds.every((error) => text({ error, lastRefreshAt: at(23, 9) })?.includes("Anna")));
  check("no technical words for the reader", kinds.every((error) => !/server|token|mastodon|http/i.test(text({ error, lastRefreshAt: at(23, 9) }))));

  await L.loadStrings("en-US");
  const en = (over) => text(over)?.replace(/ /g, " ");
  check("plain (en): rejected", en({ error: "auth", lastRefreshAt: at(24, 17) }) === "There have been no new stories since 5 PM yesterday. Please let Anna know.", en({ error: "auth", lastRefreshAt: at(24, 17) }));
  check("plain (en): offline", en({ offline: true, lastRefreshAt: at(24, 20) }) === "No internet connection. You are seeing yesterday evening's edition.");
}

if (failures.length) {
  console.error(`start page: ${failures.length} failed, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`start page tests: ${passed} checks passed`);

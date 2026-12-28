/**
 * Check the Firefox build's background refresh in a real Firefox, against a
 * stubbed Mastodon instance — the counterpart of verify-firefox.mjs (same
 * headless, throwaway-profile setup; read its header).
 *
 *   make extension
 *   node --experimental-websocket scripts/dev/verify-bg-firefox.mjs --firefox /path/to/firefox [--out dir]
 *
 * The stub is a local HTTPS server (self-signed; the test session accepts it)
 * standing in for both the instance (`127.0.0.1:<port>` is the signed-in
 * instance) and the news sites its link cards point at (served pages carry
 * `og:title` "Fresh story N …", so a story titled that proves the article page
 * was fetched and parsed — the enricher's `DOMParser` — in the background).
 *
 * The add-on is a **copy** of dist-ext/firefox with shorter timings in its
 * config.json (interval 60 s, alarms seconds apart) — dist-ext/firefox and
 * public/config.json are never touched, so nothing short can ship.
 *
 * Checks:
 *   alarm       with no dashboard tab open, an alarm fires and the background
 *               fetches the timeline and the article pages
 *   paint       a new tab then has an edition of the fresh news (titles from the
 *               parsed article pages), makes no request of its own and doesn't even
 *               open the packaged topic dictionary (which its own refresh does)
 *   bgFirst     while the background holds the refresh lock (slow stub), a new
 *               tab with the refresh due makes no request; it merges the
 *               background's broadcast when that finishes, and offers the news
 *   tabFirst    while a tab refreshes (slow stub), an alarm fires: the
 *               background makes no request — never two refreshes at once
 *   keepAlive   a background run longer than Firefox's 30 s event-page idle
 *               timeout still completes and commits
 *   (`--no-keepalive` is the control for keepAlive: without the keep-alive
 *   calls Firefox suspends the event page mid-run and nothing is committed.)
 *   disabled    with "Keep news up to date in the background" off, a due alarm
 *               makes no request
 *   signOut     signing out with "delete my settings" while the background is
 *               fetching: it asks for nothing more and writes nothing back
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync, cpSync, rmSync, mkdtempSync } from "node:fs";
import { createServer } from "node:https";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { launchFirefox, sleep } from "./marionette.mjs";
import { REV, item, name } from "./front-page.fixtures.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const binary = opt("firefox", process.env.FIREFOX);
const outDir = opt("out", join(tmpdir(), "fedi-verify-bg-firefox"));
if (!binary) {
  console.error("usage: verify-bg-firefox.mjs --firefox /path/to/firefox [--out dir]");
  process.exit(2);
}
const builtDir = join(root, "dist-ext/firefox");
if (!existsSync(join(builtDir, "manifest.json"))) {
  console.error("no dist-ext/firefox — run `make extension` first");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

let failed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failed++;
}

// ---- the add-on copy with short timings -----------------------------------------

const work = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "fedi-bg-"));
const extDir = join(work, "ext");
cpSync(builtDir, extDir, { recursive: true });
const INTERVAL_MS = 60_000;
{
  const cfg = JSON.parse(readFileSync(join(extDir, "config.json"), "utf8"));
  cfg.progressive.REFRESH_INTERVAL_MS = INTERVAL_MS;
  Object.assign(cfg.refresh.background, {
    minIntervalMs: INTERVAL_MS,
    alarmPeriodMinutes: 0.25,
    minAlarmDelayMs: 3000,
    startupDelayMinutes: 0.05,
    // `--no-keepalive` (control): no keep-alive call within a run — expect keepAlive to fail.
    keepAliveMs: args.includes("--no-keepalive") ? 3_600_000 : 5000,
  });
  writeFileSync(join(extDir, "config.json"), JSON.stringify(cfg, null, 2));
}
if (args.includes("--verbose")) {
  // Diagnostics: the copy's background logs at every level (console.json in --out).
  const bgFile = join(extDir, "background.js");
  writeFileSync(bgFile, readFileSync(bgFile, "utf8").replace("DEFAULT_CONFIG.logging.minLevel", "0"));
}
// What the page reads with `fetch`, its own packaged files too: no browser tool reports those.
writeFileSync(join(extDir, "probe.js"), 'const real = window.fetch; window.fetch = (what, ...rest) => { const all = JSON.parse(document.documentElement.dataset.fetched ?? "[]"); document.documentElement.dataset.fetched = JSON.stringify([...all, String(what?.url ?? what)]); return real(what, ...rest); };');
for (const shell of ["dashboard.html", "newtab.html"].map((name) => join(extDir, name))) {
  writeFileSync(shell, readFileSync(shell, "utf8").replace("<script", '<script src="probe.js"></script><script'));
}
const manifest = JSON.parse(readFileSync(join(extDir, "manifest.json"), "utf8"));
const ID = manifest.browser_specific_settings.gecko.id;
const UUID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
/** Any page of the add-on; and the one new tabs show. */
const OWN = `moz-extension://${UUID}/`;
const NEW = `${OWN}newtab.html`;
const ALARM = "fedi-news:refresh";

// ---- the stub instance + news sites ---------------------------------------------

execFileSync("openssl", [
  "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
  "-keyout", join(work, "key.pem"), "-out", join(work, "cert.pem"),
], { stdio: "ignore" });

const stub = {
  timeline: [],
  log: [], // { path, start, end }
  timelineDelayMs: 0,
  inFlight: 0,
  maxInFlight: 0,
};
let PORT = 0;
let INSTANCE = "";
const status = (id) => ({
  id: String(id),
  uri: `https://${INSTANCE}/users/n/statuses/${id}`,
  url: `https://${INSTANCE}/@n/${id}`,
  created_at: new Date(Date.now() - (10_000 - id % 1000) * 1000).toISOString().replace(/\d\d\d\dZ$/, "000Z"),
  content: "<p>news</p>",
  favourites_count: id > 9008 ? 40 : 3 + (id % 5), // the later ones matter enough to be offered
  reblogs_count: 1,
  card: {
    type: "link",
    url: `https://127.0.0.${2 + (id % 7)}:${PORT}/article/${id}`, // seven outlets: one alone may not fill an edition
    title: `Card ${id}`,
    description: "card description",
    image: null,
    provider_name: "",
  },
  tags: [],
  reblog: null,
  media_attachments: [],
  account: { id: "7", acct: "news", display_name: "News", url: "", followers_count: 1000 },
});
const addStatuses = (from, to) => {
  for (let id = from; id <= to; id++) stub.timeline.push(status(id));
};

const tls = { key: readFileSync(join(work, "key.pem")), cert: readFileSync(join(work, "cert.pem")) };
const answer = async (req, res) => {
    const u = new URL(req.url, `https://${INSTANCE}`);
    const entry = { path: u.pathname, start: Date.now(), end: 0 };
    stub.log.push(entry);
    const done = (code, type, body) => {
      entry.end = Date.now();
      res.writeHead(code, { "content-type": type, "access-control-allow-origin": "*" });
      res.end(body);
    };
    if (u.pathname === "/api/v1/timelines/home") {
      stub.inFlight++;
      stub.maxInFlight = Math.max(stub.maxInFlight, stub.inFlight);
      if (stub.timelineDelayMs) await sleep(stub.timelineDelayMs);
      stub.inFlight--;
      const since = u.searchParams.get("since_id");
      const max = u.searchParams.get("max_id");
      const out = stub.timeline
        .filter((s) => (!since || +s.id > +since) && (!max || +s.id < +max))
        .sort((a, b) => +b.id - +a.id)
        .slice(0, Number(u.searchParams.get("limit") || 40));
      return done(200, "application/json", JSON.stringify(out));
    }
    const sm = u.pathname.match(/^\/api\/v1\/statuses\/(\d+)$/);
    if (sm) {
      const s = stub.timeline.find((x) => x.id === sm[1]);
      return s ? done(200, "application/json", JSON.stringify(s)) : done(404, "application/json", "{}");
    }
    const am = u.pathname.match(/^\/article\/(\d+)$/);
    if (am) {
      return done(
        200,
        "text/html; charset=utf-8",
        `<!doctype html><html><head><meta property="og:type" content="article">
         <meta property="og:title" content="Fresh story ${am[1]}: ${name(am[1], 0)} moves to ${name(am[1], 1)}">
         <meta property="og:description" content="${name(am[1], 2)} and ${name(am[1], 3)} have agreed on ${name(am[1], 4)}.">
         <script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "NewsArticle", datePublished: new Date().toISOString(), articleSection: ["Ausland", "Wirtschaft", "Sport"][am[1] % 3] })}</script>
         <title>Fresh story ${am[1]}: ${name(am[1], 0)} moves to ${name(am[1], 1)}</title></head><body><p>Body</p></body></html>`,
      );
    }
    return done(404, "text/plain", "not found");
};
const servers = [];
for (let n = 1; n <= 8; n++) {
  const server = createServer(tls, answer); // the instance, then the seven outlets, all on this machine
  await new Promise((r) => server.listen(PORT, `127.0.0.${n}`, r));
  PORT = server.address().port;
  servers.push(server);
}
INSTANCE = `127.0.0.1:${PORT}`;
const timelineReqs = (since) => stub.log.filter((l) => l.path === "/api/v1/timelines/home" && l.start >= since);
const anyReqs = (since) => stub.log.filter((l) => l.start >= since);

// ---- browser ----------------------------------------------------------------------

const ff = await launchFirefox({
  binary,
  prefs: {
    "extensions.webextensions.uuids": JSON.stringify({ [ID]: UUID }),
    "intl.accept_languages": "en-US, en",
    "network.lna.enabled": false,
    "media.volume_scale": "0.0", // never make a sound
  },
});
const { marionette: m } = ff;
console.log(`Firefox ${ff.version}, add-on ${ID} ${manifest.version}, stub instance ${INSTANCE}`);

const chrome = async (script, a = []) => {
  await m.context("chrome");
  return m.exec(script, a);
};
const waitFor = async (fn, ms = 10_000, every = 250) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await sleep(every);
  }
};
const tabUrls = () => chrome("return gBrowser.tabs.map(t => t.linkedBrowser.currentURI.spec)");
const dashboardTabs = async () => (await tabUrls()).filter((u) => u.startsWith(OWN)).length;
/** Close every dashboard tab (an about:blank tab keeps the window open). */
const closeDashboards = async () => {
  await chrome(`
    gBrowser.addTab("about:blank", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    for (const t of [...gBrowser.tabs]) if (t.linkedBrowser.currentURI.spec.startsWith(${JSON.stringify(OWN)})) gBrowser.removeTab(t);
    gBrowser.selectedTab = gBrowser.tabs[gBrowser.tabs.length - 1];`);
  await sleep(300);
};
const openNewTab = async () => {
  await chrome("BrowserCommands.openTab();");
  await waitFor(async () => (await chrome("return gBrowser.selectedBrowser.currentURI.spec")) === NEW, 5000);
  await m.context("content");
  const handles = (await m.send("WebDriver:GetWindowHandles")).reverse();
  for (const h of handles) {
    await m.send("WebDriver:SwitchToWindow", { handle: h });
    if ((await m.exec("return location.href")).startsWith(NEW) && (await m.exec("return document.visibilityState")) === "visible") return h;
  }
  throw new Error("no visible dashboard tab");
};
const page = async (script, a = []) => {
  await m.context("content");
  return m.exec(script, a);
};
const shot = async (name) => {
  await m.context("content");
  const res = await m.send("WebDriver:TakeScreenshot", {});
  writeFileSync(join(outDir, `${name}.png`), Buffer.from(res.value, "base64"));
};
/** Run IndexedDB ops on the extension's CACHE/PROFILE store from a page of its origin. */
const idb = (db, op, key, value) =>
  page(
    `const [db, op, key, value] = arguments;
     return new Promise((resolve, reject) => {
       const req = indexedDB.open(db, 1);
       req.onupgradeneeded = () => req.result.createObjectStore("kv");
       req.onerror = () => reject(String(req.error));
       req.onsuccess = () => {
         const d = req.result;
         const tx = d.transaction("kv", op === "get" ? "readonly" : "readwrite");
         const r = op === "get" ? tx.objectStore("kv").get(key) : tx.objectStore("kv").put(value, key);
         tx.oncomplete = () => { d.close(); resolve(op === "get" ? r.result ?? null : "ok"); };
         tx.onerror = () => reject(String(tx.error));
       };
     });`,
    [db, op, key, value ?? null],
  );
/** The titles of the whole edition ("Fresh story N", "Card N", "Meldung N"), every view of it, from its stored page. */
const storyTitles = async () => {
  const stored = await idb("fedi-news-cache", "get", "edition");
  const shown = await page("return document.querySelectorAll('.story').length");
  const titles = (stored?.value.page.blocks ?? []).flatMap((b) => b.stories.map((s) => s.title));
  return shown ? titles.map((t) => (t.match(/(Fresh story|Card|Meldung) \d+/) ?? [""])[0]) : [];
};
/** What the bar offers: how many new stories, 0 for none. */
const offered = () => page("const b = document.querySelector('.update[data-state=new] .btn'); return b ? Number(b.getAttribute('aria-label').match(/\\d+/)[0]) : 0");

try {
  await chrome(`
    window.__fediMsgs = [];
    Services.console.registerListener({ observe(msg) {
      try {
        const e = msg.QueryInterface(Ci.nsIScriptError);
        window.__fediMsgs.push({ text: e.errorMessage, src: e.sourceName });
      } catch { window.__fediMsgs.push({ text: msg.message, src: "" }); }
    }});
    // console.* calls (the app's logger) arrive through the Console API storage.
    Services.obs.addObserver((subject) => {
      const e = subject.wrappedJSObject;
      const text = (e.arguments || []).map((a) => { try { return typeof a === "string" ? a : JSON.stringify(a); } catch { return String(a); } }).join(" ");
      window.__fediMsgs.push({ text: e.level + ": " + text, src: e.filename || "" });
    }, "console-api-log-event");`);
  // ---- install, sign in (seeded), no dashboard tab ------------------------------------
  console.log("\nsetup");
  const installed = await m.send("Addon:Install", { path: extDir, temporary: true });
  check("add-on installs (copy with short timings)", installed.value === ID);
  await waitFor(async () => (await dashboardTabs()) === 1, 5000);
  await openNewTab(); // a dashboard page to seed from (login screen: no requests)
  const tA = Date.now(); // once seeded a refresh is due: the alarm may come any time
  addStatuses(9001, 9008);
  const stale = Date.now() - 2 * 3600_000;
  const oldItems = Array.from({ length: 6 }, (_, i) => ({ ...item(i, { ageMin: 60 + i }), sharers: {}, claim: "news", imageUrl: null, popularity: 0.1, score: 0.01 }));
  await page(
    `return browser.storage.local.set({ instance: { rev: 1, value: arguments[0] }, accessToken: { rev: 1, value: "stub-token" } }).then(() => "ok")`,
    [INSTANCE],
  );
  await idb("fedi-news-cache", "put", "wallItems", { rev: REV.wallItems, value: oldItems });
  await idb("fedi-news-cache", "put", "lastFetchAt", { rev: 1, value: stale });
  await closeDashboards();
  check("no dashboard tab open", (await dashboardTabs()) === 0, (await tabUrls()).join(", "));

  // ---- alarm → background refresh -----------------------------------------------------
  console.log("\nalarm / paint");
  const fetched = await waitFor(() => anyReqs(tA).some((l) => l.path.startsWith("/article/")), 60_000, 500);
  await waitFor(async () => {
    const n = anyReqs(tA).length;
    await sleep(2500);
    return anyReqs(tA).length === n; // quiet: the run is over
  }, 30_000, 0);
  const bgReqs = anyReqs(tA);
  check(
    "an alarm fires with no tab open and the background fetches timeline + articles",
    fetched && timelineReqs(tA).length > 0 && (await dashboardTabs()) === 0,
    `${bgReqs.length} requests in ${Math.round((Date.now() - tA) / 1000)} s: ${[...new Set(bgReqs.map((l) => l.path.replace(/\d+/g, "N")))].join(", ")}`,
  );
  const tPaint = Date.now();
  await openNewTab();
  const titles = await waitFor(async () => {
    const t = await storyTitles();
    return t.length ? t : null;
  }, 5000);
  await sleep(2500);
  const fresh = (titles ?? []).filter((t) => t.startsWith("Fresh story"));
  check("a new tab has an edition of the news the background fetched", fresh.length === 8, `${fresh.length} "Fresh story" of ${titles?.length}`);
  check("…its titles come from the article pages (parsed in the background)", fresh.length > 0 && !(titles ?? []).some((t) => t.startsWith("Card")));
  check("…and the tab makes no request of its own", anyReqs(tPaint).length === 0, anyReqs(tPaint).map((l) => l.path).join(", "));
  const packaged = async () => JSON.parse(await page("return document.documentElement.dataset.fetched ?? '[]'")).filter((f) => !/^https?:/.test(f));
  const opened = await packaged();
  check("…nor does it read the topic dictionary", opened.some((f) => f.endsWith("config.json")) && !opened.some((f) => f.endsWith("topics.txt")), opened.join(", "));
  const last = await idb("fedi-news-cache", "get", "lastFetchAt");
  const cursor = await idb("fedi-news-cache", "get", "timelineCursor");
  check("…timestamp and delta cursor were written by the background", last?.value > tA && cursor?.value?.sinceId === "9008", `cursor ${cursor?.value?.sinceId}`);
  await shot("bg-paint");

  // ---- bgFirst: the background holds the lock, a due tab opens -----------------------
  console.log("\nbgFirst");
  addStatuses(9009, 9011);
  stub.timelineDelayMs = 8000;
  stub.maxInFlight = 0;
  await idb("fedi-news-cache", "put", "lastFetchAt", { rev: 1, value: Date.now() - 2 * INTERVAL_MS });
  await page(`browser.alarms.create(${JSON.stringify(ALARM)}, { when: Date.now() + 500 }); return 1;`);
  await closeDashboards();
  const tB = Date.now();
  const bgStarted = await waitFor(() => timelineReqs(tB).length > 0, 30_000);
  check("background started its run (timeline request in flight)", bgStarted && stub.inFlight === 1);
  const tB2 = Date.now();
  await openNewTab(); // refresh is due by the timestamp — but the lock is held
  await sleep(1500);
  const before = (await storyTitles()).join();
  check("a due tab opened meanwhile makes no timeline request", timelineReqs(tB2).length === 0, timelineReqs(tB2).map((l) => l.path).join(", "));
  const merged = await waitFor(async () => (await offered()) === 3, 25_000);
  await sleep(3000);
  const bState = await idb("fedi-news-cache", "get", "backgroundRefreshState");
  const bLast = await idb("fedi-news-cache", "get", "lastFetchAt");
  const bWall = await idb("fedi-news-cache", "get", "wallItems");
  check(
    "…it merges the background's broadcast when the run ends, and offers the three new stories",
    merged,
    `offered ${await offered()}; bg state ${JSON.stringify(bState?.value)}, ` +
      `committed ${bLast ? Math.round((bLast.value - tB) / 1000) : "?"} s after start, cached ${bWall?.value?.length}; ` +
      `requests ${anyReqs(tB).map((l) => l.path).join(" ")}`,
  );
  check("…one timeline request in flight at a time, from one run", stub.maxInFlight === 1 && timelineReqs(tB).length === 1, `${timelineReqs(tB).length} timeline requests`);
  check("…the edition on the page is still the same", before !== "" && (await storyTitles()).join() === before);
  await shot("bg-first-merged");
  await page("document.querySelector('.update .btn')?.click(); return 1;");
  check("…a click brings them", await waitFor(async () => [9009, 9010, 9011].every(((all) => (n) => all.includes(`Fresh story ${n}`))(await storyTitles())), 5000), (await storyTitles()).join(" / "));

  // ---- tabFirst: a tab refreshes, an alarm fires ---------------------------------------
  console.log("\ntabFirst");
  addStatuses(9012, 9013);
  stub.maxInFlight = 0;
  await idb("fedi-news-cache", "put", "lastFetchAt", { rev: 1, value: Date.now() - 2 * INTERVAL_MS });
  const tC = Date.now();
  await page("document.querySelector('.update .btn').click(); return 1;"); // "Check for news"
  const tabStarted = await waitFor(() => timelineReqs(tC).length > 0, 10_000);
  check("the tab started a refresh (timeline request in flight)", tabStarted);
  check("(control) that reads the topic dictionary, once", (await packaged()).filter((f) => f.endsWith("topics.txt")).length === 1, (await packaged()).join(", "));
  await page(`browser.alarms.create(${JSON.stringify(ALARM)}, { when: Date.now() + 200 }); return 1;`);
  await sleep(1500);
  const tabDone = await waitFor(() => stub.inFlight === 0, 20_000);
  await sleep(5000); // the background re-checks minAlarmDelayMs later: not due by then
  check("an alarm during the tab's refresh adds no request", tabDone && timelineReqs(tC).length === 1 && stub.maxInFlight === 1, `${timelineReqs(tC).length} timeline requests, max in flight ${stub.maxInFlight}`);
  stub.timelineDelayMs = 0;

  // ---- keepAlive: a run longer than the 30 s idle timeout ----------------------------
  console.log("\nkeepAlive");
  // 120 new statuses = three full timeline pages and an empty fourth, each page
  // answered after 12 s (under net.apiTimeoutMs): ~50 s of fetching in one run.
  addStatuses(9100, 9219);
  stub.timelineDelayMs = 12_000;
  await idb("fedi-news-cache", "put", "lastFetchAt", { rev: 1, value: Date.now() - 2 * INTERVAL_MS });
  await page(`browser.alarms.create(${JSON.stringify(ALARM)}, { when: Date.now() + 500 }); return 1;`);
  await closeDashboards();
  const tD = Date.now();
  await waitFor(() => timelineReqs(tD).length > 0, 30_000);
  await waitFor(() => timelineReqs(tD).length >= 4 && stub.inFlight === 0, 120_000, 1000);
  await waitFor(async () => {
    const n = anyReqs(tD).length;
    await sleep(3000);
    return anyReqs(tD).length === n;
  }, 60_000, 0);
  await openNewTab();
  const lastD = await idb("fedi-news-cache", "get", "lastFetchAt");
  const cursorD = await idb("fedi-news-cache", "get", "timelineCursor");
  const spanD = Math.round((Math.max(...anyReqs(tD).map((l) => l.end)) - tD) / 1000);
  check(
    "a ~50 s background run outlives the 30 s event-page idle timeout and commits",
    lastD?.value > tD + 35_000 && cursorD?.value?.sinceId === "9219",
    `${timelineReqs(tD).length} timeline pages + ${anyReqs(tD).length - timelineReqs(tD).length} other requests over ${spanD} s; ` +
      `committed ${Math.round((lastD?.value - tD) / 1000)} s after start, cursor ${cursorD?.value?.sinceId}`,
  );
  stub.timelineDelayMs = 0;

  // ---- disabled -------------------------------------------------------------------------
  console.log("\ndisabled");
  await idb("fedi-news-profile", "put", "backgroundRefresh", { rev: 1, value: false });
  await idb("fedi-news-cache", "put", "lastFetchAt", { rev: 1, value: Date.now() - 2 * INTERVAL_MS });
  await page(`browser.alarms.create(${JSON.stringify(ALARM)}, { when: Date.now() + 500 }); return 1;`);
  await closeDashboards();
  const tE = Date.now();
  await sleep(6000);
  check("setting off: a due alarm makes no request", anyReqs(tE).length === 0, anyReqs(tE).map((l) => l.path).join(", "));

  // The switch in Settings shows the stored value and writes it back.
  await openNewTab();
  await waitFor(() => page("return !!document.querySelector('#settings-btn')"), 5000);
  await page("document.querySelector('#settings-btn').click(); return 1;");
  const box = await waitFor(() => page("const b = document.querySelector('#settings-background'); return b ? { checked: b.checked, label: b.closest('label').textContent.trim() } : null"), 4000);
  check("Settings offers the switch, showing it off", box && box.checked === false, JSON.stringify(box));
  await shot("settings");
  await page("document.querySelector('#settings-background').click(); return 1;");
  await sleep(500);
  const stored = await idb("fedi-news-profile", "get", "backgroundRefresh");
  check("…turning it on is stored", stored?.value === true, JSON.stringify(stored));

  // ---- signOut, deleting everything, while the background is fetching --------------------
  console.log("\nsignOut");
  addStatuses(9300, 9310);
  for (const s of stub.timeline) s.tags = [{ name: "Secretinterest" }];
  stub.timelineDelayMs = 6000;
  await idb("fedi-news-cache", "put", "lastFetchAt", { rev: 1, value: Date.now() - 2 * INTERVAL_MS });
  await page(`browser.alarms.create(${JSON.stringify(ALARM)}, { when: Date.now() + 500 }); return 1;`);
  await closeDashboards();
  const tF = Date.now();
  check("the background is fetching", (await waitFor(() => stub.inFlight === 1, 30_000)) === true);
  await openNewTab();
  await waitFor(() => page("return !!document.querySelector('#logout-confirm')"), 4000);
  await page("document.querySelector('#settings-btn').click(); return 1;");
  await waitFor(() => page("return !!document.querySelector('#settings-logout')"), 5000);
  await page(`document.querySelector("#settings-logout").click();
    document.querySelector("#logout-delete").checked = true; document.querySelector("#logout-confirm").click(); return 1;`);
  check("the tab is back at the sign-in", await waitFor(() => page("return !!document.querySelector('#login-title')"), 4000));
  await waitFor(() => stub.inFlight === 0, 20_000);
  await sleep(4000);
  const after = anyReqs(tF).map((l) => l.path).filter((p) => p !== "/oauth/revoke" && p !== "/api/v1/lists" && !p.endsWith("/verify_credentials")); // the tab's own, for its settings
  check("…the background asks for nothing after its request in flight", after.length === 1, after.join(" "));
  const left = await page(`
    const keys = (db) => new Promise((resolve) => {
      const req = indexedDB.open(db, 1);
      req.onsuccess = () => {
        const all = req.result.transaction("kv").objectStore("kv").getAllKeys();
        all.onsuccess = () => { req.result.close(); resolve(all.result); };
      };
    });
    return Promise.all([keys("fedi-news-profile"), keys("fedi-news-cache"), browser.storage.local.get(null).then(Object.keys)]);`);
  // Of the profile only the mark stays that keeps other pages from writing the old one back.
  check("…and nothing of the account is written back", left[0].join() === "profileEpoch" && left[1].every((k) => k === "backgroundRefreshState" || k === "wallItems") && !((await idb("fedi-news-cache", "get", "wallItems"))?.value?.length > 0) && left[2].length === 0, JSON.stringify(left));
} catch (err) {
  console.log("  FAIL", err.stack ?? err);
  failed++;
} finally {
  // The extension's console (background + pages), for diagnosing a failure.
  try {
    const all = await chrome("return window.__fediMsgs ?? null");
    console.log(`    (${all?.length} console messages)`);
    const msgs = (all ?? []).filter((x) => x.src.includes(UUID) || x.text.includes(UUID) || /fedi/i.test(x.text));
    writeFileSync(join(outDir, "console.json"), JSON.stringify(msgs, null, 1));
    if (failed) for (const x of msgs.slice(-40)) console.log(`    console: ${x.text.slice(0, 300)}`);
  } catch {
    // browser already gone
  }
  await ff.close();
  for (const server of servers) server.close();
  rmSync(work, { recursive: true, force: true });
}

console.log(`\n${failed ? `${failed} check(s) FAILED` : "all checks passed"} — screenshots in ${outDir}`);
process.exit(failed ? 1 : 0);

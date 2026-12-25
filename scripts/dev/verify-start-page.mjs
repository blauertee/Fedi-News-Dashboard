/**
 * Check the start page's services in a real Firefox — headless, muted, throwaway
 * profile, the unsigned build as a temporary add-on (like verify-firefox.mjs).
 *
 *   make extension
 *   node --experimental-websocket scripts/dev/verify-start-page.mjs --firefox /path/to/firefox [--out dir] [--offline]
 *
 * Checks, in order:
 *   warm      with shortcuts, weather and the daily clip stored and cached, a new
 *             tab shows all three and makes no network request at all
 *   shortcut  [network] a shortcut opens in the same tab; Back returns to the page
 *   reader    an article opens in the reader view (pages from a local server) in a
 *             tab next to the page; closing it comes back here even with other
 *             tabs open; a page without text and a missing one end up on the
 *             normal page; a video's site and, with the setting off, articles
 *             open normally
 *   setup     [network] through the Settings dialog: a town search asks for
 *             Firefox's location consent first, sends the name once and then only
 *             rounded coordinates; adding a page fetches its icon from that site
 *             only; switching the clip on fetches the feed
 *   clip      [network] the daily clip plays in the page's video player
 *   queue     [network] "Watch all": the next video is announced and starts, a
 *             provider's player waits for a click, Stop and closing end it
 *
 * --offline skips the parts that need the network. Exits non-zero on a failure.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { launchFirefox, sleep } from "./marionette.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const binary = opt("firefox", process.env.FIREFOX);
const outDir = opt("out", join(tmpdir(), "fedi-verify-start-page"));
const offline = args.includes("--offline");
const extDir = join(root, "dist-ext/firefox");
if (!binary || !existsSync(join(extDir, "manifest.json"))) {
  console.error("usage: make extension && verify-start-page.mjs --firefox /path/to/firefox [--out dir] [--offline]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const ID = JSON.parse(readFileSync(join(extDir, "manifest.json"), "utf8")).browser_specific_settings.gecko.id;
const UUID = "0f1e2d3c-4b5a-4697-8a9b-0c1d2e3f4a5b";
const DASH = `moz-extension://${UUID}/dashboard.html`;
const L = JSON.parse(readFileSync(join(root, "public/lang/de-DE.json"), "utf8"));
const config = JSON.parse(readFileSync(join(root, "public/config.json"), "utf8"));
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";

let failed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failed++;
}

// ---- a local "news site" -------------------------------------------------------------
const paragraph = `<p>${"Dies ist ein längerer Absatz über ein wichtiges Ereignis, der genug Text enthält, damit er als Artikel gilt. ".repeat(3)}</p>`;
const pages = {
  "/artikel": `<title>Ein Artikel</title><article><h1>Ein Artikel</h1>${paragraph.repeat(6)}</article>`,
  "/bilder": "<title>Bilderstrecke</title><h1>Bilderstrecke</h1><p>Nur Bilder.</p>",
  "/abo": `<title>Nur für Abonnenten</title><script type="application/ld+json">{"isAccessibleForFree":false}</script><article>${paragraph.repeat(6)}</article>`,
  "/video": "<title>Ein Video</title><p>Clip.</p>",
};
const site = createServer((req, res) => {
  const body = pages[req.url];
  res.writeHead(body ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><html lang="de"><body>${body ?? "Nicht gefunden"}</body></html>`);
});
await new Promise((r) => site.listen(0, "127.0.0.1", r));
const SITE = `http://127.0.0.1:${site.address().port}`;

// ---- browser ----------------------------------------------------------------------------
const ff = await launchFirefox({
  binary,
  prefs: {
    "extensions.webextensions.uuids": JSON.stringify({ [ID]: UUID }),
    "intl.accept_languages": "de-DE, de",
    // The test's news site is on this machine. Firefox guards those addresses
    // against pages in a tab that was on a public site before (as after the
    // shortcut check); real news sites are public, so the guard never applies.
    "network.lna.enabled": false,
  },
});
const { marionette: m, bidi } = ff;
console.log(`Firefox ${ff.version}`);
const requests = [];
const errors = [];
bidi.on("network.beforeRequestSent", (p) => requests.push({ url: p.request.url, at: Date.now() }));
bidi.on("log.entryAdded", (p) => p.level === "error" && errors.push(p.text ?? ""));
await bidi.send("session.subscribe", { events: ["network.beforeRequestSent", "log.entryAdded"] });
const web = (since) => requests.filter((r) => r.at >= since && /^https?:/.test(r.url)).map((r) => r.url);

const chrome = async (script, a = []) => {
  await m.context("chrome");
  return m.exec(script, a);
};
let tab = null;
const page = async (script, a = []) => {
  await m.context("content");
  if (tab) await m.send("WebDriver:SwitchToWindow", { handle: tab, focus: false });
  return m.exec(script, a);
};
const useNewestDashboard = async () => {
  await m.context("content");
  for (const handle of (await m.send("WebDriver:GetWindowHandles")).reverse()) {
    await m.send("WebDriver:SwitchToWindow", { handle, focus: false });
    if ((await m.exec("return location.href")).startsWith(DASH)) return (tab = handle);
  }
  throw new Error("no dashboard tab");
};
const waitFor = async (fn, ms = 8000) => {
  for (const end = Date.now() + ms; ; await sleep(200)) {
    const v = await fn();
    if (v || Date.now() > end) return v;
  }
};
const openDashboard = async () => {
  await chrome("BrowserCommands.openTab();");
  await sleep(500);
  await useNewestDashboard();
  await waitFor(() => page("return document.querySelectorAll('.tile').length"));
};
/** A trusted click (user activation) on the first element matching `selector`. */
const click = async (selector) => {
  const e = await page("const e = document.querySelector(arguments[0]); e?.scrollIntoView({ block: 'center' }); return e;", [selector]);
  if (!e) throw new Error(`nothing to click: ${selector}`);
  await m.send("WebDriver:ElementClick", { id: e[ELEMENT] });
};
const type = async (selector, text) => {
  const e = await page("const e = document.querySelector(arguments[0]); e.value = ''; return e;", [selector]);
  await m.send("WebDriver:ElementSendKeys", { id: e[ELEMENT], text });
};
const shot = async (name) => {
  await page("return 1");
  const res = await m.send("WebDriver:TakeScreenshot", { full: false });
  writeFileSync(join(outDir, `${name}.png`), Buffer.from(res.value, "base64"));
};
const selected = () => chrome("return gBrowser.selectedBrowser.currentURI.spec");

// ---- seeding ------------------------------------------------------------------------------
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const midnight = new Date().setHours(0, 0, 0, 0);
const place = { name: "Münster", region: "Nordrhein-Westfalen, Deutschland", lat: 52, lon: 7.6 };
const report = {
  hours: Array.from({ length: 48 }, (_, i) => ({ at: midnight + i * 3600_000, temperature: 7, condition: "rain", isDay: true })),
  days: [0, 1].map((d) => ({ start: midnight + d * 86400_000, min: 3, max: 9, condition: "rain", precipitation: 0.4 })),
};
const cached = (subject, value) => ({ rev: 1, value: { subject, value, fetchedAt: Date.now(), triedAt: Date.now(), failed: false } });
const file = (src) => ({ kind: "file", src, poster: null, width: 0, height: 0, durationSec: 151, provider: "tagesschau", rule: "file" });
const item = (url, title, score, over = {}) => ({
  canonicalUrl: url, postUrl: null, sharers: {}, sourcePostCreatedAt: new Date().toISOString(), kind: "article", title,
  description: "", imageUrl: null, outletDomain: "news.example", tags: [], topics: [], engagement: { favourites: 0, reblogs: 0 },
  popularity: 0.5, score, interestSignal: 0, gatingTopic: null, read: false, ...over,
});
const ARTICLES = [
  item(`${SITE}/artikel`, "Ein Artikel", 0.9),
  item(`${SITE}/bilder`, "Bilderstrecke", 0.8),
  item(`${SITE}/abo`, "Nur für Abonnenten", 0.7),
  item(`${SITE}/fehlt`, "Verschwunden", 0.6),
  item("https://example.org/", "Kaum Text", 0.55),
  item(`${SITE}/video`, "Ein Video ohne Datei", 0.5, { kind: "video" }),
  item("https://www.tagesschau.de/inland/meldung-100.html", "Eine Meldung der Tagesschau", 0.4, { outletDomain: "tagesschau.de" }),
];
const seed = ({ items, profile = {}, cache = {} }) =>
  page(
    `const [dbs] = arguments;
     const put = (name, entries) => new Promise((resolve, reject) => {
       const req = indexedDB.open(name, 1);
       req.onupgradeneeded = () => req.result.createObjectStore("kv");
       req.onerror = () => reject(String(req.error));
       req.onsuccess = () => {
         const db = req.result;
         const tx = db.transaction("kv", "readwrite");
         tx.objectStore("kv").clear();
         for (const [k, v] of Object.entries(entries)) tx.objectStore("kv").put(v, k);
         tx.oncomplete = () => { db.close(); resolve(); };
         tx.onerror = () => reject(String(tx.error));
       };
     });
     return browser.storage.local.set({ instance: { rev: 1, value: "social.invalid" }, accessToken: { rev: 1, value: "x" } })
       .then(() => Promise.all(Object.entries(dbs).map(([n, e]) => put(n, e)))).then(() => "seeded");`,
    [{
      "fedi-news-profile": profile,
      "fedi-news-cache": { wallItems: { rev: 5, value: items }, lastFetchAt: { rev: 1, value: Date.now() }, ...cache },
    }],
  );
const profileValue = (key) =>
  page(
    `return new Promise((resolve) => { const r = indexedDB.open("fedi-news-profile", 1); r.onsuccess = () => {
       const g = r.result.transaction("kv").objectStore("kv").get(arguments[0]); g.onsuccess = () => { r.result.close(); resolve(g.result?.value ?? null); }; }; });`,
    [key],
  );
const extrasText = () => page("const s = document.querySelector('.start-strip'); return s && !s.hidden ? s.innerText : ''");

/** Click a wall tile's story; the address its tab ends up on (`want`, or whatever is there after 10 s). */
async function openStory(url, want) {
  await click(`.tile[data-url="${url}"] .tile__title`);
  await waitFor(async () => (await selected()) === want, 10_000);
  await sleep(1500); // …and stays on
  return selected();
}
const closeTab = async () => {
  await chrome("BrowserCommands.closeTabOrWindow({});");
  await sleep(500);
  return selected();
};

try {
  await chrome("window.__fediMsgs = []; Services.console.registerListener({ observe(x) { try { const e = x.QueryInterface(Ci.nsIScriptError); if (e.sourceName.includes(arguments[0])) {} window.__fediMsgs.push([e.sourceName, e.errorMessage, e.flags & 1]); } catch {} } });");
  await m.send("Addon:Install", { path: extDir, temporary: true });
  await sleep(1500);
  await chrome("BrowserCommands.openTab();");
  await waitFor(() => chrome("return document.getElementById('extension-notification-panel')?.state === 'open'"), 5000);
  await chrome("document.getElementById('extension-new-tab-notification')?.button.click();");
  await useNewestDashboard();

  // ---- warm ------------------------------------------------------------------------------
  console.log("\nwarm");
  const clip = {
    clipId: "tagesschau100", title: "tagesschau in 100 Sekunden", publishedAt: Date.now() - 3600_000, durationSec: 151,
    poster: "https://images.tagesschau.de/x.jpg?width=512", posterData: PNG, video: file("https://tagesschau-progressive.ard-mcdn.de/x.mp4"),
    sourceName: "tagesschau", sourceUrl: "https://www.tagesschau.de/x.html",
  };
  await seed({
    items: ARTICLES,
    profile: {
      shortcuts: { rev: 1, value: [{ id: "a", label: "Beispiel", url: "https://example.org/", icon: PNG }, { id: "b", label: "Bahn", url: "https://www.bahn.de/", symbol: "🚆" }] },
      weatherPlace: { rev: 1, value: place },
      dailyClip: { rev: 1, value: "tagesschau100" },
    },
    cache: { weather: cached("52,7.6", report), dailyClip: cached("tagesschau100", clip) },
  });
  const t0 = Date.now();
  await openDashboard();
  await sleep(3000);
  const text = await extrasText();
  check("shortcuts, weather and the clip are on the page", /Beispiel/.test(text) && /Münster: 7 °C, Regen/.test(text.replace(/ /g, " ")) && /tagesschau in 100 Sekunden/.test(text), text.replace(/\s+/g, " "));
  check("the weather names its source", text.includes(L.startPage.weather.attribution));
  check("icon and still are shown", await page("return [...document.querySelectorAll('.start-strip img')].length === 2 && [...document.querySelectorAll('.start-strip img')].every((i) => i.complete && i.naturalWidth > 0)"));
  check("NO network request with all of it configured and cached", web(t0).length === 0, web(t0).join(", "));
  await shot("warm");

  // ---- shortcut --------------------------------------------------------------------------
  if (!offline) {
    console.log("\nshortcut");
    const tabsBefore = await chrome("return gBrowser.tabs.length");
    await click(".start-strip__shortcut");
    const there = await waitFor(async () => (await selected()) === "https://example.org/", 10000);
    check("a shortcut opens in the same tab", there && (await chrome("return gBrowser.tabs.length")) === tabsBefore, await selected());
    await sleep(500);
    const tBack = Date.now();
    await chrome("gBrowser.goBack();");
    await waitFor(async () => (await selected()) === DASH);
    await sleep(1500);
    check("Back returns to the page, without a request", (await selected()) === DASH && web(tBack).length === 0, web(tBack).join(", "));
    await useNewestDashboard();
    check("…which still shows everything", /Beispiel/.test(await extrasText()));
    const where = await openStory("https://example.org/", "https://example.org/");
    check("after Back, a story whose page has no article text still ends up on the normal page (public site)", where === "https://example.org/", where);
    await closeTab();
  }

  // ---- reader ------------------------------------------------------------------------------
  console.log("\nreader");
  const reader = (path) => `about:reader?url=${encodeURIComponent(SITE + path)}`;
  // Another tab to the right: closing must return to the page, not to the neighbour.
  await chrome("gBrowser.addTrustedTab('about:blank', { inBackground: true });");
  let where = await openStory(`${SITE}/artikel`, reader("/artikel"));
  check("an article opens in the reader view", where === reader("/artikel"), where);
  const shown = await chrome("return { label: gBrowser.selectedTab.label, before: gBrowser.selectedTab.previousElementSibling?.linkedBrowser?.currentURI.spec }");
  check("…with its title, right next to the page", shown.label === "Ein Artikel" && shown.before === DASH, JSON.stringify(shown));
  check("closing it returns to the page", (await closeTab()) === DASH);
  for (const [path, what] of [["/bilder", "a page without article text"], ["/abo", "a subscribers-only story"], ["/fehlt", "a missing page"]]) {
    where = await openStory(SITE + path, SITE + path);
    check(`${what} ends up on the normal page`, where === SITE + path, where);
    check("…and Back doesn't lead to a broken reader", !(await chrome("return gBrowser.canGoBack")));
    check("…closing it returns to the page", (await closeTab()) === DASH);
  }
  where = await openStory(`${SITE}/video`, `${SITE}/video`);
  check("a video's site opens normally", where === `${SITE}/video`, where);
  await closeTab();
  await click("#settings-btn");
  await click(".start-settings > summary");
  await waitFor(() => page("return document.querySelector('#start-reader')?.checked === true"));
  await click("#start-reader");
  await page("document.querySelector('dialog[open]').close()");
  await sleep(300);
  where = await openStory(`${SITE}/artikel`, `${SITE}/artikel`);
  check("switched off: articles open normally", where === `${SITE}/artikel`, where);
  check("…and closing still returns to the page", (await closeTab()) === DASH);

  if (!offline) {
    // ---- setup -------------------------------------------------------------------------------
    console.log("\nsetup");
    await seed({ items: ARTICLES });
    await openDashboard();
    check("nothing set up: no extra bar on the page, not even with tagesschau stories on it", (await extrasText()) === "");
    await click("#settings-btn");
    await click(".start-settings > summary");
    await sleep(500);
    const suggestion = L.startPage.clip.suggest.replace("{title}", config.startPage.dailyClip.clips[0].title);
    check("Settings suggests the daily clip to the helper", (await page("return document.querySelector('.start-settings').textContent")).includes(suggestion));
    let t = Date.now();
    await type("#start-town", "Münster");
    await click("#start-town-search");
    const prompt = await waitFor(() => chrome("const n = PopupNotifications.getNotification('addon-webext-permissions'); return n ? document.getElementById('addon-webext-permissions-notification')?.textContent.replace(/\\s+/g, ' ').trim() : null"), 5000);
    check("the town search first asks for Firefox's consent", Boolean(prompt), String(prompt).slice(0, 200));
    check("…and nothing was sent before the answer", web(t).length === 0, web(t).join(", "));
    await chrome("PopupNotifications.getNotification('addon-webext-permissions').mainAction.callback({});");
    await waitFor(() => page("return document.querySelectorAll('.start-settings__places button').length"), 20_000);
    const options = await page("return [...document.querySelectorAll('.start-settings__places button')].map((b) => b.textContent)");
    check("matches are offered with their region", options[0] === "Münster (Nordrhein-Westfalen, Deutschland)", options.join(" | "));
    await shot("setup-town");
    await click(".start-settings__places button");
    const weatherNote = () => page("return document.querySelectorAll('.start-settings__note')[1].textContent");
    const answered = async () => (await waitFor(async () => (await weatherNote()).startsWith(L.startPage.saved), 40_000)) && /Münster/.test(await extrasText());
    let forecastShown = await answered();
    const weatherReqs = web(t);
    check("one place search, one forecast", weatherReqs.length === 2 && weatherReqs[0].startsWith(config.startPage.weather.geocodingUrl) && weatherReqs[1].startsWith(config.startPage.weather.forecastUrl), weatherReqs.join(", "));
    check("…for rounded coordinates only", /latitude=52&longitude=7.6&/.test(weatherReqs[1] ?? ""));
    check("stored: the coarse place", JSON.stringify(await profileValue("weatherPlace")) === JSON.stringify(place), JSON.stringify(await profileValue("weatherPlace")));
    for (let i = 0; i < 4 && !forecastShown; i++) {
      // The service can be slow to reach; the page must say so, and a second try must ask at once.
      check("the forecast didn't arrive: the page says it will follow", (await weatherNote()) === L.startPage.savedLater, await weatherNote());
      await click("#start-town-search");
      await waitFor(() => page("return document.querySelectorAll('.start-settings__places button').length"), 20_000);
      await click(".start-settings__places button").catch(() => {});
      await sleep(500);
      forecastShown = await answered();
    }
    check("the weather is on the page", forecastShown, (await extrasText()).replace(/\s+/g, " "));

    t = Date.now();
    await type("#start-shortcut-name", "Wikipedia");
    await type("#start-shortcut-url", "javascript:alert(1)");
    await click("#start-shortcut-add");
    await sleep(300);
    check("a script address is refused with a plain message", (await page("return document.querySelector('.start-settings__note').textContent")) === L.startPage.shortcuts.problem.notHttps);
    await type("#start-shortcut-url", "de.wikipedia.org");
    await click("#start-shortcut-add");
    await waitFor(() => page("return document.querySelectorAll('.start-strip__shortcut img').length"), 40_000);
    const saved = (await profileValue("shortcuts"))?.[0];
    check("a page is added with the site's own icon", saved?.url === "https://de.wikipedia.org/" && /^data:image\//.test(saved.icon ?? ""), `${saved?.url} ${saved?.icon?.slice(0, 40)} (${saved?.icon?.length} chars)`);
    check("…asking only that site", web(t).every((u) => /(^|\.)wikipedia\.org$/.test(new URL(u).hostname)), web(t).join(", "));

    t = Date.now();
    await page("const s = document.querySelector('#start-clip'); s.value = 'tagesschau100'; s.dispatchEvent(new Event('change'));");
    await waitFor(() => page("return Boolean(document.querySelector('.start-strip__clip'))"), 40_000);
    check("switching the clip on reads its feed and one still", web(t).length === 2 && web(t)[0] === config.startPage.dailyClip.clips[0].feedUrl, web(t).join(", "));
    await page("document.querySelector('dialog[open]').close()");
    await shot("setup-done");
    t = Date.now();
    await openDashboard();
    await sleep(2500);
    check("a new tab right after setup makes no request", web(t).length === 0 && /Wikipedia/.test(await extrasText()), web(t).join(", "));

    // ---- clip -----------------------------------------------------------------------------------
    console.log("\nclip");
    await click(".start-strip__clip");
    const video = () => page("const v = document.querySelector('video.video-dialog__media'); return v && { t: v.currentTime, d: v.duration, w: v.videoWidth, err: v.error?.code ?? null, src: v.currentSrc }");
    const playing = await waitFor(async () => ((await video())?.t > 1 ? video() : null), 20000);
    check("the daily clip plays in the page's player", Boolean(playing), JSON.stringify(playing ?? (await video())));
    await shot("clip");
    await click(".video-dialog__close");
    check("closed: nothing keeps playing", (await page("return document.querySelectorAll('video, iframe').length")) === 0);

    // ---- queue ------------------------------------------------------------------------------------
    console.log("\nqueue");
    const src = playing?.src ?? "";
    const youtube = { kind: "iframe", src: "https://www.youtube-nocookie.com/embed/zgWVsSY8yRk?autoplay=1&rel=0", poster: null, width: 200, height: 113, durationSec: 0, provider: "YouTube", rule: "youtube" };
    await seed({
      items: [
        item("https://v.example/1", "Erstes Video", 0.9, { kind: "video", video: file(src) }),
        item("https://v.example/a", "Ein Artikel dazwischen", 0.8),
        item("https://v.example/2", "Zweites Video", 0.7, { kind: "video", video: file(src) }),
        item("https://v.example/3", "Drittes Video", 0.6, { kind: "video", video: youtube }),
        item("https://v.example/4", "Viertes Video", 0.5, { kind: "video", video: file(src) }),
      ],
      profile: { wallFilter: { rev: 1, value: "videos" } },
    });
    await openDashboard();
    const state = () => page(`const d = document.querySelector('dialog.video-dialog'); const n = document.querySelector('.video-dialog__next');
      return { open: d.open, title: document.querySelector('.video-dialog__title').textContent, phase: document.querySelector('.video-dialog__queue').hidden ? null : document.querySelector('.video-dialog__queue').dataset.phase,
        line: document.querySelector('.video-dialog__queue-text').textContent, next: !n.hidden, primary: n.classList.contains('btn--primary') }`);
    const toEnd = async () => {
      await waitFor(async () => (await video())?.t > 0.2, 15000);
      await page("const v = document.querySelector('video.video-dialog__media'); v.currentTime = v.duration - 0.4;");
    };
    await click(".start-strip__watch-all");
    let q = await waitFor(async () => ((await state()).open ? state() : null));
    check("Watch all starts with the first video", q?.title === "Erstes Video" && q.line === "Video 1 von 4", JSON.stringify(q));
    await toEnd();
    q = await waitFor(async () => ((await state()).phase === "announcing" ? state() : null), 15000);
    const announcedAt = Date.now();
    check("at its end the next one is announced", q?.line === "Gleich kommt: Zweites Video" && q.title === "Erstes Video", JSON.stringify(q));
    await shot("queue-announce");
    q = await waitFor(async () => ((await state()).title === "Zweites Video" ? state() : null), 9000);
    const gap = Date.now() - announcedAt;
    check(`…and starts after the announcement (${(gap / 1000).toFixed(1)} s)`, q?.phase === "playing" && gap > config.ui.videoPlayer.queueGapMs - 1500);
    check("…playing by itself", await waitFor(async () => (await video())?.t > 0.5, 15000));
    await toEnd();
    q = await waitFor(async () => ((await state()).title === "Drittes Video" ? state() : null), 20000);
    check("a provider's player offers a prominent 'next' instead of pretending", q?.primary === true && q.next && q.line === "Video 3 von 4", JSON.stringify(q));
    await sleep(2000);
    await click(".video-dialog__next");
    q = await waitFor(async () => ((await state()).title === "Viertes Video" ? state() : null));
    check("'next' plays the last one", q?.line === "Video 4 von 4", JSON.stringify(q));
    await toEnd();
    await waitFor(async () => (await state()).phase === null, 10000);
    await sleep(config.ui.videoPlayer.queueGapMs + 1500);
    q = await state();
    check("after the last one it is over, and nothing starts again", q.title === "Viertes Video" && q.phase === null, JSON.stringify(q));
    await click(".video-dialog__close");
    await click(".start-strip__watch-all");
    await toEnd();
    await waitFor(async () => (await state()).phase === "announcing", 15000);
    await click(".video-dialog__queue-stop");
    await sleep(config.ui.videoPlayer.queueGapMs + 1000);
    q = await state();
    check("Stop during the announcement: the player stays, nothing follows", q.open && q.title === "Erstes Video" && q.phase === null, JSON.stringify(q));
    await click(".video-dialog__close");
  }

  // ---- console ---------------------------------------------------------------------------------
  const msgs = (await chrome("return window.__fediMsgs")).filter(([src, text, warn]) => src.includes(UUID) && !warn && !/^Local Network Access/.test(text)); // (the local test site)
  check("no script errors or CSP violations from the page", msgs.length === 0, msgs.map((x) => x[1]).join(" | ").slice(0, 500));
} catch (err) {
  console.log("  FAIL", err.stack ?? err);
  failed++;
} finally {
  await ff.close();
  site.close();
}
console.log(`\n${failed ? `${failed} check(s) FAILED` : "all checks passed"} — screenshots in ${outDir}`);
process.exit(failed ? 1 : 0);

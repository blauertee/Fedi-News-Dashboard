/**
 * What a new tab and the home page show, in a real Firefox: the day and the weather, the field
 * for a search, the most visited sites, the news below them — headless, muted, throwaway profile, with a made-up
 * history. The default search engine is one of this script's own, on this computer: nothing is
 * sent to a real one, and no request leaves the machine.
 *
 *   node scripts/build-extension.mjs --target=firefox
 *   node --experimental-websocket scripts/dev/verify-new-tab.mjs --firefox /path/to/firefox [--out dir]
 *
 * Checks, in order:
 *   update     from a build as it was until 0.9.10 (the full page in new tabs, none of the new
 *              permissions): Firefox asks nothing, and what the user has set for new tabs and the
 *              home page holds
 *   signedOut  before the sign-in the date and the field are there, and it works; the address bar keeps the focus
 *   search     nothing leaves while typing; Enter searches with the default engine in the same
 *              tab; what is clearly an address opens
 *   sites      offered in one line; Firefox's prompt; refused, then allowed: the same sites as in
 *              Firefox's own new tab, but for the paid and the suggested ones; icons as data; links
 *              like any other; nothing of them stored; withdrawn; turned down for good; the switches in
 *              the settings
 *   news       the edition below, its lead's headline on the first screen of a laptop and of a large
 *              monitor; the head with the weather and without, in the same room; its view; the order for the keyboard; sections open where the tabs stick; a further tab opens at
 *              the top, with the same edition and without a single request
 *   widths     from 500 px to 1500 px, text up to the largest, as many tabs as there can be: the line at the
 *              top is one line; line, head, field and sites touch neither each other nor the window's edge, and
 *              all in them can be reached
 *   button     makes a new tab the full page, which has none of this
 *   restart    the home page at the start of the browser, with the sites
 *
 * Exits non-zero on a failure.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FULL, NEW, OWN, checks, installedAddon, waitFor } from "./installed-addon.mjs";
import { INSTANCE, REV, manyTabs, pool } from "./front-page.fixtures.mjs";
import { sleep } from "./marionette.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const binary = opt("firefox", process.env.FIREFOX);
const outDir = opt("out", join(tmpdir(), "fedi-verify-new-tab"));
const extDir = join(root, "dist-ext/firefox");
if (!binary || !existsSync(join(extDir, "newtab.html"))) {
  console.error("usage: build the Firefox extension, then verify-new-tab.mjs --firefox /path/to/firefox [--out dir]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const L = JSON.parse(readFileSync(join(root, "public/lang/de-DE.json"), "utf8"));
const S = L.newTab;

// ---- the search engine, and a website -------------------------------------------------------------
const asked = [];
const server = createServer((req, res) => {
  if (req.url.startsWith("/bild")) {
    res.setHeader("content-type", "image/svg+xml");
    return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#8aa"/></svg>');
  }
  if (!req.url.startsWith("/favicon")) asked.push(req.headers.host.replace(/:\d+$/, "") + req.url);
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end("<!doctype html><title>Antwort</title><p>Antwort");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const { port } = server.address();
const SITE = "zeitung.example.org"; // leads to this computer, by the setting below
const ENGINE = "Testsuche";

const result = checks();
const { check } = result;
const scratch = mkdtempSync(join(tmpdir(), "fedi-new-tab-"));
const w = await installedAddon({ binary, extDir, outDir, size: [1366, 768], prefs: { "network.dns.localDomains": SITE } });
const { ID, chrome, selected, tabs, now, newTab, bar, prompt, answer, page, click, type } = w;

/** The build as it was before: the full page in new tabs, and none of what came with the new one. */
function olderBuild({ sitesRequired = false } = {}) {
  const dir = join(scratch, sitesRequired ? "required" : "older");
  cpSync(extDir, dir, { recursive: true });
  const file = join(dir, "manifest.json");
  const m = JSON.parse(readFileSync(file, "utf8"));
  if (sitesRequired) {
    m.version = "99.0.0";
    m.permissions.push("topSites");
    m.optional_permissions = m.optional_permissions.filter((p) => p !== "topSites");
  } else {
    m.version = "0.0.1";
    m.permissions = m.permissions.filter((p) => !["search", "publicSuffix"].includes(p));
    m.optional_permissions = m.optional_permissions.filter((p) => p !== "topSites");
    m.chrome_url_overrides.newtab = m.chrome_settings_overrides.homepage = "dashboard.html";
    rmSync(join(dir, "newtab.html"));
  }
  writeFileSync(file, JSON.stringify(m));
  return dir;
}
/** Update as Firefox does by itself in the background; what it would ask the user, or null. */
const update = (xpi) => chrome(`
  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  const { ExtensionsUI } = ChromeUtils.importESModule("resource:///modules/ExtensionsUI.sys.mjs");
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(arguments[0]);
  return AddonManager.getInstallForFile(file).then((install) => {
    install.promptHandler = (info) => AddonManager.updatePromptHandler(info);
    let isOver = false;
    const done = install.install().then(() => null, (e) => "failed: " + e).finally(() => (isOver = true));
    const waits = new Promise((r) => setTimeout(() => {
      if (isOver) return;
      const [u] = ExtensionsUI.updates;
      r(u ? u.strings.msgs.join(", ") : "neither done nor asking");
      u?.reject();
      ExtensionsUI.updates.clear();
    }, 4000));
    return Promise.race([done, waits]);
  });`, [xpi]);
const version = () => chrome(`return WebExtensionPolicy.getByID(arguments[0])?.extension.version`, [ID]);
/** What the user has set for new tabs, as Firefox's settings do it. */
const giveNewTabsBack = () => chrome(`
  const { ExtensionSettingsStore } = ChromeUtils.importESModule("resource://gre/modules/ExtensionSettingsStore.sys.mjs");
  const { AboutNewTab } = ChromeUtils.importESModule("resource:///modules/AboutNewTab.sys.mjs");
  return ExtensionSettingsStore.initialize().then(() => { ExtensionSettingsStore.select(null, "url_overrides", "newTabURL"); AboutNewTab.resetNewTabURL(); return "ok"; });`);
const takeNewTabs = () => chrome(`
  const { ExtensionSettingsStore } = ChromeUtils.importESModule("resource://gre/modules/ExtensionSettingsStore.sys.mjs");
  return ExtensionSettingsStore.initialize().then(() => { ExtensionSettingsStore.select(arguments[0], "url_overrides", "newTabURL"); return "ok"; });`, [ID]);

// ---- a history -----------------------------------------------------------------------------------------
const ICON = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#1d5fa8"/></svg>').toString("base64")}`;
const VISITED = [
  [`http://${SITE}:${port}/`, "Zeitung", ICON], ["https://post.example/", "Posteingang", ICON], ["https://lexikon.example.org/wiki/Hauptseite", "Lexikon – Die freie Enzyklopädie", null],
  ["https://laden.example/", "Laden für alles", ICON], ["https://karten.example/", "Karten", null], ["https://amt.example/", "Amt", null],
];
const makeHistory = () => chrome(`
  const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
  const { NewTabUtils } = ChromeUtils.importESModule("resource://gre/modules/NewTabUtils.sys.mjs");
  const [sites, now] = arguments;
  return (async () => {
    await PlacesUtils.history.insertMany(sites.map(([url, title], i) => ({ url, title, visits: Array.from({ length: 30 - 3 * i }, (_, n) => ({ date: new Date(now - n * 3600_000 * 20), transition: PlacesUtils.history.TRANSITIONS.LINK })) })));
    await Cc["@mozilla.org/places/frecency-recalculator;1"].getService(Ci.nsIObserver).wrappedJSObject.recalculateAnyOutdatedFrecencies();
    for (const [url, , icon] of sites) if (icon) await PlacesUtils.favicons.setFaviconForPage(Services.io.newURI(url), Services.io.newURI(new URL("/icon.svg", url).href), Services.io.newURI(icon));
    // Pinned with a gap before it, which is what makes Firefox stumble over icons asked for (platform/ext/TopSites.ts); one dismissed.
    NewTabUtils.pinnedLinks.pin({ url: "https://intern.example/start", label: "Arbeit" }, 3);
    NewTabUtils.blockedLinks.block({ url: "https://amt.example/" });
  })();`, [VISITED, Date.now()]);
/** Firefox's own list, made anew; \`paid\`: with tiles as its ad server's go in. Their addresses. */
const firefoxTiles = (paid = []) => chrome(`
  const { AboutNewTab } = ChromeUtils.importESModule("resource:///modules/AboutNewTab.sys.mjs");
  const { store } = AboutNewTab.activityStream;
  const feed = store.feeds.get("feeds.system.topsites");
  const paid = arguments[0];
  return (async () => {
    feed.frecentCache.expire(); feed.pinnedCache.expire();
    await feed.refresh({ broadcast: true });
    if (paid.length) {
      const links = [...store.getState().TopSites.rows];
      for (const [i, p] of paid.entries()) links.splice(i, 0, { ...p, sponsored_position: i + 1, isDefault: true, show_sponsored_label: true });
      store.dispatch({ type: "TOP_SITES_UPDATED", data: { links }, meta: { from: "ActivityStream:Main", to: "ActivityStream:Content" } });
    }
    return AboutNewTab.getTopSites().map((s) => ({ url: s.url, paid: !!s.sponsored_position, suggested: !!s.isDefault }));
  })();`, [paid]);

// ---- the page -------------------------------------------------------------------------------------------
const open = async () => {
  const at = await newTab();
  await w.newestPage(NEW);
  await waitFor(() => page("return !!document.querySelector('.start') && document.querySelectorAll('.story, #login-title, #setup').length > 0"));
  return at;
};
const FIELD = "#newtab-search";
const look = () => page(`const vis = (e) => !!e && e.offsetParent !== null; const text = (q) => { const e = document.querySelector(q); return vis(e) ? e.textContent : null; };
  return { head: text(".head"), weather: vis(document.querySelector(".head #weather-btn")), field: vis(document.querySelector("${FIELD}")), placeholder: document.querySelector("${FIELD}")?.placeholder, offer: text(".start__offer"), said: text(".start__sites > p"),
    tiles: [...document.querySelectorAll("a.site")].filter(vis).map((a) => ({ url: a.getAttribute("href"), name: a.querySelector(".site__name").textContent, icon: a.querySelector("img")?.src.slice(0, 11) ?? a.querySelector(".site__icon").textContent, target: a.target })) };`);
const y = (q) => page("const r = document.querySelector(arguments[0])?.getBoundingClientRect(); return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom) } : null;", [q]);
/** As the page writes it: "Montag, 28. Dezember". */
const today = () => new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long" }).format(new Date());
const sameSites = (tiles, urls) => JSON.stringify(tiles.map((t) => t.url)) === JSON.stringify(urls);

try {
  await w.start();
  console.log(`Firefox ${w.ff.version}`);
  await w.withoutSignatures();

  // ---- update -----------------------------------------------------------------------------
  console.log("\nupdate");
  await w.openFile(w.pack(olderBuild(), "older"));
  await prompt();
  await answer(true);
  await waitFor(async () => (await tabs()).includes(FULL));
  await sleep(800);
  check("(before: new tabs and the home page show the full page)", (await now()).newTabs === FULL && (await now()).home === FULL, await now());
  await giveNewTabsBack();
  check("(…and new tabs were given back to Firefox)", (await now()).newTabs === "about:newtab", await now());
  const current = w.pack(extDir);
  const asks = await update(current);
  await waitFor(async () => (await version()) !== "0.0.1");
  await sleep(800);
  check("Firefox updates without asking anything", asks === null && (await version()) !== "0.0.1", asks ?? (await version()));
  check("…new tabs given back stay Firefox's own, the home page is the new tab", (await now()).newTabs === "about:newtab" && (await now()).home === NEW, await now());
  await takeNewTabs();
  check("…and chosen again they are the new tab", (await now()).newTabs === NEW, await now());
  const control = await update(w.pack(olderBuild({ sitesRequired: true }), "required"));
  check("(control: with the sites' permission required the update would wait for an answer)", /browsing history/i.test(control ?? ""), control ?? "it didn't");

  // ---- signedOut --------------------------------------------------------------------------
  console.log("\nsignedOut");
  await chrome(`
    const { SearchService } = ChromeUtils.importESModule("moz-src:///toolkit/components/search/SearchService.sys.mjs");
    return SearchService.addUserEngine({ name: arguments[0], url: arguments[1], alias: "" }).then((e) => SearchService.setDefault(e, SearchService.CHANGE_REASON.UNKNOWN)).then(() => "ok");`, [ENGINE, `http://127.0.0.1:${port}/find?q={searchTerms}`]);
  await w.closeTabs(OWN);
  await newTab(); // Firefox's question about the change comes over the first one
  await waitFor(() => w.question("extension-new-tab-notification"), 5000);
  await chrome(`document.getElementById("extension-new-tab-notification")?.button?.click();`);
  let from = w.requests.length;
  await open();
  let is = await look();
  check("the field, before anybody has signed in, with the engine's name", is.field && is.placeholder === S.placeholderWith.replace("{engine}", ENGINE), is);
  check("…above it the date, and only that", is.head === today() && !is.weather && (await y(".head")).bottom < (await y(".find__box")).top, is.head);
  check("…the sign-in below it", (await y("#login-title"))?.top > (await y(".start"))?.bottom - 1, [await y(".start"), await y("#login-title")]);
  const fieldAt = (await y(".find__box")).top;
  check("…the sites only offered", is.tiles.length === 0 && is.offer?.includes(S.showSites) && is.offer.includes(S.showSitesHint), is.offer);
  await waitFor(async () => (await bar()).focus, 3000);
  check("the address bar is empty and has the focus, nothing on the page does", (await bar()).focus && (await bar()).text === "" && (await page("return document.activeElement.localName")) === "body", await bar());
  await sleep(800);
  check("no request to anybody", w.requests.slice(from).filter((u) => /^https?:/.test(u)).length === 0, w.requests.slice(from).filter((u) => /^https?:/.test(u)).join(", "));
  await w.shot("signed-out");

  // ---- search ------------------------------------------------------------------------------
  console.log("\nsearch");
  const count = (await tabs()).length;
  from = w.requests.length;
  await type(FIELD, "wetter & so");
  await sleep(1500);
  check("typed, nothing has left", asked.length === 0 && w.requests.slice(from).filter((u) => /^https?:/.test(u)).length === 0, asked);
  await type(FIELD, "");
  await waitFor(() => asked.length > 0);
  await sleep(500);
  check("Enter: the default engine is asked, once", JSON.stringify(asked) === JSON.stringify(["127.0.0.1/find?q=wetter+%26+so"]), asked);
  check("…and answers in the same tab", (await selected()).includes("/find?q=") && (await tabs()).length === count, await tabs());
  await chrome("gBrowser.goBack();");
  await waitFor(async () => (await selected()) === NEW);
  check("…Back leads to the new tab again", (await selected()) === NEW, await selected());
  for (const [text, want, what] of [
    [`${SITE}:${port}/thema?x=1`, `${SITE}/thema?x=1`, "a name with a path opens"],
    [`http://${SITE}:${port}/ganz`, `${SITE}/ganz`, "an address with http:// opens"],
    [`localhost:${port}/hier`, "localhost/hier", "so does something on this computer"],
    ["node.js", "127.0.0.1/find?q=node.js", "a name whose ending doesn't exist is searched for"],
    ["javascript:alert(1)", "127.0.0.1/find?q=javascript%3Aalert%281%29", "…and so is what could be code"],
  ]) {
    await w.closeTabs(OWN);
    await open();
    asked.length = 0;
    await type(FIELD, `${text}`);
    await waitFor(() => asked.length > 0);
    await sleep(300);
    check(`${what}: ${text.replace(`:${port}`, "")}`, asked.length === 1 && asked[0] === want, asked);
  }

  // ---- sites --------------------------------------------------------------------------------
  console.log("\nsites");
  await makeHistory();
  const suggested = (await firefoxTiles()).filter((t) => t.suggested);
  await open();
  await click("#newtab-show-sites");
  const says = await prompt();
  check("the click makes Firefox ask for that one permission", /Access browsing history/.test(says ?? "") && !/bookmarks|tabs/i.test(says), says ?? "no prompt");
  await answer(false);
  is = await waitFor(async () => ((await look()).offer?.includes(S.denied) ? look() : null));
  check("refused: one sentence, and it is offered again", is?.tiles.length === 0 && is.offer.includes(S.showSites), is);
  await click("#newtab-show-sites");
  await prompt();
  await answer(true);
  is = await waitFor(async () => ((await look()).tiles.length ? look() : null));
  const own = (await firefoxTiles()).filter((t) => !t.suggested).map((t) => t.url);
  check("allowed: the sites of Firefox's own new tab, in its order", own.length === 6 && sameSites(is.tiles, own), [is?.tiles.map((t) => t.url), own]);
  check("…with the names it gives them, and theirs only", is.tiles.some((t) => t.name === "Arbeit") && is.tiles.some((t) => t.name === "Posteingang") && !is.tiles.some((t) => /amt\.example/.test(t.url)), is.tiles.map((t) => t.name));
  check("…icons as data, a letter where there is none", is.tiles.find((t) => t.name === "Posteingang").icon === "data:image/" && is.tiles.find((t) => t.name === "Karten").icon === "K", is.tiles.map((t) => t.icon));
  check("…without what Firefox suggests by itself", suggested.length > 0 && suggested.every((t) => !is.tiles.some((x) => x.url === t.url)), suggested.map((t) => t.url));
  check("…without anything that opens a window of its own", is.tiles.every((t) => t.target === ""));
  await w.shot("signed-out-sites");
  const paid = [{ url: "https://werbung.example/?aid=1", label: "Reisen", hostname: "werbung", favicon: "https://ads.example/r.png" }, { url: "https://laden.example/?tag=bezahlt", label: "Laden", hostname: "laden", favicon: ICON }];
  const mixed = await firefoxTiles(paid);
  from = w.requests.length;
  await open();
  is = await waitFor(async () => ((await look()).tiles.length ? look() : null));
  check("(Firefox's list has paid tiles now, and hands them to an extension like all others)", mixed.filter((t) => t.paid).length === 2 && (await page("return browser.topSites.get({ newtab: true }).then((l) => l.filter((s) => /aid=1|bezahlt/.test(s.url)).length)")) === 2);
  check("paid tiles: none of them is shown", is.tiles.length > 0 && !is.tiles.some((t) => /werbung|bezahlt/.test(t.url)), is.tiles.map((t) => t.url));
  check("…and the shop one visits keeps its own address", is.tiles.filter((t) => t.url === "https://laden.example/").length === 1);
  await sleep(1000);
  check("reading them asks nobody", w.requests.slice(from).filter((u) => /^https?:/.test(u)).length === 0, w.requests.slice(from).filter((u) => /^https?:/.test(u)).join(", "));
  await firefoxTiles();
  const kept = await w.stored();
  check("nothing of them is stored, only that they are wanted", kept.includes('"newTabSites":{"rev":1,"value":true}') && !VISITED.some(([url]) => kept.includes(new URL(url).hostname)) && !kept.includes("intern.example"));
  const before = (await tabs()).length;
  await w.clickWithControl(`a.site[href*='${SITE}']`);
  await sleep(1200);
  check("Ctrl and a click: another tab, this one stays", (await tabs()).length === before + 1 && (await selected()) === NEW, await tabs());
  asked.length = 0;
  await click(`a.site[href*='${SITE}']`);
  await waitFor(() => asked.length > 0);
  await sleep(300);
  check("a click: the site, in this tab", asked[0] === `${SITE}/` && (await selected()).startsWith(`http://${SITE}`) && (await tabs()).length === before + 1, [asked, await selected()]);

  // ---- news --------------------------------------------------------------------------------------
  console.log("\nnews");
  await open();
  /** Signed in, with news; `picture`: the browser loads those itself, so not while requests are counted. */
  const midnight = new Date().setHours(0, 0, 0, 0);
  const report = { timeZone: null, hours: Array.from({ length: 72 }, (_, i) => ({ at: midnight + i * 3600_000, temperature: -12, condition: "cloudy", isDay: true, feelsLike: 5, precipitation: 0.1, gusts: 20 })), days: Array.from({ length: 8 }, (_, d) => ({ start: midnight + d * 86_400_000, min: 3, max: -11, condition: "cloudy", precipitation: 0.1, night: null })) };
  const weather = { rev: REV.weather, value: { subject: "52,7.6", value: report, fetchedAt: Date.now(), triedAt: Date.now(), failed: false } };
  const town = (name) => ({ weatherPlace: { rev: 1, value: { name, region: "", lat: 52, lon: 7.6 } } });
  const signedIn = (picture) => ({
    local: { instance: { rev: 1, value: INSTANCE }, accessToken: { rev: 1, value: "x" }, tokenScopes: { rev: 1, value: ["read"] } },
    cache: { wallItems: { rev: REV.wallItems, value: pool(60).map((i) => ({ ...i, imageUrl: picture, lang: "de" })) }, lastFetchAt: { rev: 1, value: Date.now() }, edition: null },
  });
  await w.store(signedIn(null));
  await open();
  await waitFor(() => page("return document.querySelectorAll('.story').length > 3"));
  await sleep(1500);
  const titles = () => page("return [...document.querySelectorAll('.view:not([hidden]) .title')].map((t) => t.textContent).join('|')");
  const edition = await titles();
  from = w.requests.length;
  await open();
  await waitFor(() => page("return document.querySelectorAll('.story').length > 3"));
  await sleep(2500);
  is = await look();
  check("a new tab: field, sites and the edition", is.field && is.tiles.length === 6 && (await titles()) === edition && edition !== "", is.tiles.length);
  check("…no weather is set: the date alone", is.head === today() && !is.weather, is.head);
  check("…without a single request", w.requests.slice(from).filter((u) => /^https?:/.test(u)).length === 0, w.requests.slice(from).filter((u) => /^https?:/.test(u)).join(", "));
  const bare = await y(".find__box");
  const withWeather = signedIn(null);
  withWeather.cache.weather = weather;
  await w.store({ ...withWeather, profile: town("Münster") });
  from = w.requests.length;
  await open();
  await waitFor(() => page("return document.querySelectorAll('.story').length > 3"));
  await sleep(2500);
  is = await look();
  const said = is.head.replace(/\u00a0/g, " ");
  check("with weather: the date, and place and temperature below it", is.weather && said.startsWith(`${today()}Münster `) && /12°/.test(said), said);
  check("…its symbol as large as a logo", await page("const s = document.querySelector('.head svg').getBoundingClientRect(), t = parseFloat(getComputedStyle(document.documentElement).fontSize); return s.width >= 2.5 * t && s.height >= 2.5 * t"));
  check("…in the middle, above the field", await page("const h = document.querySelector('#weather-btn').getBoundingClientRect(), f = document.querySelector('.find__box').getBoundingClientRect(); return h.bottom < f.top && Math.abs(h.left + h.right - f.left - f.right) <= 2"));
  check("…nothing below it stands elsewhere than without, or before the sign-in", (await y(".find__box")).top === bare.top && bare.top === fieldAt, [await y(".find__box"), bare, fieldAt]);
  check("…date and weather only once on the page", await page("const t = document.querySelector('.top').textContent; return document.querySelectorAll('#weather-btn').length === 1 && !t.includes('Münster') && !t.includes(arguments[0])", [today()]));
  check("…without a single request", w.requests.slice(from).filter((u) => /^https?:/.test(u)).length === 0, w.requests.slice(from).filter((u) => /^https?:/.test(u)).join(", "));
  const isOpen = (open) => waitFor(async () => (await page("return !!document.querySelector('#weather-dialog')?.open")) === open, 4000);
  await click("#weather-btn");
  check("a click on it opens the weather", await isOpen(true));
  await page("document.querySelector('#weather-dialog .dlg__close').click(); return 1");
  await isOpen(false);
  check("…closed, the focus is back on it", await waitFor(() => page("return document.activeElement.id === 'weather-btn'"), 3000));
  await w.press("\uE007"); // Enter
  check("…as does Enter", await isOpen(true));
  await page("document.querySelector('#weather-dialog .dlg__close').click(); return 1");
  await isOpen(false);
  const pictured = signedIn(`http://127.0.0.1:${port}/bild.svg`);
  pictured.cache.weather = weather;
  await w.store(pictured);
  await open();
  await waitFor(() => page("return !!document.querySelector('.lead .pic img')?.naturalWidth"));
  await sleep(500);
  await w.shot("news-1366");
  const order = async () => {
    const boxes = {};
    for (const [k, q] of Object.entries({ top: ".top", head: ".head__weather", field: ".find__box", sites: ".sites", bar: ".bar", picture: ".lead .pic", lead: ".lead .title" })) boxes[k] = await y(q);
    return { ...boxes, height: await page("return innerHeight") };
  };
  let at = await order();
  check("one above the other: the quiet line, the head, the field, the sites, the tabs, the news", at.top.bottom <= at.head.top && at.head.bottom < at.field.top && at.field.bottom < at.sites.top && at.sites.bottom < at.bar.top && at.bar.bottom <= at.picture.top, at);
  check("…the tabs stand clearly apart from the sites, further than the sites from the field", at.bar.top - at.sites.bottom >= 40 && at.bar.top - at.sites.bottom > 1.5 * (at.sites.top - at.field.bottom), at);
  check("…the lead's headline whole on the first screen of a laptop", at.lead.bottom < at.height, at);
  await chrome("window.resizeTo(1920, 1080); return new Promise((r) => setTimeout(r, 800));");
  at = await order();
  check("…and with most of the picture on that of a large monitor", at.lead.bottom < at.height && (at.height - at.picture.top) / (at.picture.bottom - at.picture.top) > 0.8 && at.height > 900, at);
  await w.shot("news-1920");
  await chrome("window.resizeTo(1366, 768); return new Promise((r) => setTimeout(r, 800));");

  // The keyboard: field, sites, the weather, past them, then edition and lists, tabs, stories.
  await click(FIELD);
  const stops = [];
  for (let i = 0; i < 16 && !stops.includes("tab"); i++) {
    await w.press("");
    stops.push(await page("const e = document.activeElement; return e.matches('.site') ? 'site' : e.closest('.head') ? 'weather' : e.matches('.skip') ? 'skip' : e.closest('.top') ? 'top' : e.matches('.tab') ? 'tab' : e.closest('.story') ? 'story' : e.className || e.localName"));
  }
  check("the Tab key: from the field to the sites, the weather, past them, the line at the top, the tabs", /^(site,){6}weather,skip,(top,)+tab$/.test(stops.join()), stops.join());
  const outlined = async (q) => page(`const e = document.querySelector(arguments[0]); e.focus(); const s = getComputedStyle(e.closest('.find__box') ?? e); return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2`, [q]);
  check("…each to be seen", (await outlined(FIELD)) && (await outlined("a.site")) && (await outlined("#weather-btn")));

  await page("scrollTo(0, 700); return 1");
  await sleep(300);
  await click("#tab-world");
  await sleep(300);
  const stuck = { bar: await y(".bar"), view: await y(".view:not([hidden])"), scroll: await page("return scrollY") };
  check("scrolled down, another section begins right below the tabs", stuck.bar.top === 0 && stuck.view.top >= 0 && stuck.view.top <= stuck.bar.bottom + 4 && stuck.scroll > 0, stuck);
  await page("scrollTo(0, 0); return 1");
  await sleep(900); // the place is noted
  await click("#tab-sports");
  await sleep(200);
  check("at the top, a section opens in place: search and sites stay", (await page("return scrollY")) === 0 && (await y(".find__box")).top > 0);
  await page("scrollTo(0, 500); return 1");
  await sleep(1200);
  await open();
  await waitFor(() => page("return document.querySelectorAll('.story').length > 3"));
  check("another new tab opens at its top, with the overview", (await page("return scrollY")) === 0 && (await page("return document.querySelector('.tab[aria-selected=true]').id")) === "tab-overview");

  // ---- widths -----------------------------------------------------------------------------------
  console.log("\nwidths");
  const many = signedIn(null);
  many.cache.wallItems.value = manyTabs().map((i) => ({ ...i, imageUrl: null, lang: "de" }));
  /** What is wrong with all that stands above the news as it is now. */
  const wrong = () => page(`
    const vis = (e) => !!e && e.offsetParent !== null && e.getBoundingClientRect().width > 1;
    const box = (q) => document.querySelector(q).getBoundingClientRect(), out = [];
    const top = document.querySelector(".top"), head = box(".head__weather"), words = box(".head__words");
    const inLine = [...top.querySelectorAll(".when, .top__again, .top__do, .top__menu")].filter(vis).map((e) => [e.id || e.className, e.getBoundingClientRect()]);
    if (head.bottom > box(".find__box").top) out.push("the head lies over the field");
    if (box(".find__box").bottom > box(".sites").top || box(".sites").bottom > box(".bar").top) out.push("the sites lie over something");
    if (head.left < -1 || head.right > innerWidth + 1 || words.right > head.right + 1) out.push("the head sticks out");
    if (document.querySelector(".head__date").scrollWidth > document.querySelector(".head__date").clientWidth + 1) out.push("the date is cut off");
    for (const [name, r] of inLine) {
      if (r.bottom > head.top) out.push(name + " lies over the head");
      if (r.left < -1 || r.right > innerWidth + 1) out.push(name + " sticks out");
      for (const [other, o] of inLine) if (name < other && Math.min(r.right, o.right) - Math.max(r.left, o.left) > 1 && Math.min(r.bottom, o.bottom) - Math.max(r.top, o.top) > 1) out.push(name + " over " + other);
    }
    if (!vis(document.querySelector("#weather-btn"))) out.push("no weather");
    if (!vis(document.querySelector("#settings-btn")) && !vis(document.querySelector("#menu-btn"))) out.push("no way to the settings");
    if (document.documentElement.scrollWidth > innerWidth) out.push("the page scrolls sideways");
    return out;`);
  for (const textSize of ["normal", "large", "xlarge"]) {
    const bad = [];
    for (const [views, data] of [["usual", signedIn(null)], ["many", many]]) {
      data.cache.weather = weather;
      await w.store({ ...data, profile: { appearance: { rev: 1, value: { textSize, theme: "light" } }, ...town("Garmisch-Partenkirchen") } });
      await open();
      await waitFor(() => page("return document.querySelectorAll('.story').length > 3"));
      for (const width of [1500, 1366, 1250, 1100, 1010, 990, 960, 820, 710, 690, 600, 500]) {
        await chrome("window.resizeTo(arguments[0], 768); return new Promise((r) => setTimeout(r, 250));", [width]);
        for (const what of await wrong()) bad.push(`${views} tabs, ${width} px: ${what}`);
      }
    }
    check(`text ${textSize}: one line, head, field and sites, each clear of the others, in twelve widths`, bad.length === 0, bad.slice(0, 6));
  }
  await chrome("window.resizeTo(760, 768); return new Promise((r) => setTimeout(r, 500));");
  await w.store({ profile: { appearance: null } });
  await open();
  await waitFor(() => page("return document.querySelectorAll('.story').length > 3"));
  await click("#menu-btn");
  await sleep(200);
  const menu = await page("return [...document.querySelectorAll('.top__do .act')].filter((b) => b.offsetParent).map((b) => b.id)");
  check("in a narrower window the lists are in the menu", menu.join() === "discover-btn,interests-btn,saved-btn,settings-btn", menu);
  await w.shot("menu-760");
  await click("#menu-btn");
  await chrome("window.resizeTo(1366, 768); return new Promise((r) => setTimeout(r, 800));");

  // ---- settings, withdrawing, turning down -------------------------------------------------------
  console.log("\nsettings");
  await click("#settings-btn");
  await waitFor(() => page("return !!document.querySelector('#settings-newtab-search')?.offsetParent"));
  check("the settings have both switches on", await page("return document.querySelector('#settings-newtab-search').checked && document.querySelector('#settings-newtab-sites').checked"));
  await click("#settings-newtab-sites");
  await waitFor(async () => (await look()).tiles.length === 0);
  const granted = () => page("return browser.permissions.contains({ permissions: ['topSites'] })");
  check("sites switched off: gone at once, no offer, and the permission is given back", (await look()).tiles.length === 0 && (await look()).offer === null && !(await granted()));
  await click("#settings-newtab-search");
  await sleep(500);
  check("the field switched off: gone, too", !(await look()).field);
  await click("#settings-newtab-search");
  await click("#settings-newtab-sites");
  check("switched on again, Firefox asks again", /Access browsing history/.test((await prompt()) ?? ""));
  await answer(true);
  is = await waitFor(async () => ((await look()).tiles.length ? look() : null));
  check("…and both are back", is?.field && is.tiles.length === 6, is?.tiles.length);
  await page("document.querySelector('dialog[open]').close(); return 1");
  await chrome(`
    const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
    return ExtensionPermissions.remove(arguments[0], { permissions: ["topSites"], origins: [] }, WebExtensionPolicy.getByID(arguments[0]).extension).then(() => "ok");`, [ID]);
  is = await waitFor(async () => ((await look()).offer ? look() : null));
  check("withdrawn in Firefox: no sites, the offer again", is?.tiles.length === 0 && is.offer.includes(S.showSites), is);
  await click("#newtab-no-sites");
  await sleep(500);
  check("turned down: where to find it", (await look()).said === S.notShown && (await look()).offer === null, await look());
  await open();
  await sleep(500);
  is = await look();
  check("…and no offer in the next tab, only the field", is.field && is.offer === null && is.said === null && is.tiles.length === 0, is);
  await w.shot("news-plain");

  // ---- button --------------------------------------------------------------------------------------
  console.log("\nbutton");
  await w.closeTabs(FULL);
  await open();
  const number = (await tabs()).length;
  await w.pressButton();
  await waitFor(async () => (await selected()) === FULL);
  check("on a new tab the button makes it the full page, in the same tab", (await selected()) === FULL && (await tabs()).length === number, await tabs());
  await w.newestPage(FULL);
  await waitFor(() => page("return document.querySelectorAll('.story').length > 3"));
  check("…which has no field, no sites, and its own top line", await page("return !document.querySelector('.start, .find, .site') && getComputedStyle(document.querySelector('.top')).position === 'relative' && document.querySelector('.top').getBoundingClientRect().height >= 64"));
  await newTab();
  await w.pressButton();
  check("with the full page open the button goes there", (await selected()) === FULL && (await tabs()).length === number + 1, await tabs());

  // ---- restart ---------------------------------------------------------------------------------------
  console.log("\nrestart");
  await w.newestPage(NEW);
  await chrome(`
    const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
    return ExtensionPermissions.add(arguments[0], { permissions: ["topSites"], origins: [] }, WebExtensionPolicy.getByID(arguments[0]).extension).then(() => "ok");`, [ID]);
  await w.store({ profile: { newTabSites: { rev: 1, value: true } } });
  await sleep(500);
  await w.restart();
  check("the browser starts with it", (await selected()) === NEW, await tabs());
  await w.newestPage(NEW);
  is = await waitFor(async () => ((await look()).tiles.length ? look() : null), 10000);
  check("…with the sites", is?.tiles.length === 6 && is.field, is?.tiles.map((t) => t.name));
  check("…and an empty address bar", (await bar()).text === "", await bar());
} catch (err) {
  result.error(err);
} finally {
  await w.close();
  server.close();
  rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${result.failed ? `${result.failed} check(s) FAILED` : "all checks passed"} — screenshots in ${outDir}`);
process.exit(result.failed ? 1 : 0);

/**
 * Check the user's region in a real Firefox, from the click to the section — headless, throwaway
 * profile, the unsigned build as a temporary add-on (like verify-firefox.mjs). Nobody is asked:
 * the two services answer from what they really said for a town in Bavaria (scripts/fixtures/region),
 * with the pace of that day — the first question for the places ends after a while with an error.
 *
 *   make extension
 *   node --experimental-websocket scripts/dev/verify-region-firefox.mjs --firefox /path/to/firefox [--out dir]
 *
 * Checks, in order:
 *   consent   the search asks for Firefox's location consent; dismissed, nothing is sent and the
 *             window says so; asked again it works
 *   choice    the town in the user's own country stands first
 *   late      the settings are closed before the places are there: the page says what it waits for,
 *             stands still when they come, and offers the edition with them
 *   newTab    another tab has the section, too, and makes no request
 *   closed    the same with the settings closed and the page hidden: the section is there on return
 *
 * Exits non-zero on a failure.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { launchFirefox, sleep } from "./marionette.mjs";
import { REV, item } from "./front-page.fixtures.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const binary = opt("firefox", process.env.FIREFOX);
const outDir = opt("out", join(tmpdir(), "fedi-verify-region"));
const extDir = join(root, "dist-ext/firefox");
if (!binary || !existsSync(join(extDir, "manifest.json"))) {
  console.error("usage: make extension && verify-region-firefox.mjs --firefox /path/to/firefox [--out dir]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const read = (path) => readFileSync(join(root, path), "utf8");
const ID = JSON.parse(read("dist-ext/firefox/manifest.json")).browser_specific_settings.gecko.id;
const UUID = "0f1e2d3c-4b5a-4697-8a9b-0c1d2e3f4a5b";
const DASH = `moz-extension://${UUID}/newtab.html`; // as new tabs show it
const L = JSON.parse(read("public/lang/de-DE.json"));
const TOWNS = read("scripts/fixtures/region/open-meteo.bamberg.json");
const WIKIDATA = JSON.parse(read("scripts/fixtures/region/wikidata.bayern.json"));
const SAID = L.region.onPage ?? {};
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";

let failed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${!cond && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  if (!cond) failed++;
}

const ff = await launchFirefox({
  binary,
  prefs: { "extensions.webextensions.uuids": JSON.stringify({ [ID]: UUID }), "intl.accept_languages": "de-DE, de" },
});
const { marionette: m, bidi } = ff;
console.log(`Firefox ${ff.version}`);

// ---- the services ---------------------------------------------------------------------------
const requests = [];
const errors = [];
/** What Wikidata is asked, in this order; `places` waits until the check lets it go on. */
let turn = 0;
let letGo = () => {};
let held = Promise.resolve();
const hold = () => {
  turn = 0;
  held = new Promise((r) => (letGo = r));
};
const answerTo = async (url) => {
  if (new URL(url).host === "geocoding-api.open-meteo.com") return [200, "application/json; charset=utf-8", TOWNS];
  const table = "text/tab-separated-values;charset=utf-8";
  switch (turn++) {
    case 0: return [200, table, WIKIDATA.region];
    case 1:
      await held;
      return [500, "text/plain;charset=utf-8", WIKIDATA.places];
    case 2: return [200, table, WIKIDATA.subdivisions];
    default: return [200, table, WIKIDATA.namesakes];
  }
};
bidi.on("network.beforeRequestSent", (p) => {
  const { url, request: id } = p.request;
  if (/^https?:/.test(url) && !url.includes("social.invalid")) requests.push(url);
  if (!p.isBlocked) return;
  void (async () => {
    const [statusCode, type, value] = await answerTo(url);
    await bidi.send("network.provideResponse", { request: id, statusCode, reasonPhrase: "x", headers: [["Content-Type", type], ["Access-Control-Allow-Origin", "*"]].map(([name, v]) => ({ name, value: { type: "string", value: v } })), body: { type: "string", value } });
  })().catch((err) => errors.push(String(err)));
});
await bidi.send("session.subscribe", { events: ["network.beforeRequestSent"] });
await bidi.send("network.addIntercept", { phases: ["beforeRequestSent"], urlPatterns: ["geocoding-api.open-meteo.com", "query.wikidata.org"].map((hostname) => ({ type: "pattern", protocol: "https", hostname })) });

// ---- the browser ----------------------------------------------------------------------------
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
const waitFor = async (fn, ms = 10_000) => {
  for (const end = Date.now() + ms; ; await sleep(150)) {
    const v = await fn();
    if (v || Date.now() > end) return v;
  }
};
const openDashboard = async () => {
  await chrome("BrowserCommands.openTab();");
  await sleep(500);
  await useNewestDashboard();
  await waitFor(() => page("return document.querySelectorAll('.story').length"));
};
/** A trusted click: Firefox's question needs one. */
const click = async (selector) => {
  const e = await waitFor(() => page("const e = document.querySelector(arguments[0]); if (!e?.offsetParent) return null; e.scrollIntoView({ block: 'center' }); return e;", [selector]));
  if (!e) throw new Error(`nothing to click: ${selector}`);
  await m.send("WebDriver:ElementClick", { id: e[ELEMENT] });
};
const type = async (selector, text) => {
  const e = await page("const e = document.querySelector(arguments[0]); e.value = ''; return e;", [selector]);
  await m.send("WebDriver:ElementSendKeys", { id: e[ELEMENT], text });
};
const escape = async () => {
  await m.context("content");
  await m.send("WebDriver:PerformActions", { actions: [{ type: "key", id: "keys", actions: [{ type: "keyDown", value: "" }, { type: "keyUp", value: "" }] }] });
  await m.send("WebDriver:ReleaseActions");
  await sleep(400);
};
const shot = async (name) => {
  await page("return 1");
  const res = await m.send("WebDriver:TakeScreenshot", { full: false });
  writeFileSync(join(outDir, `${name}.png`), Buffer.from(res.value, "base64"));
};
const PROMPT = "PopupNotifications.getNotification('addon-webext-permissions')";
const prompted = () => waitFor(() => chrome(`return !!${PROMPT}`), 5000);
const tabs = () => page("return [...document.querySelectorAll('.tab[id^=tab-]')].map((t) => t.id.slice(4))");
const notice = () => page("return document.querySelector('.notice__text')?.textContent ?? ''");
const note = () => page("return document.querySelector('#settings-region-note')?.textContent ?? ''");
const titles = () => page("return [...document.querySelectorAll('.view:not([hidden]) .story .title')].map((t) => t.textContent)");

// ---- the news: places of Bavaria the topic dictionary has never heard of ---------------
const THERE = ["Scheßlitz", "Hallstadt", "Pollenfeld"];
const news = () => Array.from({ length: 60 }, (_, i) => {
  const { near, ...it } = item(i);
  const local = i % 6 === 2;
  return { ...it, imageUrl: null, lang: "de", filed: { section: local ? "business" : ["national", "world", "business", "science", "culture"][i % 5] }, title: local ? `${THERE[((i - 2) / 6) % 3]}: ${it.title}` : it.title };
});
const seed = (profile = {}) =>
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
    [{ "fedi-news-profile": profile, "fedi-news-cache": { wallItems: { rev: REV.wallItems, value: news() }, lastFetchAt: { rev: 1, value: Date.now() } } }],
  );
const toRegion = async () => {
  await click("#settings-btn");
  await click("#settings-tab-sources");
  await click("#settings-region");
  await waitFor(() => page("return !!document.querySelector('#settings-region-town')?.offsetParent"));
};
/** Both windows. */
const closeSettings = async () => {
  await escape();
  await escape();
  await waitFor(() => page("return !document.querySelector('dialog[open]')"));
};

try {
  await m.send("Addon:Install", { path: extDir, temporary: true });
  await sleep(1500);
  await chrome("BrowserCommands.openTab();");
  await waitFor(() => chrome("return document.getElementById('extension-notification-panel')?.state === 'open'"), 5000);
  await chrome("document.getElementById('extension-new-tab-notification')?.button.click();");
  await useNewestDashboard();
  await seed();
  await openDashboard();
  check("no region: no section, and nobody was asked", !(await tabs()).includes("region") && requests.length === 0, requests);

  // ---- consent --------------------------------------------------------------------------------
  console.log("\nconsent");
  await toRegion();
  await type("#settings-region-town", "Bamberg");
  await click("#settings-region-search");
  check("the search asks for Firefox's consent", await prompted());
  await shot("prompt");
  await chrome(`${PROMPT}.secondaryActions[0].callback({}); ${PROMPT}?.remove?.();`);
  check("refused: nothing was sent, and the window says what is missing", (await waitFor(async () => (await note()) === L.region.declined)) && requests.length === 0, [await note(), requests]);
  await click("#settings-region-search");
  check("the next click asks again", await prompted());
  await chrome(`${PROMPT}.mainAction.callback({});`);

  // ---- choice ---------------------------------------------------------------------------------
  console.log("\nchoice");
  await waitFor(() => page("return document.querySelectorAll('.region-picker .places button').length"));
  const found = await page("return [...document.querySelectorAll('.region-picker .places button')].map((b) => b.textContent)");
  check("the town in the user's own country stands first", found[0] === "Bamberg, Kreisfreie Stadt Bamberg, Deutschland (Region: Bayern)", found);
  check("…and all it took was the name", requests.length === 1 && /name=Bamberg/.test(requests[0]), requests);

  // ---- unpicked ---------------------------------------------------------------------------------
  console.log("\nunpicked");
  const unpickedAt = requests.length;
  await click("#pick-done");
  check("'Done' with text that was not picked: the window stays, and says to pick", (await waitFor(async () => (await note()) === L.region.pickOne)) === true && (await page("return !!document.querySelector('#settings-region-town')?.offsetParent")), await note());
  check("…the search ran again, for the text", (await waitFor(() => requests.length === unpickedAt + 1)) === true && /name=Bamberg/.test(requests[unpickedAt]), requests);
  await waitFor(() => page("return document.querySelectorAll('.region-picker .places button').length"));

  // ---- late -----------------------------------------------------------------------------------
  console.log("\nlate");
  hold();
  await page("[...document.querySelectorAll('.region-picker .places button')].find((b) => b.textContent.includes('Bayern')).id = 'the-one'");
  await click("#the-one");
  check("chosen: the window says that the places take a while, and that nobody has to wait", (await waitFor(async () => (await note()) === L.region.fetching)) === true, await note());
  await shot("fetching");
  await closeSettings();
  const waits = await waitFor(async () => (await notice()) === SAID.waiting);
  check("the settings closed before they are there: no section yet, and the page says what it waits for", waits && !(await tabs()).includes("region"), [await notice(), await tabs()]);
  await shot("waiting");
  const before = JSON.stringify(await titles());
  letGo();
  const ready = await waitFor(async () => (await notice()) === SAID.ready, 20_000);
  check("they come, after an error the service really gives: said, with a button", ready && (await page("return document.querySelector('.notice__action')?.textContent")) === SAID.show, [await notice(), requests.length, errors]);
  check("…and the page has not changed by itself", JSON.stringify(await titles()) === before);
  await shot("ready");
  if (ready) await click(".notice__action");
  check("pressed: the edition with the section", (await waitFor(async () => (await tabs()).includes("region"))) === true, await tabs());
  check("…and nothing more to say about it", (await notice()) === "", await notice());
  if ((await tabs()).includes("region")) {
    await click("#tab-region");
    const there = await titles();
    check("every story of it names one of the region's places", there.length >= 3 && there.every((t) => THERE.some((p) => t.includes(p))), there);
    check("…the country is that of the region", (await page("return document.querySelector('#tab-national').textContent")) === "Deutschland");
  }
  await shot("section");

  // ---- new tab -------------------------------------------------------------------------------
  console.log("\nnewTab");
  const asked = requests.length;
  await openDashboard();
  await sleep(2500);
  check("another tab has the section, too", (await tabs()).includes("region"), await tabs());
  check("…and makes no request", requests.length === asked, requests.slice(asked));

  // ---- closed -------------------------------------------------------------------------------
  console.log("\nclosed");
  await seed();
  await openDashboard();
  hold();
  await toRegion();
  await type("#settings-region-town", "Bamberg");
  await click("#settings-region-search");
  await waitFor(() => page("return document.querySelectorAll('.region-picker .places button').length"));
  check("allowed once, Firefox doesn't ask again", !(await chrome(`return !!${PROMPT}`)));
  await page("[...document.querySelectorAll('.region-picker .places button')].find((b) => b.textContent.includes('Bayern')).id = 'the-one'");
  await click("#the-one");
  await closeSettings();
  await waitFor(async () => (await notice()) === SAID.waiting);
  const here = await chrome("const t = gBrowser.selectedTab; gBrowser.selectedTab = gBrowser.addTrustedTab('about:blank'); return gBrowser.tabs.indexOf(t);");
  await sleep(500);
  letGo();
  await waitFor(async () => (await tabs()).includes("region"), 20_000);
  await chrome("gBrowser.selectedTab = gBrowser.tabs[arguments[0]];", [here]);
  await sleep(800);
  check("the places came while another tab was in front: back here, the section is there", (await tabs()).includes("region") && (await notice()) === "", [await tabs(), await notice()]);
  check("the answers could all be given", errors.length === 0, errors);
} catch (err) {
  console.log("  FAIL", err.stack ?? err);
  await shot("failed").catch(() => {});
  failed++;
} finally {
  letGo();
  await ff.close();
}
console.log(`\n${failed ? `${failed} check(s) FAILED` : "all checks passed"} — screenshots in ${outDir}`);
process.exit(failed ? 1 : 0);

/**
 * "Back up or move your settings" in a real Firefox: the add-on's own page
 * (moz-extension:) hands out a real download and loads it back, with two tabs
 * open. Complements verify-profile.mjs, which covers the wording and refusals in
 * Chrome on the dev page.
 *
 *   make extension
 *   TMPDIR=/tmp/x node --experimental-websocket scripts/dev/verify-profile-firefox.mjs --firefox /path/to/firefox
 *
 * Headless, muted, throwaway profile. The system file dialog can't be driven, so
 * Firefox's file-picker component is replaced by one that picks the saved file.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { launchFirefox, sleep } from "./marionette.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const at = process.argv.indexOf("--firefox");
const binary = at >= 0 ? process.argv[at + 1] : process.env.FIREFOX;
const extDir = join(root, "dist-ext/firefox");
if (!binary || !existsSync(join(extDir, "manifest.json"))) {
  console.error("usage: verify-profile-firefox.mjs --firefox /path/to/firefox (run `make extension` first)");
  process.exit(2);
}
const ID = JSON.parse(readFileSync(join(extDir, "manifest.json"), "utf8")).browser_specific_settings.gecko.id;
const UUID = "0f1e2d3c-4b5a-4697-8a9b-0c1d2e3f4a5b";
const DASH = `moz-extension://${UUID}/dashboard.html`;
const L = JSON.parse(readFileSync(join(root, "public/lang/de-DE.json"), "utf8")).profileTransfer;
const downloads = join(process.env.TMPDIR || tmpdir(), "fedi-profile-ff-downloads");
rmSync(downloads, { recursive: true, force: true });
mkdirSync(downloads, { recursive: true });

let failed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failed++;
}
const until = async (fn, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await sleep(200);
  }
};

const ff = await launchFirefox({
  binary,
  prefs: {
    "extensions.webextensions.uuids": JSON.stringify({ [ID]: UUID }),
    "intl.accept_languages": "de-DE, de",
    "media.volume_scale": "0.0",
    "browser.download.folderList": 2,
    "browser.download.dir": downloads,
    "browser.download.useDownloadDir": true,
  },
});
const { marionette: m } = ff;
const chrome = async (script, a = []) => {
  await m.context("chrome");
  return m.exec(script, a);
};
const page = async (script, a = []) => {
  await m.context("content");
  return m.exec(script, a);
};
const click = async (selector) => {
  await m.context("content");
  const el = await m.send("WebDriver:FindElement", { using: "css selector", value: selector });
  await m.send("WebDriver:ElementClick", { id: Object.values(el.value)[0] });
};
const message = () => page("return document.querySelector('#settings-transfer-message')?.textContent ?? ''");

/** Write [key, value, rev] entries into one of the extension's IndexedDB stores. */
const put = (db, entries) =>
  page(
    `const [name, entries] = arguments;
     return new Promise((resolve, reject) => {
       const req = indexedDB.open(name, 1);
       req.onupgradeneeded = () => req.result.createObjectStore("kv");
       req.onerror = () => reject(String(req.error));
       req.onsuccess = () => {
         const tx = req.result.transaction("kv", "readwrite");
         for (const [k, value, rev] of entries) tx.objectStore("kv").put({ rev, value }, k);
         tx.oncomplete = () => { req.result.close(); resolve(true); };
       };
     });`,
    [db, entries],
  );
const read = (key) =>
  page(
    `return new Promise((resolve) => {
       const req = indexedDB.open("fedi-news-profile", 1);
       req.onsuccess = () => {
         const get = req.result.transaction("kv").objectStore("kv").get(arguments[0]);
         get.onsuccess = () => { req.result.close(); resolve(get.result?.value ?? null); };
       };
     });`,
    [key],
  );

const node = (id, interest, locked) => ({ id, label: id, parents: [], children: [], df: 5, interest, locked });
const TREE = { tech: node("tech", 0.7, true), cooking: node("cooking", -0.5, false) };

try {
  await m.send("Addon:Install", { path: extDir, temporary: true });
  await sleep(1500);
  const open = async () => {
    await chrome("BrowserCommands.openTab();");
    await until(async () => (await chrome("return gBrowser.selectedBrowser.currentURI.spec")) === DASH);
    await m.context("content");
    const handles = await m.send("WebDriver:GetWindowHandles");
    await m.send("WebDriver:SwitchToWindow", { handle: handles.at(-1) });
    return handles.at(-1);
  };
  await open();
  await page(`return browser.storage.local.set({ instance: { rev: 1, value: "social.invalid" }, accessToken: { rev: 1, value: "tok-SECRET-123" } }).then(() => true)`);
  // A refresh interval of 0 and a fresh wall: nothing else touches the storage.
  const item = {
    canonicalUrl: "https://news.example/a", postUrl: "https://social.invalid/@n/1", sharers: { 1: { favourites: 1, reblogs: 1, at: Date.now() } },
    sourcePostCreatedAt: new Date().toISOString(), kind: "article", title: "Story", description: "", imageUrl: null, outletDomain: "news.example",
    tags: [], topics: [], engagement: { favourites: 1, reblogs: 1 }, popularity: 0.5, score: 1, interestSignal: 0, gatingTopic: null, read: false,
  };
  await put("fedi-news-cache", [["wallItems", [item], 5], ["lastFetchAt", Date.now(), 1]]);
  await put("fedi-news-profile", [["topics:tree", TREE, 3], ["blockedOutlets", ["tabloid.example"], 1]]);

  const other = await open(); // a second tab, left in the background
  await until(() => page("return document.querySelectorAll('.tile').length > 0"));
  await page("window.name = 'other tab'; window.__mark = 1; return 1");
  const main = await open();
  await until(() => page("return document.querySelectorAll('.tile').length > 0"));

  console.log(`\nFirefox ${ff.version}: save`);
  await click("#settings-btn");
  await until(() => page("return !!document.querySelector('#settings-export')?.offsetParent"));
  await click("#settings-export");
  const files = await until(() => {
    const done = readdirSync(downloads).filter((f) => f.endsWith(".json"));
    return done.length > 0 && !readdirSync(downloads).some((f) => f.endsWith(".part")) ? done : null;
  });
  check("the add-on page downloads a file", files?.length === 1, files?.join(", "));
  const text = files ? readFileSync(join(downloads, files[0]), "utf8") : "{}";
  const file = JSON.parse(text);
  check("…with the profile in it", file.entries?.["topics:tree"]?.value?.tech?.interest === 0.7);
  check("…and no sign-in", !text.includes("tok-SECRET-123") && !text.includes("social.invalid"));
  check("the page says where it is", (await message()) === L.exportDone.replace("{fileName}", files?.[0]), await message());
  check("the page is still the dashboard", (await page("return location.href")) === DASH);

  console.log("\nload");
  await put("fedi-news-profile", [["topics:tree", { tech: node("tech", -1, false) }, 3], ["blockedOutlets", [], 1]]);
  // Answer the system file dialog: a stand-in picker that has already chosen.
  await chrome(
    `const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
     file.initWithPath(arguments[0]);
     const picker = {
       QueryInterface: ChromeUtils.generateQI(["nsIFilePicker"]),
       init(bc, title, mode) { this.mode = mode; }, isModeSupported: async () => true,
       appendFilters() {}, appendFilter() {}, appendRawFilter() {},
       defaultString: "", defaultExtension: "", filterIndex: 0, displayDirectory: null, displaySpecialDirectory: "",
       addToRecentDocs: false, okButtonLabel: "", capture: 0,
       get file() { return file; }, get fileURL() { return Services.io.newFileURI(file); },
       get files() { let left = [file]; return { QueryInterface: ChromeUtils.generateQI(["nsISimpleEnumerator"]), hasMoreElements: () => left.length > 0, getNext: () => left.pop() }; },
       open(cb) { Services.tm.dispatchToMainThread(() => cb.done(Ci.nsIFilePicker.returnOK)); },
     };
     const factory = { QueryInterface: ChromeUtils.generateQI(["nsIFactory"]), createInstance: (iid) => picker.QueryInterface(iid) };
     window.__fediPicker = { picker, factory }; // keep them alive
     Components.manager.QueryInterface(Ci.nsIComponentRegistrar)
       .registerFactory(Services.uuid.generateUUID(), "", "@mozilla.org/filepicker;1", factory);`,
    [join(downloads, files?.[0] ?? "")],
  );
  await click("#settings-import");
  check("the confirmation opens", await until(() => page("return document.querySelector('#transfer-confirm').open")), await message());
  await click("#transfer-confirm-replace");
  check("the page says it worked", (await until(async () => (await message()) === L.importDone, 5000)) === true, await message());
  // The page reloads itself after a moment, then starts.
  await until(() => page("return document.querySelector('#transfer-confirm-replace') === null || !document.querySelector('#settings-transfer-message')?.textContent"), 15_000).catch(() => {});
  await until(() => page("return document.querySelector('#tile-wall')?.childElementCount > 0"), 15_000);
  await sleep(1000);
  check("the interests are back", JSON.stringify((await read("topics:tree"))?.tech) === JSON.stringify(TREE.tech), JSON.stringify((await read("topics:tree"))?.tech));
  check("the hidden websites are back", JSON.stringify(await read("blockedOutlets")) === '["tabloid.example"]');
  check("this tab was reloaded", (await page("return document.querySelector('#transfer-confirm-replace') === null")) === true);
  await m.send("WebDriver:SwitchToWindow", { handle: other });
  check("the other tab was reloaded too", (await page("return performance.now()")) < 20_000 && (await page("return performance.getEntriesByType('navigation')[0].type")) === "reload");
  await m.send("WebDriver:SwitchToWindow", { handle: main });
} catch (err) {
  console.log("  FAIL", err.stack ?? err);
  failed++;
} finally {
  await ff.close();
}
console.log(`\n${failed ? `${failed} check(s) FAILED` : "all checks passed"}`);
process.exit(failed ? 1 : 0);

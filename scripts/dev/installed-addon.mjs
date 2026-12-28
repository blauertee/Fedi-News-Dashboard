/**
 * A real Firefox with the add-on installed for good, through Firefox's own install prompt, so
 * that it is still there when the browser starts again — for verify-browser-pages.mjs and
 * verify-new-tab.mjs. Headless, muted, throwaway profile. (A release Firefox takes only signed
 * add-ons; that one check is switched off in the running test browser.)
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { launchFirefox, sleep } from "./marionette.mjs";

export const UUID = "0f1e2d3c-4b5a-4697-8a9b-0c1d2e3f4a5b"; // pinned via extensions.webextensions.uuids
export const OWN = `moz-extension://${UUID}/`;
/** The page behind the toolbar button, and the one of new tabs and the home page. */
export const FULL = `${OWN}dashboard.html`;
export const NEW = `${OWN}newtab.html`;
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";

/** `ok` / `FAIL` lines, and how many failed. */
export function checks() {
  const out = {
    failed: 0,
    check(name, cond, detail = "") {
      console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
      if (!cond) out.failed++;
    },
    error(err) {
      console.log("  FAIL", err.stack ?? err);
      out.failed++;
    },
  };
  return out;
}

export async function waitFor(fn, ms = 8000) {
  for (const end = Date.now() + ms; ; await sleep(150)) {
    const v = await fn();
    if (v || Date.now() > end) return v;
  }
}

/** `extDir`: an unpacked build. `size`: of the window, [width, height]. */
export async function installedAddon({ binary, extDir, outDir, prefs = {}, size = [1280, 800] }) {
  const ID = JSON.parse(readFileSync(join(extDir, "manifest.json"), "utf8")).browser_specific_settings.gecko.id;
  const xpiDir = mkdtempSync(join(tmpdir(), "fedi-xpi-"));
  /** An installable file of an unpacked build. */
  const pack = (dir, name = "extension") => {
    const file = join(xpiDir, `${name}.xpi`);
    execFileSync("zip", ["-q", "-r", file, "."], { cwd: dir });
    return file;
  };
  const all = {
    "extensions.webextensions.uuids": JSON.stringify({ [ID]: UUID }),
    "intl.accept_languages": "de-DE, de",
    "browser.startup.page": 1, // as Firefox comes: the home page at the start (Marionette would switch it off)
    ...prefs,
  };

  const w = { ID, pack, ff: null, m: null, requests: [], tab: null };

  w.start = async (profile) => {
    w.ff = await launchFirefox({ binary, prefs: all, width: size[0], height: size[1], ...(profile ? { profile } : {}) });
    w.m = w.ff.marionette;
    w.requests = [];
    w.tab = null;
    w.ff.bidi.on("network.beforeRequestSent", (p) => w.requests.push(p.request.url));
    await w.ff.bidi.send("session.subscribe", { events: ["network.beforeRequestSent"] });
  };
  /** Quit as a user does, and start again on the same profile. */
  w.restart = async () => {
    await w.ff.close({ keep: true });
    await w.start(w.ff.profile);
    await waitFor(async () => (await w.selected()) !== "about:blank");
    await sleep(1500);
  };
  w.close = async () => {
    await w.ff?.close();
    rmSync(xpiDir, { recursive: true, force: true });
  };
  /** Requests to anybody on the web. */
  w.web = () => w.requests.filter((u) => /^https?:/.test(u));

  // ---- the browser itself ------------------------------------------------------------------------
  w.chrome = async (script, a = []) => {
    await w.m.context("chrome");
    return w.m.exec(script, a);
  };
  w.selected = () => w.chrome("return gBrowser.selectedBrowser.currentURI.spec");
  w.tabs = () => w.chrome("return gBrowser.tabs.map((t) => t.linkedBrowser.currentURI.spec)");
  /** Which pages new tabs and the home page have, and whether the add-on is on. */
  w.now = () => w.chrome(`
    const { AboutNewTab } = ChromeUtils.importESModule("resource:///modules/AboutNewTab.sys.mjs");
    const { HomePage } = ChromeUtils.importESModule("resource:///modules/HomePage.sys.mjs");
    return { newTabs: AboutNewTab.newTabURL, home: HomePage.get(), on: !!WebExtensionPolicy.getByID(arguments[0])?.active };`, [ID]);
  /** Ctrl+T; the address it shows. */
  w.newTab = async () => {
    await w.chrome("BrowserCommands.openTab();");
    await sleep(300);
    await waitFor(async () => (await w.selected()) !== "about:blank");
    return w.selected();
  };
  w.closeTabs = (prefix) => w.chrome(`gBrowser.removeTabs(gBrowser.tabs.filter((t) => t.linkedBrowser.currentURI.spec.startsWith(arguments[0])));`, [prefix]);
  /** The address bar: what it shows, and whether typing goes there. */
  w.bar = () => w.chrome("return { text: gURLBar.value, focus: gURLBar.focused }");
  w.withoutSignatures = () => w.chrome(`ChromeUtils.importESModule("resource://gre/modules/addons/XPIExports.sys.mjs").XPIExports.XPIDatabase.mustSign = () => false;`);
  /** Open an add-on's file, as from the list of downloads: Firefox asks (`prompt`). */
  w.openFile = (xpi) => w.chrome(`gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`, [pathToFileURL(xpi).href]);
  w.pressButton = async () => {
    await w.chrome(`
      const id = arguments[0].toLowerCase().replace(/[^a-z0-9_-]/g, "_") + "-browser-action";
      document.getElementById(id).querySelector(".unified-extensions-item-action-button").click();`, [ID]);
    await sleep(900);
  };
  /** Keys typed wherever the browser has its focus. */
  w.typeInBrowser = async (text) => {
    await w.m.context("chrome");
    await w.m.send("WebDriver:PerformActions", { actions: [{ type: "key", id: "k", actions: [...text].flatMap((value) => [{ type: "keyDown", value }, { type: "keyUp", value }]) }] });
    await w.m.send("WebDriver:ReleaseActions");
  };

  // ---- Firefox's prompts ----------------------------------------------------------------------------
  /** The prompt for permissions: at installation, or on a click in the page. */
  w.prompt = () => waitFor(() => w.chrome(`
    const n = PopupNotifications.getNotification("addon-webext-permissions", gBrowser.selectedBrowser);
    const box = document.getElementById("addon-webext-permissions-notification");
    if (!n || !box || PopupNotifications.panel.state !== "open") return null;
    const texts = [];
    const walk = (node) => { for (const c of [...(node.shadowRoot?.childNodes ?? []), ...node.childNodes]) { if (c.nodeType === 3 && c.data.trim()) texts.push(c.data.trim()); else if (c.nodeType === 1 && !c.hidden) walk(c); } };
    walk(box);
    return [...new Set(texts)].join(" | ");`), 8000);
  w.answer = (yes) => w.chrome(`
    const box = document.getElementById("addon-webext-permissions-notification");
    (arguments[0] ? box.button : box.secondaryButton).click();`, [yes]);
  /** Firefox's own question about a changed new-tab or home page. */
  w.question = (id) => w.chrome(`
    const box = document.getElementById(arguments[0]);
    if (!box || document.getElementById("extension-notification-panel")?.state !== "open") return null;
    return { title: box.getAttribute("label"), keep: box.button.label, manage: box.secondaryButton.label, says: box.querySelector("[id$='notification-description']")?.textContent };`, [id]);

  // ---- a page of the add-on -------------------------------------------------------------------------
  /** Take up the tab opened last that shows `address`. */
  w.newestPage = async (address = FULL) => {
    await w.m.context("content");
    for (const handle of (await w.m.send("WebDriver:GetWindowHandles")).reverse()) {
      // A tab that is just closing has no address any more, or can't be found.
      const at = await w.m.send("WebDriver:SwitchToWindow", { handle, focus: false }).then(() => w.m.exec("return location.href")).catch(() => null);
      if (at?.startsWith(address)) return (w.tab = handle);
    }
    throw new Error(`no tab shows ${address}`);
  };
  w.page = async (script, a = []) => {
    await w.m.context("content");
    await w.m.send("WebDriver:SwitchToWindow", { handle: w.tab, focus: false });
    return w.m.exec(script, a);
  };
  const find = async (selector) => {
    const e = await w.page("const e = document.querySelector(arguments[0]); e?.scrollIntoView({ block: 'nearest' }); return e;", [selector]);
    if (!e) throw new Error(`not on the page: ${selector}`);
    await w.m.send("WebDriver:SwitchToWindow", { handle: w.tab, focus: true });
    return e[ELEMENT];
  };
  /** A trusted click: only that may ask for a permission. */
  w.click = async (selector) => w.m.send("WebDriver:ElementClick", { id: await find(selector) });
  /** The same with Ctrl held down. */
  w.clickWithControl = async (selector) => {
    const origin = { [ELEMENT]: await find(selector) };
    await w.m.send("WebDriver:PerformActions", { actions: [
      { type: "key", id: "p", actions: [{ type: "keyDown", value: "\uE009" }, { type: "pause" }, { type: "pause" }, { type: "pause" }, { type: "keyUp", value: "\uE009" }] },
      { type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions: [{ type: "pause" }, { type: "pointerMove", x: 0, y: 0, origin }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }] },
    ] });
    await w.m.send("WebDriver:ReleaseActions");
  };
  /** Real keys into a field. "" is Enter. */
  w.type = async (selector, text) => w.m.send("WebDriver:ElementSendKeys", { id: await find(selector), text });
  w.press = async (value) => {
    await w.page("return 1");
    await w.m.send("WebDriver:PerformActions", { actions: [{ type: "key", id: "p", actions: [{ type: "keyDown", value }, { type: "keyUp", value }] }] });
    await w.m.send("WebDriver:ReleaseActions");
  };
  w.shot = async (name) => {
    await w.page("return 1");
    writeFileSync(join(outDir, `${name}.png`), Buffer.from((await w.m.send("WebDriver:TakeScreenshot", { full: false })).value, "base64"));
  };
  /** Store as the app does: { local, profile, cache }, each { key: { rev, value } }; null deletes. */
  w.store = ({ local = {}, profile = {}, cache = {} }) => w.page(
    `const [local, profile, cache] = arguments;
     const put = (name, entries) => new Promise((resolve, reject) => {
       const req = indexedDB.open(name, 1);
       req.onupgradeneeded = () => req.result.createObjectStore("kv");
       req.onerror = () => reject(String(req.error));
       req.onsuccess = () => {
         const tx = req.result.transaction("kv", "readwrite");
         for (const [k, v] of Object.entries(entries)) v === null ? tx.objectStore("kv").delete(k) : tx.objectStore("kv").put(v, k);
         tx.oncomplete = () => { req.result.close(); resolve(); };
       };
     });
     return browser.storage.local.set(local).then(() => put("fedi-news-profile", profile)).then(() => put("fedi-news-cache", cache)).then(() => "stored");`,
    [local, profile, cache],
  );
  /** Everything the add-on has stored, as one text. */
  w.stored = () => w.page(`
    const all = (name) => new Promise((resolve) => {
      const req = indexedDB.open(name, 1);
      req.onsuccess = () => {
        const store = req.result.transaction("kv").objectStore("kv"), keys = store.getAllKeys(), values = store.getAll();
        values.onsuccess = () => { const out = Object.fromEntries(keys.result.map((k, i) => [k, values.result[i]])); req.result.close(); resolve(out); };
      };
    });
    return Promise.all([browser.storage.local.get(null), all("fedi-news-profile"), all("fedi-news-cache")]).then((a) => JSON.stringify([...a, { ...localStorage }, { ...sessionStorage }]));`);
  return w;
}

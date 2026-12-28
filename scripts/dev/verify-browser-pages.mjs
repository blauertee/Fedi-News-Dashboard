/**
 * New tabs, the home page and the toolbar button in a real Firefox: the first minutes
 * after installing, as a user has them, and what each choice does — headless, muted,
 * throwaway profile.
 *
 *   node scripts/build-extension.mjs --target=firefox
 *   node --experimental-websocket scripts/dev/verify-browser-pages.mjs --firefox /path/to/firefox [--out dir]
 *
 * Unlike the other checks it installs the add-on for good, through Firefox's own install
 * prompt, so that it is still there when the browser starts again. (A release Firefox
 * takes only signed add-ons; that one check is switched off in the running test browser.)
 *
 * Checks, in order:
 *   install   what the install prompt says; the page opens once; Firefox has it for new
 *             tabs and as the home page before anybody was asked
 *   newTab    the first new tab shows the page, and Firefox's own question with it; its
 *             second button leads to Firefox's settings, where each of the two can be
 *             chosen; the address bar of a new tab is empty, has the focus, and takes typing
 *   setup     the first step says so, asks for the permission to look only on a click,
 *             says it plainly when that is denied, and shows what is set
 *   undo      new tabs given back to Firefox: at once Firefox's own page, no trace of the
 *             extension, which stays on; the step follows; the home page is untouched; the
 *             settings of the page say the same
 *   button    goes to the page that is open, opens one if none is
 *   restart   the page at the start of the browser while it is the home page, Firefox's
 *             own once it isn't; the choice for new tabs outlives the restart
 *
 * Exits non-zero on a failure.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launchFirefox, sleep } from "./marionette.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const binary = opt("firefox", process.env.FIREFOX);
const outDir = opt("out", join(tmpdir(), "fedi-verify-browser-pages"));
const extDir = join(root, "dist-ext/firefox");
if (!binary || !existsSync(join(extDir, "manifest.json"))) {
  console.error("usage: build the Firefox extension, then verify-browser-pages.mjs --firefox /path/to/firefox [--out dir]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const ID = JSON.parse(readFileSync(join(extDir, "manifest.json"), "utf8")).browser_specific_settings.gecko.id;
const UUID = "0f1e2d3c-4b5a-4697-8a9b-0c1d2e3f4a5b";
const OWN = `moz-extension://${UUID}/`;
const DASH = `${OWN}dashboard.html`;
const L = JSON.parse(readFileSync(join(root, "public/lang/de-DE.json"), "utf8")).browserPages;
const config = JSON.parse(readFileSync(join(root, "public/config.json"), "utf8"));
const SETUP_REV = Number(/key: "setupState", rev: (\d+)/.exec(readFileSync(join(root, "src/platform/storage/keys.ts"), "utf8"))[1]);
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";

const xpiDir = mkdtempSync(join(tmpdir(), "fedi-xpi-"));
const xpi = join(xpiDir, "extension.xpi");
execFileSync("zip", ["-q", "-r", xpi, "."], { cwd: extDir });

let failed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  if (!cond) failed++;
}

const prefs = {
  "extensions.webextensions.uuids": JSON.stringify({ [ID]: UUID }),
  "intl.accept_languages": "de-DE, de",
  "browser.startup.page": 1, // as Firefox comes: the home page at the start (Marionette would switch it off)
};
let ff, m, requests, tab;
async function start(profile) {
  ff = await launchFirefox({ binary, prefs, ...(profile ? { profile } : {}) });
  m = ff.marionette;
  requests = [];
  tab = null;
  ff.bidi.on("network.beforeRequestSent", (p) => requests.push(p.request.url));
  await ff.bidi.send("session.subscribe", { events: ["network.beforeRequestSent"] });
}
const restart = async () => {
  await ff.close({ keep: true });
  await start(ff.profile);
  await waitFor(async () => (await selected()) !== "about:blank");
  await sleep(1500);
};

const chrome = async (script, a = []) => {
  await m.context("chrome");
  return m.exec(script, a);
};
const waitFor = async (fn, ms = 8000) => {
  for (const end = Date.now() + ms; ; await sleep(150)) {
    const v = await fn();
    if (v || Date.now() > end) return v;
  }
};
const selected = () => chrome("return gBrowser.selectedBrowser.currentURI.spec");
const tabs = () => chrome("return gBrowser.tabs.map((t) => t.linkedBrowser.currentURI.spec)");
const ours = async () => (await tabs()).filter((u) => u.startsWith(OWN)).length;
/** What Firefox has, and whether the add-on is on. */
const now = () => chrome(`
  const { AboutNewTab } = ChromeUtils.importESModule("resource:///modules/AboutNewTab.sys.mjs");
  const { HomePage } = ChromeUtils.importESModule("resource:///modules/HomePage.sys.mjs");
  return { newTabs: AboutNewTab.newTabURL, home: HomePage.get(), on: !!WebExtensionPolicy.getByID(arguments[0])?.active };`, [ID]);
const newTab = async () => {
  await chrome("BrowserCommands.openTab();");
  await sleep(300);
  await waitFor(async () => (await selected()) !== "about:blank");
  return selected();
};
const newestPage = async () => {
  await m.context("content");
  for (const handle of (await m.send("WebDriver:GetWindowHandles")).reverse()) {
    await m.send("WebDriver:SwitchToWindow", { handle, focus: false });
    if ((await m.exec("return location.href")).startsWith(DASH)) return (tab = handle);
  }
  throw new Error("the page isn't open");
};
const page = async (script, a = []) => {
  await m.context("content");
  await m.send("WebDriver:SwitchToWindow", { handle: tab, focus: false });
  return m.exec(script, a);
};
/** A trusted click: only that may ask for a permission. */
const click = async (selector) => {
  const e = await page("const e = document.querySelector(arguments[0]); e?.scrollIntoView({ block: 'center' }); return e;", [selector]);
  if (!e) throw new Error(`nothing to click: ${selector}`);
  await m.send("WebDriver:SwitchToWindow", { handle: tab, focus: true });
  await m.send("WebDriver:ElementClick", { id: e[ELEMENT] });
};
const shot = async (name) => {
  await page("return 1");
  writeFileSync(join(outDir, `${name}.png`), Buffer.from((await m.send("WebDriver:TakeScreenshot", { full: false })).value, "base64"));
};
/** Firefox's prompt for permissions: at installation, or on a click in the page. */
const prompt = () => waitFor(() => chrome(`
  const n = PopupNotifications.getNotification("addon-webext-permissions", gBrowser.selectedBrowser);
  const box = document.getElementById("addon-webext-permissions-notification");
  if (!n || !box || PopupNotifications.panel.state !== "open") return null;
  const texts = [];
  const walk = (node) => { for (const c of [...(node.shadowRoot?.childNodes ?? []), ...node.childNodes]) { if (c.nodeType === 3 && c.data.trim()) texts.push(c.data.trim()); else if (c.nodeType === 1 && !c.hidden) walk(c); } };
  walk(box);
  return [...new Set(texts)].join(" | ");`), 8000);
const answer = (yes) => chrome(`
  const box = document.getElementById("addon-webext-permissions-notification");
  (arguments[0] ? box.button : box.secondaryButton).click();`, [yes]);
/** Firefox's own question about the change. */
const question = (id) => chrome(`
  const box = document.getElementById(arguments[0]);
  if (!box || document.getElementById("extension-notification-panel")?.state !== "open") return null;
  return { title: box.getAttribute("label"), keep: box.button.label, manage: box.secondaryButton.label, says: box.querySelector("[id$='notification-description']")?.textContent };`, [id]);
/** The two choices in Firefox's settings: read, or made as the page there does. */
const choices = () => chrome(`
  const w = gBrowser.tabs.map((t) => t.linkedBrowser).find((b) => b.currentURI.spec.startsWith("about:preferences"))?.contentWindow;
  const of = (id) => { const c = w.document.getElementById(id); return { value: c.controlEl?.value ?? c.value, offered: [...(c.shadowRoot?.querySelector("select") ?? c).options].map((o) => o.textContent.trim()) }; };
  return { newTabs: of("homepageNewTabs"), home: of("homepageNewWindows") };`);
const choose = async (id, value) => {
  await chrome(`
    const w = gBrowser.tabs.map((t) => t.linkedBrowser).find((b) => b.currentURI.spec.startsWith("about:preferences")).contentWindow;
    w.Preferences.getSetting(arguments[0]).value = arguments[1];`, [id, value]);
  await sleep(500);
};
const openFirefoxSettings = async () => {
  await chrome(`openPreferences("home-homeOverride");`);
  await waitFor(() => chrome(`const w = gBrowser.selectedBrowser.contentWindow; return !!w.document.getElementById("homepageNewTabs");`));
  await sleep(500);
};
const pressButton = async () => {
  await chrome(`
    const id = arguments[0].toLowerCase().replace(/[^a-z0-9_-]/g, "_") + "-browser-action";
    document.getElementById(id).querySelector(".unified-extensions-item-action-button").click();`, [ID]);
  await sleep(900);
};

/** Signed in, with the setup under way. */
const seed = () => page(
  `const put = (name, entries) => new Promise((resolve, reject) => {
     const req = indexedDB.open(name, 1);
     req.onupgradeneeded = () => req.result.createObjectStore("kv");
     req.onerror = () => reject(String(req.error));
     req.onsuccess = () => {
       const tx = req.result.transaction("kv", "readwrite");
       for (const [k, v] of Object.entries(entries)) tx.objectStore("kv").put(v, k);
       tx.oncomplete = () => { req.result.close(); resolve(); };
     };
   });
   return browser.storage.local.set({ instance: { rev: 1, value: "social.invalid" }, accessToken: { rev: 1, value: "x" } })
     .then(() => put("fedi-news-profile", { setupState: { rev: arguments[0], value: { steps: { signedIn: "done" }, running: true, offered: true } } }))
     .then(() => put("fedi-news-cache", { lastFetchAt: { rev: 1, value: Date.now() } }))
     .then(() => "seeded");`, [SETUP_REV]);
const step = () => page(`const s = document.querySelector(".step-row.is-open"); return s && { step: s.dataset.step, text: s.innerText,
  now: Object.fromEntries([...s.querySelectorAll("dl dt")].map((t) => [t.textContent, t.nextElementSibling.textContent])), show: !!s.querySelector("#setup-pages-show") }`);

try {
  await start();
  console.log(`Firefox ${ff.version}`);

  // ---- install ----------------------------------------------------------------------------
  console.log("\ninstall");
  await chrome(`ChromeUtils.importESModule("resource://gre/modules/addons/XPIExports.sys.mjs").XPIExports.XPIDatabase.mustSign = () => false;`);
  const before = await now();
  await chrome(`gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`, [pathToFileURL(xpi).href]);
  const says = await prompt();
  check("Firefox asks before installing", Boolean(says), says ?? "no prompt");
  check("…without the permission to look at its settings", Boolean(says) && !/browser settings/i.test(says));
  check("…and until then nothing has changed", JSON.stringify(await now()) === JSON.stringify(before), await now());
  await answer(true);
  await waitFor(async () => (await ours()) > 0);
  await sleep(1000);
  check("the page opens by itself, once", (await ours()) === 1, await tabs());
  const after = await now();
  check("Firefox has it for new tabs and as the home page already, before asking", after.newTabs === DASH && after.home === DASH, after);
  check("…and has not asked about it yet", (await question("extension-new-tab-notification")) === null);

  // ---- newTab -----------------------------------------------------------------------------
  console.log("\nnewTab");
  check("the first new tab shows the page", (await newTab()) === DASH);
  const q = await waitFor(() => question("extension-new-tab-notification"), 6000);
  check("…and Firefox's own question about it", q?.keep === "Keep Changes" && q.manage === "Manage New Tabs", q);
  await chrome(`document.getElementById("extension-new-tab-notification").secondaryButton.click();`);
  await waitFor(() => chrome(`return !!gBrowser.selectedBrowser.contentWindow?.document.getElementById("homepageNewTabs");`));
  await sleep(700);
  check("its second button leads to Firefox's settings, at the address the page names", (await selected()) === config.extension.homeSettingsAddress, await selected());
  const offered = await choices();
  check("…with the add-on beside Firefox's own page, for each of the two", [offered.newTabs, offered.home].every((c) => c.value === ID && c.offered[0].startsWith("Firefox Home") && c.offered.at(-1).startsWith("Extension (")), offered);
  check("…and the add-on is still on", (await now()).on);
  await newTab();
  await newTab(); // the question is asked once per session unless answered
  const bar = () => chrome("return { text: gURLBar.value, focus: gURLBar.focused }");
  await waitFor(async () => (await bar()).focus, 3000);
  check("a new tab's address bar is empty and has the focus", (await bar()).text === "" && (await bar()).focus, await bar());
  await m.context("chrome");
  await m.send("WebDriver:PerformActions", { actions: [{ type: "key", id: "k", actions: [..."wetter"].flatMap((value) => [{ type: "keyDown", value }, { type: "keyUp", value }]) }] });
  await m.send("WebDriver:ReleaseActions");
  check("…and takes what is typed, nothing else in it", (await bar()).text === "wetter", await bar());

  // ---- setup ------------------------------------------------------------------------------
  console.log("\nsetup");
  await newestPage();
  await seed();
  await page("location.reload(); return 1");
  await sleep(500);
  let s = await waitFor(() => step().catch(() => null));
  check("the first step is about it", s?.step === "browserPages" && s.text.includes(L.hint) && s.text.includes(L.button), s);
  check("…with the way to Firefox's settings", s?.text.includes(L.change) && s.text.includes(config.extension.homeSettingsAddress));
  check("…and what is set only once asked for", s?.show === true && Object.keys(s.now).length === 0 && s.text.includes(L.showHint));
  await shot("setup-before");
  await click("#setup-pages-show");
  const asks = await prompt();
  check("the click makes Firefox ask for that one permission", /Read and modify browser settings/.test(asks ?? ""), asks ?? "no prompt");
  await answer(false);
  s = await waitFor(async () => ((await step()).text.includes(L.denied) ? step() : null));
  check("denied: one sentence, and it can be asked for again", s?.show === true, s?.text);
  await click("#setup-pages-show");
  await prompt();
  await answer(true);
  s = await waitFor(async () => (Object.keys((await step()).now).length === 2 ? step() : null));
  check("allowed: it shows both", s?.now[L.newTabs] === L.thisPage && s.now[L.home] === L.thisPage, s?.now);
  await shot("setup-both");
  await click("#setup-pages-copy");
  await sleep(300);
  check("the address can be copied", (await chrome(`
    const t = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable); t.init(null); t.addDataFlavor("text/plain");
    Services.clipboard.getData(t, Ci.nsIClipboard.kGlobalClipboard); const d = {}; t.getTransferData("text/plain", d); return d.value.QueryInterface(Ci.nsISupportsString).data;`)) === config.extension.homeSettingsAddress);
  check("…and all of it asked nobody on the web but the instance", requests.filter((u) => /^https?:/.test(u) && !u.includes("social.invalid") && !/mozilla|firefox/.test(u)).length === 0, requests.filter((u) => /^https?:/.test(u)).join(", "));

  // ---- undo -------------------------------------------------------------------------------
  console.log("\nundo");
  await openFirefoxSettings();
  await choose("homepageNewTabs", "home");
  const undone = await now();
  check("new tabs given back: Firefox's own, the home page and the add-on stay", undone.newTabs === "about:newtab" && undone.home === DASH && undone.on, undone);
  s = await waitFor(async () => ((await step()).now[L.newTabs] === L.notThisPage ? step() : null));
  check("…and the step shows it at once", s?.now[L.home] === L.thisPage, s?.now);
  await shot("setup-undone");
  const had = await ours();
  const asked = requests.length;
  check("a new tab is Firefox's own", (await newTab()) === "about:newtab", await selected());
  await sleep(1000);
  check("…with no trace of the add-on", (await ours()) === had && !requests.slice(asked).some((u) => u.startsWith(OWN)) && (await question("extension-new-tab-notification")) === null, requests.slice(asked).join(", "));

  await click("#setup-later");
  await waitFor(() => page("return !!document.querySelector('#settings-btn')?.offsetParent"));
  // With nothing followed, the search for sources comes up by itself.
  await waitFor(() => page("return !!document.querySelector('dialog[open]')"), 3000);
  await page("for (const d of document.querySelectorAll('dialog[open]')) d.close(); document.querySelector('#settings-btn').click();");
  const inSettings = await waitFor(() => page("const b = document.querySelector('#settings-pages-now dl'); return b?.offsetParent ? [...b.querySelectorAll('dd')].map((d) => d.textContent) : null"));
  check("the page's settings show the same", JSON.stringify(inSettings) === JSON.stringify([L.notThisPage, L.thisPage]), inSettings);
  await page("document.querySelector('.browser-pages').scrollIntoView({ block: 'center' })");
  await sleep(400);
  await shot("settings");

  // ---- button -----------------------------------------------------------------------------
  console.log("\nbutton");
  const open = (await tabs()).length;
  await pressButton();
  check("the button goes to the page that is open", (await selected()) === DASH && (await tabs()).length === open, await tabs());
  await chrome(`gBrowser.removeTabs(gBrowser.tabs.filter((t) => t.linkedBrowser.currentURI.spec.startsWith(arguments[0])));`, [OWN]);
  await sleep(500);
  await pressButton();
  await waitFor(async () => (await ours()) > 0);
  check("…and opens one if none is", (await ours()) === 1 && (await selected()) === DASH, await tabs());

  // ---- restart ----------------------------------------------------------------------------
  console.log("\nrestart");
  await restart();
  check("the page at the start, as the home page", (await selected()) === DASH && (await ours()) === 1, await tabs());
  check("…and new tabs are still Firefox's own", (await newTab()) === "about:newtab" && (await now()).newTabs === "about:newtab", await now());
  await openFirefoxSettings();
  await choose("homepageNewWindows", "home");
  await restart();
  check("home page given back, too: Firefox's own at the start, no trace of the add-on", (await selected()) === "about:home" && (await ours()) === 0, await tabs());
  check("…which is still on", (await now()).on, await now());
  await pressButton();
  await waitFor(async () => (await ours()) > 0);
  check("…and its button opens the page", (await selected()) === DASH, await tabs());
  await openFirefoxSettings();
  await choose("homepageNewTabs", ID);
  check("chosen again in Firefox's settings, new tabs show the page", (await newTab()) === DASH, await now());
} catch (err) {
  console.log("  FAIL", err.stack ?? err);
  failed++;
} finally {
  await ff?.close();
  rmSync(xpiDir, { recursive: true, force: true });
}
console.log(`\n${failed ? `${failed} check(s) FAILED` : "all checks passed"} — screenshots in ${outDir}`);
process.exit(failed ? 1 : 0);

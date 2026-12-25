/**
 * Check the Firefox extension build in a real Firefox: headless, throwaway
 * profile, the unsigned build loaded as a temporary add-on — the same code
 * the signed .xpi carries.
 *
 *   make extension
 *   node --experimental-websocket scripts/dev/verify-firefox.mjs --firefox /path/to/firefox [--out dir] [--locale de-DE|en-US] [--video [--offline]]
 *
 * Use an official Firefox release (the tarball from mozilla.org unpacked
 * anywhere works; a snap/flatpak Firefox can't use a temporary profile). It
 * never touches your own Firefox profile or a running Firefox: the test
 * instance gets `-no-remote -profile <fresh tmp dir>`.
 *
 * Checks, in order:
 *   install     the add-on installs; no manifest warnings or errors
 *   firstRun    a fresh install opens the dashboard once (runtime.onInstalled)
 *   overrides   new-tab page and home page are the dashboard
 *   newTab      a new tab (as Ctrl+T opens it) shows the dashboard; Firefox's
 *               "Your new tab has changed" notice appears and can be kept; after
 *               that the address bar keeps the focus on new tabs
 *   login       the sign-in screen renders in the chosen locale, nothing focused
 *   warmWall    with a seeded session + cached wall (refresh not due), a new tab
 *               paints the wall from storage and makes no network request (the
 *               seeded stories have no pictures; those are the browser's to cache)
 *   dueRefresh  with the refresh due, a new tab does contact the instance (the
 *               refresh protocol, nothing else) — the positive control for warmWall
 *   hostAccess  withdrawing "access your data for all websites" shows the banner
 *               (via permissions.onRemoved); its button opens Firefox's prompt;
 *               accepting it hides the banner again
 *   video       (only with --video) inline playback in the moz-extension page,
 *               on the seeded wall of scripts/dev/video-wall.mjs: no request to
 *               any video host before play; no Referer rule before play; per
 *               provider [network — skipped with --offline]: ▶ opens the player,
 *               YouTube gets the tab-scoped Referer rule and its embed request
 *               carries the Referer, every player reaches playback (its <video>
 *               advances; a player that doesn't autoplay gets its own button
 *               pressed), no "Error 153"; closing (Esc, ✕, Back) removes the
 *               player and the rule
 *   console     no CSP violations or errors from the extension (a deliberate CSP
 *               violation at the end proves the listener catches them)
 *
 * Screenshots land in --out (default: the OS temp dir). Exits non-zero if any
 * check failed.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { launchFirefox, sleep } from "./marionette.mjs";
import { VIDEOS, VIDEO_HOSTS, seedItems } from "./video-wall.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const binary = opt("firefox", process.env.FIREFOX);
const outDir = opt("out", join(tmpdir(), "fedi-verify-firefox"));
const locale = opt("locale", "de-DE");
const video = args.includes("--video");
const offline = args.includes("--offline");
if (!binary) {
  console.error("usage: verify-firefox.mjs --firefox /path/to/firefox [--out dir] [--locale de-DE|en-US]");
  process.exit(2);
}
const extDir = join(root, "dist-ext/firefox");
if (!existsSync(join(extDir, "manifest.json"))) {
  console.error("no dist-ext/firefox — run `make extension` first");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const manifest = JSON.parse(readFileSync(join(extDir, "manifest.json"), "utf8"));
const ID = manifest.browser_specific_settings.gecko.id;
const UUID = "0f1e2d3c-4b5a-4697-8a9b-0c1d2e3f4a5b"; // pinned via extensions.webextensions.uuids
const BASE = `moz-extension://${UUID}/`;
const DASH = `${BASE}dashboard.html`;
const INSTANCE = "social.invalid";
const L = JSON.parse(readFileSync(join(root, `public/lang/${locale}.json`), "utf8"));

let failed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failed++;
}

// ---- browser --------------------------------------------------------------------

const ff = await launchFirefox({
  binary,
  prefs: {
    "extensions.webextensions.uuids": JSON.stringify({ [ID]: UUID }),
    "intl.accept_languages": locale === "de-DE" ? "de-DE, de" : "en-US, en",
  },
});
const { marionette: m, bidi } = ff;
console.log(`Firefox ${ff.version}, add-on ${ID} ${manifest.version}, locale ${locale}`);

/** BiDi: every request any tab makes, and every console/JS log entry. */
const requests = [];
const logs = [];
bidi.on("network.beforeRequestSent", (p) => requests.push({ url: p.request.url, at: Date.now() }));
bidi.on("log.entryAdded", (p) => logs.push({ level: p.level, text: p.text ?? "", url: p.source?.realm ?? "", context: p.source?.context ?? null }));
await bidi.send("session.subscribe", { events: ["network.beforeRequestSent", "log.entryAdded"] });

/** Chrome-context helpers. */
const chrome = async (script, a = []) => {
  await m.context("chrome");
  return m.exec(script, a);
};
/** Content-context: run in the dashboard tab most recently opened. */
let tabHandle = null;
const useNewestDashboardTab = async () => {
  await m.context("content");
  const handles = (await m.send("WebDriver:GetWindowHandles")).reverse();
  for (const h of handles) {
    await m.send("WebDriver:SwitchToWindow", { handle: h });
    if ((await m.exec("return location.href")).startsWith(DASH)) return (tabHandle = h);
  }
  throw new Error("no dashboard tab");
};
const page = async (script, a = []) => {
  await m.context("content");
  if (tabHandle) await m.send("WebDriver:SwitchToWindow", { handle: tabHandle });
  return m.exec(script, a);
};
const shot = async (name) => {
  await m.context("content");
  const res = await m.send("WebDriver:TakeScreenshot", {});
  writeFileSync(join(outDir, `${name}.png`), Buffer.from(res.value, "base64"));
};
const waitFor = async (fn, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await sleep(200);
  }
};
const openNewTab = async () => {
  await chrome("BrowserCommands.openTab();");
  await sleep(300);
  await waitFor(async () => (await chrome("return gBrowser.selectedBrowser.currentURI.spec")) !== "about:blank");
  return chrome("return gBrowser.selectedBrowser.currentURI.spec");
};

/** Seed the extension's storage the way the app writes it (StorageFacade wrappers). */
const seed = async ({ count, due, wall = null }) => {
  const items = wall ? [...wall] : [];
  for (let i = 0; i < (wall ? 0 : count); i++) {
    items.push({
      canonicalUrl: `https://news.example/a${i}`,
      postUrl: `https://${INSTANCE}/@n/${5000 + i}`,
      sharers: { [String(5000 + i)]: { favourites: i % 7, reblogs: 1, at: Date.now() } },
      sourcePostCreatedAt: new Date(Date.now() - i * 60000).toISOString(),
      kind: i % 5 === 0 ? "video" : "article",
      title: `Story ${i} — a headline about something happening today`,
      description: "A short description of the story that appears beneath the headline.",
      imageUrl: null,
      outletDomain: "news.example",
      tags: ["politics"],
      topics: ["politics"],
      engagement: { favourites: i % 7, reblogs: 1 },
      popularity: 0.5,
      score: 1 - i / (count * 2),
      interestSignal: 0,
      gatingTopic: null,
      read: false,
    });
  }
  const local = { instance: { rev: 1, value: INSTANCE }, accessToken: { rev: 1, value: "x" } };
  const cache = {
    wallItems: { rev: 5, value: items },
    lastFetchAt: { rev: 1, value: Date.now() - (due ? 2 * 3600_000 : 0) },
  };
  return page(
    `const [local, cache] = arguments;
     return browser.storage.local.set(local).then(() => new Promise((resolve, reject) => {
       const req = indexedDB.open("fedi-news-cache", 1);
       req.onupgradeneeded = () => req.result.createObjectStore("kv");
       req.onerror = () => reject(String(req.error));
       req.onsuccess = () => {
         const db = req.result;
         const tx = db.transaction("kv", "readwrite");
         for (const [k, v] of Object.entries(cache)) tx.objectStore("kv").put(v, k);
         tx.oncomplete = () => { db.close(); resolve("seeded"); };
         tx.onerror = () => reject(String(tx.error));
       };
     }));`,
    [local, cache],
  );
};

const isVideoHost = (url) => {
  try {
    const host = new URL(url).hostname;
    return VIDEO_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
};
const VIDEO_FILES = Object.values(VIDEOS).filter((v) => v.video.kind === "file").map((v) => v.video.src);
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const sessionRules = () => page("return browser.declarativeNetRequest.getSessionRules()");
/** A trusted click on the first element matching `selector` (a real user gesture). */
const clickEl = async (selector) => {
  const el = await page(`const e = document.querySelector(arguments[0]); if (e) e.scrollIntoView({ block: "center" }); return e;`, [selector]);
  if (!el) return false;
  await m.send("WebDriver:ElementClick", { id: el[ELEMENT] });
  return true;
};
const pressEscape = async () => {
  await m.context("content");
  await m.send("WebDriver:PerformActions", {
    actions: [{ type: "key", id: "kbd", actions: [{ type: "keyDown", value: "\uE00C" }, { type: "keyUp", value: "\uE00C" }] }],
  });
  await m.send("WebDriver:ReleaseActions");
};
/** Run `script` inside the player iframe (cross-origin: Marionette switches into it). */
const inPlayerFrame = async (script) => {
  const frame = await page("return document.querySelector('iframe.video-dialog__media')");
  if (!frame) return null;
  try {
    await m.send("WebDriver:SwitchToFrame", { element: frame[ELEMENT] });
    return await m.exec(script);
  } catch (err) {
    return { error: String(err.message ?? err).slice(0, 200) };
  } finally {
    await m.send("WebDriver:SwitchToParentFrame").catch(() => {});
  }
};
const FRAME_PROBE = "const v = document.querySelector('video'); return { text: (document.body?.innerText ?? '').slice(0, 160), video: v ? { t: v.currentTime, paused: v.paused, ready: v.readyState } : null };";

/** Inline video playback in the moz-extension page (--video). */
async function videoChecks() {
  console.log(`\nvideo${offline ? " (offline: no playback)" : ""}`);
  // Response headers as Firefox actually sent them — after declarativeNetRequest.
  await chrome(`
    window.__fediHdr = [];
    Services.obs.addObserver({ observe(s) {
      try {
        const ch = s.QueryInterface(Ci.nsIHttpChannel);
        let referer = null;
        try { referer = ch.getRequestHeader("Referer"); } catch {}
        window.__fediHdr.push({ url: ch.URI.spec, referer, status: ch.responseStatus });
      } catch {}
    } }, "http-on-examine-response");`);
  await useNewestDashboardTab();
  check("seed session + the video wall", (await seed({ due: false, wall: seedItems(INSTANCE) })) === "seeded");
  const t0 = Date.now();
  await openNewTab();
  await useNewestDashboardTab();
  await waitFor(() => page("return document.querySelectorAll('.tile__play--big').length"), 6000);
  await sleep(2500);
  const big = await page("return document.querySelectorAll('.tile__play--big').length");
  check("video tiles show the big ▶ (all seven providers)", big === 7, String(big));
  check("…the article with a clip its ▶ Video button", (await page("return document.querySelectorAll('.tile__play--pill').length")) === 1);
  const early = requests.filter((r) => r.at >= t0 && (isVideoHost(r.url) || VIDEO_FILES.includes(r.url)));
  check("no request to any video host before play", early.length === 0, early.map((r) => r.url).join(", "));
  check("no Referer rule before play", JSON.stringify(await sessionRules()) === "[]");
  await shot("video-wall");
  if (offline) {
    console.log("  skip per-provider playback (--offline)");
    return;
  }

  for (const [key, v] of Object.entries(VIDEOS)) {
    const sel = `.tile[data-url="${v.canonicalUrl}"] .tile__play`;
    const tPlay = Date.now();
    await clickEl(sel);
    await waitFor(() => page("return Boolean(document.querySelector('dialog.video-dialog[open]'))"), 4000);
    if (key === "youtube") {
      const rules = await sessionRules();
      const tab = await page("return browser.tabs.getCurrent().then((t) => t.id)");
      check("youtube: ▶ installs one Referer rule, for this tab and this page's own frames only",
        rules.length === 1 && rules[0].condition.tabIds?.[0] === tab && rules[0].condition.initiatorDomains?.join() === UUID && rules[0].action.requestHeaders[0].value === manifestReferer(), JSON.stringify(rules).slice(0, 300));
    }
    const state = await waitFor(async () => {
      const st = await page("return document.querySelector('.video-dialog__stage')?.dataset.state");
      return st === "playing" || st === "failed" ? st : null;
    }, 25000);
    check(`${key}: the player loads (state ${state})`, state === "playing");
    let clickedIntoPlayer = false;
    if (v.video.kind === "file") {
      const vs = await waitFor(async () => {
        const x = await page("const v = document.querySelector('video.video-dialog__media'); return v && { t: v.currentTime, paused: v.paused, err: v.error && v.error.code };");
        return x && x.t > 0.5 ? x : null;
      }, 20000);
      check(`${key}: the mp4 plays (currentTime ${vs?.t?.toFixed(2)})`, Boolean(vs), JSON.stringify(vs));
    } else {
      await sleep(6000);
      let frame = await inPlayerFrame(FRAME_PROBE);
      check(`${key}: no player error page`, frame && !frame.error && !/Error 15\d|configuration error|Forbidden|refused/i.test(frame.text), JSON.stringify(frame)?.slice(0, 200));
      if (!(frame?.video?.t > 0)) {
        // A player that doesn't autoplay (ARD): press its own play button — the
        // element in the middle of the player — as a person would.
        // A player that doesn't autoplay (ARD): press its own play button — a
        // real pointer click on the middle of the frame — as a person would.
        // Its UI may still be settling, so up to three presses.
        for (let attempt = 0; attempt < 3 && !(frame?.video?.t > 0); attempt++) {
          const el = await page("return document.querySelector('iframe.video-dialog__media')");
          if (!el) break;
          await m.context("content");
          await m.send("WebDriver:PerformActions", {
            actions: [{
              type: "pointer",
              id: "mouse",
              parameters: { pointerType: "mouse" },
              actions: [
                { type: "pointerMove", x: 0, y: 0, origin: { [ELEMENT]: el[ELEMENT] } },
                { type: "pointerDown", button: 0 },
                { type: "pointerUp", button: 0 },
              ],
            }],
          });
          await m.send("WebDriver:ReleaseActions");
          await sleep(5000);
          frame = await inPlayerFrame(FRAME_PROBE);
        }
        if (!(frame?.video?.t > 0)) {
          // Marionette routes neither pointer actions nor (in a top-layer
          // <dialog>) element clicks into an out-of-process frame reliably:
          // press the player's own button from inside the frame instead.
          await inPlayerFrame("const b = document.elementFromPoint(innerWidth / 2, innerHeight / 2); if (b) b.click(); return Boolean(b);");
          await sleep(6000);
          frame = await inPlayerFrame(FRAME_PROBE);
          if (frame?.video?.t > 0) console.log(`  note ${key}: started by a scripted press of its own play button (headless Marionette can't click into the frame)`);
        }
        clickedIntoPlayer = true;
      }
      check(`${key}: reaches playback (video currentTime ${frame?.video?.t?.toFixed?.(2)}${clickedIntoPlayer ? ", after pressing the player's own ▶" : ", autoplayed"})`, frame?.video?.t > 0, JSON.stringify(frame?.video));
      const hdr = (await chrome("return window.__fediHdr")).find((h) => h.url.startsWith(v.video.src.split("?")[0]));
      if (key === "youtube") {
        check("youtube: the embed request carried the Referer (as sent, after the rule)", hdr?.referer === manifestReferer(), String(hdr?.referer));
      } else if (hdr) {
        check(`${key}: no Referer rule needed (none sent from the extension page)`, hdr.referer === null, String(hdr.referer));
      }
    }
    await shot(`video-${key}`);
    if (key === "vimeo") {
      await m.send("WebDriver:Back");
      await sleep(800);
      check("vimeo: the browser's Back closes the player (and stays on the dashboard)",
        !(await page("return Boolean(document.querySelector('dialog.video-dialog[open]'))")) && (await page("return location.href")) === DASH);
    } else if (clickedIntoPlayer) {
      await clickEl(".video-dialog__close");
    } else {
      await pressEscape();
    }
    await sleep(700);
    const left = await page("return { open: Boolean(document.querySelector('dialog.video-dialog[open]')), media: document.querySelectorAll('video, iframe').length }");
    check(`${key}: closed and torn down`, !left.open && left.media === 0, JSON.stringify(left));
    if (key === "youtube") check("youtube: …and the Referer rule is gone", JSON.stringify(await sessionRules()) === "[]");
    void tPlay;
  }
  check("no Referer rule left behind", JSON.stringify(await sessionRules()) === "[]");
}

/** The Referer the extension sets (config.json, as packaged). */
function manifestReferer() {
  return JSON.parse(readFileSync(join(extDir, "config.json"), "utf8")).extension.embedReferer;
}

try {
  // Every console message in every process (content processes forward theirs).
  await chrome(`
    window.__fediMsgs = [];
    Services.console.registerListener({ observe(msg) {
      try {
        const e = msg.QueryInterface(Ci.nsIScriptError);
        window.__fediMsgs.push({ cat: e.category, text: e.errorMessage, src: e.sourceName, warn: !!(e.flags & 1) });
      } catch { window.__fediMsgs.push({ cat: "", text: msg.message, src: "" }); }
    }});`);

  // ---- install + first run ------------------------------------------------------
  console.log("\ninstall / firstRun / overrides");
  const installed = await m.send("Addon:Install", { path: extDir, temporary: true });
  check("add-on installs", installed.value === ID, installed.value);
  await sleep(1500);
  const msgs0 = await chrome("return window.__fediMsgs");
  const manifestMsgs = msgs0.filter((x) => /manifest/i.test(x.text) && (x.text.includes(ID) || x.src.includes(UUID) || /Reading manifest/i.test(x.text)));
  check("no manifest warnings or errors", manifestMsgs.length === 0, manifestMsgs.map((x) => x.text).join(" | "));
  const tabs = await chrome("return gBrowser.tabs.map(t => t.linkedBrowser.currentURI.spec)");
  check("a fresh install opens the dashboard once", tabs.filter((u) => u === DASH).length === 1, tabs.join(", "));
  const over = await chrome(`
    const { AboutNewTab } = ChromeUtils.importESModule("resource:///modules/AboutNewTab.sys.mjs");
    const { HomePage } = ChromeUtils.importESModule("resource:///modules/HomePage.sys.mjs");
    return { newtab: AboutNewTab.newTabURL, home: HomePage.get() };`);
  check("new-tab page is the dashboard", over.newtab === DASH, over.newtab);
  check("home page is the dashboard", over.home === DASH, over.home);
  const button = await chrome(`
    const id = ${JSON.stringify(ID)}.toLowerCase().replace(/[^a-z0-9_-]/g, "_") + "-browser-action";
    const node = document.getElementById(id);
    return node ? (node.closest("#nav-bar") ? "navbar" : "elsewhere") : "missing";`);
  check("toolbar button sits in the navigation bar", button === "navbar", button);

  // ---- new tab + login -------------------------------------------------------------
  console.log("\nnewTab / login");
  const url1 = await openNewTab();
  check("a new tab shows the dashboard", url1 === DASH, url1);
  // The panel opens a moment after the tab does.
  const readNotice = () => chrome(`
    const n = document.getElementById("extension-new-tab-notification");
    const panel = document.getElementById("extension-notification-panel");
    return { shown: !!n && panel?.state === "open", label: n?.getAttribute("label"), button: n?.button?.label };`);
  await waitFor(async () => (await readNotice()).shown, 5000);
  const notice = await readNotice();
  check("Firefox shows its 'new tab has changed' notice", notice.shown, `${notice.label} [${notice.button}]`);
  if (notice.shown) await chrome(`document.getElementById("extension-new-tab-notification").button.click();`);
  await useNewestDashboardTab();
  await waitFor(() => page("return !!document.querySelector('.login__title')"));
  const login = await page(`return {
    lang: document.documentElement.lang, title: document.title,
    heading: document.querySelector('.login__title')?.textContent,
    focused: document.activeElement?.localName,
    banner: !!document.querySelector('.host-access:not([hidden])'),
    debugHook: typeof window.__fedi }`);
  check(`login renders in ${locale}`, login.lang === locale && login.heading === L.login.title, `${login.lang}: ${login.heading}`);
  check("tab title from the locale", login.title === L.app.documentTitle, login.title);
  check("nothing on the page takes the focus", login.focused === "body", login.focused);
  check("no host-access banner while access is granted", !login.banner);
  check("debug hook absent", login.debugHook === "undefined", login.debugHook);
  await shot("login");
  const url2 = await openNewTab();
  const focus = await chrome("return { url: gBrowser.selectedBrowser.currentURI.spec, urlbar: gURLBar.focused }");
  check("after 'Keep Changes', a new tab focuses the address bar", url2 === DASH && focus.urlbar, JSON.stringify(focus));

  // ---- warm wall: seeded, not due -----------------------------------------------------
  console.log("\nwarmWall / dueRefresh");
  await useNewestDashboardTab();
  check("seed session + 24 cached stories", (await seed({ count: 24, due: false })) === "seeded");
  const t0 = Date.now();
  await openNewTab();
  await useNewestDashboardTab();
  const painted = await waitFor(() => page("return document.querySelectorAll('.tile').length"), 5000);
  const paintMs = Date.now() - t0;
  check("a new tab paints the cached wall", painted > 0, `${painted} tiles in ≤${paintMs} ms`);
  await sleep(2500); // give any stray request time to show up
  const firstTitle = await page("return document.querySelector('.tile')?.innerText.split('\\n').find(l => l.startsWith('Story')) ?? ''");
  check("…with the seeded stories", firstTitle.startsWith("Story"), firstTitle.slice(0, 60));
  const warmReqs = requests.filter((r) => r.at >= t0 && /^https?:/.test(r.url));
  check("…and no network request at all (refresh not due)", warmReqs.length === 0, warmReqs.map((r) => r.url).join(", "));
  await shot("wall");

  await seed({ count: 24, due: true });
  const t1 = Date.now();
  await openNewTab();
  await useNewestDashboardTab();
  await waitFor(() => requests.some((r) => r.at >= t1 && r.url.includes(INSTANCE)), 8000);
  const dueReqs = requests.filter((r) => r.at >= t1 && /^https?:/.test(r.url));
  const onlyInstance = dueReqs.every((r) => new URL(r.url).host === INSTANCE);
  check(
    "refresh due: the new tab contacts the instance, nothing else",
    dueReqs.length > 0 && onlyInstance,
    [...new Set(dueReqs.map((r) => new URL(r.url).pathname))].join(", "),
  );
  check("…the cached wall stays up meanwhile", (await page("return document.querySelectorAll('.tile').length")) > 0);

  // ---- host access banner ------------------------------------------------------------
  console.log("\nhostAccess");
  await chrome(`
    const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
    const ext = WebExtensionPolicy.getByID(${JSON.stringify(ID)}).extension;
    return ExtensionPermissions.remove(${JSON.stringify(ID)}, { permissions: [], origins: ["<all_urls>"] }, ext);`);
  const shown = await waitFor(() => page("return !!document.querySelector('.host-access:not([hidden])')"), 4000);
  const bannerText = await page("return document.querySelector('.host-access__title')?.textContent ?? ''");
  check("withdrawing website access shows the banner at once", shown, bannerText);
  check("…in the page's language", bannerText === L.hostAccess.title);
  await shot("host-access");
  // Fresh tab: the startup check (not just the event) finds it missing too.
  await openNewTab();
  await useNewestDashboardTab();
  check("a new tab shows it on startup too", await waitFor(() => page("return !!document.querySelector('.host-access:not([hidden])')"), 4000));
  const grantEl = await page("return document.querySelector('.host-access__grant')");
  await m.send("WebDriver:ElementClick", { id: grantEl["element-6066-11e4-a52e-4f735466cecf"] });
  const prompt = await waitFor(
    () => chrome(`const n = PopupNotifications.getNotification("addon-webext-permissions"); return n ? n.id : null;`),
    4000,
  );
  check("its button opens Firefox's permission prompt", Boolean(prompt), String(prompt));
  if (prompt) {
    await chrome(`PopupNotifications.getNotification("addon-webext-permissions").mainAction.callback({});`);
  }
  const hidden = await waitFor(() => page("return !!document.querySelector('.host-access[hidden]')"), 4000);
  check("accepting it hides the banner again", hidden);
  const granted = await page(`return browser.permissions.contains({ origins: ["<all_urls>"] })`);
  check("…and the permission is back", granted === true);

  // ---- video ---------------------------------------------------------------------------
  if (video) await videoChecks();

  // ---- console ------------------------------------------------------------------------
  console.log("\nconsole");
  const msgs = await chrome("return window.__fediMsgs");
  const ours = msgs.filter((x) => x.src.includes(UUID) || x.text.includes(UUID));
  const csp = ours.filter((x) => /CSP/i.test(x.cat) || /Content-Security-Policy/i.test(x.text));
  check("no CSP violations from the extension", csp.length === 0, csp.map((x) => x.text).join(" | "));
  // Expected: the due refresh against social.invalid fails (no such host) and the
  // app logs that as a warning. Anything else is unexpected.
  const unexpected = ours.filter((x) => !x.warn && !/CSP/i.test(x.cat));
  check("no script errors from the extension", unexpected.length === 0, unexpected.map((x) => `${x.cat}: ${x.text}`).join(" | ").slice(0, 600));
  // Only the extension's own pages count: errors a third-party video player
  // logs inside its own frame (--video) are that player's business.
  const tree = await bidi.send("browsingContext.getTree", { maxDepth: 0 });
  const topLevel = new Set(tree.contexts.map((c) => c.context));
  const consoleErrors = logs.filter(
    (l) => l.level === "error" && (!l.context || topLevel.has(l.context)) && !/social\.invalid|NetworkError|network/i.test(l.text),
  );
  check("no console errors (beyond the expected failed refresh)", consoleErrors.length === 0, consoleErrors.map((l) => l.text).join(" | ").slice(0, 600));
  // Positive control: the listener does see a CSP violation on this page.
  await page(`const s = document.createElement("script"); s.textContent = "1"; document.head.appendChild(s); return 1;`);
  await sleep(600);
  const after = await chrome("return window.__fediMsgs");
  check("(control) a deliberate inline script is caught as a CSP violation", after.slice(msgs.length).some((x) => /CSP/i.test(x.cat)));
} catch (err) {
  console.log("  FAIL", err.stack ?? err);
  failed++;
} finally {
  await ff.close();
}

console.log(`\n${failed ? `${failed} check(s) FAILED` : "all checks passed"} — screenshots in ${outDir}`);
process.exit(failed ? 1 : 0);

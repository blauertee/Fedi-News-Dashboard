/**
 * The Android app's own web bundle (`dist-android/www`) in headless Chrome, held like a phone:
 * at its real address `https://localhost/`, with touch, a phone's screen, its cut-out and bars, and a
 * stand-in for Capacitor's bridge that behaves as the native side does where the app relies on
 * it (docs/DEBUG.md, "The Android app without a phone"). Shared by verify-phone.mjs and
 * verify-reader.mjs. No request leaves the computer: what `route` doesn't answer gets a 503.
 *
 * It is not a phone. What only one can show — the WebView itself, the native plugins, the browser
 * tab over the app, real insets — is in docs/RELEASE-CHECKLIST.md.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, evaluate, sleep, stubNetwork } from "./cdp.mjs";
import { INSTANCE, REGION, REV, clockScript, regionPlaces } from "./front-page.fixtures.mjs";

/** The bundle looked at; `WWW=<dir>`: another build's, to see what a check says about that. */
const WWW = process.env.WWW ?? fileURLToPath(new URL("../../dist-android/www/", import.meta.url));
const ORIGIN = "https://localhost";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".txt": "text/plain", ".svg": "image/svg+xml" };

/** The bridge, as a page script. What the app asks of the phone is noted in `window.__phone`. */
function bridgeScript({ insets, prefs, safeBridge }) {
  return `(() => {
    if (location.origin !== ${JSON.stringify(ORIGIN)}) return;
    const notes = (window.__phone = { opened: [], http: [], minimized: 0, bars: [], style: null, saved: [] });
    const listeners = {};
    const on = (plugin) => (event, cb) => {
      const key = plugin + ":" + event;
      (listeners[key] ??= new Set()).add(cb);
      return { remove: () => void listeners[key].delete(cb) }; // no promise, as on a phone
    };
    window.__fire = (key, data = {}) => (listeners[key]?.size ? (listeners[key].forEach((cb) => cb(data)), true) : false);
    // Back as Capacitor's App plugin has it: a listener is asked; without one the page goes back, or nothing happens.
    window.__back = () => window.__fire("App:backButton", { canGoBack: history.length > 1 }) || void history.back();
    if (${safeBridge}) window.androidBridge = new EventTarget();
    const PREFS = "phone-prefs:";
    const seeded = ${JSON.stringify(prefs)};
    if (!localStorage.getItem(PREFS + "seeded")) {
      for (const [k, v] of Object.entries(seeded)) localStorage.setItem(PREFS + k, JSON.stringify(v));
      localStorage.setItem(PREFS + "seeded", "1");
    }
    window.Capacitor = {
      isNativePlatform: () => true,
      Plugins: {
        CapacitorHttp: {
          // The native client: any address, header names as sent, JSON parsed on the way, bytes as base64 in lines.
          async request({ url, method = "GET", headers = {}, data, responseType = "text", readTimeout }) {
            notes.http.push({ url, method, headers });
            const abort = new AbortController();
            const timer = readTimeout ? setTimeout(() => abort.abort(), readTimeout) : 0;
            try {
              const res = await fetch(url, { method, headers, body: data, signal: abort.signal, credentials: "omit", referrerPolicy: "no-referrer" });
              const type = res.headers.get("content-type") ?? "";
              const out = { status: res.status, url: res.url, headers: { "Content-Type": type } };
              if (type.includes("application/json")) {
                const text = await res.text();
                try { out.data = JSON.parse(text); } catch { out.data = text; }
              } else if (responseType === "arraybuffer" && res.status < 400) {
                const bytes = new Uint8Array(await res.arrayBuffer());
                let binary = "";
                for (let i = 0; i < bytes.length; i += 4096) binary += String.fromCharCode(...bytes.subarray(i, i + 4096));
                out.data = btoa(binary).replace(/.{76}/g, "$&\\n");
              } else out.data = await res.text();
              return out;
            } catch (err) {
              throw Object.assign(new Error(err.name === "AbortError" ? "timeout" : String(err.message)), { code: err.name === "AbortError" ? "SocketTimeoutException" : "UnknownHostException" });
            } finally { clearTimeout(timer); }
          },
        },
        Preferences: {
          get: async ({ key }) => ({ value: localStorage.getItem(PREFS + key) }),
          set: async ({ key, value }) => localStorage.setItem(PREFS + key, value),
          remove: async ({ key }) => localStorage.removeItem(PREFS + key),
          keys: async () => ({ keys: Object.keys(localStorage).filter((k) => k.startsWith(PREFS) && k !== PREFS + "seeded").map((k) => k.slice(PREFS.length)) }),
        },
        Browser: { open: async ({ url }) => void notes.opened.push(url), close: async () => {}, addListener: on("Browser") },
        App: { addListener: on("App"), getLaunchUrl: async () => null, minimizeApp: async () => void notes.minimized++ },
        SystemBars: { setStyle: async ({ style }) => void (notes.style = style), hide: async () => void notes.bars.push("hide"), show: async () => void notes.bars.push("show") },
        FileSaver: { save: async (file) => (notes.saved.push(file), { saved: notes.saves !== false }) },
      },
    };
    // The insets come as properties on <html>, once the page is there (Capacitor's SystemBars).
    window.__insets = ({ top = 0, right = 0, bottom = 0, left = 0 }) => {
      for (const [side, px] of Object.entries({ top, right, bottom, left })) document.documentElement.style.setProperty("--safe-area-inset-" + side, px + "px");
    };
    document.addEventListener("DOMContentLoaded", () => window.__insets(${JSON.stringify(insets)}));
  })();`;
}

/** Entries for the app's IndexedDB stores, as StorageFacade keeps them: { key: [value, revision] }. */
function seedDatabases(cache, profile) {
  return `(async () => {
    const put = (name, entries) => new Promise((resolve, reject) => {
      const open = indexedDB.open(name, 1);
      open.onupgradeneeded = () => open.result.createObjectStore("kv");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction("kv", "readwrite");
        for (const [key, [value, rev]] of Object.entries(entries)) tx.objectStore("kv").put({ rev, value }, key);
        tx.oncomplete = () => (open.result.close(), resolve());
        tx.onabort = () => reject(tx.error);
      };
    });
    await put("fedi-news-cache", ${JSON.stringify(cache)});
    await put("fedi-news-profile", ${JSON.stringify(profile)});
    return "seeded";
  })()`;
}

/**
 * Start the app on a phone. `items`: the news pool; `route`: who answers requests (a fixture
 * server's), `null` for a 503. `signedIn: false` starts at the sign-in. Returns the usual
 * helpers of a check, and `turn` to hold the phone the other way.
 */
export async function phone({
  width, height, dpr = 2, insets = {}, items = [], now = Date.now(), lang = "de-DE", theme = "light", signedIn = true,
  cache = {}, profile = {}, route = async () => null, safeBridge = true, args = [],
} = {}) {
  if (!existsSync(join(WWW, "app.js"))) throw new Error("no dist-android/www — run node scripts/build-android.mjs first");
  const browser = await launch({ width, height, args: ["--disable-web-security", `--lang=${lang}`, `--accept-lang=${lang}`, ...args], quiet: true });
  const { send } = browser;
  const hold = (w, h) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: dpr, mobile: true, screenOrientation: w > h ? { type: "landscapePrimary", angle: 90 } : { type: "portraitPrimary", angle: 0 } });
  await hold(width, height);
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Emulation.setEmitTouchEventsForMouse", { enabled: false });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  await send("Page.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: clockScript(now) });
  const prefs = signedIn ? { instance: { rev: 1, value: INSTANCE }, accessToken: { rev: 1, value: "x" }, tokenScopes: { rev: 1, value: ["read", "write:follows", "write:lists"] } } : {};
  await send("Page.addScriptToEvaluateOnNewDocument", { source: bridgeScript({ insets, prefs, safeBridge }) });
  const asked = [];
  await stubNetwork(browser, async (req) => {
    const u = new URL(req.url);
    if (u.origin === ORIGIN) {
      const path = u.pathname === "/" ? "index.html" : u.pathname.slice(1);
      if (path === "blank") return { status: 200, headers: { "Content-Type": "text/html" }, body: "<!doctype html><title>blank</title>" };
      const file = join(WWW, path);
      if (!existsSync(file)) return { status: 404, body: "" };
      return { status: 200, headers: { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" }, body64: readFileSync(file).toString("base64") };
    }
    asked.push({ url: req.url, headers: req.headers });
    return (await route(req)) ?? { status: 503, body: "" };
  });
  const ev = (expr) => evaluate(send, expr);
  const until = async (expr, want = Boolean, ms = 15_000) => {
    let v;
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(60)) if (want((v = await ev(expr)))) return v;
    return v;
  };
  // The databases first, on an empty page of the same address; then the app.
  await send("Page.navigate", { url: `${ORIGIN}/blank` });
  await until("document.readyState === 'complete' && location.pathname === '/blank'");
  const stores = {
    ...(items.length ? { wallItems: [items, REV.wallItems], lastFetchAt: [now, REV.lastFetchAt], regionPlaces: [regionPlaces(now), 1] } : {}),
    ...cache,
  };
  const seeded = await ev(seedDatabases(stores, { homeRegion: [REGION, 1], ...profile }));
  if (seeded !== "seeded") throw new Error(`couldn't seed the app's storage: ${JSON.stringify(seeded)}`);
  await send("Page.navigate", { url: `${ORIGIN}/` });
  const up = await until("location.pathname === '/' && (!!document.querySelector('#login-title, #setup') || !!document.querySelector('main .view'))", Boolean, 30_000);
  if (!up) throw new Error(`the app didn't start: ${await ev("document.body?.innerText.slice(0, 200)")} ${browser.errors.join(" | ")}`);
  await sleep(500);

  /** A finger on the middle of an element (the `nth` of its kind). */
  const tap = async (selector, nth = 0) => {
    const at = await ev(`(() => { const e = document.querySelectorAll(${JSON.stringify(selector)})[${nth}]; if (!e) return null; e.scrollIntoView({ block: "nearest", inline: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (!at) throw new Error(`nothing to tap: ${selector}`);
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(150); // the click comes of itself
  };
  const shot = async (path) => {
    await ev("Promise.allSettled(document.getAnimations().map((a) => a.finished)).then(() => 1)");
    const r = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(path, Buffer.from(r.result.data, "base64"));
  };
  return {
    ...browser, ev, until, tap, shot, asked,
    /** Hold the phone the other way; its cut-out and bars move along. */
    turn: async (w, h, sides = {}) => {
      await ev(`window.__insets(${JSON.stringify(sides)})`);
      await hold(w, h);
      await sleep(400);
    },
    /** The Back key. */
    back: async () => {
      await ev("void window.__back()");
      await sleep(250);
    },
    notes: () => ev("window.__phone"),
    /** Errors of the page's own, without the requests this check doesn't answer. */
    real: () => browser.errors.filter((e) => !/\.invalid|\.example|ERR_|Failed to load resource|net::|HTTP 503/.test(e)),
  };
}

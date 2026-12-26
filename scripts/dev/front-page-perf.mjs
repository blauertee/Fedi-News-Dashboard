/**
 * How long the front page keeps a slow computer busy: the Chrome extension build
 * (one bundle, as it ships) with the CPU throttled through DevTools.
 *
 *   make extension
 *   node --experimental-websocket scripts/dev/front-page-perf.mjs [pool.json] [--throttle 4] [--runs 5]
 *
 * Measured, each `--runs` times, as median and worst:
 *   warm open   a stored edition: navigation → first story painted, and the longest
 *               main-thread task until everything has settled
 *   tab switch  click → the other view painted, for a view opened the first time and again
 *   new edition click on "Show n new stories" → painted, composed from the whole pool
 *
 * `pool.json` is a pool of real items (real-pool.mjs); without it a made-up one of
 * 300. Pictures are answered here with one small picture, nothing leaves the
 * machine. Exits non-zero if the longest task of a warm open is over `--limit` ms
 * (default 200). Run it alone, or it measures the other programs.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, evaluate, sleep, stubNetwork } from "./cdp.mjs";
import { INSTANCE, REV, clockScript, item, pool, server } from "./front-page.fixtures.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(`--${name}`) ? Number(args[args.indexOf(`--${name}`) + 1]) : fallback);
const file = args[0] && !args[0].startsWith("--") ? args[0] : null;
const [throttle, runs, limit] = [opt("throttle", 4), opt("runs", 5), opt("limit", 200)];
const ext = join(resolve(dirname(fileURLToPath(import.meta.url)), "../.."), "dist-ext/chrome");
if (!existsSync(join(ext, "manifest.json"))) {
  console.error("no dist-ext/chrome — run `make extension` first");
  process.exit(2);
}
const items = file ? JSON.parse(readFileSync(file, "utf8")) : pool(300);
// The page's clock stands where the pool does.
const NOW = file ? Math.max(...items.map((i) => Date.parse(i.sourcePostCreatedAt))) + 60_000 : Date.now();

const browser = await launch({
  width: 1366, height: 768, quiet: true, waitFor: (t) => t.url.endsWith("/background.js"),
  args: [`--load-extension=${ext}`, `--disable-extensions-except=${ext}`, "--lang=de-DE", "--accept-lang=de-DE"],
});
const { send } = browser;
const ev = (expr) => evaluate(send, expr);
const dash = `chrome-extension://${new URL(browser.targets.find((t) => t.url.endsWith("/background.js")).url).host}/dashboard.html`;
const picture = server().route;
await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
await stubNetwork(browser, (req) => (/^https?:/.test(req.url) ? (new URL(req.url).host === INSTANCE ? { status: 503, body: "" } : picture({ url: "https://pictures.example/1.png" })) : null));
await send("Page.addScriptToEvaluateOnNewDocument", { source: `${clockScript(NOW)};(() => {
  window.__tasks = [];
  new PerformanceObserver((l) => window.__tasks.push(...l.getEntries().map((e) => ({ at: e.startTime, ms: e.duration })))).observe({ type: "longtask", buffered: true });
  // Painted: the frame after the one in which the first story appears.
  new MutationObserver((_, o) => { if (!document.querySelector(".story")) return; o.disconnect(); requestAnimationFrame(() => setTimeout(() => { window.__painted = performance.now(); })); }).observe(document, { subtree: true, childList: true });
})()` });
const until = async (expr, ms = 30_000) => {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(50)) if (await ev(expr)) return true;
  throw new Error(`waited too long for: ${expr}`);
};
const open = async () => {
  await send("Page.navigate", { url: "about:blank" });
  await send("Page.navigate", { url: dash });
  await until("window.__painted > 0");
};
/** Nothing long has run for a second. */
const settled = () => until("(() => { const last = window.__tasks.at(-1); return !last || performance.now() - last.at - last.ms > 1000; })()");
const stats = (values) => {
  const v = [...values].sort((a, b) => a - b);
  return { median: Math.round(v[Math.floor(v.length / 2)]), worst: Math.round(v.at(-1)) };
};
const show = (name, values) => {
  const s = stats(values);
  console.log(`  ${name.padEnd(46)} ${String(s.median).padStart(5)} ms   worst ${s.worst} ms`);
  return s;
};

let failed = false;
try {
  await send("Page.navigate", { url: dash });
  await until("!!document.querySelector('#login-title')");
  await ev(`(async () => {
    await chrome.storage.local.set({ instance: { rev: 1, value: "${INSTANCE}" }, accessToken: { rev: 1, value: "x" } });
    await new Promise((resolve, reject) => {
      const req = indexedDB.open("fedi-news-cache", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("kv");
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const tx = req.result.transaction("kv", "readwrite");
        tx.objectStore("kv").put({ rev: ${REV.wallItems}, value: ${JSON.stringify(items)} }, "wallItems");
        tx.objectStore("kv").put({ rev: 1, value: Date.now() }, "lastFetchAt");
        tx.oncomplete = () => { req.result.close(); resolve(); };
      };
    });
  })()`);
  await open(); // composes the edition
  await settled();
  const count = await ev("[...document.querySelectorAll('.tab[id^=tab-]')].length");
  console.log(`${items.length} items, ${count} views, CPU throttled ${throttle}x, ${runs} runs`);
  await send("Emulation.setCPUThrottlingRate", { rate: throttle });

  const [painted, longest, before] = [[], [], []];
  for (let i = 0; i < runs; i++) {
    await open();
    await settled();
    const { at, tasks } = await ev("({ at: window.__painted, tasks: window.__tasks })");
    painted.push(at);
    longest.push(Math.max(0, ...tasks.map((t) => t.ms)));
    before.push(Math.max(0, ...tasks.filter((t) => t.at < at).map((t) => t.ms)));
  }
  show("warm open: first story painted after", painted);
  show("warm open: longest task until then", before);
  failed = show("warm open: longest task at all", longest).median > limit;

  const click = (selector, ready = "true") => ev(`new Promise((resolve) => {
    const t = performance.now();
    document.querySelector(${JSON.stringify(selector)}).click();
    const check = () => (${ready}) ? requestAnimationFrame(() => setTimeout(() => resolve(performance.now() - t))) : setTimeout(check, 4);
    check();
  })`);
  const [first, again] = [[], []];
  for (let i = 0; i < runs; i++) {
    await open();
    await settled();
    for (const times of [first, again]) {
      for (const id of await ev("[...document.querySelectorAll('.tab[id^=tab-]')].map((t) => t.id)")) times.push(await click(`#${id}`));
    }
  }
  show("tab switch, view shown the first time", first);
  show("tab switch, view shown again", again);

  const [composed, blocked] = [[], []];
  for (let i = 0; i < runs; i++) {
    const news = Array.from({ length: 8 }, (_, k) => item(2000 + 10 * i + k, { ageMin: 0, outletDomain: `new${i}-${k}.example`, section:["germany", "world", "economy", "culture"][k % 4], popularity: 0.95, score: 0.95 }, NOW + 60_000 * i));
    await ev(`new BroadcastChannel("fedi-news:wall").postMessage({ type: "refreshed", at: Date.now() + Math.random(), newItems: ${JSON.stringify(news)}, updated: [] }); 0`);
    await until("!!document.querySelector('.update[data-state=new] .btn')");
    await settled();
    await ev("window.__tasks.length = 0; window.__line = document.querySelector('.view'); 0");
    composed.push(await click(".update .btn", "!window.__line.isConnected && document.querySelector('.story')"));
    await sleep(300);
    blocked.push(Math.max(0, ...(await ev("window.__tasks")).map((t) => t.ms)));
    await settled();
  }
  show("new edition: painted after the click", composed);
  show("new edition: longest task", blocked);
} finally {
  browser.close();
}
if (failed) console.log(`\nFAIL: a warm open blocks for more than ${limit} ms`);
process.exit(failed ? 1 : 0);

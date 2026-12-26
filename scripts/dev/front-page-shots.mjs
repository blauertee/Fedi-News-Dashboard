/**
 * Screenshots of the front page with a pool of real items (real-pool.mjs), at a
 * chosen time of day. No request leaves the machine: the instance is a stub, and
 * the pool's own pictures are on the outlets' servers. So each is drawn as a card
 * with its address on it, which shows whether a story has *its* picture; with
 * `--pictures` it is one of a folder of local ones instead — any of them, whatever
 * the story is about — to judge the layout.
 *
 *   npm run build && npm run serve
 *   node --experimental-websocket scripts/dev/front-page-shots.mjs <pool.json> <now> <outDir> [options]
 *
 *   --pictures <dir>    local pictures to show, dealt out blindly (default: each picture's address)
 *   --views a,b         views to open (default overview,national,videos), and what lies over them:
 *                       menu, why, editions, saved, read, interests, settings, settings-<page>, pick, logout, player
 *   --size WxH          default 1366x650; under 600 px wide it is a phone
 *   --lang de-DE        --theme light|dark   --text normal|large|xlarge   --simple
 *   --read url,…        addresses in the read history   --weather
 *   --region <file>     the region set, with its places: { home: HomeRegion, places: Gazetteer } (src/region/region.ts)
 *   --book <file>       what is known about the sources (real-pool.mjs --book): without it nothing leads
 *   --prefix name       start of the file names          --full  whole page, not one screen
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, evaluate, sleep, stubNetwork, started, reload } from "./cdp.mjs";
import { REV, TOPICS } from "./front-page.fixtures.mjs";

const [poolFile, at, outDir, ...rest] = process.argv.slice(2);
if (!poolFile || !at || !outDir) {
  console.error("usage: node --experimental-websocket scripts/dev/front-page-shots.mjs <pool.json> <now> <outDir> [options]");
  process.exit(1);
}
const opt = (name, fallback) => (rest.includes(`--${name}`) ? rest[rest.indexOf(`--${name}`) + 1] : fallback);
const has = (name) => rest.includes(`--${name}`);
const NOW = Date.parse(at);
const [width, height] = opt("size", "1366x650").split("x").map(Number);
const lang = opt("lang", "de-DE");
const views = opt("views", "overview,national,videos").split(",");
const prefix = opt("prefix", "front-page");
const pictures = opt("pictures", null);
const files = pictures ? readdirSync(pictures).filter((f) => /\.(webp|jpe?g|png)$/.test(f)).sort() : [];
mkdirSync(outDir, { recursive: true });

const browser = await launch({ width, height, args: ["--disable-web-security", `--lang=${lang}`, `--accept-lang=${lang}`, "--hide-scrollbars"], quiet: true });
const { send } = browser;
await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
if (has("theme")) await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: opt("theme") }] });
await send("Page.enable");
// The page's clock runs from NOW.
await send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
  const Real = Date, shift = ${NOW} - Real.now();
  globalThis.Date = class extends Real {
    constructor(...a) { a.length ? super(...a) : super(Real.now() + shift); }
    static now() { return Real.now() + shift; }
  };
})()` });
await stubNetwork(browser, (req) => {
  const u = new URL(req.url);
  if (u.hostname === "localhost") return null;
  if (u.pathname.endsWith("/verify_credentials")) return { status: 200, body: { id: "1", acct: "anna", display_name: "", url: "", followers_count: 0, following_count: 24 } };
  if (u.hostname === "social.invalid") return { status: 200, body: [] };
  if (/\.mp4|\/embed/.test(u.pathname)) return new Promise(() => {}); // a video that goes on loading
  let h = 0;
  for (const c of req.url) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  if (files.length === 0) return { status: 200, headers: { "Content-Type": "image/svg+xml" }, body: addressCard(u, h % 360) };
  const file = files[h % files.length];
  return { status: 200, headers: { "Content-Type": `image/${file.split(".").pop()}` }, body64: readFileSync(join(pictures, file)).toString("base64") };
});
/** A picture's host and the telling words of its path, as a picture. */
function addressCard({ hostname, pathname }, hue) {
  const words = decodeURIComponent(pathname).split(/[^\p{L}]+/u).filter((w) => w.length > 3 && !/^(?:image|images|jpe?g|webp|original|cache|preview|cards|files|bilder)$/i.test(w));
  const lines = [];
  for (const w of [...new Set(words)].slice(-12)) {
    if (lines.length && lines.at(-1).length + w.length < 26) lines[lines.length - 1] += ` ${w}`;
    else lines.push(w.slice(0, 30));
  }
  const text = [hostname, ...lines.slice(0, 5)].map((l, i) => `<text x="640" y="${250 + i * 74}" font-size="${i ? 62 : 40}">${l.replace(/[<&]/g, "")}</text>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="hsl(${hue} 35% 34%)"/><g fill="#fff" font-family="sans-serif" text-anchor="middle">${text}</g></svg>`;
}
const url = process.env.URL || "http://localhost:8080/";
await send("Page.navigate", { url });
await started(send);
const pool = JSON.parse(readFileSync(poolFile, "utf8"));
const read = opt("read", "").split(",").filter(Boolean);
const book = opt("book", null);
const region = opt("region", null);
const HOUR = 3_600_000;
await evaluate(send, `(async () => {
  const s = window.__fedi.storage;
  await s.set("SECRET", "instance", "social.invalid", 1);
  await s.set("SECRET", "accessToken", "x", 1);
  await s.set("CACHE", "wallItems", ${JSON.stringify(pool)}, ${REV.wallItems});
  await s.set("CACHE", "lastFetchAt", ${NOW}, 1);
  if (${book !== null}) await s.set("CACHE", "sourceBook", ${book ? readFileSync(book, "utf8") : null}, ${REV.sourceBook});
  const region = ${region ? readFileSync(region, "utf8") : null};
  if (region) {
    await s.set("PROFILE", "homeRegion", region.home, 1);
    await s.set("CACHE", "regionPlaces", { subject: String(region.home.id), value: region.places, fetchedAt: ${NOW} - ${HOUR}, triedAt: ${NOW}, failed: false }, 1);
  }
  await s.set("PROFILE", "uiLocale", ${JSON.stringify(lang)}, 1);
  await s.set("PROFILE", "simpleMode", ${has("simple")}, 1);
  await s.set("PROFILE", "topics:tree", ${JSON.stringify(TOPICS)}, 3);
  await s.set("PROFILE", "appearance", { textSize: ${JSON.stringify(opt("text", "normal"))}, theme: ${JSON.stringify(opt("theme", "auto"))} }, 1);
  const items = ${JSON.stringify(pool)};
  const read = ${JSON.stringify(read)};
  await s.set("CACHE", "readHistory", items.filter((i) => read.includes(i.canonicalUrl)).map((i) => ({ url: i.canonicalUrl, title: i.title, description: i.description, tags: i.tags, outlet: i.outletName ?? i.outletDomain, outletDomain: i.outletDomain, publishedAt: i.sourcePostCreatedAt, readAt: ${NOW} })), 1);
  if (${has("weather")}) {
    await s.set("PROFILE", "weatherPlace", { name: "Köln", region: "Nordrhein-Westfalen, Deutschland", lat: 50.9, lon: 7 }, 1);
    const day = new Date(${NOW}).setHours(0, 0, 0, 0);
    await s.set("CACHE", "weather", { subject: "50.9,7", value: { timeZone: null, hours: Array.from({ length: 72 }, (_, i) => ({ at: day + i * ${HOUR}, temperature: 9, condition: "cloudy", isDay: true, feelsLike: 9, precipitation: 0.2, gusts: 20 })), days: Array.from({ length: 8 }, (_, d) => ({ start: day + d * ${24 * HOUR}, min: 3, max: 9 - (d % 3) * 3, condition: "cloudy", precipitation: 0.2, night: null })) }, fetchedAt: ${NOW}, triedAt: ${NOW} }, ${REV.weather});
  }
})()`);
await reload(send);
for (let i = 0; i < 100 && !(await evaluate(send, "!!document.querySelector('.view .story, .empty')")); i++) await sleep(100);
/** What isn't a view: how to get there from the page. */
const click = (selector) => `document.querySelector(${JSON.stringify(selector)})?.click();`;
const wait = (ms) => `await new Promise((r) => setTimeout(r, ${ms}));`;
const OVER = {
  menu: click(".item [aria-haspopup=menu]"),
  why: click(".item [aria-haspopup=menu]") + click(".menu [data-action=why]"),
  editions: click(".when"),
  saved: `[...document.querySelectorAll(".view:not([hidden]) .save[aria-pressed=false]")].slice(0, 4).forEach((b) => b.click()); ${wait(500)} ${click("#saved-btn")}`,
  read: `window.open = () => null; [...document.querySelectorAll(".view:not([hidden]) .item .title a")].slice(0, 4).forEach((a) => a.click()); ${wait(500)} ${click("#saved-btn")} ${wait(500)} ${click("#saved-tab-read")}`,
  interests: click("#interests-btn"),
  settings: click("#settings-btn"),
  ...Object.fromEntries(["display", "news", "sources", "topics", "extras", "simple", "account"].map((p) => [`settings-${p}`, `${click("#settings-btn")} ${wait(500)} ${click("#settings-for-helper")} ${wait(300)} ${click(`#settings-tab-${p}`)}`])),
  pick: `${click("#settings-btn")} ${wait(500)} ${click("#settings-for-helper")} ${wait(300)} ${click("#settings-tab-sources")} ${click("#settings-primary")}`,
  logout: `${click("#settings-btn")} ${wait(500)} ${click("#settings-for-helper")} ${wait(300)} ${click("#settings-logout")}`,
  player: `${click("#tab-videos")} ${wait(300)} ${click(".view:not([hidden]) .title a")}`,
};
for (const view of views) {
  await evaluate(send, `(async () => { document.querySelectorAll("dialog[open]").forEach((d) => d.close()); document.querySelector("#front-page").dispatchEvent(new Event("pointerdown", { bubbles: true })); document.querySelector(".toast")?.setAttribute("hidden", ""); ${OVER[view] ? `${click("#tab-overview")} ${wait(300)} ${OVER[view]}` : click(`#tab-${view}`)} })()`);
  await sleep(500);
  if (OVER[view]) await evaluate(send, "document.querySelector('.toast')?.setAttribute('hidden', ''); Promise.allSettled(document.getAnimations().map((a) => a.finished)).then(() => 1)");
  await evaluate(send, `Promise.all([...document.querySelectorAll(".view:not([hidden]) img")].map((i) => { i.loading = "eager"; return i.complete || new Promise((r) => { i.onload = i.onerror = r; setTimeout(r, 5000); }); })).then((all) => Promise.allSettled([...document.querySelectorAll(".view:not([hidden]) img")].map((i) => i.decode()))).then(() => 1)`);
  await sleep(300);
  const size = has("full") ? await evaluate(send, "({ w: innerWidth, h: document.documentElement.scrollHeight })") : null;
  const shot = await send("Page.captureScreenshot", { format: "png", ...(size ? { captureBeyondViewport: true, clip: { x: 0, y: 0, width: size.w, height: size.h, scale: 1 } } : {}) });
  const file = join(outDir, `${prefix}-${view}-${width}${has("full") ? "-full" : ""}.png`);
  writeFileSync(file, Buffer.from(shot.result.data, "base64"));
  console.log(file);
}
if (browser.errors.length) console.log(browser.errors.slice(0, 5).join("\n"));
browser.close();

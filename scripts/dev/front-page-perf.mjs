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
 *   the rest    a press on the line at a section's end → its first stories painted, and the longest task until all stand there
 *   new edition click on "Show n new stories" → painted, composed from the whole pool
 *   refresh     the page is open and "Check for news" brings 40 stories: the topic
 *               dictionary is read, pages are parsed, stories tagged and scored, the
 *               topics rebuilt — the longest task, and how long the page was blocked
 *               altogether (what each task takes beyond 50 ms)
 *   a long rest a section with `--rest` (290) stories behind its line, all of them opened: the page loaded again
 *               at its top and far down, and the first switch to it — painted, the longest task, all there, the place kept
 *
 * `pool.json` is a pool of real items (real-pool.mjs); without it a made-up one of
 * 300. The topics in storage and on the new stories are those of a week of real ones
 * (scripts/fixtures/topics). Everything is answered here, nothing leaves the
 * machine. Exits non-zero if the longest task of a warm open or of a refresh is over
 * `--limit` ms (default 200), or a load or a switch with a long rest is. `--only refresh` or `--only rest` measures just that,
 * `--ext <dir>` another build's extension, to compare; `--profile
 * out.cpuprofile` keeps the recording of the worst refresh, `--hashtags` has following
 * hashtags switched on, with a full diary and the daily look at it in every refresh.
 * `--untagged`: the new stories are real headlines nobody tagged (scripts/fixtures/topics),
 * so that each is read for topics, and stories may only be in German and English.
 * `--region file.json`: a region is set, and every new story is held against its places
 * ({ home: HomeRegion, places: Gazetteer }, src/region/region.ts). Run it
 * alone, or it measures the other programs.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, evaluate, sleep, stubNetwork } from "./cdp.mjs";
import { INSTANCE, REV, clockScript, hashtagState, item, managedTag, name, pool, rawStatus, server } from "./front-page.fixtures.mjs";

const args = process.argv.slice(2);
const text = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const opt = (name, fallback) => Number(text(name, fallback));
const only = text("only", "");
const file = args[0] && !args[0].startsWith("--") ? args[0] : null;
const [throttle, runs, limit] = [opt("throttle", 4), opt("runs", 5), opt("limit", 200)];
const ext = resolve(text("ext", join(resolve(dirname(fileURLToPath(import.meta.url)), "../.."), "dist-ext/chrome")));
if (!existsSync(join(ext, "manifest.json"))) {
  console.error("no dist-ext/chrome — run `make extension` first");
  process.exit(2);
}
const items = (file ? JSON.parse(readFileSync(file, "utf8")) : pool(300)).map((i) => ({ lang: "de", ...i }));
// The page's clock stands where the pool does.
const NOW = file ? Math.max(...items.map((i) => Date.parse(i.sourcePostCreatedAt))) + 60_000 : Date.now();

// ---- a week of topics, and the news a refresh finds --------------------------------------

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const week = JSON.parse(read("scripts/fixtures/topics/stories.json"));
const tagged = week.stories.filter((s) => s[3].length > 0).map(([, outlet, language, tags]) => ({ outlet: week.outlets[outlet], language, tags }));

/** Storage entries as a week of refreshes leaves them: [database, key, stored value]. */
async function weekOfTopics() {
  globalThis.__APP_CONFIG__ = JSON.parse(read("public/config.json"));
  globalThis.__APP_STRINGS__ = { "en-US": JSON.parse(read("public/lang/en-US.json")) };
  globalThis.__APP_TOPICS__ = read("public/topics/topics.txt");
  globalThis.__APP_SATIRE__ = read("public/topics/satire.txt");
  const from = (path) => import(`../../public/dist/${path}.js`);
  (await from("util/log")).log.settings.minLevel = 6;
  await (await from("config/Config")).loadConfig();
  await (await from("lang/Strings")).loadStrings("en-US");
  const { StorageFacade } = await from("platform/storage/StorageFacade");
  const { CooccurrenceStore } = await from("topics/CooccurrenceStore");
  const { TagNormalizer } = await from("topics/TagNormalizer");
  const { TopicStore } = await from("topics/TopicStore");
  const { TopicHierarchy } = await from("topics/TopicHierarchy");
  const { TopicTagger } = await from("pipeline/stages/TopicTagger");
  const kept = new Map();
  const at = (tier, key) => `${tier}|${key}`;
  const storage = new StorageFacade({
    get: async (t, k) => structuredClone(kept.get(at(t, k)) ?? null),
    set: async (t, k, v) => void kept.set(at(t, k), structuredClone(v)),
    delete: async (t, k) => void kept.delete(at(t, k)),
    list: async () => [],
  });
  const counts = new CooccurrenceStore(storage, () => NOW);
  const tagger = new TopicTagger(new TagNormalizer(storage), counts);
  await tagger.prepare();
  for (const { outlet, language, tags } of tagged) await tagger.tag(tags, { outlet, language }, tags.slice(0, 3).filter((t) => /^[\p{L}\p{N}]+$/u.test(t)));
  await tagger.flush();
  await new TopicHierarchy(new TopicStore(storage), counts, globalThis.__APP_CONFIG__.topics).recompute();
  return [...kept].map(([where, value]) => [where.startsWith("PROFILE") ? "fedi-news-profile" : "fedi-news-cache", where.split("|")[1], value]);
}

/** Post `id` with the tags of a real story, and its page: a head of ordinary size, a list of links below. */
const storyOf = (id) => tagged[(id * 37) % tagged.length];
const untagged = args.includes("--untagged");
const { fresh: headlines } = JSON.parse(read("scripts/fixtures/topics/headlines.json"));
const headlineOf = (id) => headlines[(id * 13) % headlines.length];
const post = (id, minutesAgo) => {
  const s = rawStatus(id, minutesAgo, NOW);
  if (untagged) {
    const [outlet, language, title, description] = headlineOf(id);
    s.language = language;
    s.card = { ...s.card, url: `https://www.${outlet}/story-${id}`, provider_name: outlet, title, description, language };
    return s;
  }
  s.card = { ...s.card, url: `https://www.${storyOf(id).outlet}/story-${id}`, provider_name: storyOf(id).outlet };
  s.tags = storyOf(id).tags.slice(0, 3).map((t) => ({ name: t.replace(/[^\p{L}\p{N}]/gu, "") }));
  return s;
};
const page = (id) => {
  const [, language = "de", headline, description] = untagged ? headlineOf(id) : [];
  const { tags } = untagged ? {} : storyOf(id);
  const ld = untagged ? { "@context": "https://schema.org", "@type": "NewsArticle", datePublished: new Date(NOW).toISOString(), headline, description, articleSection: "Politik" } : { "@context": "https://schema.org", "@type": "NewsArticle", datePublished: new Date(NOW).toISOString(), headline: `Fresh story ${id}: ${name(id, 0)} moves to ${name(id, 1)}`, articleSection: ["Politik", "Wirtschaft", "Sport"][id % 3], keywords: tags };
  const links = Array.from({ length: 400 }, (_, i) => `<li class="teaser teaser--small"><a href="/${name(i, 1)}-${i}"><span>${name(i, 2)}</span> ${name(i, 3)} ${name(i, 4)}</a></li>`).join("");
  return `<!doctype html><html lang="${untagged ? language : storyOf(id).language}"><head><title>${ld.headline}</title><style>${".a{color:red}".repeat(4000)}</style></head><body><ul>${links}</ul><script type="application/ld+json">${JSON.stringify(ld)}</script></body></html>`;
};
let timeline = [];

/**
 * `--hashtags`: following hashtags is switched on, two are followed, the reading diary is
 * full (5000 stories on the topics of that week), and every refresh includes the daily look at it.
 */
const hashtags = args.includes("--hashtags");
const region = text("region", null) ? JSON.parse(readFileSync(text("region"), "utf8")) : null;
const tagServer = server({ followed: ["raumfahrt", "schach"] });
let looks = 0;
function diary(topics) {
  const ids = Object.keys(topics.find(([, k]) => k === "cooccurrence")[2].value.df);
  const zones = ["lead", "top", "top", "sectionLead", "row", "row", "lowRow", "followUp"];
  return Array.from({ length: 5000 }, (_, i) => {
    const at = NOW - (170 - i / 30) * 24 * 60 * 60_000;
    return { id: `d${i}`, at, zone: zones[i % zones.length], outlet: tagged[i % tagged.length].outlet, topics: [0, 1, 2, 3].map((k) => ids[(i * (k + 3) + k * 11) % Math.min(ids.length, 400)]), ...(i % 6 === 0 ? { opened: at + 500 } : {}) };
  });
}
const followState = () => ({ rev: REV.hashtagFollow, value: hashtagState({ tags: [managedTag("raumfahrt", NOW), managedTag("schach", NOW)], nextEvalAt: 0 }) });

const browser = await launch({
  width: 1366, height: 768, quiet: true, waitFor: (t) => t.url.endsWith("/background.js"),
  args: [`--load-extension=${ext}`, `--disable-extensions-except=${ext}`, "--lang=de-DE", "--accept-lang=de-DE"],
});
const { send } = browser;
const ev = (expr) => evaluate(send, expr);
const dash = `chrome-extension://${new URL(browser.targets.find((t) => t.url.endsWith("/background.js")).url).host}/dashboard.html`;
const picture = server().route;
const answer = async (req) => {
  if (!/^https?:/.test(req.url)) return null;
  const u = new URL(req.url);
  if (u.host !== INSTANCE) {
    const story = /^\/story-(\d+)$/.exec(u.pathname);
    if (story && !/\.example$/.test(u.host)) return { status: 200, headers: { "Content-Type": "text/html" }, body: page(Number(story[1])) };
    return picture({ url: "https://pictures.example/1.png" });
  }
  const id = /^\/api\/v1\/statuses\/(\d+)$/.exec(u.pathname)?.[1];
  if (id) return { status: 200, body: rawStatus(id, 60, NOW) };
  if (hashtags && u.pathname !== "/api/v1/timelines/home") {
    if (!/verify_credentials/.test(u.pathname)) return tagServer.route(req);
    looks++;
  }
  if (u.pathname === "/api/v1/accounts/verify_credentials") return tagServer.route(req);
  if (u.pathname !== "/api/v1/timelines/home") return { status: 503, body: "" };
  const [since, max] = ["since_id", "max_id"].map((k) => Number(u.searchParams.get(k) ?? (k === "max_id" ? Infinity : 0)));
  return { status: 200, body: timeline.filter((s) => +s.id > since && +s.id < max).sort((a, b) => +b.id - +a.id).slice(0, 40) };
};
await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
await stubNetwork(browser, answer);
await send("Page.addScriptToEvaluateOnNewDocument", { source: `${clockScript(NOW)};(() => {
  window.__tasks = [];
  new PerformanceObserver((l) => window.__tasks.push(...l.getEntries().map((e) => ({ at: e.startTime, ms: e.duration })))).observe({ type: "longtask", buffered: true });
  window.__changed = 0;
  new MutationObserver(() => { window.__changed = performance.now(); }).observe(document, { subtree: true, attributeFilter: ["data-state"] });
  // Painted: the frame after the one in which the first story appears.
  new MutationObserver((_, o) => { if (!document.querySelector(".story")) return; o.disconnect(); const painted = () => { window.__painted ||= performance.now(); }; requestAnimationFrame(() => setTimeout(painted)); setTimeout(painted, 5000); /* a frame Chrome never gives isn't waited for */ }).observe(document, { subtree: true, childList: true });
})()` });
const until = async (expr, ms = 30_000) => {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(50)) if (await ev(expr)) return true;
  throw new Error(`waited too long for: ${expr} — ${await ev("document.body.innerText.slice(0, 300) + ' | ' + document.querySelector('.update')?.outerHTML")}`);
};
const open = async () => {
  await send("Page.navigate", { url: "about:blank" });
  await send("Page.navigate", { url: dash });
  await until("window.__painted > 0");
};
/** Nothing long has run for a second, and the bar has said what it has to say (work done in slices is no long task). */
const settled = () => until("(() => { const last = window.__tasks.at(-1); return performance.now() - Math.max(window.__painted + 1000, window.__changed + 1000, last ? last.at + last.ms : 0) > 1000; })()");
const stats = (values) => {
  const v = [...values].sort((a, b) => a - b);
  return { median: Math.round(v[Math.floor(v.length / 2)]), worst: Math.round(v.at(-1)) };
};
const show = (name, values) => {
  const s = stats(values);
  console.log(`  ${name.padEnd(56)} ${String(s.median).padStart(5)} ms   worst ${s.worst} ms`);
  return s;
};

let failed = false;
const seeds = await weekOfTopics();
try {
  await send("Page.navigate", { url: dash });
  await until("!!document.querySelector('#login-title')");
  await ev(`(async () => {
    await chrome.storage.local.set({ instance: { rev: 1, value: "${INSTANCE}" }, accessToken: { rev: 1, value: "x" } });
    const put = (db, entries) => new Promise((resolve, reject) => {
      const req = indexedDB.open(db, 1);
      req.onupgradeneeded = () => req.result.createObjectStore("kv");
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const tx = req.result.transaction("kv", "readwrite");
        for (const [key, value] of entries) tx.objectStore("kv").put(value, key);
        tx.oncomplete = () => { req.result.close(); resolve(); };
      };
    });
    const topics = ${JSON.stringify(seeds)};
    await put("fedi-news-cache", [["wallItems", { rev: ${REV.wallItems}, value: ${JSON.stringify(items)} }], ["lastFetchAt", { rev: 1, value: Date.now() }],
      ...topics.filter(([db]) => db === "fedi-news-cache").map(([, k, v]) => [k, v])]);
    await put("fedi-news-profile", topics.filter(([db]) => db === "fedi-news-profile").map(([, k, v]) => [k, v]));
    const region = ${JSON.stringify(region)};
    if (region) {
      await put("fedi-news-cache", [["regionPlaces", { rev: 1, value: { subject: String(region.home.id), value: region.places, fetchedAt: Date.now(), triedAt: Date.now(), failed: false } }]]);
      await put("fedi-news-profile", [["homeRegion", { rev: 1, value: region.home }]]);
    }
    if (${untagged}) await put("fedi-news-profile", [["storyLanguages", { rev: 1, value: ["de", "en"] }]]);
    if (${hashtags}) {
      await chrome.storage.local.set({ tokenScopes: { rev: 1, value: ["read", "write:follows"] } });
      await put("fedi-news-cache", [["hashtagEvidence", { rev: ${REV.hashtagEvidence}, value: ${JSON.stringify(hashtags ? diary(seeds) : [])} }]]);
      await put("fedi-news-profile", [["hashtagFollow", ${JSON.stringify(followState())}]]);
    }
  })()`);
  await open(); // composes the edition
  await settled();
  if (region) {
    const marked = await ev("new Promise((resolve) => { const r = indexedDB.open('fedi-news-cache', 1); r.onsuccess = () => { const g = r.result.transaction('kv').objectStore('kv').get('regionPlaces'); g.onsuccess = () => { r.result.close(); resolve(JSON.stringify(g.result).length); }; }; })");
    console.log(`region ${region.home.name}: ${region.places.names.length} names, ${Math.round(marked / 1024)} KB stored`);
  }
  const count = await ev("[...document.querySelectorAll('.tab[id^=tab-]')].length");
  console.log(`${items.length} items, ${count} views, CPU throttled ${throttle}x, ${runs} runs`);
  await send("Emulation.setCPUThrottlingRate", { rate: throttle });

  const most = only ? 0 : runs;
  const [painted, longest, before] = [[], [], []];
  for (let i = 0; i < most; i++) {
    await open();
    await settled();
    const { at, tasks } = await ev("({ at: window.__painted, tasks: window.__tasks })");
    painted.push(at);
    longest.push(Math.max(0, ...tasks.map((t) => t.ms)));
    before.push(Math.max(0, ...tasks.filter((t) => t.at < at).map((t) => t.ms)));
  }
  if (most) {
    show("warm open: first story painted after", painted);
    show("warm open: longest task until then", before);
    failed = show("warm open: longest task at all", longest).median > limit;
  }

  const click = (selector, ready = "true") => ev(`new Promise((resolve) => {
    const t = performance.now();
    document.querySelector(${JSON.stringify(selector)}).click();
    const done = () => resolve(performance.now() - t);
    const check = () => (${ready}) ? (requestAnimationFrame(() => setTimeout(done)), setTimeout(done, 5000)) : setTimeout(check, 4); // or 5 s: a frame Chrome never gives
    check();
  })`);
  const [first, again] = [[], []];
  for (let i = 0; i < most; i++) {
    await open();
    await settled();
    for (const times of [first, again]) {
      for (const id of await ev("[...document.querySelectorAll('.tab[id^=tab-]')].map((t) => t.id)")) times.push(await click(`#${id}`));
    }
  }
  if (most) {
    show("tab switch, view shown the first time", first);
    show("tab switch, view shown again", again);
  }

  const [unfolded, unfolding, sizes] = [[], [], []];
  for (let i = 0; i < most; i++) {
    // Another section each time: once opened it stays open.
    const view = await ev(`[...document.querySelectorAll(".tab[id^=tab-]")].map((t) => t.id.slice(4)).filter((v) => v !== "overview" && v !== "videos")[${i}] ?? null`);
    if (!view) break;
    await click(`#tab-${view}`);
    if (!(await ev(`!!document.querySelector('#view-${view} .rest')`))) continue;
    await settled();
    const before = await ev(`(window.__tasks.length = 0, document.querySelectorAll('#view-${view} .story').length)`);
    unfolded.push(await click(`#view-${view} .rest`, `document.querySelectorAll('#view-${view} .story').length > ${before}`));
    await settled();
    unfolding.push(Math.max(0, ...(await ev("window.__tasks")).map((t) => t.ms)));
    sizes.push((await ev(`document.querySelectorAll('#view-${view} .story').length`)) - before);
  }
  if (unfolded.length) {
    show(`the rest of a section (${Math.min(...sizes)}-${Math.max(...sizes)}): painted after`, unfolded);
    show("the rest of a section: longest task", unfolding);
  }

  const [composed, blocked] = [[], []];
  for (let i = 0; i < most; i++) {
    // Each time a little more important than the last: on a fast machine they are all equally new.
    const news = Array.from({ length: 8 }, (_, k) => item(2000 + 10 * i + k, { ageMin: 0, outletDomain: `new${i}-${k}.example`, section:["national", "world", "business", "culture"][k % 4], popularity: 0.95 + i / 1000, score: 0.95 + i / 1000 }, NOW + 60_000 * i));
    await ev(`new BroadcastChannel("fedi-news:wall").postMessage({ type: "refreshed", at: Date.now() + Math.random(), newItems: ${JSON.stringify(news)}, updated: [] }); 0`);
    await until("!!document.querySelector('.update[data-state=new] .btn')");
    await settled();
    await ev("window.__tasks.length = 0; window.__line = document.querySelector('.view'); 0");
    composed.push(await click(".update .btn", "!window.__line.isConnected && document.querySelector('.story')"));
    await sleep(300);
    blocked.push(Math.max(0, ...(await ev("window.__tasks")).map((t) => t.ms)));
    await settled();
  }
  if (most) {
    show("new edition: painted after the click", composed);
    show("new edition: longest task", blocked);
  }

  const profile = text("profile", null);
  const [refresh, total, took] = [[], [], []];
  let nextId = 900_000;
  for (let i = 0; i < (only === "rest" ? 0 : runs); i++) {
    await open(); // the dictionary is read once per page
    await settled();
    // The news of the run before are on offer: take them, so that the button means "Check for news" again.
    await ev("document.querySelector('.update[data-state=new] .btn')?.click(); 0");
    await until("!!document.querySelector('.update:not([data-state=new]) .btn')");
    await settled();
    if (hashtags) {
      await ev(`new Promise((resolve) => { const r = indexedDB.open("fedi-news-profile", 1); r.onsuccess = () => { const tx = r.result.transaction("kv", "readwrite"); tx.objectStore("kv").put(${JSON.stringify(followState())}, "hashtagFollow"); tx.oncomplete = () => { r.result.close(); resolve(1); }; }; })`);
    }
    timeline = Array.from({ length: 40 }, (_, k) => post(nextId + k, 1 + k / 2));
    nextId += 40;
    if (profile) {
      await send("Profiler.enable");
      await send("Profiler.setSamplingInterval", { interval: 500 });
      await send("Profiler.start");
    }
    const from = await ev("(() => { window.__tasks.length = 0; document.querySelector('.update .btn').click(); return performance.now(); })()");
    await until("document.querySelector('.update')?.dataset.state === 'checking'");
    await until("document.querySelector('.update')?.dataset.state !== 'checking'", 120_000);
    await settled();
    const recorded = profile && (await send("Profiler.stop")).result.profile;
    const tasks = await ev("window.__tasks");
    refresh.push(Math.max(0, ...tasks.map((t) => t.ms)));
    if (recorded && refresh.at(-1) === Math.max(...refresh)) writeFileSync(profile, JSON.stringify(recorded));
    total.push(tasks.reduce((sum, t) => sum + t.ms - 50, 0));
    took.push(Math.max(0, ...tasks.map((t) => t.at + t.ms)) - from);
  }
  const fresh = refresh.length === 0 ? Infinity : await ev("new Promise((resolve) => { const r = indexedDB.open('fedi-news-cache', 1); r.onsuccess = () => { const g = r.result.transaction('kv').objectStore('kv').get('wallItems'); g.onsuccess = () => { r.result.close(); resolve(g.result.value.filter((i) => /story-9\\d{5}$/.test(i.canonicalUrl)).length); }; }; })");
  if (refresh.length) {
    show("refresh with 40 new stories: longest task", refresh);
    show("refresh: blocked altogether", total);
    show("refresh: busy until", took);
  }
  if (hashtags && looks < runs) throw new Error(`only ${looks} looks at the hashtags in ${runs} refreshes`);
  if (fresh < 40 * runs * 0.8) throw new Error(`only ${fresh} new stories arrived`);
  if (untagged) {
    const read = await ev("new Promise((resolve) => { const r = indexedDB.open('fedi-news-cache', 1); r.onsuccess = () => { const g = r.result.transaction('kv').objectStore('kv').get('wallItems'); g.onsuccess = () => { r.result.close(); const own = g.result.value.filter((i) => /story-9\\d{5}$/.test(i.canonicalUrl)); resolve([own.filter((i) => i.topics.some((t) => t !== 'politics')).length, own.filter((i) => i.lang).length, own.length]); }; }; })");
    console.log(`  of ${read[2]} stories without tags ${read[0]} got topics from their headline, ${read[1]} a language`);
    if (read[0] < 0.4 * read[2] || read[1] < 0.95 * read[2]) throw new Error("the headlines weren't read");
  }
  failed ||= refresh.length > 0 && stats(refresh).median > limit;

  if (!only || only === "rest") {
    // An edition with a long section, opened to its end the way somebody would: by pressing the line until it is gone.
    const long = Array.from({ length: opt("rest", 290) }, (_, k) => ({ lang: "de", ...item(5000 + k, { section: "national", outletDomain: `rest${k % 40}.example`, ageMin: 20 + k, popularity: 0.2, score: 0.2 }, NOW) }));
    await send("Emulation.setCPUThrottlingRate", { rate: 1 });
    // From beside the app: open, it would write its own pool over this one.
    await send("Page.navigate", { url: new URL("config.json", dash).href });
    await until("location.pathname === '/config.json' && document.readyState === 'complete'");
    await ev(`new Promise((resolve) => { const r = indexedDB.open("fedi-news-cache", 1); r.onsuccess = () => { const tx = r.result.transaction("kv", "readwrite"), store = tx.objectStore("kv"); store.put({ rev: ${REV.wallItems}, value: ${JSON.stringify([...items, ...long])} }, "wallItems"); store.delete("edition"); tx.oncomplete = () => { r.result.close(); resolve(1); }; }; })`);
    await open();
    await settled();
    const count = "document.querySelectorAll('#view-national .story').length";
    await click("#tab-national");
    await settled();
    /** How many there are once no more are added. */
    const still = async () => {
      for (let last = -1; ; await sleep(400)) {
        const now = await ev(count);
        if (now === last) return now;
        last = now;
      }
    };
    let there = await still();
    const line = await ev("document.querySelector('#view-national .rest')?.textContent ?? ''");
    if (Number(/\d+/.exec(line)?.[0] ?? 0) < long.length) throw new Error(`the section isn't as long as it should be: "${line}"`);
    for (let press = 0; press < 60 && (await ev("!!document.querySelector('#view-national .rest')")); press++) {
      const had = there;
      await click("#view-national .rest", `${count} > ${had}`);
      there = await still();
    }
    await send("Emulation.setCPUThrottlingRate", { rate: throttle });
    console.log(`a section with ${there} stories, all of them open`);
    /** The story at the upper edge, and how far it reaches above it. */
    const top = "(() => { const e = [...document.querySelectorAll('#view-national .story')].find((x) => x.getBoundingClientRect().bottom > 60); return e ? { url: e.dataset.url, at: Math.round(e.getBoundingClientRect().top) } : null; })()";
    const all = () => ev(`new Promise((resolve) => { const check = () => (${count} >= ${there} ? resolve(performance.now()) : setTimeout(check, 15)); check(); })`);
    const scrollTo = async (y) => {
      await ev(`scrollTo(0, ${y}); 0`);
      await sleep(900); // the place is stored a moment later
      return ev(top);
    };
    const measure = { "loaded again at its top": 0, "loaded again far down": 0.7 };
    for (const [name, share] of Object.entries(measure)) {
      const [first, worst, full, off] = [[], [], [], []];
      for (let i = 0; i < runs; i++) {
        const was = await scrollTo(Math.round(share * (await ev("document.documentElement.scrollHeight"))));
        await open();
        first.push(await ev("window.__painted"));
        full.push(await all());
        await settled();
        worst.push(Math.max(0, ...(await ev("window.__tasks")).map((t) => t.ms)));
        const is = await ev(top);
        off.push(was?.url === is?.url ? Math.abs(was.at - is.at) : Infinity);
      }
      show(`long rest, ${name}: first story after`, first);
      failed = show(`long rest, ${name}: longest task`, worst).median > limit || failed;
      show(`long rest, ${name}: all there after`, full);
      const kept = off.filter((px) => px <= 2).length;
      console.log(`  … the place kept in ${kept} of ${runs}${kept < runs ? ` (off by ${off.join(", ")} px)` : ""}`);
      failed ||= kept < runs;
    }
    const [turned, worst, full] = [[], [], []];
    for (let i = 0; i < runs; i++) {
      await ev("document.querySelector('#tab-overview').click(); 0");
      await scrollTo(0);
      await open();
      await settled();
      await ev("window.__tasks.length = 0; window.__from = performance.now(); 0");
      turned.push(await click("#tab-national", "!!document.querySelector('#view-national .story')"));
      full.push((await all()) - (await ev("window.__from")));
      await settled();
      worst.push(Math.max(0, ...(await ev("window.__tasks")).map((t) => t.ms)));
    }
    show("long rest, first switch to it: painted after", turned);
    failed = show("long rest, first switch to it: longest task", worst).median > limit || failed;
    show("long rest, first switch to it: all there after", full);
  }
} finally {
  browser.close();
}
if (failed) console.log(`\nFAIL: a warm open, a refresh or a long rest blocks for more than ${limit} ms, or a place was lost`);
process.exit(failed ? 1 : 0);

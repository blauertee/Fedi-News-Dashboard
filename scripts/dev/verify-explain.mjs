/**
 * Browser check of "Explain the ranking" (dev page, headless Chrome): the switch, the key numbers
 * on every story's picture and what they mean, all of them under "Why am I seeing this?", the table of all stories — on a
 * pool of real headlines (scripts/fixtures/cluster) with a stubbed network.
 *
 *   npm run build && npm run serve      # in another terminal (port 8080; else URL=…)
 *   node --experimental-websocket scripts/dev/verify-explain.mjs [outDir] [scenario…]
 *
 * BASE_URL: the same page of an earlier build, served beside it: with the switch off the
 * front page must be the identical DOM in the identical boxes, and with it on no story with a
 * picture may be laid out differently than there.
 *
 * One line per check; exits non-zero if any failed. Pictures land in outDir.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, evaluate, sleep, stubNetwork, started, reload } from "./cdp.mjs";
import { HOUR, MINUTE, REV, clockScript, rawStatus, seedScript, server } from "./front-page.fixtures.mjs";

const URL_ = process.env.URL || "http://localhost:8080/";
const [outDir = join(tmpdir(), "fedi-explain"), ...only] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const json = (path) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));
const DE = json("public/lang/de-DE.json");
const NOW = new Date(2026, 11, 22, 18, 5).getTime();

globalThis.__APP_CONFIG__ = json("public/config.json");
const D_ = "../../public/dist";
const { log } = await import(`${D_}/util/log.js`);
log.settings.minLevel = 6;
const { loadConfig, getConfig } = await import(`${D_}/config/Config.js`);
await loadConfig();
const { classifySection, placedSection } = await import(`${D_}/pipeline/stages/SectionClassifier.js`);
const { EntityIndex } = await import(`${D_}/topics/EntityIndex.js`);
const PLACES = EntityIndex.parse(readFileSync(new URL("../../public/topics/topics.txt", import.meta.url), "utf8"));
const { Ranker } = await import(`${D_}/pipeline/stages/Ranker.js`);
const { BaselineSnapshot } = await import(`${D_}/pipeline/OutletBaselineStore.js`);

let failed = 0;
let passed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${!cond && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  cond ? passed++ : failed++;
}
/** Where two texts part, with what is around it. */
function firstDifference(a, b) {
  const at = [...a].findIndex((c, i) => c !== b[i]);
  return [a, b].map((t) => t.slice(Math.max(0, at - 80), at + 120));
}

// ---- the pool -------------------------------------------------------------------------------

/** Real headlines of the day before NOW; reactions as a small server knows them: mostly none. */
function news(from, to) {
  const items = json("scripts/fixtures/cluster/headlines.json").items.filter((h) => Date.parse(h.at) > from && Date.parse(h.at) <= to);
  return items.map((h, i) => {
    const favourites = i % 3 === 0 ? 0 : (i * 7) % 23;
    const reblogs = i % 3 === 0 ? 0 : (i * 5) % 11;
    const domain = h.outlet;
    const said = classifySection({ url: h.url, tags: h.tags ?? [], title: h.title, language: "de" }, PLACES);
    const section = said ? placedSection({ ...(said.section ? { section: said.section } : {}), ...(said.country ? { country: said.country } : {}) }, "DE") : undefined;
    return {
      canonicalUrl: h.url, postUrl: `https://social.invalid/@${domain.split(".")[0]}/${7000 + i}`,
      sharers: { [String(7000 + i)]: { favourites, reblogs, at: to - 12 * MINUTE, acct: `${domain.split(".")[0]}@social.invalid`, followed: true } }, claim: "news",
      sourcePostCreatedAt: h.at, kind: "article", title: h.title, description: h.teaser ?? "", imageUrl: `https://pictures.example/${i}.png`,
      outletDomain: domain, tags: h.tags ?? [], topics: (h.tags ?? []).slice(0, 6).map((t) => t.toLowerCase()), engagement: { favourites, reblogs },
      popularity: 0.5, score: 0.5, interestSignal: 0, gatingTopic: null, read: false, lang: "de", ...(section ? { section, filed: { section } } : {}),
    };
  });
}
const pool = news(NOW - 30 * HOUR, NOW - HOUR / 2);
// The fixture has no videos.
pool.filter((_, i) => i % 5 === 1).forEach((i, k) => Object.assign(i, { kind: "video", video: { kind: "file", src: `https://pictures.example/clip${k}.mp4`, poster: null, width: 640, height: 360, durationSec: 60 + 75 * k, provider: "", rule: "file" } }));
// Nor a story whose link has no picture.
pool.filter((_, i) => i % 11 === 4).forEach((i) => { i.imageUrl = null; });
const topicOf = (n) => pool.flatMap((i) => i.topics).filter((t, i, l) => l.indexOf(t) === i)[n] ?? "politik";
const baselines = {};
for (const i of pool) {
  const b = (baselines[i.outletDomain] ??= { u: [], x: [] });
  b.u.push(i.canonicalUrl);
  b.x.push(Math.log1p(i.engagement.favourites + 2 * i.engagement.reblogs));
}
{
  const ranker = new Ranker(getConfig().ranking);
  const snapshot = new BaselineSnapshot(baselines);
  for (const i of pool) i.popularity = i.score = ranker.popularity(snapshot, i.outletDomain, i.engagement);
}
const node = (id, interest) => [id, { id, label: id, parents: [], children: [], df: 9, interest, locked: false }];
const df = Object.fromEntries(pool.flatMap((i) => i.topics).map((t) => [t, 9]));
const counts = { n: 900, df, outlets: {}, languages: {}, by: {}, spelled: {}, hashtags: {}, day: Math.floor(NOW / (24 * HOUR)) };
const seed = (profile = {}, cache = {}, items = pool) => seedScript({
  items, lastFetchAt: NOW,
  cache: { outletBaselines: [baselines, 3], cooccurrence: [counts, REV.cooccurrence], ...cache },
  profile: { "topics:tree": [Object.fromEntries([node(topicOf(0), 0.7), node(topicOf(3), -0.4), node(topicOf(8), 0.45)]), 3], primarySources: [["tagesschau.de"], 1], ...profile },
});
/** Stories that arrive while the page is open: the next of the real ones. */
const later = news(NOW - HOUR / 2, NOW + 8 * HOUR).slice(0, 12).map((i, n) => ({ ...i, canonicalUrl: `${i.canonicalUrl}?n`, sourcePostCreatedAt: new Date(NOW - (n + 1) * MINUTE).toISOString(), section: ["national", "world", "business"][n % 3], engagement: { favourites: 30, reblogs: 5 }, sharers: { [`n${n}`]: { favourites: 30, reblogs: 5, at: NOW, acct: `neu${n}@social.invalid`, followed: true } }, popularity: 0.95, score: 0.95 }));

// Only German stories wanted and the weather on: every sixth story is said to be French, and one has no tag at all.
const spotted = { ...pool[0], canonicalUrl: "https://ohne-schlagwort.example/papst-leo-in-rom", outletDomain: "ohne-schlagwort.example", title: "Papst Leo spricht in Rom über den Krieg in der Ukraine", description: "Er rief zum Frieden auf.", tags: [], topics: [], sharers: { ohne: { favourites: 1, reblogs: 0, at: NOW, acct: "ohne@social.invalid", followed: true } } };
globalThis.__APP_TOPICS__ = readFileSync(new URL("../../public/topics/topics.txt", import.meta.url), "utf8");
globalThis.__APP_SATIRE__ = readFileSync(new URL("../../public/topics/satire.txt", import.meta.url), "utf8");
const { originsOf } = await import(`${D_}/explain/origins.js`);
spotted.topics = [...(await originsOf({ get: async () => null }, spotted)).topics.keys()];
const mixed = [spotted, ...pool.map((i, n) => (n % 6 === 2 ? { ...i, lang: "fr" } : i))];
const midnight = new Date(NOW).setHours(0, 0, 0, 0);
const forecast = {
  timeZone: null,
  hours: Array.from({ length: 72 }, (_, i) => ({ at: midnight + i * HOUR, temperature: 7, condition: "cloudy", isDay: true, feelsLike: 5, precipitation: 0.1, gusts: 20 })),
  days: Array.from({ length: 8 }, (_, d) => ({ start: midnight + d * 24 * HOUR, min: 3, max: 9, condition: "cloudy", precipitation: 0.1, night: null })),
};
const chosen = {
  items: mixed,
  profile: { storyLanguages: [["de"], 1], weatherPlace: [{ name: "Münster", region: "", lat: 52, lon: 7.6 }, 1] },
  cache: { weather: [{ subject: "52,7.6", value: forecast, fetchedAt: NOW, triedAt: NOW, failed: false }, REV.weather] },
};

// ---- page helpers -----------------------------------------------------------------------------

const TOP = "[...document.querySelectorAll('dialog[open]')].pop()";
const Q = {
  dialog: `${TOP}?.id ?? null`,
  readouts: "document.querySelectorAll('main .story .readout').length",
  cards: "document.querySelectorAll('main .story').length",
  stored: "window.__fedi.storage.peek('CACHE', 'editionExplanations').then((e) => e?.map((x) => x.id) ?? null)",
  edition: "window.__fedi.page().id",
  boxes: "JSON.stringify([...document.querySelectorAll('.view:not([hidden]) .story, .view:not([hidden]) :is(.title, .meta, .acts, .save, .pic, .contents, .end)')].map((e) => { const r = e.getBoundingClientRect(); return [e.className, r.x, r.y + scrollY, r.width, r.height].map((n) => (typeof n === 'number' ? Math.round(n * 10) / 10 : n)).join(); }))",
  /** Every story of the view on screen: its size, and where its parts are from its own corner. */
  layout: "[...document.querySelectorAll('.view:not([hidden]) .story')].map((e) => { const o = e.getBoundingClientRect(), n = (v) => Math.round(v * 10) / 10; return { url: e.dataset.url, pic: !!e.querySelector('.pic'), img: !!e.querySelector('.pic img'), x: n(o.x), y: n(o.y + scrollY), size: [n(o.width), n(o.height)].join(), parts: ['.pic', '.length', '.meta', '.title', '.teaser', '.watch', '.save', '.also'].map((c) => { const r = e.querySelector(c)?.getBoundingClientRect(); return r ? [c, n(r.x - o.x), n(r.y - o.y), n(r.width), n(r.height)].join() : c; }).join(' ') }; })",
  /** The read-outs of the view on screen that don't fit: outside their picture, over a video's length, without the deciding number, too small to hit or to read, too faint. */
  misfits: `(() => {
    const rgb = (c) => c.match(/[\\d.]+/g).map(Number); const lum = (c) => { const [r, g, b] = rgb(c).map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const inside = (a, b) => a.left >= b.left - 0.6 && a.right <= b.right + 0.6 && a.top >= b.top - 0.6 && a.bottom <= b.bottom + 0.6;
    const bad = [];
    for (const card of document.querySelectorAll('.view:not([hidden]) .story')) {
      const readout = card.querySelector('.readout'), say = (what) => bad.push(what + ': ' + (readout?.innerText ?? card.dataset.url));
      if (!readout) { say('none'); continue; }
      const box = readout.firstElementChild, [hit, r, c] = [readout, box, card].map((e) => e.getBoundingClientRect()), pic = card.querySelector('.pic'), length = card.querySelector('.length')?.getBoundingClientRect();
      if (hit.width < 43.5 || hit.height < 43.5) say('small ' + hit.width + ' ' + hit.height);
      if (!inside(r, (pic ?? card).getBoundingClientRect())) say('outside');
      if (length && r.right > length.left && r.left < length.right && r.bottom > length.top) say('over the length');
      if (![...box.children].slice(0, 1).every((p) => inside(p.getBoundingClientRect(), r))) say('cut');
      if (parseFloat(getComputedStyle(box).fontSize) < 15) say('tiny');
      for (const e of [box, ...box.querySelectorAll('*')]) { const [a, b] = [lum(getComputedStyle(e).color), lum(getComputedStyle(box).backgroundColor)].sort((x, y) => y - x); if ((a + 0.05) / (b + 0.05) < 4.5) { say('faint'); break; } }
      const at = document.elementFromPoint(r.left + 6, r.top + 8);
      if (r.top > 150 && r.bottom < innerHeight && !readout.contains(at)) say('covered by ' + at?.className);
    }
    const legend = document.querySelector('.legend');
    if (!legend || legend.scrollWidth > legend.clientWidth + 1 || [...legend.querySelectorAll('button')].some((b) => b.offsetHeight < 43.5)) bad.push('legend');
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth) bad.push('scrolls sideways');
    return bad.slice(0, 6); })()`,
  rankText: "document.querySelector('#why-dialog .rank')?.innerText ?? ''",
  value: (group, term) => `(() => { const row = [...document.querySelectorAll('#why-dialog .rank__group--${group} .facts__row')].find((r) => r.querySelector('dt').textContent === ${JSON.stringify(term)}); return row?.querySelector('.facts__value').innerText ?? null; })()`,
  cut: `(() => { const d = ${TOP}, edge = d.getBoundingClientRect(), body = d.querySelector('.dlg__body'); return [...(body.scrollWidth > body.clientWidth + 1 ? ['scrolls sideways ' + body.scrollWidth + ' ' + body.clientWidth] : []), ...[...d.querySelectorAll('.facts__term, .facts__value')].filter((e) => e.getClientRects().length && e.offsetHeight > 6 * 24 && e.offsetWidth < 90).map((e) => 'squeezed: ' + e.textContent), ...[...d.querySelectorAll('*')].filter((e) => !e.closest('.vh, svg')).filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > edge.right + 1 || r.left < edge.left - 1 || (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline' && !e.matches('input, select, dialog, .dlg__body'))); }).map((e) => (e.className || e.tagName) + ': ' + e.textContent.slice(0, 40))].slice(0, 6); })()`,
  small: `[...${TOP}.querySelectorAll('button, a, select')].filter((e) => e.offsetParent).map((e) => { const r = e.getBoundingClientRect(); return [e.textContent.slice(0, 30), Math.round(r.width), Math.round(r.height)]; }).filter(([, w, h]) => w < 43.5 || h < 43.5).slice(0, 6)`,
  tiny: `[...${TOP}.querySelectorAll('*')].filter((e) => !e.closest('.vh, svg') && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && parseFloat(getComputedStyle(e).fontSize) < 15).map((e) => e.textContent.slice(0, 30)).slice(0, 6)`,
  faint: `(() => { const rgb = (c) => c.match(/[\\d.]+/g).map(Number); const lum = (c) => { const [r, g, b] = rgb(c).map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const behind = (e) => { for (let n = e; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if (!/, 0\\)$/.test(c)) return c; } return 'rgb(255, 255, 255)'; };
    return [...${TOP}.querySelectorAll('*')].filter((e) => !e.closest('.vh, svg') && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())).map((e) => { const [a, b] = [lum(getComputedStyle(e).color), lum(behind(e))].sort((x, y) => y - x); return [e.textContent.slice(0, 30), Math.round((a + 0.05) / (b + 0.05) * 10) / 10]; }).filter(([, c]) => c < 4.5).slice(0, 6); })()`,
};

async function session({ width = 1366, height = 650, lang = "de-DE", theme = "light", profile = {}, cache, items, fake = server({ timeline: [] }), url = URL_ } = {}) {
  const browser = await launch({ width, height, args: ["--disable-web-security", `--lang=${lang}`, `--accept-lang=${lang}`], quiet: true });
  const { send, on } = browser;
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  await send("Page.enable");
  await send("Network.enable");
  const requests = [];
  on("Network.requestWillBeSent", ({ request }) => /^https?:/.test(request.url) && requests.push(request.url));
  await send("Page.addScriptToEvaluateOnNewDocument", { source: clockScript(NOW) });
  await stubNetwork(browser, fake.route);
  await send("Page.navigate", { url });
  await started(send);
  const ev = (expr) => evaluate(send, expr);
  const until = async (expr, want = Boolean, ms = 15_000) => {
    let v;
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(60)) if (want((v = await ev(expr)))) return v;
    return v;
  };
  if ((await ev(seed(profile, cache, items))) !== "seeded") throw new Error("couldn't seed the page's storage");
  await reload(send);
  await until("!!document.querySelector('.view .story')");
  await until("[...document.images].every((i) => i.loading === 'lazy' || i.complete)");
  await sleep(700); // whatever the refresh protocol does on opening
  const key = async (k, code, vk) => {
    for (const type of ["rawKeyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: vk });
  };
  const click = (selector) => ev(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e?.click(); return !!e; })()`);
  const shot = async (name, whole = null) => {
    await ev("Promise.allSettled(document.getAnimations().map((a) => a.finished)).then(() => 1)");
    if (whole) {
      // The whole content of the dialog in one picture: as if the window were that tall.
      const tall = await ev(`(() => { const d = ${TOP}; d.style.height = 'auto'; d.style.maxHeight = 'none'; return Math.ceil(d.querySelector('.dlg__body').scrollHeight + 160); })()`);
      await send("Emulation.setDeviceMetricsOverride", { width, height: Math.min(tall, whole), deviceScaleFactor: 1, mobile: width < 600 });
      await sleep(200);
    }
    const r = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(outDir, `${name}.png`), Buffer.from(r.result.data, "base64"));
    if (whole) {
      await ev(`(() => { const d = ${TOP}; d.style.height = d.style.maxHeight = ''; return 1; })()`);
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
      await sleep(200);
    }
  };
  /** The switch, as a user finds it: settings, first page. */
  const turn = async () => {
    await click("#settings-btn");
    await until(`document.querySelector('#settings-dialog')?.open === true`);
    await click("#settings-explain");
    await sleep(300);
  };
  const escape = async () => {
    const before = await ev("document.querySelectorAll('dialog[open]').length");
    await key("Escape", "Escape", 27);
    await until("document.querySelectorAll('dialog[open]').length", (n) => n < before);
    await sleep(150); // the step back in the history
  };
  const panel = async (selector) => {
    await ev(`document.querySelector(${JSON.stringify(selector)})?.focus()`); // a scripted click moves no focus
    await click(selector);
    return until(Q.rankText, (t) => t.length > 100);
  };
  const arrive = (items) => ev(`new BroadcastChannel("fedi-news:wall").postMessage({ type: "refreshed", at: Date.now() + Math.random(), newItems: ${JSON.stringify(items)}, updated: [] }); 0`);
  const real = () => browser.errors.filter((e) => !/\.invalid|\.example|ERR_|Failed to load resource|net::/.test(e));
  return { ...browser, ev, until, key, click, shot, turn, escape, panel, arrive, requests, real };
}

const scenarios = {
  /** The switch is off: the page as it always was. */
  async off() {
    const measure = async (url, how, tries = 3) => {
      const s1 = await look(url, how);
      // Now and then the browser gives up on a stubbed picture, in any build (see `still`).
      if (tries === 1 || !s1.stored.includes("brokenPictures")) return s1;
      console.log(`       (a picture didn't come at ${url}; once more)`);
      return measure(url, how, tries - 1);
    };
    const look = async (url, how) => {
      const s = await session({ url, ...how });
      try {
        const views = [];
        for (const tab of ["overview", "national", "videos"]) {
          await s.click(`#tab-${tab}`);
          await sleep(150);
          views.push(await s.ev("document.querySelector('.view:not([hidden])').outerHTML"), await s.ev(Q.boxes));
        }
        views.push(await s.ev("document.querySelector('.beside').outerHTML"));
        const s1 = { views, readouts: await s.ev(Q.readouts), stored: await s.ev("window.__fedi.storage.list('CACHE')"), profile: await s.ev("window.__fedi.storage.list('PROFILE')") };
        await s.click("#tab-overview");
        await s.click(".lead [aria-haspopup=menu]");
        await s.click(".menu [data-action=why]");
        await s.until(Q.dialog, (d) => d === "why-dialog");
        s1.why = await s.ev("document.querySelector('#why-dialog').outerHTML");
        s1.errors = s.real();
        return s1;
      } finally { s.close(); }
    };
    for (const [name, how] of [["off", {}], ["off, one language chosen and the weather on", chosen]]) {
      const here = await measure(URL_, how);
      check(`${name}: no story has a read-out, nor the page their legend`, here.readouts === 0 && !here.views.some((v) => v.includes("legend")));
      check(`${name}: nothing is noted, nor the switch kept`, !here.stored.includes("editionExplanations") && !here.stored.includes("broughtBy") && !here.profile.includes("explainRanking"), here.stored);
      check(`${name}: "Why am I seeing this?" is its few sentences`, !here.why.includes("rank__") && here.why.includes("dlg--s"));
      check("no page exceptions", here.errors.length === 0, here.errors);
      if (!process.env.BASE_URL) {
        console.log("       (no BASE_URL: not compared with an earlier build)");
        continue;
      }
      const base = await measure(process.env.BASE_URL, how);
      check(`${name}: every view and the top line are the identical DOM in the identical boxes as before`, JSON.stringify(here.views) === JSON.stringify(base.views), firstDifference(here.views.join("\n"), base.views.join("\n")));
      check(`${name}: the dialog, too`, here.why === base.why);
      // A record for each edition bears its id, and that the time it was made.
      const keys = ({ stored, profile }) => JSON.stringify([stored.map((k) => k.replace(/^(editionRest:).*/, "$1")).sort(), profile.sort()]);
      check(`${name}: the same keys in storage`, keys(here) === keys(base), [here.stored, base.stored]);
    }
  },

  /** On, with one language chosen, the weather, and a story nobody tagged. */
  async mixed() {
    const s = await session({ ...chosen, profile: { ...chosen.profile, explainRanking: [true, 1] } });
    try {
      const french = new Set(mixed.filter((i) => i.lang === "fr").map((i) => i.canonicalUrl));
      const shown = await s.ev("window.__fedi.page().blocks.flatMap((b) => b.stories.map((x) => x.url))");
      check("stories in another language aren't on the page, the weather is", shown.length > 20 && !shown.some((u) => french.has(u)) && (await s.ev("document.querySelector('.beside__weather:not([hidden])')?.textContent ?? ''")).includes("Münster"), shown.length);
      s.requests.length = 0;
      await s.click(".legend__table");
      await s.until("document.querySelectorAll('#ranking-dialog tbody tr').length > 0");
      await s.ev("(() => { for (let i = 0; i < 20 && !document.querySelector('.ranking__more').hidden; i++) document.querySelector('.ranking__more').click(); })()");
      const rows = await s.ev("[...document.querySelectorAll('#ranking-dialog tbody tr')].map((r) => [r.dataset.url, r.querySelector('.ranking__place').textContent])");
      const { omitted, facts, interests } = DE.ranking;
      const other = rows.filter(([, why]) => why === omitted.language);
      check("the table: they are in it, with that as the reason, and nothing else is", other.length > 5 && other.every(([u]) => french.has(u)) && rows.every(([u, why]) => !french.has(u) || [omitted.language, omitted.hidden, omitted.expired].includes(why)), rows.filter(([u]) => french.has(u)).slice(0, 5));
      const open = async (url) => {
        await s.ev(`[...document.querySelectorAll('#ranking-dialog tbody tr')].find((r) => r.dataset.url === ${JSON.stringify(url)}).querySelector('button').click()`);
        return s.until(Q.rankText, (t) => t.includes(url));
      };
      let text = await open(other[0][0]);
      check("one of them: the reason, its language, and that its page or post says so", (await s.ev(Q.value("place", DE.ranking.place.reason))) === omitted.language && (await s.ev(Q.value("facts", facts.language))) === "Französisch" && text.includes(facts.languagePage), text.slice(-400));
      await s.shot("panel-language-1366", 6000);
      await s.escape();
      text = await open(spotted.canonicalUrl);
      const word = interests.fromTitle.split("{")[0];
      check("a story without tags: its topics are marked as from the headline, its language as told by its words", spotted.topics.length > 0 && text.includes(word) && !text.includes(interests.tagNote) && (await s.ev(Q.value("facts", facts.language))) === "Deutsch" && text.includes(facts.languageWords), text);
      await s.shot("panel-headline-1366", 6000);
      check("nothing of this asks the network", s.requests.filter((r) => !r.startsWith(URL_) && !r.includes("pictures.example")).length === 0, s.requests.slice(0, 4));
      check("no page exceptions", s.real().length === 0, s.real());
    } finally { s.close(); }
  },

  /** The next morning before the network is there: yesterday's edition with its numbers, then the new one with its own. */
  async morning() {
    const MORNING = new Date(2026, 11, 23, 7, 0).getTime();
    for (const recorded of [true, false]) {
      const fake = server({ timeline: Array.from({ length: 30 }, (_, k) => rawStatus(9200 + k, 20 + 5 * k, MORNING)), settings: (c) => void (c.refresh.scheduler.retryMs = 3000) });
      const s = await session({ fake, profile: recorded ? { explainRanking: [true, 1] } : {} });
      const texts = "JSON.stringify([...document.querySelectorAll('main .story')].map((c) => [c.dataset.url, c.querySelector('.readout')?.getAttribute('aria-label') ?? null]))";
      const name = recorded ? "recorded" : "made with the switch off";
      try {
        const yesterday = await s.ev(Q.edition);
        const was = await s.ev(texts);
        await s.ev(`localStorage.setItem("clock", ${MORNING}); Promise.all([window.__fedi.storage.set("CACHE", "lastSeenAt", ${NOW}, 1), window.__fedi.storage.set("CACHE", "lastFetchAt", ${NOW}, 1), window.__fedi.storage.set("PROFILE", "explainRanking", true, 1)]).then(() => 1)`);
        fake.set({ unreachable: Infinity });
        await reload(s.send);
        const count = await s.until(Q.readouts, (n) => n > 0, 25_000);
        const now = await s.ev(texts);
        const isNew = now.includes(DE.ranking.readout.recomputed);
        check(`no network yet, yesterday's edition ${name}: every story has its numbers, ${recorded ? "as they were" : "marked as worked out anew"}`, (await s.ev(Q.edition)) === yesterday && count === (await s.ev(Q.cards)) && (recorded ? now === was && !isNew : isNew), [count, isNew]);
        check("…and the page says that news are being fetched", /gestern Abend.*geholt/.test(await s.until("document.querySelector('.notice__text')?.textContent ?? ''")), await s.ev("document.querySelector('.notice__text')?.textContent ?? ''"));
        await s.ev(`__later(${2 * MINUTE})`);
        fake.set({ unreachable: 0 });
        const id = await s.until("window.__fedi.page()?.id ?? null", (v) => v !== null && v !== yesterday, 25_000);
        await s.until(`${Q.readouts} > 0 && ${Q.readouts} === ${Q.cards}`);
        const kept = await s.ev(Q.stored);
        check("the morning edition comes by itself, with recorded numbers of its own", id !== yesterday && (await s.ev(Q.readouts)) === (await s.ev(Q.cards)) && !(await s.ev(texts)).includes(DE.ranking.readout.recomputed) && kept[0] === id && kept.includes(yesterday) === recorded, [id, kept]);
        await s.click(".when");
        await s.until("document.querySelectorAll('.editions li').length === 2");
        await s.ev("document.querySelectorAll('.editions button')[1].click()");
        await s.until(Q.edition, (v) => v === yesterday);
        check(recorded ? "yesterday's, now a past one, still has what was recorded" : "yesterday's, now a past one, has none", recorded ? (await s.ev(texts)) === was : (await s.ev(Q.readouts)) === 0 && (await s.ev("document.querySelector('.legend').innerText")) === DE.ranking.notRecordedPast);
        check("no page exceptions", s.real().length === 0, s.real());
      } finally { s.close(); }
    }
  },

  /** On: the read-outs come over the pictures, and nothing makes room for them. */
  async still() {
    for (const [width, height, text] of [[1366, 650, "normal"], [900, 700, "large"], [390, 780, "normal"], [390, 780, "xlarge"]]) {
      const pictured = new Set(pool.filter((i) => i.imageUrl).map((i) => i.canonicalUrl));
      const measure = async (url, on, tries = 3) => {
        const s = await session({ url, width, height, profile: { textSize: [text, 1], ...(on ? { explainRanking: [true, 1] } : {}) } });
        try {
          await s.ev(`document.documentElement.dataset.text = ${JSON.stringify(text)}`);
          await sleep(200);
          const views = {};
          for (const tab of ["overview", "national", "videos"]) {
            await s.click(`#tab-${tab}`);
            await sleep(200);
            views[tab] = await s.ev(Q.layout);
          }
          // Now and then the browser gives up on a stubbed picture, in any build: that story is drawn as one without.
          const lost = Object.values(views).flat().filter((x) => pictured.has(x.url) && !x.img);
          if (lost.length === 0 || tries === 1) return { views, readouts: await s.ev(Q.readouts) };
          console.log(`       (${lost.length} pictures didn't come; once more)`);
        } finally { s.close(); await sleep(400); }
        return measure(url, on, tries - 1);
      };
      const before = await measure(process.env.BASE_URL ?? URL_, process.env.BASE_URL !== undefined);
      const on = await measure(URL_, true);
      const moved = [];
      let [pictures, plain] = [0, 0];
      for (const [tab, stories] of Object.entries(on.views)) {
        const was = before.views[tab];
        if (stories.map((x) => x.url).join() !== was.map((x) => x.url).join()) moved.push(`other stories in ${tab}`);
        const down = stories[0].y - was[0].y; // the legend above them all
        const firstPlain = stories.findIndex((x) => !x.pic);
        stories.forEach((x, i) => {
          const w = was[i];
          x.pic ? pictures++ : plain++;
          if (x.x !== w.x || (x.pic && (x.size !== w.size || x.parts !== w.parts))) moved.push([x, w]);
          if ((firstPlain < 0 || i < firstPlain) && Math.abs(x.y - w.y - down) > 0.2) moved.push(["down", x.y, w.y, down]);
        });
      }
      check(`${width}, ${text}: ${pictures} stories with a picture are laid out as without read-outs, ${plain} without one have a line more`, moved.length === 0 && on.readouts > 0 && pictures > 0 && plain > 0, moved.slice(0, 2));
    }
  },

  /** On, looked at from every side, and off again. */
  async life() {
    const s = await session();
    try {
      await s.click("#settings-btn");
      await s.until("document.querySelector('#settings-dialog')?.open === true");
      check("the switch: on the first page of the settings, off", (await s.ev("(() => { const i = document.querySelector('#settings-page-display:not([hidden]) #settings-explain'); return i && !i.checked && document.querySelector('#settings-ranking').offsetParent === null; })()")) === true);
      await s.click("#settings-explain");
      check("on: every story has its read-out at once", (await s.until(`${Q.readouts} > 0 && ${Q.readouts} === ${Q.cards}`)) === true, [await s.ev(Q.readouts), await s.ev(Q.cards)]);
      check("on: the way to the table appears below", (await s.ev("document.querySelector('#settings-ranking').offsetParent !== null")) === true);
      await s.ev("document.querySelector('#settings-explain').closest('.set').scrollIntoView()");
      await s.shot("settings-1366");
      await s.escape();
      const first = await s.ev("(() => { const r = document.querySelector('.lead .readout'); return { text: r.innerText, name: r.getAttribute('aria-label'), inPic: !!r.closest('.pic'), legend: document.querySelector('.legend').innerText }; })()");
      check("an edition made before: the read-out is marked as worked out anew, as is the legend", first.text.startsWith("≈") && first.name.startsWith("Rangfolge dieser Meldung: neu berechnet, Wichtigkeit ") && first.legend.includes(DE.ranking.readout.legend.recomputed) && !first.inPic, first);
      await s.shot("page-on-1366");

      s.requests.length = 0;
      let text = await s.panel(".lead .readout");
      check("an edition made before: the panel says that it was not recorded, and shows numbers all the same", text.includes(DE.ranking.notRecorded) && /\d,\d\d/.test(text) && (await s.ev(Q.value("place", "Platz"))) === "Überblick: großes Bild", text.slice(0, 200));
      check("…without a second column of the same", (await s.ev("document.querySelector('.thennow')")) === null);
      check("…it is the dialog that says why, with its sentences", (await s.ev(Q.dialog)) === "why-dialog" && (await s.ev("document.querySelectorAll('#why-dialog .why li').length")) > 0);
      await s.escape();

      // Who boosted them, as a refresh would have noted it.
      await s.ev(`window.__fedi.storage.set("CACHE", "broughtBy", ${JSON.stringify(Object.fromEntries([...pool, ...later].flatMap((i) => Object.keys(i.sharers)).map((id) => [id, { boostedBy: ["freundin@anderswo.example"] }])))}, 1)`);
      await s.arrive(later);
      await s.until("document.querySelector('.update').dataset.state", (v) => v === "new");
      const before = await s.ev(Q.edition);
      await s.click(".update .btn");
      const id = await s.until(Q.edition, (v) => v !== before);
      const kept = await s.until(Q.stored, (l) => l?.length > 0);
      check("a new edition is recorded with its explanation", kept?.length === 1 && kept[0] === id, kept);

      const lead = await s.ev("window.__fedi.page().lead");
      const fresh = await s.ev("[document.querySelector('.lead .readout').innerText, document.querySelector('.legend').innerText]");
      check("…and its read-outs are the recorded ones", !fresh.join().includes("≈") && (await s.ev(Q.readouts)) === (await s.ev(Q.cards)), fresh);
      // Every read-out says what its panel says.
      const differ = [];
      let compared = 0;
      for (const tab of ["overview", "world", "videos"]) {
        await s.click(`#tab-${tab}`);
        const told = await s.ev("[...document.querySelectorAll('.view:not([hidden]) .story')].map((c, i) => { c.querySelector('.readout').id = 'readout-' + c.closest('.view').id + i; return { id: c.querySelector('.readout').id, block: c.closest('.block') ? 'topics' : '', label: c.querySelector('.readout').getAttribute('aria-label'), parts: Object.fromEntries([...c.querySelectorAll('[data-part]')].map((p) => [p.dataset.part, p.querySelector('b')?.textContent ?? ''])) }; })");
        for (const { id, parts, label } of told) {
          const text = await s.panel(`#${id}`);
          const measure = parts.importance !== undefined ? "importance" : "personal";
          const row = async (group, term) => s.ev(Q.value(group, term));
          const same = {
            measure: (measure === "importance" ? await row("importance", DE.ranking.results.importance) : await row("score", DE.ranking.results.personal)) === parts[measure],
            rank: (await row("place", measure === "importance" ? DE.ranking.place.byImportance : DE.ranking.place.byScore))?.startsWith(`${parts.rank} von `),
            popularity: (await row("popularity", DE.ranking.results.popularity)) === parts.popularity,
            points: text.includes(`Favoriten ${parts.favourites}, geteilt ${parts.boosts}`),
            label: Object.values(parts).every((v) => label.includes(/[\d,]*/.exec(v.replace(/^[^\d]/, ""))[0])),
          };
          compared++;
          if (Object.values(same).some((v) => v !== true)) differ.push([tab, parts, same]);
          await s.escape();
        }
      }
      check(`a click on a read-out opens the panel, and both say the same (${compared} stories)`, compared > 20 && differ.length === 0, differ.slice(0, 3));
      await s.click("#tab-overview");
      text = await s.panel(".lead .readout");
      check("the big picture: says so, first among those that could", (await s.ev(Q.value("place", "Platz"))) === "Überblick: großes Bild" && !text.includes(DE.ranking.notRecorded) && text.includes("durften groß stehen"), text.slice(0, 300));
      const answers = await s.ev("[...document.querySelectorAll('#why-dialog .checklist li')].map((l) => [l.dataset.rule, l.querySelector('b').textContent])");
      check("…it meets all fourteen conditions, those of its section among them, each in words", answers.length === 14 && answers.every(([, a]) => a === "Ja"), answers);
      const record = await s.ev(`window.__fedi.storage.peek('CACHE', 'editionExplanations').then(([e]) => { const a = e.articles.find((x) => x.url === ${JSON.stringify(lead)}); return { i: a.story.by.importance, older: a.story.whatIf[0].value, p: a.popularity, fav: a.favourites, boosts: a.reblogs, rank: a.story.rank, ranked: e.ranked }; })`);
      const de = (n) => n.toFixed(2).replace(".", ",");
      check("…its importance, popularity, reactions and rank are the recorded ones", (await s.ev(Q.value("importance", "Wichtigkeit"))) === de(record.i.value) && (await s.ev(Q.value("popularity", "Beliebtheit"))) === de(record.p) && text.includes(`Favoriten ${record.fav}, geteilt ${record.boosts}`) && (await s.ev(Q.value("place", "Rang nach Wichtigkeit"))) === `${record.rank.importance} von ${record.ranked}`, [record, await s.ev(Q.value("importance", "Wichtigkeit"))]);
      check("…next to what it would be three hours older", (await s.ev(Q.value("importance", "3 Std. älter"))) === de(record.older) && record.older <= record.i.value, [await s.ev(Q.value("importance", "3 Std. älter")), record.older]);
      check("…with the number of every term, and what isn't asked", record.i.terms.length === 7 && (await s.ev("document.querySelectorAll('#why-dialog .rank__group--importance .facts:first-of-type .facts__row').length")) === record.i.terms.length + 2 && text.includes(DE.ranking.notAsked.undatedArticle));
      check("…and says whose boost brought it, and that it counts", text.includes("@freundin@anderswo.example durch Teilen") && text.includes(DE.ranking.attention.boostIncluded), await s.ev("document.querySelector('.rank__group--attention').innerText"));
      const now = await s.until("[...document.querySelectorAll('.thennow tr')].slice(1).map((r) => [...r.children].map((c) => c.textContent))", (rows) => rows.length === 5 && rows.every((r) => r[2] !== "…"));
      check("…and how it would be now stands beside", now.length === 5 && now[4][1] === "Überblick: großes Bild" && now[2][1] === de(record.i.value) && /^\d,\d\d$/.test(now[2][2]), now);
      check("nothing of this asks the network", s.requests.filter((r) => !r.startsWith(URL_) && !r.includes("pictures.example")).length === 0, s.requests.slice(0, 4));
      await s.escape();
      check("Esc closes it, the focus is back on the read-out", (await s.until("document.activeElement?.classList.contains('readout') === true")) === true);

      // A rule newer than its words: it is shown all the same, under its own name.
      await s.ev(`window.__fedi.storage.peek('CACHE', 'editionExplanations').then((l) => { const a = l[0].articles.find((x) => x.url === ${JSON.stringify(lead)}); a.story.by.importance.terms.push({ key: "standing", op: "add", value: 0.25, with: { x: 1 } }); a.story.checks.push({ key: "undatedArticle", ok: false }); a.popularityBy.remarks.push({ key: "engagementUnknown" }); return window.__fedi.storage.set('CACHE', 'editionExplanations', l, ${REV.editionExplanations}); })`);
      await reload(s.send);
      await s.until("!!document.querySelector('.lead .readout')");
      await sleep(700);
      text = await s.panel(".lead .readout");
      check("a term, a condition and a remark nobody has words for yet are listed", (await s.ev(Q.value("importance", "standing"))) === "+0,25" && (await s.ev("document.querySelector('.checklist [data-rule=undatedArticle]').innerText")).startsWith("Nein") && text.includes("engagementUnknown"), await s.ev(Q.value("importance", "standing")));
      check("…and what a condition asks is no longer said not to be asked", !text.includes(DE.ranking.notAsked.undatedArticle));
      await s.escape();

      // Another way in: the menu; a story of a section; the table.
      await s.click("#tab-world");
      text = await s.panel(".view:not([hidden]) .lead .readout");
      check("a section's big picture: by importance, like the overview's", (await s.ev(Q.value("place", "Platz"))) === "Welt: großes Bild" && text.includes(DE.ranking.placeWhy.sectionLead), await s.ev(Q.value("place", "Platz")));
      await s.click("#why-dialog .rank__table");
      await s.until("document.querySelectorAll('#ranking-dialog tbody tr').length > 0");
      check("from there to the table, in place of the panel", (await s.ev(Q.dialog)) === "ranking-dialog" && (await s.ev("document.querySelectorAll('dialog[open]').length")) === 1);
      const count = await s.ev("document.querySelector('.ranking__intro').innerText");
      const total = await s.ev("window.__fedi.storage.peek('CACHE', 'editionExplanations').then(([e]) => e.articles.length)");
      check("the table: how many there were, a page of them", count.includes(`${total} Artikel standen zur Wahl.`) && (await s.ev("document.querySelectorAll('#ranking-dialog tbody tr').length")) === Math.min(50, total), [total, count]);
      const column = (c) => `[...document.querySelectorAll('#ranking-dialog td.ranking__${c}')].map((t) => parseFloat(t.textContent.replace(',', '.'))).filter((n) => !Number.isNaN(n))`;
      const falls = (l) => l.every((n, i) => i === 0 || n <= l[i - 1]);
      check("…the most important first", falls(await s.ev(column("importance"))) && (await s.ev("document.querySelectorAll('#ranking-dialog [aria-sort=descending]').length")) === 1);
      await s.shot("table-1366-light");
      await s.ev(`[...document.querySelectorAll('.ranking__sort')].find((b) => b.textContent === ${JSON.stringify(DE.ranking.list.popularity)}).click()`);
      check("a click on a heading sorts by it", falls(await s.ev(column("popularity"))) && (await s.ev("document.querySelector('#ranking-sort').value")) === "popularity");
      await s.ev(`[...document.querySelectorAll('.ranking__sort')].find((b) => b.textContent === ${JSON.stringify(DE.ranking.list.popularity)}).click()`);
      check("…once more turns it round", falls((await s.ev(column("popularity"))).reverse()));
      await s.ev("(() => { const e = document.querySelector('#ranking-sort'); e.value = 'place'; e.dispatchEvent(new Event('change')); })()");
      check("by place: the page in its order, the big picture first", (await s.ev("document.querySelector('#ranking-dialog tbody tr').dataset.url")) === lead);
      await s.ev("(() => { for (let i = 0; i < 20 && !document.querySelector('.ranking__more').hidden; i++) document.querySelector('.ranking__more').click(); })()");
      check("\"more\" until all are there", (await s.ev("document.querySelectorAll('#ranking-dialog tbody tr').length")) === total);
      const reasons = await s.ev("[...new Set([...document.querySelectorAll('#ranking-dialog tr:not(.is-placed) .ranking__place')].map((t) => t.textContent))]");
      check("what isn't on the page says why", reasons.length >= 1 && reasons.every((r) => Object.values(DE.ranking.omitted).includes(r)), reasons);
      // Most stories are neither shown nor left out: they wait behind the line at their section's end.
      const waiting = DE.ranking.place.rest.split("{of}")[1];
      const behind = await s.ev(`[...document.querySelectorAll('#ranking-dialog tr.is-placed .ranking__place')].filter((t) => t.textContent.endsWith(${JSON.stringify(waiting)})).length`), rest = await s.ev("window.__fedi.page().blocks.reduce((n, b) => n + (b.rest?.count ?? 0), 0)");
      check("…what waits behind a section's line has its place there", rest > 10 && behind === rest, [behind, rest]);
      const missing = await s.ev("(() => { const tr = [...document.querySelectorAll('#ranking-dialog tbody tr:not(.is-placed)')].at(-1); tr.querySelector('td').click(); return tr.dataset.url; })()");
      await s.until(Q.rankText, (t) => t.length > 100);
      check("a click on its line opens its own numbers, over the table", (await s.ev(Q.dialog)) === "why-dialog" && (await s.ev(Q.value("place", "Platz"))) === "Nicht auf der Seite" && (await s.ev(Q.value("place", "Grund"))) !== null && (await s.ev("document.querySelector('.rank__address').textContent")) === missing, [await s.ev(Q.dialog), await s.ev(Q.value("place", "Platz")), await s.ev(Q.value("place", "Grund")), await s.ev("document.querySelector('.rank__address')?.textContent"), missing]);
      await s.shot("panel-missing-1366");
      await s.ev("history.back()");
      check("Back leads to the table", (await s.until(Q.dialog, (d) => d === "ranking-dialog")) === "ranking-dialog");
      await s.escape();

      // The edition before was made with the switch off.
      await s.click(".when");
      await s.until("document.querySelectorAll('.editions li').length === 2");
      await s.ev("document.querySelectorAll('.editions button')[1].click()");
      await s.until(Q.edition, (v) => v === before);
      check("a past edition nothing was recorded about: no read-outs, and the page says so", (await s.ev(Q.readouts)) === 0 && (await s.ev("document.querySelector('.legend').innerText")) === DE.ranking.notRecordedPast);
      await s.click(".lead [aria-haspopup=menu]");
      await s.click(".menu [data-action=why]");
      check("…and the panel invents nothing either", (await s.until(Q.rankText)) === DE.ranking.notRecordedPast);
      await s.escape();
      await s.click(".notice__action");
      await s.until(Q.edition, (v) => v === id);

      await s.click("#tab-overview");
      await s.click(".legend__table");
      check("the legend leads to the table", (await s.until(Q.dialog, (d) => d === "ranking-dialog")) === "ranking-dialog");
      await s.escape();
      const [whole, gone] = await s.ev(`(() => { const look = () => JSON.stringify(${Q.layout}.map(({ img, ...rest }) => rest)); const a = look(); document.querySelector('.item .pic img').dispatchEvent(new Event('error')); return [a, look()]; })()`);
      check("a picture that doesn't come leaves its room, with the numbers on it", whole === gone && (await s.ev("(() => { const c = document.querySelector('.item .readout--on-pic').closest('.story'); return !!c.querySelector('.pic') && !c.querySelector('.pic img'); })()")) === true);
      await s.turn();
      check("off: the read-outs are gone at once, with their legend", (await s.until(Q.readouts, (n) => n === 0)) === 0 && (await s.ev("document.querySelector('.legend')")) === null);
      check("off: nothing recorded is left, nor the switch", (await s.until(Q.stored, (v) => v === null)) === null && !(await s.ev("window.__fedi.storage.list('PROFILE')")).includes("explainRanking") && !(await s.ev("window.__fedi.storage.list('CACHE')")).includes("broughtBy"));
      await s.escape();
      check("off: no trace on the stories", (await s.ev("document.querySelector('.explains') === null")) === true);
      await s.click(".lead [aria-haspopup=menu]");
      await s.click(".menu [data-action=why]");
      await s.until(Q.dialog, (d) => d === "why-dialog");
      check("off: the dialog is its few sentences again", (await s.ev("document.querySelector('#why-dialog .rank') === null && document.querySelector('#why-dialog').classList.contains('dlg--s')")) === true);
      check("no page exceptions", s.real().length === 0, s.real());
    } finally { s.close(); }
  },

  /** Simple mode stays simple. */
  async simple() {
    const s = await session({ profile: { simpleMode: [true, 1], explainRanking: [true, 1] } });
    try {
      check("simple mode: no read-outs, though it is on", (await s.ev(Q.readouts)) === 0 && (await s.ev("document.querySelector('.legend')")) === null);
      await s.click("#settings-btn");
      await s.until("document.querySelector('#settings-short')?.open === true");
      check("…and nothing of it in the short settings", (await s.ev("document.querySelector('#settings-short #settings-explain') === null")) === true);
      check("…while the edition is recorded for the helper", (await s.ev(Q.stored))?.length === 1);
    } finally { s.close(); }
  },

  /** Every window, language and text size: nothing cut off, too small or faint; pictures of the usual ones. */
  async looks() {
    for (const [width, height] of [[1366, 650], [1093, 520], [900, 700], [390, 780]]) {
      for (const lang of ["de-DE", "en-US"]) {
        console.log(`\n${width}×${height}, ${lang}`);
        const s = await session({ width, height, lang, profile: { explainRanking: [true, 1] } });
        try {
          for (const text of ["normal", "large", "xlarge"]) {
            await s.ev(`document.documentElement.dataset.text = ${JSON.stringify(text)}; window.scrollTo(0, 0)`);
            await sleep(200);
            for (const view of ["national", "videos", "overview"]) {
              await s.click(`#tab-${view}`);
              await sleep(150);
              const bad = { light: await s.ev(Q.misfits) };
              const pictured = text !== "large" && width !== 900;
              if (pictured) await s.shot(`page-${view}-${lang.slice(0, 2)}-${width}-light-${text}`);
              await s.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
              bad.dark = await s.ev(Q.misfits);
              if (pictured) await s.shot(`page-${view}-${lang.slice(0, 2)}-${width}-dark-${text}`);
              await s.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
              if (pictured) {
                await s.ev("(() => { document.querySelector('.view:not([hidden]) .grid').scrollIntoView(); scrollBy(0, -90); })()");
                await sleep(300);
                await s.shot(`rows-${view}-${lang.slice(0, 2)}-${width}-${text}`);
                await s.ev("scrollTo(0, 0)");
              }
              check(`${text}: ${view}: every read-out fits its picture, clear of a video's length, and can be read and hit`, bad.light.length === 0 && bad.dark.length === 0, bad);
            }
            await s.panel(".lead .readout");
            await s.until("[...document.querySelectorAll('.thennow td')].every((c) => c.textContent !== '…')");
            const look = async (what) => {
              const bad = { cut: await s.ev(Q.cut), small: await s.ev(Q.small), tiny: await s.ev(Q.tiny), faint: await s.ev(Q.faint) };
              await s.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
              bad.faintDark = await s.ev(Q.faint);
              if (text === "normal" || (text === "xlarge" && width === 390)) await s.shot(`${what}-${lang.slice(0, 2)}-${width}-dark-${text}`);
              await s.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
              if (text === "normal") await s.shot(`${what}-${lang.slice(0, 2)}-${width}-light`);
              check(`${text}: ${what}: all inside, nothing under 44 px, under 15 px or faint, in light and dark`, Object.values(bad).every((l) => l.length === 0), bad);
            };
            await look("panel");
            if (text === "normal" && width !== 1093) await s.shot(`panel-${lang.slice(0, 2)}-${width}-whole`, 6000);
            await s.click("#why-dialog .rank__table");
            await s.until("document.querySelectorAll('#ranking-dialog tbody tr').length > 0");
            await look("table");
            await s.escape();
          }
          check("no page exceptions", s.real().length === 0, s.real());
        } finally { s.close(); }
        await sleep(600);
      }
    }
  },
};

for (const [name, run] of Object.entries(scenarios)) {
  if (only.length > 0 && !only.includes(name)) continue;
  console.log(`\n${name}`);
  try {
    await run();
  } catch (err) {
    check(`${name} ran through`, false, String(err?.stack ?? err));
  }
}
console.log(`\n${failed ? `${failed} check(s) FAILED, ` : ""}${passed} passed — pictures in ${outDir}`);
await sleep(700);
process.exit(failed ? 1 : 0);

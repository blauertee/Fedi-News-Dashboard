/**
 * Browser check of "Explain the ranking" (dev page, headless Chrome): the switch, the button on
 * every story, the numbers under "Why am I seeing this?", the table of all stories — on a
 * pool of real headlines (scripts/fixtures/cluster) with a stubbed network.
 *
 *   npm run build && npm run serve      # in another terminal (port 8080; else URL=…)
 *   node --experimental-websocket scripts/dev/verify-explain.mjs [outDir] [scenario…]
 *
 * BASE_URL: the same page of an earlier build, served beside it: with the switch off the
 * front page must be the identical DOM in the identical boxes.
 *
 * One line per check; exits non-zero if any failed. Pictures land in outDir.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, evaluate, sleep, stubNetwork, started, reload } from "./cdp.mjs";
import { HOUR, MINUTE, REV, clockScript, seedScript, server } from "./front-page.fixtures.mjs";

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
const { classifySection } = await import(`${D_}/pipeline/stages/SectionClassifier.js`);
const { Ranker } = await import(`${D_}/pipeline/stages/Ranker.js`);
const { BaselineSnapshot } = await import(`${D_}/pipeline/OutletBaselineStore.js`);

let failed = 0;
let passed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${!cond && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  cond ? passed++ : failed++;
}

// ---- the pool -------------------------------------------------------------------------------

/** Real headlines of the day before NOW; reactions as a small server knows them: mostly none. */
function news(from, to) {
  const items = json("scripts/fixtures/cluster/headlines.json").items.filter((h) => Date.parse(h.at) > from && Date.parse(h.at) <= to);
  return items.map((h, i) => {
    const favourites = i % 3 === 0 ? 0 : (i * 7) % 23;
    const reblogs = i % 3 === 0 ? 0 : (i * 5) % 11;
    const domain = h.outlet;
    const section = classifySection({ url: h.url, tags: h.tags ?? [], title: h.title })?.section;
    return {
      canonicalUrl: h.url, postUrl: `https://social.invalid/@${domain.split(".")[0]}/${7000 + i}`,
      sharers: { [String(7000 + i)]: { favourites, reblogs, at: to - 12 * MINUTE, acct: `${domain.split(".")[0]}@social.invalid` } },
      sourcePostCreatedAt: h.at, kind: "article", title: h.title, description: h.teaser ?? "", imageUrl: `https://pictures.example/${i}.png`,
      outletDomain: domain, tags: h.tags ?? [], topics: (h.tags ?? []).slice(0, 6).map((t) => t.toLowerCase()), engagement: { favourites, reblogs },
      popularity: 0.5, score: 0.5, interestSignal: 0, gatingTopic: null, read: false, lang: "de", ...(section ? { section } : {}),
    };
  });
}
const pool = news(NOW - 30 * HOUR, NOW - HOUR / 2);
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
const seed = (profile = {}) => seedScript({
  items: pool, lastFetchAt: NOW,
  cache: { outletBaselines: [baselines, 3], cooccurrence: [counts, REV.cooccurrence] },
  profile: { "topics:tree": [Object.fromEntries([node(topicOf(0), 0.7), node(topicOf(3), -0.4), node(topicOf(8), 0.45)]), 3], primarySources: [["tagesschau.de"], 1], ...profile },
});
/** Stories that arrive while the page is open: the next of the real ones. */
const later = news(NOW - HOUR / 2, NOW + 8 * HOUR).slice(0, 12).map((i, n) => ({ ...i, canonicalUrl: `${i.canonicalUrl}?n`, sourcePostCreatedAt: new Date(NOW - (n + 1) * MINUTE).toISOString(), section: ["germany", "world", "economy"][n % 3], engagement: { favourites: 0, reblogs: 0 }, sharers: { [`n${n}`]: { favourites: 0, reblogs: 0, at: NOW, acct: `neu${n}@social.invalid` } }, popularity: 0.4, score: 0.4 }));

// ---- page helpers -----------------------------------------------------------------------------

const TOP = "[...document.querySelectorAll('dialog[open]')].pop()";
const Q = {
  dialog: `${TOP}?.id ?? null`,
  buttons: "document.querySelectorAll('.rank-btn').length",
  cards: "document.querySelectorAll('main .story').length",
  stored: "window.__fedi.storage.peek('CACHE', 'editionExplanations').then((e) => e?.map((x) => x.id) ?? null)",
  edition: "window.__fedi.page().id",
  boxes: "JSON.stringify([...document.querySelectorAll('.view:not([hidden]) .story, .view:not([hidden]) :is(.title, .meta, .acts, .save, .pic, .contents, .end)')].map((e) => { const r = e.getBoundingClientRect(); return [e.className.replace(' explains', ''), r.x, r.y + scrollY, r.width, r.height].map((n) => (typeof n === 'number' ? Math.round(n * 10) / 10 : n)).join(); }))",
  stories: "JSON.stringify([...document.querySelectorAll('.view:not([hidden]) .story')].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y + scrollY, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(); }))",
  rankText: "document.querySelector('#why-dialog .rank')?.innerText ?? ''",
  value: (group, term) => `(() => { const row = [...document.querySelectorAll('#why-dialog .rank__group--${group} .facts__row')].find((r) => r.querySelector('dt').textContent === ${JSON.stringify(term)}); return row?.querySelector('.facts__value').innerText ?? null; })()`,
  cut: `(() => { const d = ${TOP}, edge = d.getBoundingClientRect(), body = d.querySelector('.dlg__body'); return [...(body.scrollWidth > body.clientWidth + 1 ? ['scrolls sideways ' + body.scrollWidth + ' ' + body.clientWidth] : []), ...[...d.querySelectorAll('.facts__term, .facts__value')].filter((e) => e.getClientRects().length && e.offsetHeight > 6 * 24 && e.offsetWidth < 90).map((e) => 'squeezed: ' + e.textContent), ...[...d.querySelectorAll('*')].filter((e) => !e.closest('.vh, svg')).filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > edge.right + 1 || r.left < edge.left - 1 || (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline' && !e.matches('input, select, dialog, .dlg__body'))); }).map((e) => (e.className || e.tagName) + ': ' + e.textContent.slice(0, 40))].slice(0, 6); })()`,
  small: `[...${TOP}.querySelectorAll('button, a, select')].filter((e) => e.offsetParent).map((e) => { const r = e.getBoundingClientRect(); return [e.textContent.slice(0, 30), Math.round(r.width), Math.round(r.height)]; }).filter(([, w, h]) => w < 43.5 || h < 43.5).slice(0, 6)`,
  tiny: `[...${TOP}.querySelectorAll('*')].filter((e) => !e.closest('.vh, svg') && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && parseFloat(getComputedStyle(e).fontSize) < 15).map((e) => e.textContent.slice(0, 30)).slice(0, 6)`,
  faint: `(() => { const rgb = (c) => c.match(/[\\d.]+/g).map(Number); const lum = (c) => { const [r, g, b] = rgb(c).map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const behind = (e) => { for (let n = e; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if (!/, 0\\)$/.test(c)) return c; } return 'rgb(255, 255, 255)'; };
    return [...${TOP}.querySelectorAll('*')].filter((e) => !e.closest('.vh, svg') && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())).map((e) => { const [a, b] = [lum(getComputedStyle(e).color), lum(behind(e))].sort((x, y) => y - x); return [e.textContent.slice(0, 30), Math.round((a + 0.05) / (b + 0.05) * 10) / 10]; }).filter(([, c]) => c < 4.5).slice(0, 6); })()`,
};

async function session({ width = 1366, height = 650, lang = "de-DE", theme = "light", profile = {}, url = URL_ } = {}) {
  const browser = await launch({ width, height, args: ["--disable-web-security", `--lang=${lang}`, `--accept-lang=${lang}`], quiet: true });
  const { send, on } = browser;
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  await send("Page.enable");
  await send("Network.enable");
  const requests = [];
  on("Network.requestWillBeSent", ({ request }) => /^https?:/.test(request.url) && requests.push(request.url));
  await send("Page.addScriptToEvaluateOnNewDocument", { source: clockScript(NOW) });
  await stubNetwork(browser, server({ timeline: [] }).route);
  await send("Page.navigate", { url });
  await started(send);
  const ev = (expr) => evaluate(send, expr);
  const until = async (expr, want = Boolean, ms = 15_000) => {
    let v;
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(60)) if (want((v = await ev(expr)))) return v;
    return v;
  };
  if ((await ev(seed(profile))) !== "seeded") throw new Error("couldn't seed the page's storage");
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
    const measure = async (url) => {
      const s = await session({ url });
      try {
        const views = [];
        for (const tab of ["overview", "germany", "world"]) {
          await s.click(`#tab-${tab}`);
          await sleep(150);
          views.push(await s.ev("document.querySelector('.view:not([hidden])').outerHTML"), await s.ev(Q.boxes));
        }
        const s1 = { views, buttons: await s.ev(Q.buttons), stored: await s.ev("window.__fedi.storage.list('CACHE')"), profile: await s.ev("window.__fedi.storage.list('PROFILE')") };
        await s.click("#tab-overview");
        await s.click(".lead [aria-haspopup=menu]");
        await s.click(".menu [data-action=why]");
        await s.until(Q.dialog, (d) => d === "why-dialog");
        s1.why = await s.ev("document.querySelector('#why-dialog').outerHTML");
        s1.errors = s.real();
        return s1;
      } finally { s.close(); }
    };
    const here = await measure(URL_);
    check("off: no story has the button", here.buttons === 0);
    check("off: nothing is noted, nor the switch kept", !here.stored.includes("editionExplanations") && !here.profile.includes("explainRanking"), here.stored);
    check("off: \"Why am I seeing this?\" is its few sentences", !here.why.includes("rank__") && here.why.includes("dlg--s"));
    check("no page exceptions", here.errors.length === 0, here.errors);
    if (!process.env.BASE_URL) return console.log("       (no BASE_URL: not compared with an earlier build)");
    const base = await measure(process.env.BASE_URL);
    check("off: every view is the identical DOM in the identical boxes as before", JSON.stringify(here.views) === JSON.stringify(base.views));
    check("off: the dialog, too", here.why === base.why);
    check("off: the same keys in storage", JSON.stringify([here.stored.sort(), here.profile.sort()]) === JSON.stringify([base.stored.sort(), base.profile.sort()]));
  },

  /** On, looked at from every side, and off again. */
  async life() {
    const s = await session();
    try {
      const stories = await s.ev(Q.stories);
      await s.click("#settings-btn");
      await s.until("document.querySelector('#settings-dialog')?.open === true");
      check("the switch: on the first page of the settings, off", (await s.ev("(() => { const i = document.querySelector('#settings-page-display:not([hidden]) #settings-explain'); return i && !i.checked && document.querySelector('#settings-ranking').offsetParent === null; })()")) === true);
      await s.click("#settings-explain");
      check("on: every story has the button at once", (await s.until(`${Q.buttons} === ${Q.cards}`)) === true, [await s.ev(Q.buttons), await s.ev(Q.cards)]);
      check("on: the way to the table appears below", (await s.ev("document.querySelector('#settings-ranking').offsetParent !== null")) === true);
      await s.ev("document.querySelector('#settings-explain').closest('.set').scrollIntoView()");
      await s.shot("settings-1366");
      await s.escape();
      check("on: no story moves or changes its size", (await s.ev(Q.stories)) === stories);
      const button = await s.ev("(() => { const all = [...document.querySelectorAll('.view:not([hidden]) .rank-btn')].map((b) => ({ r: b.getBoundingClientRect(), pic: !!b.closest('.pic'), name: b.getAttribute('aria-label') })); return { small: all.filter(({ r }) => r.width < 43.5 || r.height < 43.5).length, pic: all.some((b) => b.pic), name: all[0].name }; })()");
      check("the button: 44 px, never on the picture, named", button.small === 0 && !button.pic && button.name.startsWith("Rangfolge erklären: "), button);
      await s.shot("page-on-1366");

      s.requests.length = 0;
      let text = await s.panel(".lead .rank-btn");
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
      text = await s.panel(".lead .rank-btn");
      check("the big picture: says so, first among those that could", (await s.ev(Q.value("place", "Platz"))) === "Überblick: großes Bild" && !text.includes(DE.ranking.notRecorded) && text.includes("durften groß stehen"), text.slice(0, 300));
      const answers = await s.ev("[...document.querySelectorAll('#why-dialog .checklist li')].map((l) => [l.dataset.rule, l.querySelector('b').textContent])");
      check("…it meets all seven conditions, each in words", answers.length === 7 && answers.every(([, a]) => a === "Ja"), answers);
      const record = await s.ev(`window.__fedi.storage.peek('CACHE', 'editionExplanations').then(([e]) => { const a = e.articles.find((x) => x.url === ${JSON.stringify(lead)}); return { i: a.story.by.importance, older: a.story.whatIf[0].value, p: a.popularity, fav: a.favourites, boosts: a.reblogs, rank: a.story.rank, ranked: e.ranked }; })`);
      const de = (n) => n.toFixed(2).replace(".", ",");
      check("…its importance, popularity, reactions and rank are the recorded ones", (await s.ev(Q.value("importance", "Wichtigkeit"))) === de(record.i.value) && (await s.ev(Q.value("popularity", "Beliebtheit"))) === de(record.p) && text.includes(`Favoriten ${record.fav}, geteilt ${record.boosts}`) && (await s.ev(Q.value("place", "Rang nach Wichtigkeit"))) === `${record.rank.importance} von ${record.ranked}`, [record, await s.ev(Q.value("importance", "Wichtigkeit"))]);
      check("…next to what it would be three hours older", (await s.ev(Q.value("importance", "3 Std. älter"))) === de(record.older) && record.older < record.i.value, [await s.ev(Q.value("importance", "3 Std. älter")), record.older]);
      check("…with the number of every term, and what isn't asked", record.i.terms.length === 6 && (await s.ev("document.querySelectorAll('#why-dialog .rank__group--importance .facts:first-of-type .facts__row').length")) === record.i.terms.length + 2 && text.includes(DE.ranking.notAsked.newsroom));
      check("…and says whose boost brought it, and that it counts", text.includes("@freundin@anderswo.example durch Teilen") && text.includes(DE.ranking.attention.boostIncluded), await s.ev("document.querySelector('.rank__group--attention').innerText"));
      const now = await s.until("[...document.querySelectorAll('.thennow tr')].slice(1).map((r) => [...r.children].map((c) => c.textContent))", (rows) => rows.length === 5 && rows.every((r) => r[2] !== "…"));
      check("…and how it would be now stands beside", now.length === 5 && now[4][1] === "Überblick: großes Bild" && now[2][1] === de(record.i.value) && /^\d,\d\d$/.test(now[2][2]), now);
      check("nothing of this asks the network", s.requests.filter((r) => !r.startsWith(URL_) && !r.includes("pictures.example")).length === 0, s.requests.slice(0, 4));
      await s.escape();
      check("Esc closes it, the focus is back on the button", (await s.until("document.activeElement?.classList.contains('rank-btn') === true")) === true);

      // A rule newer than its words: it is shown all the same, under its own name.
      await s.ev(`window.__fedi.storage.peek('CACHE', 'editionExplanations').then((l) => { const a = l[0].articles.find((x) => x.url === ${JSON.stringify(lead)}); a.story.by.importance.terms.push({ key: "standing", op: "add", value: 0.25, with: { x: 1 } }); a.story.checks.push({ key: "newsroom", ok: false }); a.popularityBy.remarks.push({ key: "engagementUnknown" }); return window.__fedi.storage.set('CACHE', 'editionExplanations', l, 1); })`);
      text = await s.panel(".lead .rank-btn");
      check("a term, a condition and a remark nobody has words for yet are listed", (await s.ev(Q.value("importance", "standing"))) === "+0,25" && (await s.ev("document.querySelector('.checklist [data-rule=newsroom]').innerText")).startsWith("Nein") && text.includes("engagementUnknown"), await s.ev(Q.value("importance", "standing")));
      check("…and what a condition asks is no longer said not to be asked", !text.includes(DE.ranking.notAsked.newsroom));
      await s.escape();

      // Another way in: the menu; a story of a section; the table.
      await s.click("#tab-world");
      text = await s.panel(".view:not([hidden]) .lead .rank-btn");
      check("a section's big picture: ordered by the personal score", (await s.ev(Q.value("place", "Platz"))) === "Welt: großes Bild" && text.includes(DE.ranking.placeWhy.sectionLead), await s.ev(Q.value("place", "Platz")));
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
      check("what isn't on the page says why", reasons.length >= 2 && reasons.every((r) => Object.values(DE.ranking.omitted).includes(r)), reasons);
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
      check("a past edition offers it, too", (await s.ev(Q.buttons)) === (await s.ev(Q.cards)));
      await s.click(".lead .rank-btn");
      check("…but says that nothing was recorded, and invents nothing", (await s.until(Q.rankText)) === DE.ranking.notRecordedPast);
      await s.escape();
      await s.click(".notice__action");
      await s.until(Q.edition, (v) => v === id);

      await s.click("#tab-overview");
      const on = await s.ev(Q.stories);
      await s.turn();
      check("off: the buttons are gone at once", (await s.until(Q.buttons, (n) => n === 0)) === 0);
      check("off: nothing recorded is left, nor the switch", (await s.until(Q.stored, (v) => v === null)) === null && !(await s.ev("window.__fedi.storage.list('PROFILE')")).includes("explainRanking") && !(await s.ev("window.__fedi.storage.list('CACHE')")).includes("broughtBy"));
      await s.escape();
      check("off: no story has moved", (await s.ev(Q.stories)) === on);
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
      check("simple mode: no buttons, though it is on", (await s.ev(Q.buttons)) === 0);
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
            const fit = await s.ev(`(() => {
              const off = [...document.querySelectorAll('.view:not([hidden]) .story')].map((c) => { const [a, d] = [c.querySelector('.rank-btn').getBoundingClientRect(), c.getBoundingClientRect()]; const others = [...document.querySelectorAll('.view:not([hidden]) .story')].filter((o) => o !== c).map((o) => o.getBoundingClientRect()); return a.right > d.right + 33 || others.some((o) => a.right > o.left && a.left < o.right && a.bottom > o.top && a.top < o.bottom); }).filter(Boolean).length;
              return [off, document.documentElement.scrollWidth - document.documentElement.clientWidth]; })()`);
            check(`${text}: the button has room on every story`, fit[0] === 0 && fit[1] <= 0, fit);
            if (text === "normal") await s.shot(`page-${lang.slice(0, 2)}-${width}`);
            await s.panel(".lead .rank-btn");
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

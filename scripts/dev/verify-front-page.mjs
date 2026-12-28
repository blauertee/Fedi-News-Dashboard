/**
 * Browser check of the front page (dev page, headless Chrome) with a seeded pool
 * and a stubbed network — no real instance needed.
 *
 *   npm run build && npm run serve      # in another terminal (port 8080; else URL=…)
 *   node --experimental-websocket scripts/dev/verify-front-page.mjs [outDir] [scenario…]
 *
 * Every scenario starts a fresh browser, plants a session and a news pool through
 * the dev debug hook, answers `social.invalid` (the instance), the news sites and
 * the pictures itself, sets the page's clock, then drives the page and checks what
 * it shows. Screenshots land in outDir. One line per check; exits non-zero if any
 * failed. Run it alone: on a busy machine the waits get long, but they are waits
 * for a state, not fixed pauses.
 *
 * Chrome runs in German unless a scenario says otherwise: the longest labels.
 */
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, evaluate, sleep, stubNetwork, started, leaving, reload } from "./cdp.mjs";
import { HOUR, MINUTE, REV, TOPICS, clockScript, hashtagState, item, managedTag, manyTabs, name, pool, pressStatus, rawStatus, seedScript, server, weeksOfReading } from "./front-page.fixtures.mjs";

const URL_ = process.env.URL || "http://localhost:8080/";
const strings = (tag) => JSON.parse(readFileSync(new URL(`../../public/lang/${tag}.json`, import.meta.url), "utf8"));
const DE = strings("de-DE");
const CONFIG = JSON.parse(readFileSync(new URL("../../public/config.json", import.meta.url), "utf8"));
/** "Next: …", to a section with this name. */
const goTo = (name, { view } = DE) => view.goTo.section.replace("{section}", name);
const [outDir = join(tmpdir(), "fedi-front-page"), ...only] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const EVENING = new Date(2026, 11, 25, 17, 5).getTime();

let failed = 0;
let passed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${!cond && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  cond ? passed++ : failed++;
}

// ---- page helpers ------------------------------------------------------------------------

const Q = {
  order: "[...document.querySelectorAll('.view:not([hidden]) .story .title')].map((t) => t.textContent)",
  tabs: "[...document.querySelectorAll('.tab[id^=tab-]')].map((t) => t.id.slice(4))",
  tab: "document.querySelector('.tab[aria-selected=true]')?.id.slice(4) ?? null",
  update: "(() => { const u = document.querySelector('.update'); const b = u?.querySelector('.btn'); return { state: u?.dataset.state, label: b?.getAttribute('aria-label') ?? u?.textContent ?? '' }; })()",
  state: "document.querySelector('.beside__state').textContent",
  notice: "document.querySelector('.notice__text')?.textContent ?? null",
  line: "document.querySelector('.when__line').textContent",
  scroll: "Math.round(scrollY)",
  dialog: "document.querySelector('dialog[open]')?.id || document.querySelector('dialog[open]')?.className || null",
  /** Where a story's own parts are. */
  inner: (url) => `[...document.querySelectorAll('.view:not([hidden]) .story[data-url="${url}"] :is(.title, .acts, .also__btn)')].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y + scrollY, r.width, r.height].map(Math.round).join(); }).join(' ')`,
  overflow: "document.documentElement.scrollWidth - document.documentElement.clientWidth",
  boxes: "Object.fromEntries([...document.querySelectorAll('.view:not([hidden]) .story:not([hidden]), .view:not([hidden]) .stub')].map((s) => { const r = s.getBoundingClientRect(); return [s.dataset.url ?? 'stub', [r.x, r.y + scrollY, r.width, r.height].map((n) => Math.round(n * 10) / 10).join()]; }))",
  /** Where the stories stand on the screen. */
  seen: "Object.fromEntries([...document.querySelectorAll('.view:not([hidden]) .story')].map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.url, [r.x, r.y, r.width, r.height].map(Math.round).join()]; }))",
  /** What sticks out of the window it is in, or is wider than its own box. */
  cut: `(() => {
    const box = [...document.querySelectorAll("dialog[open]")].pop() ?? document.querySelector("#app");
    const edge = box.getBoundingClientRect();
    return [...box.querySelectorAll("*")]
      .filter((e) => e.offsetParent !== null && !e.closest(".vh, .sets__nav, svg, .tabs"))
      .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > edge.right + 1 || r.left < edge.left - 1 || (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== "visible" && !e.matches("input, select"))); })
      .map((e) => (e.id || e.className || e.tagName) + ": " + e.textContent.slice(0, 40));
  })()`,
  /** Every text of the document, shown or not, and every attribute that has a "{token}" nobody filled in. */
  raw: `(() => {
    const found = [];
    const walk = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (n.nodeType === 3) { if (!n.parentElement.closest("script, style") && /\\{\\w+\\}/.test(n.data)) found.push(n.parentElement.className + ": " + n.data.trim().slice(0, 80)); }
      else for (const a of n.attributes) if (/\\{\\w+\\}/.test(a.value)) found.push(n.className + "[" + a.name + "]: " + a.value.slice(0, 80));
    }
    return found;
  })()`,
  // Every control one can see, too small to hit comfortably (44 px, half a pixel of rounding).
  small: `[...document.querySelectorAll("button, select, input:not([type=radio]):not([type=checkbox]), [role=tab], .choice label, .check, summary, .foot a")]
    .filter((e) => e.offsetParent !== null && getComputedStyle(e).visibility !== "hidden" && (!document.querySelector("dialog[open]") || e.closest("dialog[open]")))
    .map((e) => { const r = e.getBoundingClientRect(); return { r, what: (e.id || e.className || e.tagName) + " " + Math.round(r.width) + "x" + Math.round(r.height) }; })
    .filter(({ r }) => r.width > 0 && r.height > 0 && (r.height < 43.5 || r.width < 43.5)).map((x) => x.what)`,
};

/** Any text on the page, shown or not, that sends the user to somebody else — or a name such as was stored for that until 0.9.6; null: none. */
const ELSEWHERE = "(document.body.textContent.match(/.{0,30}(?:Anna\\b|Bescheid|eingerichtet hat|wenden Sie sich an|Für Helfer|For the helper|who set up this page).{0,30}/)?.slice(0, 1) ?? null)";

async function session(name, { width = 1366, height = 768, lang = "de-DE", now = EVENING, seed, route = server().route, before = "", theme } = {}) {
  const browser = await launch({ width, height, args: ["--disable-web-security", `--lang=${lang}`, `--accept-lang=${lang}`, "--autoplay-policy=no-user-gesture-required"], quiet: true }); // a scripted click is no gesture
  const { send } = browser;
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  if (theme) await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  await send("Page.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `${clockScript(now)};${before}` });
  await stubNetwork(browser, route);
  await send("Page.navigate", { url: URL_ });
  await started(send);
  const ev = (expr) => evaluate(send, expr);
  const until = async (expr, want, ms = 15_000) => {
    let v;
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(100)) {
      v = await ev(expr);
      if (want(v)) return v;
    }
    return v;
  };
  if (seed) {
    if ((await ev(seed)) !== "seeded") throw new Error("couldn't seed the page's storage");
    await reload(send);
    await until("!!document.querySelector('.view')", Boolean);
  }
  const shot = async (label) => {
    await ev("Promise.allSettled(document.getAnimations().map((a) => a.finished)).then(() => 1)");
    const r = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(outDir, `${name}-${label}-${width}.png`), Buffer.from(r.result.data, "base64"));
  };
  const click = (selector) => ev(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e?.click(); return !!e; })()`);
  const key = async (k, code = k, modifiers = 0) => {
    const vk = { Tab: 9, Enter: 13, Escape: 27, ArrowLeft: 37, ArrowRight: 39, ArrowDown: 40, ArrowUp: 38, End: 35, Home: 36 }[k] ?? 0;
    const base = { key: k, code, windowsVirtualKeyCode: vk, modifiers };
    await send("Input.dispatchKeyEvent", { type: k === "Enter" ? "keyDown" : "rawKeyDown", ...base, ...(k === "Enter" ? { text: "\r" } : {}) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  };
  /** Another tab, or the background, has refreshed: `items` are new. */
  const refreshed = (items, updated = []) => ev(`new BroadcastChannel("fedi-news:wall").postMessage({ type: "refreshed", at: Date.now() + Math.random(), newItems: ${JSON.stringify(items)}, updated: ${JSON.stringify(updated)} }); 0`);
  const opened = () => ev("window.__opened ?? []");
  await ev("window.open = (url) => { (window.__opened ??= []).push(url); return null; }; 0");
  return { ...browser, ev, until, shot, click, key, refreshed, opened, name };
}

function reportErrors(s) {
  const real = s.errors.filter((e) => !/\.invalid|\.example|ERR_|Failed to load resource|net::/.test(e));
  check("no page exceptions", real.length === 0, real.slice(0, 2).join(" | "));
}

/** Page script: every state the update control goes through, in `__states`. */
const STATES = "globalThis.__states = []; new MutationObserver(() => { const now = document.querySelector('.update')?.dataset.state; if (now && __states.at(-1) !== now) __states.push(now); }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state'] })";

/** Shared by many: the first of the new stories is the one a new edition leads with. */
const MANY = Object.fromEntries(Array.from({ length: 4000 }, (_, k) => [String(7000 + k), { favourites: 9, reblogs: 9, at: EVENING, acct: `s${k}@social.invalid` }]));
const fresh = (n, from = 900, now = EVENING) => Array.from({ length: n }, (_, k) => item(from + k, { ageMin: 0, title: item(from + k).title.replace("Meldung", "Neue Meldung"), section: ["national", "world", "business", "culture"][k % 4], popularity: 0.95, score: 0.95, ...(k === 0 ? { sharers: MANY } : {}) }, now));
const ready = (now = EVENING, count = 60) => seedScript({ items: pool(count, now), lastFetchAt: now });

// ---- scenarios -------------------------------------------------------------------------------

const scenarios = {
  /** (1) Opened again and again, with refreshes in between: the same page; (2) looked at: no change at all. */
  async stable() {
    const posts = Array.from({ length: 12 }, (_, k) => rawStatus(9000 + k, 1, EVENING));
    const fake = server({ timeline: [] });
    const s = await session("stable", { seed: ready(), route: fake.route });
    try {
      const first = await s.ev(Q.order);
      check("an edition is composed from the pool: a larger story and more", first.length === 7, first.length);
      check("tabs: overview, sections in their order, videos, the rest", (await s.ev(Q.tabs)).join() === "overview,national,world,region,business,science,culture,sports,videos,more", await s.ev(Q.tabs));
      check("nothing new yet, and it says so", (await s.until(Q.state, (v) => v === DE.update.upToDate)) === DE.update.upToDate);
      await s.shot("first");
      const orders = [];
      for (let i = 0; i < 5; i++) {
        // Each opening finds a refresh due, and each refresh brings something.
        fake.set({ timeline: posts.slice(0, 3 * (i + 1)) });
        await s.ev(`window.__fedi.storage.set("CACHE", "lastFetchAt", Date.now() - ${11 * MINUTE}, 1)`);
        await reload(s.send);
        await s.until("!!document.querySelector('.view .story')", Boolean);
        orders.push(JSON.stringify(await s.ev(Q.order)));
      }
      check("opened five times: the identical stories in the identical order", orders.every((o) => o === JSON.stringify(first)));
      const news = await s.until(Q.update, (u) => u.state === "new", 20_000);
      check("…only the update control has changed", news.state === "new" && /^\d+ neue Meldungen anzeigen$/.test(news.label), news);
      check("…and the stories still stand", JSON.stringify(await s.ev(Q.order)) === JSON.stringify(first));
      check("the first requests were the server's timeline only", fake.requests.every((r) => /timelines|statuses/.test(r)), fake.requests.slice(0, 3));
      reportErrors(s);
    } finally { s.close(); }
  },

  async still() {
    const s = await session("still", { seed: ready() });
    try {
      await s.until(Q.state, (v) => v === DE.update.upToDate);
      await s.ev(`(() => { window.__mutations = []; new MutationObserver((l) => window.__mutations.push(...l.map((m) => m.type + " " + (m.target.className || m.target.nodeName)))).observe(document.querySelector("#front-page"), { subtree: true, childList: true, attributes: true, characterData: true }); return 0; })()`);
      const boxes = JSON.stringify(await s.ev(Q.boxes));
      const rescored = pool(60, EVENING).map((i, n) => ({ ...i, score: (n % 9) / 9, popularity: (n % 5) / 5 }));
      for (let i = 0; i < 4; i++) {
        await s.refreshed(fresh(3, 900 + 3 * i), rescored);
        await sleep(900);
      }
      const u = await s.until(Q.update, (v) => v.state === "new" && /^1\d /.test(v.label));
      check("while it is looked at, news only reach the update control", u.state === "new", u);
      check("…no change at all among the stories", (await s.ev("window.__mutations")).length === 0, await s.ev("window.__mutations.slice(0, 5)"));
      check("…nothing moved", JSON.stringify(await s.ev(Q.boxes)) === boxes);
      check("…and nobody claims to be up to date", (await s.ev(Q.state)) === "", await s.ev(Q.state));
      reportErrors(s);
    } finally { s.close(); }
  },

  /** (3) The update button. */
  async update() {
    const fake = server({ timeline: [] });
    const s = await session("update", { seed: ready(), route: fake.route });
    try {
      const before = await s.ev(Q.order);
      await s.click(".lead .title a");
      const more = await s.ev("document.querySelectorAll('.view:not([hidden]) .item .title a')[1].click(); document.querySelectorAll('.is-read').length");
      check("opened stories are read at once", more === 2, more);
      check("…and opened through the opener, once each", (await s.opened()).length === 2);
      await s.click("#tab-world");
      await s.refreshed(fresh(8));
      await s.until(Q.update, (v) => v.state === "new");
      await s.shot("offer");
      await s.click(".update .btn");
      await s.until(Q.notice, Boolean);
      const after = await s.ev(Q.order);
      const id = await s.ev("window.__fedi.page().id");
      check("a new edition, at the top of the overview", (await s.ev(Q.tab)) === "overview" && (await s.ev(Q.scroll)) === 0 && after.some((t) => t.startsWith("Neue Meldung")), after);
      check("…where the keyboard is, too", (await s.ev("document.activeElement.id")) === "view-overview", await s.ev("document.activeElement.id"));
      check("…with a line that says so", /^Neue Ausgabe von 17:0\d Uhr · \d+ neue Meldungen$/.test(await s.until(Q.notice, Boolean)), await s.ev(Q.notice));
      const all = await s.ev("window.__fedi.page().blocks.flatMap((b) => b.stories.map((s) => s.title))");
      check("…without the stories read before", !all.includes(before[0]) && !all.includes(before[2]), [before[0], before[2]]);
      check("…and up to date again", (await s.until(Q.update, (v) => v.state === "current")).state === "current");
      await s.click("#tab-national");
      check("the line goes with the next step", (await s.ev(Q.notice)) === null);

      // The edition before, from its own copies.
      await s.click(".when");
      await s.until("document.querySelectorAll('.editions li').length", (n) => n === 2);
      check("the list of editions names both, the shown one marked", (await s.ev("[...document.querySelectorAll('.editions b')].map((b) => b.textContent).join()")) === `${DE.edition.day.today.evening},${DE.edition.day.today.evening}` && (await s.ev("document.querySelector('.editions [aria-current]') === document.querySelector('.editions button')")));
      await s.shot("editions");
      await s.ev("document.querySelectorAll('.editions button')[1].click()");
      const old = await s.until(Q.order, (o) => o[0] === before[0]);
      check("a past edition shows exactly what it had", JSON.stringify(old) === JSON.stringify(before));
      check("…under a banner that says which", (await s.ev(Q.notice)) === "Sie sehen die Ausgabe von heute Abend." && (await s.ev(Q.update)).state === "silent", await s.ev(Q.notice));
      await s.shot("past");
      await s.click(".notice__action");
      check("…and back, to the view one was on", (await s.until("window.__fedi.page().id", (v) => v === id)) === id && (await s.ev(Q.tab)) === "national" && (await s.ev(Q.notice)) === null);
      await s.ev("history.back()");
      check("the browser's Back finds the past edition again", (await s.until(Q.order, (o) => o[0] === before[0]))[0] === before[0]);
      await s.ev("history.forward()");
      await s.until("window.__fedi.page().id", (v) => v === id);

      // "Check for news": nothing there, then something.
      await s.click(".update .btn");
      const none = await s.until(Q.update, (v) => v.state === "none", 20_000);
      check("asked for news, nothing there: it says since when", /^Nichts Neues seit 17:\d\d Uhr$/.test(none.label), none);
      fake.set({ timeline: [rawStatus(9100, 0, EVENING)] });
      await s.ev(`window.__fedi.config.ui.frontPage.noneNewMs = 50; 0`);
      reportErrors(s);
    } finally { s.close(); }

    // Another tab's news set off a look at the pool; asked meanwhile, that look is not the answer.
    const slow = server({ timeline: [] });
    const c = await session("update", { seed: ready(), route: slow.route });
    try {
      await c.until(Q.update, (v) => v.state === "current");
      slow.set({ delayMs: 2500 });
      await c.refreshed(fresh(1));
      await c.click(".update .btn");
      const states = await c.ev("new Promise((resolve) => { const seen = []; const t = setInterval(() => { seen.push(document.querySelector('.update').dataset.state); if (seen.length === 40) { clearInterval(t); resolve([...new Set(seen)].join()); } }, 50); })");
      check("\"One moment\" stays until the server has answered", states === "checking", states);
      check("…and then says what came of it", ["none", "new"].includes((await c.until(Q.update, (v) => v.state !== "checking", 20_000)).state));
    } finally { c.close(); }
  },

  /**
   * Sections follow the news. As many tabs as there can be, in every window: one line that scrolls sideways and fades
   * where it goes on, the current one in view; the contents list and the buttons go along; a past edition keeps
   * the sections it had.
   */
  async sections() {
    const NAMES = { overview: "Überblick", national: "Deutschland", world: "Welt", region: "Region", business: "Wirtschaft", technology: "Technik", science: "Wissenschaft", health: "Gesundheit", culture: "Kultur", sports: "Sport", videos: "Videos", more: "Vermischtes" };
    const items = manyTabs(EVENING);
    const strip = `(() => {
      const row = document.querySelector(".tabs"), box = row.getBoundingClientRect(), tabs = [...row.querySelectorAll(".tab")], now = row.querySelector("[aria-selected=true]").getBoundingClientRect();
      return { bar: Math.round(document.querySelector(".bar").getBoundingClientRect().height), lines: new Set(tabs.map((t) => Math.round(t.getBoundingClientRect().top))).size, inView: now.left >= box.left - 1 && now.right <= box.right + 1,
        cut: row.scrollWidth > row.clientWidth + 1, back: row.classList.contains("is-cut-back"), forth: row.classList.contains("is-cut-forth"), faded: getComputedStyle(row).maskImage !== "none", at: Math.round(row.scrollLeft), end: row.scrollWidth - row.clientWidth };
    })()`;
    for (const [width, height] of [[1440, 900], [1024, 768], [768, 1024], [390, 844]]) {
      const s = await session("sections", { width, height, seed: seedScript({ items, lastFetchAt: EVENING }) });
      try {
        const asked = new Set();
        const tabs = await s.ev(Q.tabs);
        check(`[${width}] as many tabs as there can be, in their order`, tabs.join() === Object.keys(NAMES).join(), tabs);
        const names = await s.ev("[...document.querySelectorAll('.tab[id^=tab-]')].map((t) => t.textContent)");
        check(`[${width}] …a subject by the name it has in the dictionary, though nothing has been fetched yet`, names.join() === Object.values(NAMES).join() && (await s.ev("window.__fedi.storage.peek('CACHE', 'topicNames')")) === null, names);
        const first = await s.ev(strip);
        check(`[${width}] one line, and nothing pushes the page sideways`, first.bar === 53 && first.lines === 1 && (await s.ev(Q.overflow)) <= 0, first);
        check(`[${width}] …at its beginning it fades where it goes on, and only there`, first.forth === first.cut && !first.back && first.faded === first.cut && first.cut === width < 1200, first);
        check(`[${width}] no tab is smaller than elsewhere`, (await s.ev("document.querySelector('.tab').getBoundingClientRect().height")) === 44 && (await s.ev("parseFloat(getComputedStyle(document.querySelector('.tab')).fontSize)")) >= 16);
        const lost = [], wrong = [];
        for (const [i, tab] of tabs.entries()) {
          await s.click(`#tab-${tab}`);
          const now = await s.ev(strip);
          if (!now.inView || now.bar !== 53) lost.push([tab, now]);
          if ((await s.ev("(() => { const t = document.querySelector('.tab[aria-selected=true]'), v = document.getElementById(t.getAttribute('aria-controls')); return !!v && !v.hidden && v.getAttribute('aria-labelledby') === t.id && !/\\s/.test(t.id); })()")) !== true) wrong.push(tab);
          const button = await s.ev("document.querySelector('.view:not([hidden]) .end .btn')?.textContent ?? ''"), next = tabs[i + 1];
          if (tab !== "overview" && next && !["videos", "more"].includes(next) && button !== goTo(next === "region" ? DE.view.names.region : NAMES[next])) wrong.push([tab, button]);
          asked.add(tab);
        }
        check(`[${width}] every tab, once chosen, stands in view`, lost.length === 0, lost);
        check(`[${width}] …belongs to its view, and the button at the end names the next`, wrong.length === 0 && asked.size === 12, wrong);
        const last = await s.ev(strip);
        check(`[${width}] the last one: faded at the other end only`, last.back === last.cut && !last.forth && last.at === last.end, last);
        check(`[${width}] the rest has a big picture, too`, (await s.ev("!!document.querySelector('#view-more .story.lead img')")) === true);
        await s.shot("rest");
        // With the keyboard: the row is one stop, its arrow keys go round, Home and End to its ends.
        await s.ev("document.querySelector('#tab-more').focus()");
        await s.key("Home");
        const home = [await s.ev("document.activeElement.id"), await s.ev(strip)];
        await s.key("End");
        const end = [await s.ev("document.activeElement.id"), await s.ev(strip)];
        check(`[${width}] Home and End lead to the ends of the row, into view`, home[0] === "tab-overview" && home[1].inView && home[1].at === 0 && end[0] === "tab-more" && end[1].inView, [home, end]);
        // Pushed along to look what else there is: that chooses nothing, and stays so whatever arrives.
        if (last.cut) {
          await s.click("#tab-overview");
          await s.ev("document.querySelector('.strip__end--forth').click()");
          await s.until(strip, (v) => v.at > 0 && v.back);
          await sleep(500);
          const pushed = await s.ev(strip);
          check(`[${width}] pushed along by its end: the view stays`, pushed.at > 0 && (await s.ev(Q.tab)) === "overview", pushed);
          await s.ev("document.querySelector('.strip__end--back').click()");
          check(`[${width}] …and back`, (await s.until(strip, (v) => v.at === 0)).at === 0);
        }
        await s.click("#tab-overview");
        const lines = await s.ev("[...document.querySelectorAll('.contents li')].map((l) => [l.dataset.view, l.querySelector('b').textContent])");
        check(`[${width}] the contents list has the same sections`, lines.map(([v]) => v).join() === Object.keys(NAMES).slice(1).join() && lines.find(([v]) => v === "health")[1] === "Gesundheit", lines);
        // The offer of new stories stands in the bar, too, and takes its room from the tabs.
        await s.click("#tab-culture");
        await s.refreshed(fresh(12));
        await s.until(Q.update, (u) => u.state === "new", 20_000);
        const offered = await s.ev(strip);
        check(`[${width}] news arrive: still one line of tabs, the current one in view`, offered.lines === 1 && offered.inView && (width < 700 || offered.bar === 53) && (await s.ev(Q.overflow)) <= 0, offered);
        await s.shot("offer");
        reportErrors(s);
      } finally { s.close(); }
    }

    // The next edition has fewer sections; the one before still opens as it was.
    const s = await session("sections-past", { seed: seedScript({ items, lastFetchAt: EVENING }) });
    try {
      const pageId = "window.__fedi.page().id", before = await s.ev(pageId);
      const health = await s.ev("window.__fedi.page().blocks.find((b) => b.section === 'health').stories.map((x) => x.url)");
      await s.ev(`window.__fedi.storage.get("CACHE", "wallItems", ${REV.wallItems}).then((w) => window.__fedi.storage.set("CACHE", "wallItems", w.filter((i) => !["health", "sports"].includes(i.filed?.section)).concat(${JSON.stringify(fresh(12))}), ${REV.wallItems})).then(() => window.__fedi.storage.set("CACHE", "editionOutdated", true, 1)).then(() => 1)`);
      await reload(s.send);
      const now = await s.until(Q.tabs, (t) => t.length > 0 && !t.includes("health"));
      check("a subject nobody writes about any more has no tab", now.length > 0 && !now.includes("health") && !now.includes("sports") && now.includes("culture") && (await s.ev(pageId)) !== before, now);
      await s.click(".when");
      await s.until("document.querySelectorAll('.editions button').length", (n) => n > 1);
      await s.ev(`document.querySelector('.editions button[data-edition="${before}"]').click()`);
      const then = await s.until(Q.tabs, (t) => t.includes("health"));
      check("…the edition before still has it", then.includes("health") && then.includes("sports"), then);
      await s.click("#tab-health");
      check("…and shows what stood there", (await s.ev(Q.tab)) === "health" && (await s.ev("document.querySelectorAll('#view-health .story').length")) === health.length && (await s.ev("document.querySelector('#tab-health').textContent")) === "Gesundheit", health.length);
      await s.click(".notice__action");
      check("…back at the current one it is gone again", !(await s.until(Q.tabs, (t) => !t.includes("health"))).includes("health"));
      reportErrors(s);
    } finally { s.close(); }
  },

  /**
   * Nothing falls off the page: what a section has beyond the stories it shows waits behind one quiet line at its end. A
   * press puts the next thirty below the others, moves nothing that is above, and asks nobody; the line says how many are left. They stay
   * open, here and in a new tab, which draws them bit by bit with the place kept, and a past edition has them, too.
   */
  async rest() {
    // Many of home and world, few of business, and many nobody can place.
    const kinds = ["national", "world", "national", "world", undefined, "national", "business", "world", undefined];
    const items = Array.from({ length: 220 }, (_, i) => item(i, { section: i % 9 === 6 && i > 80 ? "world" : kinds[i % 9], outletDomain: `outlet${i % 25}.example`, ageMin: 5 + i * 3 }, EVENING));
    // Posted a minute ago, and the most popular of all — an article from years ago.
    const ancient = item(900, { section: "world", outletDomain: "outlet3.example", ageMin: 1, popularity: 1, score: 1, publishedAt: new Date(new Date(EVENING).setFullYear(2021)).toISOString() }, EVENING);
    items.push(ancient);
    const line = (view) => `#view-${view} .rest`, stories = (view) => `[...document.querySelectorAll('#view-${view} .story')].map((e) => e.dataset.url)`;
    const kept = "window.__fedi.storage.peek('CACHE', 'editionRest:' + window.__fedi.page().id)";
    const STEP = CONFIG.ui.frontPage.restStep;
    /** Press until nothing is left behind the line. */
    const openAll = async (s, view, total) => {
      for (let press = 0; press < 20 && (await s.ev(`!!document.querySelector('${line(view)}')`)); press++) {
        const had = (await s.ev(stories(view))).length;
        await s.click(line(view));
        await s.until(stories(view), (l) => l.length > had);
        await s.until("document.querySelectorAll('.room').length", (n) => n === 0);
      }
      return s.until(stories(view), (l) => l.length === total);
    };
    const openTab = async (s) => {
      await s.send("Page.navigate", { url: "about:blank" });
      await sleep(300);
      await s.send("Page.navigate", { url: URL_ });
      await started(s.send);
      await s.until("!!document.querySelector('.view .story')", Boolean);
    };
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      const asked = [], fake = server(), route = (req) => { if (!req.url.startsWith(URL_) && !/pictures\.example/.test(req.url)) asked.push(req.url); return fake.route(req); };
      const s = await session("rest", { width, height, route, seed: seedScript({ items, lastFetchAt: EVENING, region: false }) });
      try {
        const page = await s.ev("window.__fedi.page().blocks.map((b) => ({ view: b.section ?? b.kind, shown: b.stories.length, rest: b.rest?.count ?? 0 }))"), rest = await s.ev(kept);
        const of = (view) => page.find((b) => b.view === view);
        check(`[${width}] the page only knows how many more there are`, of("national").rest > 20 && of("world").rest > 20 && of("more").rest > 5 && of("business").rest === 0 && (await s.ev("window.__fedi.page().blocks.every((b) => !b.rest?.stories)")), page);
        check(`[${width}] every story of the pool is on it or behind a line`, new Set([...(await s.ev("window.__fedi.page().blocks.flatMap((b) => b.stories.map((x) => x.url))")), ...Object.values(rest).flat().map((x) => x.url)]).size === items.length, page);
        await s.click("#tab-business");
        check(`[${width}] a section that shows all it has: no line`, (await s.ev("document.querySelector('#view-business .rest')")) === null && (await s.ev(stories("business"))).length === of("business").shown);

        await s.click("#tab-world");
        const text = DE.view.rest.section.other.replace("{section}", "Welt").replace("{count}", of("world").rest);
        const before = { stories: await s.ev(stories("world")), boxes: await s.ev(Q.boxes) };
        check(`[${width}] the line says how many, below the stories and above the end`, (await s.ev(`document.querySelector('${line("world")}').textContent`)) === text && before.stories.length === of("world").shown && (await s.ev(`(() => { const l = document.querySelector('${line("world")}'); return l.previousElementSibling.classList.contains('grid') && [...l.parentElement.children].indexOf(l) < [...l.parentElement.children].findIndex((e) => e.classList.contains('end')); })()`)), text);
        check(`[${width}] …big enough to hit, nothing cut off`, (await s.ev(Q.small)).length === 0 && (await s.ev(Q.cut)).length === 0 && (await s.ev(Q.raw)).length === 0, [await s.ev(Q.small), await s.ev(Q.cut)]);
        await s.shot("closed");
        await s.ev(`(() => { const l = document.querySelector('${line("world")}'); l.scrollIntoView({ block: 'center' }); l.focus({ preventScroll: true }); return 0; })()`);
        const y = await s.ev(Q.scroll);
        asked.length = 0;
        await s.key("Enter");
        const some = await s.until(stories("world"), (l) => l.length === of("world").shown + STEP);
        check(`[${width}] pressed: the next thirty, in the edition's order, after the ones that were there`, some.join() === [...before.stories, ...rest.world.slice(0, STEP).map((x) => x.url)].join() && of("world").rest > STEP + 2, [some.length, of("world").rest]);
        const after = await s.ev(Q.boxes);
        check(`[${width}] …nothing above has moved, nor the page`, Object.entries(before.boxes).every(([url, box]) => after[url] === box) && (await s.ev(Q.scroll)) === y && (await s.ev(Q.overflow)) <= 0);
        const left = of("world").rest - STEP;
        check(`[${width}] …the line says how many are left`, (await s.ev(`document.querySelector('${line("world")}').textContent`)) === DE.view.rest.section[left === 1 ? "one" : "other"].replace("{section}", "Welt").replace("{count}", left), left);
        check(`[${width}] …the keyboard is at the first one it brought`, (await s.ev("document.activeElement.closest('.story')?.dataset.url")) === rest.world[0].url, await s.ev("document.activeElement.outerHTML.slice(0, 120)"));
        check(`[${width}] …the end says what it always says, below all of them`, (await s.ev("document.querySelector('#view-world .end__title').textContent")) === DE.view.endOf.section.replace("{section}", "Welt") && (await s.ev("document.querySelector('#view-world .end').getBoundingClientRect().top > [...document.querySelectorAll('#view-world .story')].at(-1).getBoundingClientRect().bottom")));
        check(`[${width}] …and nobody was asked for them`, asked.length === 0, asked);
        await s.shot("opened");
        const all = await openAll(s, "world", of("world").shown + of("world").rest);
        check(`[${width}] pressed on: all of them, each once, and the line is gone`, all.join() === [...before.stories, ...rest.world.map((x) => x.url)].join() && new Set(all).size === all.length && (await s.ev(`document.querySelector('${line("world")}')`)) === null, all.length);
        const date = await s.ev(`(() => { const e = document.querySelector('#view-world .story[data-url="${ancient.canonicalUrl}"] .meta__flag'); return e && [e.textContent, Number(getComputedStyle(e).fontWeight)]; })()`);
        check(`[${width}] an article from years ago is there, not above the line, and says its date`, !before.stories.includes(ancient.canonicalUrl) && !(await s.ev("window.__fedi.page().blocks.flatMap((b) => b.stories.map((x) => x.url))")).includes(ancient.canonicalUrl) && date?.[0] === `vom ${new Date(EVENING).getDate()}. Dezember 2021` && date[1] >= 600, date);
        await s.ev(`(() => { document.querySelector('#view-world .story[data-url="${ancient.canonicalUrl}"]').scrollIntoView({ block: "center" }); return 0; })()`);
        await s.shot("old");
        const gaps = await s.ev(`(() => { const rows = new Map(); for (const e of document.querySelectorAll('#view-world .story:not(.lead)')) { const { top, bottom } = e.getBoundingClientRect(), at = Math.round(top); rows.set(at, Math.max(bottom, rows.get(at) ?? -Infinity)); } const list = [...rows]; return list.slice(1).map(([top], i) => Math.round(top - list[i][1])); })()`);
        check(`[${width}] …to the eye one list: the same distance from row to row`, Math.max(...gaps) - Math.min(...gaps) <= 1, gaps);

        // One of them is a story like any other.
        const first = `#view-world .story[data-url="${rest.world[2].url}"]`;
        await s.click(`${first} .save`);
        await s.click(`${first} .title a`);
        await s.until(`document.querySelector('${first}').classList.contains('is-read')`, Boolean);
        check(`[${width}] one of them can be read and saved`, (await s.ev(`document.querySelector('${first}').className`)).includes("is-saved") && (await s.until("window.__fedi.storage.get('PROFILE', 'savedStories', 1).then((l) => l?.[0]?.url ?? null)", Boolean)) === rest.world[2].url && (await s.until("window.__fedi.storage.get('CACHE', 'readHistory', 1).then((l) => l?.[0]?.url ?? null)", Boolean)) === rest.world[2].url);

        // Read all it shows: with more waiting behind the line that isn't the whole section.
        const reads = (view) => s.ev(`(async () => { for (const a of document.querySelectorAll('#view-${view} .story:not(.is-read) .title a')) { a.click(); await new Promise((r) => setTimeout(r)); } return 1; })()`);
        const finished = (view) => s.ev(`[document.querySelector('#tab-${view}').classList.contains('is-finished'), document.querySelector('.contents li[data-view="${view}"]').classList.contains('is-finished')]`);
        await s.click("#tab-more");
        check(`[${width}] "More news" has a line of its own`, (await s.ev(`document.querySelector('${line("more")}').textContent`)) === DE.view.rest.more.other.replace("{count}", of("more").rest));
        await reads("more");
        check(`[${width}] all it shows read, others behind the line: not through with it yet`, (await finished("more")).join() === "false,false", await finished("more"));
        await openAll(s, "more", of("more").shown + of("more").rest);
        await sleep(200);
        await reads("more");
        check(`[${width}] …all of them read: through, in the tab and in the list of contents`, (await finished("more")).join() === "true,true", await finished("more"));

        // A new tab: open is what was opened, at the same place.
        await s.click("#tab-world");
        const deep = `#view-world .story[data-url="${rest.world[STEP + 1].url}"]`;
        await s.ev(`document.querySelector('${deep}').scrollIntoView(); scrollBy(0, 40); 0`);
        const place = await s.ev(Q.scroll), top = `Math.round(document.querySelector('${deep}')?.getBoundingClientRect().top ?? 1e6)`, at = await s.ev(top);
        await sleep(600);
        await openTab(s);
        check(`[${width}] a new tab: at the same story from the start, far down`, (await s.ev(Q.tab)) === "world" && Math.abs((await s.ev(top)) - at) <= 1, [at, await s.ev(top)]);
        const filled = await s.until(stories("world"), (l) => l.length === all.length);
        check(`[${width}] …still open, all of it, the page where it was`, filled.join() === all.join() && Math.abs((await s.ev(Q.scroll)) - place) <= 2 && Math.abs((await s.ev(top)) - at) <= 1 && (await s.ev("document.querySelectorAll('.room').length")) === 0 && (await s.ev(`document.querySelector('${first}').classList.contains('is-read')`)), [place, await s.ev(Q.scroll), at, await s.ev(top)]);
        // Away while it is still being drawn, and back: it goes on, at the place it was left.
        await s.send("Emulation.setCPUThrottlingRate", { rate: 6 });
        await s.send("Page.reload");
        await started(s.send);
        await s.until("document.querySelectorAll('.room').length > 0 && !!document.querySelector('.view .story')", Boolean);
        await s.click("#tab-national");
        await s.send("Emulation.setCPUThrottlingRate", { rate: 1 });
        await sleep(300);
        const waiting = await s.ev("document.querySelectorAll('#view-world .room').length");
        await s.ev("history.back()");
        await s.until(Q.tab, (t) => t === "world");
        await s.until("document.querySelectorAll('.room').length", (n) => n === 0);
        check(`[${width}] …left while it was drawn, and gone back to: the same place, all there`, (await s.ev(stories("world"))).join() === all.join() && Math.abs((await s.ev(top)) - at) <= 2, [waiting, at, await s.ev(top)]);
        await s.click("#tab-national");
        check(`[${width}] …what wasn't opened isn't`, (await s.ev(stories("national"))).length === of("national").shown && (await s.ev(`!!document.querySelector('${line("national")}')`)));
        reportErrors(s);
      } finally { s.close(); }
    }

    // The next edition takes its place; the one before still has everything.
    const s = await session("rest-past", { seed: seedScript({ items, lastFetchAt: EVENING }) });
    try {
      const before = await s.ev("window.__fedi.page().id"), world = await s.ev("window.__fedi.page().blocks.find((b) => b.section === 'world')"), rest = await s.ev(kept);
      await s.ev(`window.__fedi.storage.get("CACHE", "wallItems", ${REV.wallItems}).then((w) => window.__fedi.storage.set("CACHE", "wallItems", w.slice(0, 60).concat(${JSON.stringify(fresh(12))}), ${REV.wallItems})).then(() => window.__fedi.storage.set("CACHE", "editionOutdated", true, 1)).then(() => 1)`);
      await reload(s.send);
      await s.until("window.__fedi.page()?.id ?? null", (id) => id !== null && id !== before);
      await s.click(".when");
      await s.until("document.querySelectorAll('.editions button').length", (n) => n > 1);
      await s.ev(`document.querySelector('.editions button[data-edition="${before}"]').click()`);
      await s.until("window.__fedi.page().id", (id) => id === before);
      await s.click("#tab-world");
      const all = await openAll(s, "world", world.stories.length + world.rest.count);
      check("a past edition: the rest is there, though the pool has dropped it", rest.world.length > 20 && all.slice(world.stories.length).join() === rest.world.map((x) => x.url).join() && world.stories.every((x) => all.slice(0, world.stories.length).includes(x.url)), all.length);
      await s.click(".notice__action");
      await s.until("window.__fedi.page().id", (id) => id !== before);
      await s.click(".when");
      await s.until("document.querySelectorAll('.editions button').length", (n) => n > 1);
      await s.ev(`document.querySelector('.editions button[data-edition="${before}"]').click()`);
      await s.until("window.__fedi.page().id", (id) => id === before);
      await s.click("#tab-world");
      check("…looked at again it is still open", (await s.until(stories("world"), (l) => l.length === all.length)).length === all.length);
      reportErrors(s);
    } finally { s.close(); }
  },

  /** (4) Tabs, Back and Forward, places. */
  async places() {
    const s = await session("places", { seed: ready() });
    try {
      await s.click("#tab-national");
      check("a tab shows its view from the top", (await s.ev(Q.tab)) === "national" && (await s.ev(Q.scroll)) === 0);
      const national = await s.ev(Q.order);
      check("a section shows all of its stories at once", national.length >= 6 && (await s.ev("window.__fedi.page().blocks.find((b) => b.section === 'national').stories.length")) === national.length, national.length);
      await s.ev("scrollTo(0, 400)");
      await sleep(500);
      await s.ev(`[...document.querySelectorAll(".end .btn")].find((b) => b.textContent === ${JSON.stringify(goTo(DE.view.names.world))}).click()`);
      check("\"Next\" leads on, from the top", (await s.ev(Q.tab)) === "world" && (await s.ev(Q.scroll)) === 0);
      check("…and marks the section as gone through", (await s.ev("document.querySelector('#tab-national').classList.contains('is-finished')")) === true);
      check("…with the view as the place of the keyboard", (await s.ev("document.activeElement.id")) === "view-world");
      await s.ev("scrollTo(0, 250)");
      await sleep(500);
      await s.ev("history.back()");
      await s.until(Q.tab, (t) => t === "national");
      check("Back: the view before, where it was left", (await s.until(Q.scroll, (y) => y === 400)) === 400, await s.ev(Q.scroll));
      await s.ev("history.forward()");
      await s.until(Q.tab, (t) => t === "world");
      check("Forward: likewise", (await s.until(Q.scroll, (y) => y === 250)) === 250, await s.ev(Q.scroll));
      await sleep(600);
      await s.send("Page.navigate", { url: "about:blank" });
      await sleep(300);
      await s.send("Page.navigate", { url: URL_ });
      await started(s.send);
      await s.until("!!document.querySelector('.view .story')", Boolean);
      check("a new tab opens at the last view and place", (await s.ev(Q.tab)) === "world" && (await s.until(Q.scroll, (y) => y === 250)) === 250, [await s.ev(Q.tab), await s.ev(Q.scroll)]);
      check("…and still knows what was gone through", (await s.ev("document.querySelector('#tab-national').classList.contains('is-finished')")) === true);

      // Half an hour later it is a new visit.
      await s.ev(`localStorage.setItem("clock", Date.now() + ${31 * MINUTE}); window.__fedi.storage.set("CACHE", "lastFetchAt", Date.now() + ${31 * MINUTE}, 1)`);
      await s.send("Page.navigate", { url: "about:blank" });
      await sleep(300);
      await s.send("Page.navigate", { url: URL_ });
      await started(s.send);
      await s.until("!!document.querySelector('.view .story')", Boolean);
      check("later than that: at the overview, from the top", (await s.ev(Q.tab)) === "overview" && (await s.ev(Q.scroll)) === 0, [await s.ev(Q.tab), await s.ev(Q.scroll)]);
      await s.send("Page.navigate", { url: `${URL_}#sports` });
      check("an address that names a view opens it", (await s.until(Q.tab, (t) => t === "sports")) === "sports");

      await s.click("#tab-overview");
      const lines = await s.ev("[...document.querySelectorAll('.contents li')].map((l) => [l.dataset.view, l.querySelector('.contents__first').textContent, l.classList.contains('is-finished')])");
      check("the contents list every view with its first headline", lines.length === 9 && lines.every(([, t]) => t.length > 0) && lines[0][0] === "national" && lines[0][2] === true && lines[1][2] === false, lines);
      check("its button leads to the first one still open", (await s.ev("document.querySelector('.contents__go').textContent")) === goTo(DE.view.names.world));
      await s.ev("document.querySelector('.contents li:nth-child(4) button').click()");
      check("the whole line is the way in", (await s.ev(Q.tab)) === "business");
      await s.click("#tab-more");
      const end = await s.ev("document.querySelector('.view:not([hidden]) .end').textContent");
      check("the last view ends the edition, without promising a time", end.includes("Das war die Abendausgabe.") && end.includes(DE.edition.next) && !/\d\d?:\d\d|\d Uhr/.test(end), end);
      reportErrors(s);
    } finally { s.close(); }
  },

  /** (5) What the user does to one story moves no other. */
  async steady() {
    for (const width of [1366, 390]) {
      const s = await session("steady", { width, seed: ready() });
      try {
        const same = async (what, ignore = []) => {
          const now = await s.ev(Q.boxes);
          const moved = Object.keys(boxes).filter((u) => !ignore.includes(u) && now[u] !== boxes[u]);
          check(`[${width}] ${what}: nothing else moves`, moved.length === 0, moved.map((u) => `${u} ${boxes[u]} -> ${now[u]}`).slice(0, 2));
        };
        await s.until("[...document.images].every((i) => i.loading === 'lazy' || i.complete)", Boolean);
        const boxes = await s.ev(Q.boxes);
        const urls = Object.keys(boxes);
        const card = (i) => `.story[data-url="${urls[i]}"]`;
        await s.click(`${card(2)} .title a`);
        check(`[${width}] read: said in words and colour`, (await s.ev(`(() => { const c = document.querySelector('${card(2)}'); return c.classList.contains('is-read') && getComputedStyle(c.querySelector('.done')).visibility; })()`)) === "visible");
        await same("reading a story");
        await s.click(`${card(3)} .save`);
        await same("saving a story");
        check(`[${width}] saved: the button says so`, (await s.ev(`document.querySelector('${card(3)} .save__word').textContent`)) === DE.story.saved);
        const also = await s.ev("document.querySelector('.view:not([hidden]) .also__btn')?.closest('.story').dataset.url ?? null");
        check(`[${width}] an event in three outlets is one story`, also !== null && (await s.ev(`document.querySelectorAll('.story[data-url="${also}"] .also li').length`)) === 2);
        await s.click(`.story[data-url="${also}"] .also__btn`);
        check(`[${width}] …the others' headlines open`, (await s.ev(`document.querySelector('.story[data-url="${also}"] .also a').offsetParent !== null`)) === true);
        const own = await s.ev(Q.inner(also));
        await s.click(`.story[data-url="${also}"] .also__btn`);
        check(`[${width}] opening "Also in …": headline, actions and its own line stay`, (await s.ev(Q.inner(also))) === own);
        await s.click(`.story[data-url="${also}"] .also__btn`);
        const y = (box) => Number(box.split(",")[1]);
        const open = await s.ev(Q.boxes);
        const pushed = urls.filter((u) => u !== also && open[u] !== boxes[u]);
        check(`[${width}] …only what is below makes room`, pushed.every((u) => y(boxes[u]) > y(boxes[also])), pushed);
        if (width === 1366) await s.shot("also");
        await s.ev(`document.querySelector('.story[data-url="${also}"] .also a').focus()`);
        await s.key("Escape");
        check(`[${width}] …and close with Esc`, (await s.ev(`document.querySelector('.story[data-url="${also}"] .also ul').hidden`)) === true);

        // Without the neutral ones: new topics may join the tree at any time.
        const affinity = "window.__fedi.tree().then((t) => JSON.stringify(Object.fromEntries(Object.entries(t).flatMap(([k, n]) => (n.interest === 0 ? [] : [[k, n.interest]])))))";
        const before = await s.ev(affinity);
        await s.click(`${card(1)} [aria-haspopup=menu]`);
        const menu = await s.ev("[...document.querySelectorAll('.menu button')].map((b) => b.textContent)");
        check(`[${width}] the menu`, menu.length === 4 && menu[0] === DE.story.menu.more && menu[2].startsWith("Nichts mehr von ") && !menu[2].includes(".example"), menu);
        if (width === 390) await s.shot("menu");
        await s.click(".menu [data-action=less]");
        await s.until("document.querySelectorAll('.stub').length", (n) => n === 1);
        const stub = (await s.ev(Q.boxes)).stub;
        check(`[${width}] dismissed: a stub of exactly its size, in its place`, stub === boxes[urls[1]], [stub, boxes[urls[1]]]);
        await same("dismissing a story", [urls[1]]);
        const answer = await s.until("(() => { const t = document.querySelector('.toast'); return t.hidden ? null : t.querySelector('p').textContent; })()", (t) => t?.includes("weniger"));
        check(`[${width}] …the answer says what follows, and for what`, /^Sie sehen ab der nächsten Ausgabe weniger zu Topic ?\d\.$/i.test(answer), answer);
        await s.until(affinity, (a) => a !== before);
        await s.shot("stub");
        await s.click(".stub button");
        await same("undoing it");
        check(`[${width}] …undone completely: story and interests`, (await s.until(affinity, (a) => a === before)) === before && (await s.ev("window.__fedi.storage.get('CACHE', 'dismissed', 2)")).length === 0);

        // Sent away, and the page opened again: the stub is still there, and so is the way back.
        await s.click(`${card(1)} [aria-haspopup=menu]`);
        await s.click(".menu [data-action=less]");
        await s.until("window.__fedi.storage.get('CACHE', 'dismissed', 2)", (d) => d?.length === 1);
        await reload(s.send);
        await s.until("document.querySelectorAll('.stub').length", (n) => n === 1);
        check(`[${width}] after a reload: the stub in its place, of the same size`, (await s.ev(Q.boxes)).stub === boxes[urls[1]],
          [(await s.ev(Q.boxes)).stub, boxes[urls[1]], await s.ev("window.__fedi?.storage.get('CACHE', 'dismissed', 2)"), await s.ev("location.hash + ' ' + document.body.innerText.slice(0, 400)")]);
        await s.click(".stub button");
        check(`[${width}] …its Undo brings back story and interests`, (await s.until(affinity, (a) => a === before)) === before && (await s.ev("document.querySelectorAll('.stub').length")) === 0);

        await s.click(`${card(1)} [aria-haspopup=menu]`);
        await s.click(".menu [data-action=block]");
        await s.until("window.__fedi.storage.get('PROFILE', 'blockedOutlets', 1)", (b) => b?.length === 1);
        await same("\"Nothing more from …\"", [urls[1]]);
        await s.click(".toast button");
        check(`[${width}] …undone from the toast`, ((await s.until("window.__fedi.storage.get('PROFILE', 'blockedOutlets', 1)", (b) => b?.length === 0)) ?? [1]).length === 0 && (await s.ev("document.querySelectorAll('.stub').length")) === 0);
        reportErrors(s);
      } finally { s.close(); }
    }
  },

  /** (6) Without a mouse. */
  async keyboard() {
    const s = await session("keyboard", { seed: ready() });
    try {
      const seen = new Set();
      const here = "(() => { const e = document.activeElement; return e === document.body ? 'body' : (e.id || e.closest('.story')?.dataset.url + ' ' + (e.className || e.tagName)); })()";
      const reached = [];
      for (let i = 0; i < 90; i++) {
        await s.key("Tab");
        const at = await s.ev(here);
        if (seen.has(at) && seen.size > 30) break;
        seen.add(at);
        reached.push(at);
      }
      const missing = await s.ev(`(() => {
        const reached = new Set(${JSON.stringify(reached)});
        const name = (e) => e.id || e.closest('.story')?.dataset.url + ' ' + (e.className || e.tagName);
        return [...document.querySelectorAll('.top button, .view:not([hidden]) .title a, .view:not([hidden]) .story button')].filter((e) => e.offsetParent !== null).map(name).filter((n) => !reached.has(n));
      })()`);
      check("every headline and control can be reached with Tab", missing.length === 0, missing.slice(0, 5));
      check("the first stop skips to the stories", reached[0] !== undefined && (await s.ev("document.querySelector('a').className")) === "skip");
      check("the tabs are one stop", reached.filter((r) => r.startsWith("tab-")).length === 1, reached.filter((r) => r.startsWith("tab-")));
      await s.ev("document.querySelector('#tab-overview').focus()");
      await s.key("ArrowRight");
      check("arrow keys move along the tabs", (await s.ev(Q.tab)) === "national" && (await s.ev("document.activeElement.id")) === "tab-national");
      await s.key("End");
      check("End: the last one", (await s.ev(Q.tab)) === "more");
      await s.key("ArrowRight");
      check("…and round again", (await s.ev(Q.tab)) === "overview");
      const trigger = "document.querySelector('.item [aria-haspopup=menu]')";
      await s.ev(`${trigger}.focus()`);
      await s.key("Enter");
      check("a menu opens with the first entry focused", (await s.ev("document.activeElement.dataset.action")) === "more");
      await s.key("ArrowDown");
      check("…and is walked with the arrows", (await s.ev("document.activeElement.dataset.action")) === "less");
      await s.key("Escape");
      check("Esc closes it and returns", (await s.ev("document.querySelector('.menu') === null")) && (await s.ev(`document.activeElement === ${trigger}`)));
      await s.ev("document.querySelector('.when').focus()");
      await s.key("Enter");
      await s.until("!document.querySelector('.editions').hidden", Boolean);
      await s.key("Escape");
      check("Esc closes the list of editions", (await s.ev("document.querySelector('.editions').hidden")) === true && (await s.ev("document.activeElement.className")) === "when");
      for (const [open, dialog] of [["#saved-btn", "saved-dialog"], ["#settings-btn", "settings-dialog"]]) {
        await s.click(open);
        await s.until(Q.dialog, Boolean);
        check(`${dialog} opens`, (await s.ev(Q.dialog)) === dialog);
        await s.key("Escape");
        check("…and closes with Esc", (await s.until(Q.dialog, (d) => d === null)) === null);
        await sleep(300);
        await s.click("#tab-sports");
        await s.click(open);
        await s.until(Q.dialog, Boolean);
        await sleep(200);
        await s.ev("history.back()");
        check("…the browser's Back closes it, and only it", (await s.until(Q.dialog, (d) => d === null)) === null && (await s.ev(Q.tab)) === "sports");
        await sleep(300);
        await s.ev("history.back()");
        check("…the next Back leaves the view", (await s.until(Q.tab, (t) => t === "overview")) === "overview");
      }
      reportErrors(s);
    } finally { s.close(); }
  },

  /** (7) The morning after, and without a connection. */
  async morning() {
    const evening = pool(60, EVENING);
    const MORNING = new Date(2026, 11, 26, 7, 0).getTime();
    const posts = Array.from({ length: 30 }, (_, k) => rawStatus(9200 + k, 20 + 5 * k, MORNING));
    const nextDay = (s, extra = "") => s.ev(`localStorage.setItem("clock", ${MORNING}); window.__fedi.storage.set("CACHE", "lastSeenAt", ${EVENING}, 1).then(() => window.__fedi.storage.set("CACHE", "lastFetchAt", ${EVENING}, 1))${extra}`);
    {
      const fake = server({ timeline: posts, delayMs: 1500 });
      const s = await session("morning", { seed: seedScript({ items: evening, lastFetchAt: EVENING }), route: fake.route });
      try {
        const yesterday = await s.ev(Q.order);
        await nextDay(s);
        await leaving(s.send);
        await s.send("Page.reload");
        const waiting = await s.until("!window.__leaving && (document.querySelector('.wait__title')?.textContent ?? '')", Boolean, 20_000);
        check("the morning after: the new edition is announced while it is prepared", waiting === "Ihre Morgenausgabe wird zusammengestellt …", waiting);
        await s.shot("waiting");
        const today = await s.until(Q.order, (o) => o.length > 0, 20_000);
        check("…then it is there, with the night's news", today.some((t) => t.startsWith("Fresh story")) && JSON.stringify(today) !== JSON.stringify(yesterday), today);
        check("…and says what it is", (await s.ev(Q.line)).startsWith("Morgenausgabe · Stand 7:0"), await s.ev(Q.line));
        await s.click(".when");
        await s.until("document.querySelectorAll('.editions li').length", (n) => n === 2);
        check("…yesterday's is in the list", (await s.ev("document.querySelectorAll('.editions b')[1].textContent")) === DE.edition.day.yesterday.evening);
        reportErrors(s);
      } finally { s.close(); }
    }
    {
      // A server that doesn't answer in time: the old edition, after a bounded wait.
      const s = await session("morning-slow", { seed: seedScript({ items: evening, lastFetchAt: EVENING }), route: server({ apiStatus: 503 }).route });
      try {
        const yesterday = await s.ev(Q.order);
        await nextDay(s);
        await reload(s.send);
        const kept = await s.until(Q.order, (o) => o.length > 0, 20_000);
        check("nothing new can be fetched: yesterday's edition stays", JSON.stringify(kept) === JSON.stringify(yesterday));
        const said = await s.until(Q.notice, Boolean);
        check("…saying from when it is", /gestern/.test(said), said);
        check("…in the line too", (await s.ev(Q.line)).startsWith("Gestern Abend · Stand 17:0"), await s.ev(Q.line));
        reportErrors(s);
      } finally { s.close(); }
    }
    {
      const s = await session("offline", { seed: seedScript({ items: evening, lastFetchAt: EVENING }), route: server({ apiStatus: 503 }).route, before: "try { if (localStorage.offline) Object.defineProperty(navigator, 'onLine', { get: () => false }); } catch {}" });
      try {
        const yesterday = await s.ev(Q.order);
        await nextDay(s, "; localStorage.setItem('offline', '1')");
        await reload(s.send);
        await s.until("!!document.querySelector('.view .story')", Boolean);
        check("offline: yesterday's edition at once, no waiting", JSON.stringify(await s.ev(Q.order)) === JSON.stringify(yesterday));
        const said = await s.until(Q.notice, Boolean);
        check("…and a calm line that says so", said === "Keine Internetverbindung. Sie sehen die Ausgabe von gestern Abend.", said);
        check("…without a technical word or button", (await s.ev("document.querySelector('.notice button')")) === null);
        await s.shot("banner");
        reportErrors(s);
      } finally { s.close(); }
    }
  },

  /**
   * The computer wakes up, and the page is there before the network is, though the browser
   * says it is online: the first requests get no answer at all.
   */
  async woken() {
    const evening = pool(60, EVENING);
    const MORNING = new Date(2026, 11, 26, 7, 0).getTime();
    const posts = Array.from({ length: 30 }, (_, k) => rawStatus(9200 + k, 20 + 5 * k, MORNING));
    const nextDay = (s) => s.ev(`localStorage.setItem("clock", ${MORNING}); window.__fedi.storage.set("CACHE", "lastSeenAt", ${EVENING}, 1).then(() => window.__fedi.storage.set("CACHE", "lastFetchAt", ${EVENING}, 1))`);
    /** Every first headline the page ever shows, in their order. */
    const watch = "(() => { const seen = (window.__seen = []); const look = () => { const t = document.querySelector('.view .story .title')?.textContent; if (t && t !== seen.at(-1)) seen.push(t); requestAnimationFrame(look); }; look(); })()";
    const opened = async (name, opts = {}) => {
      const fake = server({ timeline: posts, ...opts });
      const s = await session(name, { seed: seedScript({ items: evening, lastFetchAt: EVENING }), route: fake.route, before: watch });
      const yesterday = await s.ev(Q.order);
      await nextDay(s);
      return { fake, s, yesterday };
    };
    {
      const { fake, s, yesterday } = await opened("woken");
      try {
        fake.set({ unreachable: 1 });
        await reload(s.send);
        const today = await s.until(Q.order, (o) => o.length > 0, 20_000);
        check("woken up before the network: the morning edition comes by itself, a moment later", today.some((t) => t.startsWith("Fresh story")) && (await s.ev(Q.line)).startsWith("Morgenausgabe"), today);
        const seen = await s.ev("window.__seen");
        check("…and yesterday's was never on the page", seen.length === 1 && seen[0] !== yesterday[0], seen);
        reportErrors(s);
      } finally { s.close(); }
    }
    // Longer than the page waits. The scheduler's two minutes pass in three seconds here.
    const sooner = { settings: (c) => void (c.refresh.scheduler.retryMs = 3000) };
    for (const touched of [false, true]) {
      const { fake, s, yesterday } = await opened(touched ? "woken-used" : "woken-late", sooner);
      const id = "window.__fedi.page()?.id ?? null";
      try {
        fake.set({ unreachable: Infinity });
        await leaving(s.send);
        await s.send("Page.reload");
        await s.until("!window.__leaving && document.querySelector('.wait__title') !== null", Boolean, 20_000);
        const t0 = Date.now();
        const kept = await s.until(Q.order, (o) => o.length > 0, 25_000);
        const waited = Date.now() - t0;
        const before = await s.ev(id);
        if (!touched) {
          check("no network for longer: yesterday's edition, after as long as a slow answer gets", JSON.stringify(kept) === JSON.stringify(yesterday) && waited > 6000 && waited < 14_000, waited);
          const said = await s.until(Q.notice, Boolean);
          check("…saying that it is, and that news are being fetched", said === "Das ist noch die Ausgabe von gestern Abend. Neue Meldungen werden gerade geholt.", said);
          check("…without a word for the helper", (await s.ev("document.querySelector('.notice .notice__helper')")) === null);
          await s.shot("late");
        } else await s.ev("window.dispatchEvent(new WheelEvent('wheel')); 0");
        await s.ev(`__later(${2 * MINUTE})`);
        fake.set({ unreachable: 0 });
        if (!touched) {
          const now = await s.until(id, (v) => v !== null && v !== before, 20_000);
          check("two minutes later, nobody has touched the page: the morning edition comes by itself", now !== before && (await s.ev(Q.order)).some((t) => t.startsWith("Fresh story")) && (await s.ev(Q.line)).startsWith("Morgenausgabe"), await s.ev(Q.line));
          const note = await s.until(Q.notice, (t) => /Neue Ausgabe/.test(t ?? ""));
          check("…and says so", /^Neue Ausgabe von 7:0\d Uhr · \d+ neue Meldungen$/.test(note), note);
          await sleep(3000);
          const seen = await s.ev("window.__seen");
          check("…once: nothing else was on the page in between or after", seen.length === 2 && seen[0] === yesterday[0], seen);
          check("…Back doesn't lead out of it", (await s.ev(id)) === now);
          await s.shot("made-up");
        } else {
          const offer = await s.until(Q.update, (u) => u.state === "new", 20_000);
          await sleep(1500);
          check("…somebody has: the page stays, and the button offers the news", offer.state === "new" && (await s.ev(id)) === before && JSON.stringify(await s.ev("window.__seen")) === JSON.stringify([yesterday[0]]), [offer, await s.ev("window.__seen")]);
          check("…nobody says any more that news are being fetched", (await s.ev("getComputedStyle(document.querySelector('.notices')).visibility")) === "hidden" || (await s.ev(Q.notice)) === null);
          await s.click(".update .btn");
          check("…and brings them", (await s.until(Q.order, (o) => o.some((t) => t.startsWith("Fresh story")))).some((t) => t.startsWith("Fresh story")));
        }
        reportErrors(s);
      } finally { s.close(); }
    }
    {
      // The tab stayed open all night.
      const fake = server({ timeline: posts });
      const s = await session("woken-tab", { seed: ready(), route: fake.route, before: watch });
      const show = (on) => s.ev(`(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => ${!on} }); document.dispatchEvent(new Event("visibilitychange")); return 0; })()`);
      try {
        fake.set({ timeline: [] });
        await s.until(Q.state, (v) => v === DE.update.upToDate);
        await show(false);
        await sleep(300);
        fake.set({ timeline: posts, unreachable: 2 });
        await s.ev(`__later(${MORNING - EVENING})`);
        await s.ev("window.__seen.length = 0");
        await show(true);
        const today = await s.until(Q.order, (o) => o.some((t) => t.startsWith("Fresh story")), 25_000);
        const seen = await s.ev("window.__seen");
        check("the same in a tab left open overnight", today.some((t) => t.startsWith("Fresh story")) && seen.at(-1) === today[0] && seen.length <= 2, seen);
        check("…no button to press for it", (await s.ev(Q.update)).state !== "new", await s.ev(Q.update));
        reportErrors(s);
      } finally { s.close(); }
    }
  },

  /** The first start after an update has discarded the pool, the edition and the forecast. */
  async updated() {
    const day = Array.from({ length: 60 }, (_, i) => rawStatus(9000 - i, 1 + i * 7, EVENING));
    const forecast = JSON.parse(readFileSync(new URL("../fixtures/startpage/open-meteo.week.json", import.meta.url), "utf8"));
    const NOON = new Date(2026, 11, 26, 12, 5).getTime();
    const fake = server({ timeline: day, forecast, delayMs: 1200 });
    const place = { name: "Köln", region: "Nordrhein-Westfalen, Deutschland", lat: 50.9, lon: 7 };
    const watch = "(() => { const seen = (window.__seen = []); const look = () => { const w = document.querySelector('.beside__weather:not([hidden])') ? 'weather' : null, e = document.querySelector('.empty') ? 'empty' : document.querySelector('.wait') ? 'waiting' : document.querySelector('.story') ? 'news' : null; for (const x of [w, e]) if (x && !seen.includes(x)) seen.push(x); requestAnimationFrame(look); }; look(); })()";
    // What a version before leaves: its own revisions, and a refresh a moment ago.
    const seed = seedScript({ lastFetchAt: NOON - 5 * MINUTE, profile: { weatherPlace: [place, 1] }, cache: { wallItems: [pool(20, NOON), REV.wallItems - 2], edition: [{}, REV.edition - 1], weather: [{ subject: "50.9,7", value: { hours: [], days: [] }, fetchedAt: NOON - HOUR, triedAt: NOON - HOUR, failed: false }, 1] } });
    const s = await session("updated", { now: NOON, seed, route: fake.route, before: watch });
    try {
      await s.until(Q.order, (o) => o.length > 0, 30_000);
      const seen = await s.ev("window.__seen");
      check("after an update: the page says that it is putting an edition together, not that there are no news", seen.includes("waiting") && !seen.includes("empty") && seen.includes("news"), seen);
      check("…and the weather is there before the news", seen.indexOf("weather") >= 0 && seen.indexOf("weather") < seen.indexOf("news"), seen);
      reportErrors(s);
    } finally { s.close(); }

    // Only what is known of the stories has another form now, not the edition.
    const kept = await session("updated-pool", { now: NOON, seed: seedScript({ items: pool(60, NOON), lastFetchAt: NOON - 5 * MINUTE }), route: fake.route, before: watch });
    try {
      const page = "[window.__fedi.page().id, ...[...document.querySelectorAll('.view .story')].map((e) => e.dataset.url)].join()";
      await kept.until(Q.order, (o) => o.length > 0);
      const before = await kept.ev(page);
      await kept.ev(`window.__fedi.storage.set("CACHE", "wallItems", ${JSON.stringify(pool(60, NOON))}, ${REV.wallItems - 1}).then(() => 1)`);
      await reload(kept.send);
      await kept.until(Q.order, (o) => o.length > 0);
      check("after an update that discards the stories only: the edition stands as it was, at once", (await kept.ev(page)) === before && !(await kept.ev("window.__seen")).some((x) => x === "waiting" || x === "empty"), await kept.ev("window.__seen"));
      const fetched = await kept.until(`window.__fedi.storage.get("CACHE", "wallItems", ${REV.wallItems}).then((w) => w?.length ?? 0)`, (n) => n >= 60, 30_000);
      check("…the news are fetched anew behind it", fetched >= 60 && (await kept.ev(page)) === before, fetched);
      reportErrors(kept);
    } finally { kept.close(); }
  },

  /** (8) Signed out by the server. */
  async signedOut() {
    for (const simple of [true, false]) {
      // Until 0.9.6 there was a name to ask for here.
      const profile = { helperName: ["Anna", 1], simpleMode: [simple, 1] };
      const s = await session(`signed-out${simple ? "-simple" : ""}`, { seed: seedScript({ items: pool(60, EVENING), lastFetchAt: EVENING - 20 * MINUTE, profile }), route: server({ apiStatus: 401, delayMs: 1200 }).route });
      try {
        const said = await s.until(Q.notice, Boolean, 20_000);
        check(`[${simple ? "simple mode" : "usual"}] a rejected sign-in, in plain words: what it means, and what to do`, said.startsWith("Seit heute 16 Uhr kommen keine neuen Nachrichten. Bitte melden Sie sich neu an."), said);
        check("…nobody else to ask, nor the name that was stored for it", (await s.ev(ELSEWHERE)) === null && (await s.until("window.__fedi.storage.list('PROFILE').then((k) => k.includes('helperName'))", (there) => !there)) === false, await s.ev(ELSEWHERE));
        check("…the edition stays", (await s.ev(Q.order)).length === 7);
        check("…no button that couldn't help", (await s.until(Q.update, (u) => u.state === "silent")).state === "silent");
        await s.shot("over");
        check("…it stands above the stories", (await s.ev("document.querySelector('.notice').getBoundingClientRect().bottom < document.querySelector('.lead').getBoundingClientRect().top")) === true);
        check("…no claim to be up to date", (await s.until(Q.state, (v) => v === "")) === "");
        check(simple ? "…the fix is there, but not in the way" : "…with the button beside it", (await s.ev("document.querySelector('.notice__helper').hidden")) === simple);
        await s.shot("notice");
        if (simple) {
          check("…behind words that say so", (await s.ev("document.querySelector('.notice__toggle').textContent")) === "Was Sie tun können");
          await s.click(".notice__toggle");
        }
        check("…one press signs in again", (await s.ev("document.querySelector('.notice__fix').textContent")) === DE.errors.signInAgain && (await s.ev("document.querySelector('.notice__helper').offsetParent !== null")));
        reportErrors(s);
      } finally { s.close(); }
    }
  },

  /** (9) Pictures that don't come. */
  async pictures() {
    const fake = server();
    const s = await session("pictures", { seed: ready(), route: fake.route });
    try {
      const urls = await s.ev("[...document.querySelectorAll('.view:not([hidden]) img')].map((i) => new URL(i.src).pathname)");
      const boxes = JSON.stringify(await s.ev(Q.boxes));
      fake.set({ broken: [urls[0], urls[2]] });
      await reload(s.send);
      await s.until("document.querySelectorAll('.no-pic').length === 1 && document.querySelector('.lead .pic')?.childElementCount === 0", Boolean);
      check("two pictures fail, the larger one among them: no story moves", JSON.stringify(await s.ev(Q.boxes)) === boxes);
      check("…the larger one leaves a quiet surface", (await s.ev("getComputedStyle(document.querySelector('.lead .pic')).backgroundColor")) !== "rgba(0, 0, 0, 0)");
      await reload(s.send);
      await s.until("document.querySelectorAll('.no-pic').length === 2", Boolean);
      check("the next time the page is drawn, both are text only: no frame, no hole", (await s.ev("document.querySelectorAll('.view:not([hidden]) .no-pic .pic').length")) === 0 && (await s.ev("document.querySelector('.lead').classList.contains('no-pic')")));
      check("…a story without a picture takes the width", (await s.ev("(() => { const c = document.querySelector('.item.no-pic'); return c.querySelector('.story__text').getBoundingClientRect().width >= c.getBoundingClientRect().width - 1; })()")) === true);
      check("the others keep theirs, at 16:9", (await s.ev("[...document.querySelectorAll('.view:not([hidden]) .pic')].every((p) => Math.abs(p.offsetWidth / p.offsetHeight - 16 / 9) < 0.03)")) === true);
      await s.shot("fallback");
      reportErrors(s);
    } finally { s.close(); }
  },

  /** (10) Three widths, two languages, dark and light; every control big enough. */
  async sizes() {
    for (const lang of ["de-DE", "en-US"]) {
      for (const [width, height] of [[1366, 650], [1093, 520], [390, 844]]) {
        for (const textSize of width === 390 ? ["large", "xlarge"] : ["normal", "large", "xlarge"]) {
          const tag = `${lang} ${width} ${textSize}`;
          const s = await session(`sizes-${lang}-${textSize}`, { width, height, lang, theme: textSize === "large" ? "dark" : "light", seed: seedScript({ items: pool(60, EVENING), lastFetchAt: EVENING, profile: { appearance: [{ textSize, theme: "auto" }, 1] } }) });
          try {
            await s.refreshed(fresh(9));
            await s.until(Q.update, (v) => v.state === "new");
            for (const view of ["overview", "national", "videos", "more"]) {
              await s.click(`#tab-${view}`);
              const over = await s.ev(Q.overflow);
              check(`[${tag}] ${view}: no sideways scrolling`, over <= 0, over);
              const small = await s.ev(Q.small);
              check(`[${tag}] ${view}: every control at least 44 px`, small.length === 0, small.slice(0, 4));
              if (view === "overview" || view === "videos") await s.shot(view);
            }
            check(`[${tag}] the chosen tab is in view`, (await s.ev("(() => { const t = document.querySelector('.tab[aria-selected=true]').getBoundingClientRect(); return t.left >= -1 && t.right <= innerWidth + 1; })()")) === true);
            reportErrors(s);
          } finally { s.close(); }
        }
      }
    }
  },

  /** "Watch all, one after another": what stands between two videos, Stop, and the end. */
  async queue() {
    for (const [width, height] of [[1366, 650], [390, 844]]) {
      const s = await session("queue", { width, height, seed: seedScript({ items: pool(60, EVENING), lastFetchAt: EVENING }) });
      const V = DE.video;
      const now = "(() => { const d = document.querySelector('.video-dialog'); const seen = (sel) => { const e = d.querySelector(sel); return e && e.offsetParent ? e.innerText.replace(/\\s+/g, ' ').trim() : null; }; return { open: d.open, title: seen('.video-dialog__title'), line: d.querySelector('.video-dialog__queue').textContent, gap: seen('.video-dialog__gap'), help: seen('.video-dialog__help'), focus: document.activeElement.className, state: d.querySelector('.video-dialog__stage').dataset.state }; })()";
      try {
        await s.click("#tab-videos");
        await s.click(".watch__all");
        const first = await s.until(now, (v) => v.state === "playing");
        check(`[${width}] the first video plays, and where it stands in the row`, first.line === "Video 1 von 3" && first.gap === null && first.help === null, first);
        const between = await s.until(now, (v) => v.gap !== null);
        check(`[${width}] at its end: what comes next, "Stop" under the finger, and "Watch now"`, between.gap?.startsWith(V.queueGapTitle) && between.gap.endsWith(`${V.queueStop} ${V.queueNow}`) && between.focus.includes("queue-stop") && between.title === first.title, between);
        const cut = await s.ev("[...document.querySelectorAll('.video-dialog__gap *')].filter((e) => { const r = e.getBoundingClientRect(), b = document.querySelector('.video-dialog__stage').getBoundingClientRect(); return r.top < b.top || r.bottom > b.bottom || r.right > b.right || r.left < b.left; }).length");
        check(`[${width}] …all of it on the picture`, cut === 0, cut);
        await s.shot("between");
        await s.click(".video-dialog__queue-now");
        const second = await s.until(now, (v) => v.state === "playing" && v.gap === null);
        check(`[${width}] "Watch now" goes on at once`, second.line === "Video 2 von 3" && between.gap.includes(second.title), second);
        await s.until(now, (v) => v.gap !== null);
        await s.click(".video-dialog__queue-stop");
        await sleep(6000);
        const stopped = await s.ev(now);
        check(`[${width}] "Stop": the player stays, nothing follows`, stopped.open && stopped.gap === null && stopped.title === second.title && stopped.line === "", stopped);
        await s.key("Escape");
        await sleep(300);
        await s.click(".watch__all");
        for (let i = 0; i < 2; i++) {
          await s.until(now, (v) => v.gap !== null);
          await s.click(".video-dialog__queue-now");
        }
        const end = await s.until(now, (v) => v.line === V.queueDone);
        check(`[${width}] after the last one: that was all`, end.open && end.line === V.queueDone && end.gap === null, end);
        await s.shot("done");
        reportErrors(s);
      } finally { s.close(); }
    }
  },

  /** The sign-in page: at every width, and what it says when something is missing. */
  async signIn() {
    for (const lang of ["de-DE", "en-US"]) {
      for (const [width, height] of [[1366, 650], [1093, 520], [390, 844]]) {
        const tag = `${lang} ${width}`;
        const s = await session(`sign-in-${lang}`, { width, height, lang, theme: width === 1093 ? "dark" : "light", route: (req) => (new URL(req.url).hostname === "localhost" ? null : new Promise(() => {})) });
        try {
          await s.until("!!document.querySelector('#login-title')", Boolean);
          check(`[${tag}] fits`, (await s.ev(Q.cut)).length === 0 && (await s.ev(Q.overflow)) <= 0, await s.ev(Q.cut));
          check(`[${tag}] every control at least 44 px`, (await s.ev(Q.small)).length === 0, await s.ev(Q.small));
          await s.shot("page");
          await s.click("#login-submit");
          const error = (await s.ev("document.querySelector('#login-error').offsetParent !== null && document.querySelector('#login-instance').getAttribute('aria-invalid')")) === "true";
          check(`[${tag}] no address: said at the field, which has the cursor`, error && (await s.ev("document.activeElement.id")) === "login-instance");
          await s.shot("error");
          await s.ev("(() => { document.querySelector('#login-instance').value = 'social.invalid'; return 0; })()");
          await s.click("#login-submit");
          check(`[${tag}] connecting: said, and no second try meanwhile`, (await s.until("document.querySelector('#login-status').textContent", Boolean)).includes("social.invalid") && (await s.ev("document.querySelector('#login-submit').getAttribute('aria-disabled')")) === "true" && (await s.ev("document.querySelector('#login-error').offsetParent")) === null);
          await s.shot("connecting");
          reportErrors(s);
        } finally { s.close(); }
      }
    }
  },

  /** The setup checklist: after the first sign-in by itself, step by step, and again from the settings. */
  async setup() {
    const step = "document.querySelector('.is-open')?.dataset.step ?? null";
    const rows = "[...document.querySelectorAll('.step-row')].map((r) => r.dataset.step + ':' + (r.classList.contains('is-done') ? 'done ' : r.classList.contains('is-skipped') ? 'skipped ' : '') + (r.querySelector('small')?.textContent ?? ''))";
    const state = "window.__fedi.storage.get('PROFILE', 'setupState', 5)";
    {
      const fake = server({ timeline: Array.from({ length: 120 }, (_, i) => rawStatus(9000 - i, 1 + i * 7, EVENING)) });
      const s = await session("setup", { height: 650, route: fake.route });
      try {
        const next = () => s.click(".is-open [data-next]");
        await s.ev("(() => { document.querySelector('#login-instance').value = 'social.invalid'; document.querySelector('#login-submit').click(); return 0; })()");
        check("signed in for the first time: the checklist, at its first step", (await s.until(step, (v) => v === "sources", 20_000)) === "sources" && (await s.ev("document.querySelector('#front-page').offsetParent")) === null);
        check("…with the number of accounts followed", (await s.until("document.querySelector('.is-open').textContent", (t) => t.includes("24"))).includes("Sie folgen 24 Konten auf Mastodon."));
        await s.shot("sources");
        await next();
        check("next: the languages of stories, with the keyboard at their heading", (await s.ev(step)) === "languages" && (await s.ev("document.activeElement.textContent")) === DE.setup.steps.languages);
        const ticked = "[...document.querySelectorAll('.is-open .check input:checked')].map((c) => c.value).join()";
        const stored = "window.__fedi.storage.get('PROFILE', 'storyLanguages', 1)";
        check("…the page's own is suggested, and nothing holds yet", (await s.ev(ticked)) === "de" && (await s.ev("document.querySelector('input[name=setup-languages]:checked').value")) === "some" && (await s.ev(stored)) === null);
        await s.shot("languages");
        await s.ev("document.querySelector('.is-open .check input[value=en]').click()"); // the made-up posts are English
        await next();
        check("…confirmed, it does", JSON.stringify(await s.until(stored, Boolean)) === '["de","en"]' && (await s.ev(rows))[1] === "languages:done Deutsch und Englisch", await s.ev(rows));
        check("next: what is only boosted, with what holds ticked", (await s.ev(step)) === "sharedPosts" && (await s.ev("document.querySelector('input[name=setup-shared]:checked').value")) === "news");
        await s.shot("shared");
        await s.click("input[name=setup-shared][value=none]");
        await next();
        check("…confirmed, it does", (await s.until("window.__fedi.storage.get('PROFILE', 'sharedPosts', 1)", Boolean)) === "none" && (await s.ev(rows))[2] === `sharedPosts:done ${DE.settings.sharedNone}`, await s.ev(rows));
        check("next: the main sources, with the keyboard at their heading", (await s.ev(step)) === "primarySources" && (await s.ev("document.activeElement.textContent")) === DE.setup.steps.primarySources);
        await s.until("document.querySelectorAll('.is-open .check').length", (n) => n > 0, 30_000);
        check("…the outlets come as the news arrive", (await s.ev("document.querySelectorAll('.is-open .check').length")) > 0);
        await s.shot("primary");
        const names = await s.ev("[...document.querySelectorAll('.is-open .check')].slice(0, 2).map((c) => { c.querySelector('input').click(); return c.textContent; })");
        await next();
        check("then the weather's town", (await s.ev(step)) === "town");
        await next();
        check("no town chosen: \"Next\" is as good as \"Skip\"", (await s.ev(rows))[4].startsWith("town:skipped"));
        check("the region: a village will do, or nothing at all", (await s.ev(step)) === "region" && (await s.ev("document.querySelector('#setup-region-town').value")) === "");
        check("…who is asked for it is said, as in the settings", (await s.ev("document.querySelector('.is-open').textContent")).includes(DE.region.hint) && ["Open-Meteo", "Wikidata"].every((who) => DE.region.hint.includes(who)));
        await s.shot("region");
        await s.click(".is-open .step-row__do .btn--text");
        check("skipped", (await s.ev(step)) === "textSize" && (await s.ev(rows))[5] === `region:skipped ${DE.setup.skipped}`, await s.ev(rows));
        await s.click("input[name=setup-size][value=large]");
        check("the text size changes at once", (await s.ev("getComputedStyle(document.documentElement).fontSize")) === "18px");
        await s.shot("textSize");
        // Reloaded in the middle: it goes on where it was.
        await s.until(`${state}.then((v) => v.steps.town)`, Boolean);
        await reload(s.send);
        check("opened again in the middle: the first open step", (await s.until(step, Boolean)) === "extras", await s.ev(rows));
        check("…and what was chosen is still there", (await s.until(rows, (r) => r[3].includes(names[0])))[3].startsWith(`primarySources:done ${names[0]} und ${names[1]}`), await s.ev(rows));
        check("the optional features: following topics is off, and is switched on here", (await s.ev(step)) === "extras" && (await s.ev("document.querySelector('#setup-hashtags').checked")) === false);
        await s.shot("extras");
        await s.click("#setup-hashtags");
        await s.until("window.__fedi.storage.get('PROFILE', 'hashtagFollow', 1).then((h) => h?.enabled === true)", Boolean);
        await next();
        check("…then the last step", (await s.ev(step)) === "simpleMode");
        await s.shot("finish");
        await s.click("[data-step=textSize] .act");
        check("a finished step can be opened again", (await s.ev(step)) === "textSize");
        await next();
        await s.click("#setup-finish");
        await s.until("!document.querySelector('#setup')", Boolean);
        check("finished: the news, in simple mode", (await s.until(Q.order, (o) => o.length > 0, 30_000)).length > 0 && (await s.ev("document.querySelector('#discover-btn').offsetParent")) === null);
        const kept = await s.ev(`Promise.all([${state}, ...["primarySources", "simpleMode"].map((k) => window.__fedi.storage.get("PROFILE", k, 1))])`);
        check("…everything stored", kept[0].running === false && kept[0].steps.simpleMode === "done" && kept[1].length === 2 && kept[2] === true, kept);
        await reload(s.send);
        await s.until(Q.order, (o) => o.length > 0);
        check("…and it doesn't come up again", (await s.ev("document.querySelector('#setup')")) === null);
        await s.click("#settings-btn");
        await s.until(Q.dialog, Boolean);
        await s.click("#settings-all");
        await s.click("#settings-tab-simple");
        await s.click("#settings-setup");
        check("opened again from the settings, everything settled", (await s.until(step, Boolean)) === "simpleMode" && (await s.ev(rows)).slice(0, 8).every((r) => /:(done|skipped) /.test(r)), await s.ev(rows));
        await s.click("#setup-later");
        check("\"Continue later\": back to the news", (await s.until("!document.querySelector('#setup') && document.querySelector('#front-page').offsetParent !== null", Boolean)) === true);
        reportErrors(s);
      } finally { s.close(); }
    }
    for (const lang of ["de-DE", "en-US"]) {
      for (const [width, height, textSize] of [[1366, 650, "normal"], [1093, 520, "large"], [390, 844, "large"]]) {
        const tag = `${lang} ${width}`;
        const seed = seedScript({ items: pool(60, EVENING), lastFetchAt: EVENING, profile: { appearance: [{ textSize, theme: "auto" }, 1], setupState: [{ steps: {}, running: true, offered: true }, 5] } });
        const s = await session(`setup-${lang}`, { width, height, lang, theme: width === 1093 ? "dark" : "light", seed });
        try {
          for (let at = await s.until(step, Boolean); at; ) {
            await sleep(150);
            const cut = await s.ev(Q.cut);
            check(`[${tag}] ${at}: fits`, cut.length === 0 && (await s.ev(Q.overflow)) <= 0, cut.slice(0, 4));
            const small = await s.ev(Q.small);
            check(`[${tag}] ${at}: every control at least 44 px`, small.length === 0, small.slice(0, 4));
            await s.shot(at);
            if (!(await s.click(".is-open [data-next]"))) break;
            at = await s.ev(step);
          }
          reportErrors(s);
        } finally { s.close(); }
      }
    }
  },

  /** Only some languages: a mixed timeline with boosts, in every part of the page, in the counts, in the settings, and back. */
  async languages() {
    const day = Array.from({ length: 150 }, (_, i) => {
      const lang = ["de", "en", "de", "en", "fr"][i % 5];
      // What others boost is in other languages, and newer.
      return pressStatus(lang, 9000 - i, 1 + i * 7, { now: EVENING, boost: lang !== "de" });
    });
    const everywhere = async (s) => {
      const found = [];
      for (const tab of await s.ev(Q.tabs)) {
        await s.click(`#tab-${tab}`);
        await s.until(Q.tab, (t) => t === tab);
        found.push(...(await s.ev("[...document.querySelectorAll('.view:not([hidden]) [data-url]')].map((e) => e.dataset.url)")), ...(await s.ev("[...document.querySelectorAll('.view:not([hidden]) :is(.also, .continuity) a')].map((a) => a.href)")));
      }
      await s.click("#tab-overview");
      return [...new Set(found)];
    };
    const inLanguage = (urls, lang) => urls.filter((u) => u.includes(`.${lang}.press.example/`)).length;
    const chosen = (list) => ({ storyLanguages: [list, 1] });
    for (const [width, height, theme] of [[1366, 650, "light"], [390, 844, "dark"]]) {
      const fake = server({ timeline: day });
      const s = await session("languages", { width, height, theme, route: fake.route, seed: seedScript({ profile: chosen(["de"]) }) });
      const openNews = async () => {
        await s.click("#settings-btn");
        await s.until(Q.dialog, Boolean);
        await s.click("#settings-tab-news");
      };
      const value = "document.querySelector('#settings-page-news .set:has(#settings-story-languages) .set__value').textContent";
      const hidden = "document.querySelector('.languages__hidden').textContent";
      try {
        await s.until(Q.order, (o) => o.length > 0, 40_000);
        await s.until(`window.__fedi.storage.get('CACHE', 'wallItems', ${REV.wallItems}).then((w) => w?.length ?? 0)`, (n) => n >= 150, 40_000);
        const german = await everywhere(s);
        check(`[${width}] only German: every story on every tab is, though most of the timeline isn't`, german.length >= 20 && inLanguage(german, "de") === german.length, german.filter((u) => !u.includes(".de.")));
        check(`[${width}] …no page of a boosted story in another language was opened`, fake.articles.length > 0 && inLanguage(fake.articles, "de") === fake.articles.length, fake.articles.filter((u) => !u.includes(".de.")).slice(0, 3));
        check(`[${width}] …and the page says nothing about it`, (await s.ev(Q.notice)) === null, await s.ev(Q.notice));
        await s.shot("german");

        const before = await s.ev(Q.seen);
        fake.set({ timeline: [...Array.from({ length: 9 }, (_, k) => pressStatus("en", 9100 + k, 0, { now: EVENING, boost: true })), ...day] });
        await s.click(".update .btn");
        check(`[${width}] nine new English stories are nothing new`, (await s.until(Q.update, (u) => u.state === "none", 20_000)).state === "none", await s.ev(Q.update));
        // Another tab has fetched some more.
        await s.refreshed([["en", 6, 920], ["de", 4, 940], ["fr", 5, 960]].flatMap(([lang, n, from]) => fresh(n, from).map((i, k) => ({ ...i, lang, canonicalUrl: `https://o${k}.${lang}.press.example/s/${from + k}` }))));
        const offer = await s.until(Q.update, (u) => u.state === "new", 20_000);
        check(`[${width}] …with four German ones among fifteen, four are`, /^4 /.test(offer.label), offer);
        const after = await s.ev(Q.seen);
        check(`[${width}] …and nothing on the page has moved`, JSON.stringify(after) === JSON.stringify(before), [Object.values(before)[0], Object.values(after)[0]]);

        await openNews();
        const count = Number.parseInt(await s.ev(hidden), 10);
        check(`[${width}] settings: what is chosen, and how many stories that hides`, (await s.ev(value)) === "Deutsch" && count >= 90 && (await s.ev(hidden)).includes("Meldungen in anderen Sprachen ausgeblendet"), [await s.ev(value), await s.ev(hidden)]);
        await s.shot("settings");
        await s.click("#settings-hidden-stories");
        await s.until(Q.dialog, (d) => /pick/.test(d ?? ""));
        const list = await s.ev("[...document.querySelectorAll('#pick-dialog .names li')].map((l) => l.textContent)");
        check(`[${width}] …and which: headline, outlet, language`, list.length === count && list.every((t) => /. · (Englisch|Französisch)$/.test(t)), [list.length, count, list[0]]);
        await s.shot("hidden");
        await s.click("#pick-done");
        await s.click("#settings-story-languages");
        const offered = await s.ev("[...document.querySelectorAll('#pick-dialog .check')].map((c) => c.textContent)");
        check(`[${width}] …to choose from: the page's own, those in the news with their number, some more`, /^Deutschzurzeit \d+ Meldungen$/.test(offered[0]) && /^Englischzurzeit/.test(offered[1]) && /^Französischzurzeit/.test(offered[2]) && offered.includes("Italienisch"), offered);
        check(`[${width}] …the last one can't be unticked`, (await s.ev("document.querySelector('#pick-dialog .check input[value=de]').disabled")) === true);
        for (const [what, q] of [["fits", Q.cut], ["every control at least 44 px", Q.small]]) check(`[${width}] …${what}`, (await s.ev(q)).length === 0, (await s.ev(q)).slice(0, 4));
        await s.shot("choose");
        await s.click("input[name=settings-languages][value=all]");
        await s.until("window.__fedi.storage.get('PROFILE', 'storyLanguages', 1)", (l) => l?.length === 0);
        check(`[${width}] all languages: the page behind stays as it is until the settings close`, (await s.ev(value)) === DE.settings.languagesAll && JSON.stringify(await s.ev("[...document.querySelectorAll('.view:not([hidden]) .story')].map((e) => e.dataset.url)")) === JSON.stringify(Object.keys(before)));
        await s.click("#pick-done");
        await s.key("Escape");
        await s.until(Q.dialog, (d) => d === null);
        await s.until("[...document.querySelectorAll('.story')].some((e) => e.dataset.url.includes('.en.press'))", Boolean, 20_000);
        const all = await everywhere(s);
        check(`[${width}] …then a new edition has them all again`, inLanguage(all, "en") > 0 && inLanguage(all, "fr") > 0 && inLanguage(all, "de") > 0, all.length);
        check(`[${width}] …and the one before is kept as it was`, (await s.ev(`window.__fedi.storage.get('CACHE', 'pastEditions', ${REV.pastEditions})`))?.[0]?.blocks.every((b) => b.stories.every((x) => x.url.includes(".de."))) === true);

        // Chosen, and the page is left before the settings close: the next one goes by it all the same.
        await openNews();
        await s.click("#settings-story-languages");
        await s.click("input[name=settings-languages][value=some]");
        await s.until("window.__fedi.storage.get('CACHE', 'editionOutdated', 1)", Boolean);
        await reload(s.send);
        await s.until(Q.order, (o) => o.length > 0, 20_000);
        const strict = await everywhere(s);
        check(`[${width}] chosen and reloaded at once: only German again`, strict.length > 0 && inLanguage(strict, "de") === strict.length, strict.filter((u) => !u.includes(".de.")));
        reportErrors(s);
      } finally { s.close(); }
    }
    // Nothing in the chosen language: the page says why, and the helper finds the way out.
    const s = await session("languages-none", { route: server({ timeline: day.filter((p) => p.reblog) }).route, seed: seedScript({ profile: chosen(["de"]) }) });
    try {
      check("no story in a chosen language: the empty page says so", (await s.until("document.querySelector('#front-page').innerText", (t) => t.includes(DE.empty.otherLanguages), 40_000)).includes(DE.empty.otherLanguages));
      await s.shot("empty");
      await s.ev(`[...document.querySelectorAll('#front-page button')].find((b) => b.textContent === ${JSON.stringify(DE.empty.showLanguages)}).click()`);
      check("…and leads to the setting", (await s.until("document.activeElement.id", (id) => id === "settings-story-languages")) === "settings-story-languages");
      reportErrors(s);
    } finally { s.close(); }
  },

  /** A personal timeline: outlets, and people who pass on whatever they like. */
  async personal() {
    const person = (n) => ({ id: String(700 + n), acct: `mensch${n}`, display_name: `Mensch ${n}`, url: "", followers_count: 9, note: "", fields: [] });
    const paper = (n) => ({ id: String(600 + n), acct: `news${n}`, display_name: `Paper ${n}`, url: "", followers_count: 9000, note: `<a href="https://news${n}.example/">Web</a>`, fields: [] });
    const papers = Array.from({ length: 63 }, (_, i) => ({ ...rawStatus(9000 - 2 * i, 2 + i * 9, EVENING), account: paper((9000 - 2 * i) % 9), language: "de" }));
    let at = 9001;
    /** Somebody followed boosts a stranger's post, a minute old: newer and livelier than any outlet's. */
    const boost = (url, card = {}, over = {}) => {
      const id = (at -= 2);
      const post = rawStatus(id, 1, EVENING);
      const original = { ...post, id: String(id + 100_000), favourites_count: 900, reblogs_count: 400, language: "de", account: { ...person(90), acct: "fremd@far.invalid" }, card: { ...post.card, url, title: `Geteilt ${id}: ${url.split("/")[2]}`, provider_name: "", ...card }, ...over };
      return { ...post, uri: `https://social.invalid/b/${id}`, account: person(id % 5), card: null, content: "", reblog: original };
    };
    const film = (id) => ["https://www.youtube.com/watch?v=" + id, { type: "video", html: `<iframe src="https://www.youtube.com/embed/${id}"></iframe>`, provider_name: "YouTube" }];
    const boosts = [
      boost("https://ein-wiki.example/wiki/Fackelzug"), boost("https://lexikon.example/artikel/Fackelzug"), boost("https://laden.example/products/lampe"),
      ...["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc"].map((id) => boost(...film(id))),
      boost(...film("ddddddddddd"), { sensitive: true, spoiler_text: "Musik, NS-Symbole" }),
      boost("https://blog.example/notiz"), boost("https://news5.example/s/88005"),
    ];
    const clips = Array.from({ length: 3 }, (_, i) => ({ ...rawStatus(8700 - i, 20 + i, EVENING), account: paper(3), language: "de", card: null, content: `<p>Aus Musterstadt: ${name(i, 5)} zeigt ${name(i, 6)}, was ${name(i, 7)} plant</p>`, media_attachments: [{ id: String(i), type: "video", url: `https://pictures.example/beitrag${i}.mp4`, preview_url: `https://pictures.example/beitrag${i}.png`, remote_url: null, meta: { original: { width: 640, height: 360, duration: 90 } } }] }));
    const article = '<meta property="og:type" content="article"><meta property="article:published_time" content="2026-12-25T15:00:00Z">';
    const pages = { "lexikon.example": `${article}<meta name="generator" content="MediaWiki 1.43">`, "blog.example": article, "www.youtube.com": '<meta property="og:type" content="video.other">' };
    const fake = server({ timeline: [...papers, ...boosts, ...clips] });
    const asked = [];
    const route = (req) => {
      const { hostname } = new URL(req.url);
      if (!(hostname in pages)) return fake.route(req);
      asked.push(req.url);
      return { status: 200, headers: { "Content-Type": "text/html" }, body: `<html lang="de"><head>${pages[hostname]}</head><body></body></html>` };
    };
    const everywhere = async (s) => {
      const found = {};
      for (const tab of await s.ev(Q.tabs)) {
        await s.click(`#tab-${tab}`);
        await s.until(Q.tab, (t) => t === tab);
        found[tab] = await s.ev("[...document.querySelectorAll('.view:not([hidden]) [data-url]')].map((e) => e.dataset.url)");
      }
      await s.click("#tab-overview");
      return found;
    };
    const from = (views, re) => [...new Set(Object.values(views).flat())].filter((u) => re.test(new URL(u).hostname));
    const NO_NEWS = /wiki|lexikon|laden|youtube|blog/;
    for (const [width, height] of [[1366, 768], [390, 844]]) {
      const s = await session("personal", { width, height, route, seed: seedScript() });
      const tag = `[${width}]`;
      const choose = async (choice) => {
        await s.click("#settings-btn");
        await s.until(Q.dialog, Boolean);
        await s.click("#settings-tab-news");
        await s.click("#settings-shared");
        await s.until(Q.dialog, (d) => /pick/.test(d ?? ""));
        await s.click(`input[name=settings-shared][value=${choice}]`);
        await s.until("window.__fedi.storage.get('PROFILE', 'sharedPosts', 1)", (v) => v === choice);
        const before = await s.ev("window.__fedi.page().id");
        if (choice === "none") {
          for (const [what, q] of [["fits", Q.cut], ["every control at least 44 px", Q.small]]) check(`${tag} the setting: ${what}`, (await s.ev(q)).length === 0, (await s.ev(q)).slice(0, 4));
          await s.shot("setting");
        }
        await s.click("#pick-done");
        check(`${tag} …and it says what is chosen`, (await s.ev("document.querySelector('.set:has(#settings-shared) .set__value').textContent")) === { none: DE.settings.sharedNone, all: DE.settings.sharedAll }[choice]);
        await s.key("Escape");
        await s.until("window.__fedi.page()?.id ?? null", (id) => id !== null && id !== before);
        return everywhere(s);
      };
      try {
        await s.until(Q.order, (o) => o.length > 0, 40_000);
        await s.until(`window.__fedi.storage.get('CACHE', 'wallItems', ${REV.wallItems}).then((w) => w?.length ?? 0)`, (n) => n >= 70, 30_000);
        const views = await everywhere(s);
        check(`${tag} no wiki, shop, blog or platform video in any view`, from(views, /./).length > 30 && from(views, NO_NEWS).length === 0, from(views, NO_NEWS));
        check(`${tag} …what a newsroom published and somebody boosted is there`, JSON.stringify(await s.ev("window.__fedi.page()")).includes("news5.example/s/88005"));
        const lead = await s.ev("window.__fedi.page().lead");
        check(`${tag} an outlet's story leads`, /^https:\/\/news\d\.example\//.test(lead ?? "") && (await s.ev("document.querySelector('.view:not([hidden]) .lead').dataset.url")) === lead, lead);
        check(`${tag} the videos are the outlet's own`, views.videos?.length >= 2 && views.videos.every((u) => /\/86\d\d$|\/8700$/.test(u)) && (await s.ev("window.__fedi.page().blocks.find((b) => b.kind === 'videos').stories.every((v) => /Musterstadt/.test(v.title))")), views.videos);
        await s.shot("overview");

        for (const b of ["#settings-btn", "#settings-tab-sources"]) { await s.click(b); await sleep(300); }
        const said = await s.ev("document.querySelector('.set:has(#settings-left-out) .set__value').textContent");
        await s.click("#settings-left-out");
        await s.until(Q.dialog, (d) => /pick/.test(d ?? ""));
        const missing = await s.ev("[...document.querySelectorAll('#pick-dialog .names li')].map((l) => l.textContent)");
        check(`${tag} the settings say whose stories are missing, and why`, said === "5 Meldungen ausgeblendet" && missing.length === 2 && missing[0].startsWith("youtube.comErscheint derzeit nicht (4 Meldungen). Video") && missing[1].startsWith("blog.exampleErscheint derzeit nicht (1 Meldung). Nur geteilt"), [said, missing]);
        for (const [what, q] of [["fits", Q.cut], ["every control at least 44 px", Q.small]]) check(`${tag} …${what}`, (await s.ev(q)).length === 0, (await s.ev(q)).slice(0, 4));
        await s.shot("left-out");
        await s.click("#pick-done");
        await s.key("Escape");
        await s.until(Q.dialog, (d) => d === null);

        const none = await choose("none");
        check(`${tag} "${DE.settings.sharedNone}": only what the sources published themselves`, from(none, /^news/).length > 20 && from(none, NO_NEWS).length === 0 && !JSON.stringify(await s.ev("window.__fedi.page()")).includes("88005"));
        const pagesAsked = asked.length;
        const all = await choose("all");
        check(`${tag} "${DE.settings.sharedAll}": the blog and the videos too, but no wiki and no shop`, from(all, /^blog/).length === 1 && from(all, /youtube/).length >= 3 && from(all, /wiki|lexikon|laden/).length === 0, from(all, NO_NEWS));
        const warned = await s.ev("(() => { for (const b of window.__fedi.page().blocks) for (const v of [...b.stories, ...b.overflow]) if (v.url.includes('ddddddddddd')) return { kind: b.kind, lead: b.lead === v.url, imageUrl: v.imageUrl, poster: v.video?.poster ?? null }; return null; })()");
        check(`${tag} …the one with a warning without its picture, neither large nor among the videos`, warned !== null && warned.kind !== "videos" && !warned.lead && !warned.imageUrl && !warned.poster, warned);
        check(`${tag} …and nothing had to be fetched again`, asked.length === pagesAsked, asked.slice(pagesAsked));
        reportErrors(s);
      } finally { s.close(); }
    }
  },

  /** Every window, in both languages and at the three widths: nothing cut off, nothing too small to hit. */
  async windows() {
    for (const lang of ["de-DE", "en-US"]) {
      for (const [width, height, textSize] of [[1366, 650, "normal"], [1093, 520, "large"], [390, 844, "large"]]) {
        const tag = `${lang} ${width}`;
        const seed = seedScript({ items: pool(60, EVENING), lastFetchAt: EVENING, profile: { appearance: [{ textSize, theme: "auto" }, 1], blockedOutlets: [["blocked.example"], 1], "topics:tree": [TOPICS, 3] } });
        const s = await session(`windows-${lang}`, { width, height, lang, theme: width === 1093 ? "dark" : "light", seed });
        const look = async (name) => {
          await sleep(200);
          const small = await s.ev(Q.small);
          check(`[${tag}] ${name}: every control at least 44 px`, small.length === 0, small.slice(0, 4));
          const cut = await s.ev(Q.cut);
          check(`[${tag}] ${name}: fits`, cut.length === 0, cut.slice(0, 4));
          await s.shot(name);
        };
        const window_ = async (name, opening, more = async () => {}) => {
          for (const selector of opening) {
            await s.click(selector);
            await s.until(Q.dialog, Boolean);
          }
          await look(name);
          await more();
          await s.ev("[...document.querySelectorAll('dialog[open]')].reverse().forEach((d) => d.close())");
          await s.until(Q.dialog, (d) => d === null);
          await sleep(200);
        };
        try {
          await s.click(".item .save");
          await s.click(".lead .title a");
          await window_("why", [".item [aria-haspopup=menu]", ".menu [data-action=why]"]);
          await window_("saved", ["#saved-btn"], async () => {
            await s.click("#saved-tab-read");
            await look("read");
          });
          await window_("interests", ["#interests-btn"], async () => {
            await s.click("#interests-all");
            await look("interests-all");
          });
          await window_("settings", ["#settings-btn"], async () => {
            for (const page of ["news", "sources", "topics", "extras", "simple", "account"]) {
              await s.click(`#settings-tab-${page}`);
              await look(`settings-${page}`);
              if (width === 1366) check(`[${tag}] settings-${page}: on one screen`, (await s.ev(`(() => { const p = document.querySelector("#settings-page-${page}"); return p.scrollHeight - p.clientHeight; })()`)) <= 0, await s.ev(`document.querySelector("#settings-page-${page}").scrollHeight - document.querySelector("#settings-page-${page}").clientHeight`));
            }
          });
          await window_("pick", ["#settings-btn", "#settings-tab-sources", "#settings-primary"]);
          await window_("region", ["#settings-btn", "#settings-tab-sources", "#settings-region"]);
          await window_("languages", ["#settings-btn", "#settings-tab-news", "#settings-story-languages"], async () => {
            await s.click("input[name=settings-languages][value=some]");
            await look("languages-some");
          });
          await window_("shared", ["#settings-btn", "#settings-tab-news", "#settings-shared"]);
          await window_("logout", ["#settings-btn", "#settings-tab-account", "#settings-logout"]);
          reportErrors(s);
        } finally { s.close(); }
      }
    }
  },

  /** The first time: nothing stored; then trouble, a feed without news, a deleted list. */
  async first() {
    const day = Array.from({ length: 160 }, (_, i) => rawStatus(9000 - i, 1 + i * 7, EVENING));
    {
      const fake = server({ timeline: day });
      const s = await session("first", { seed: seedScript(), route: fake.route });
      try {
        check("first start: said that it is being prepared", ((await s.ev("document.querySelector('.wait__title')?.textContent")) ?? "Abendausgabe").includes("Abendausgabe"));
        const order = await s.until(Q.order, (o) => o.length > 0, 40_000);
        check("…then an edition from more than the last hours", order.length >= 4 && (await s.ev("window.__fedi.items().length")) > 60, [order.length, await s.ev("window.__fedi.items().length")]);
        const all = await s.until(`window.__fedi.storage.get('CACHE', 'wallItems', ${REV.wallItems}).then((w) => w.length)`, (n) => n >= 160, 30_000);
        check("the whole day follows by itself", all === 160, all);
        check("…without being announced as news", (await s.until(Q.update, (u) => u.state === "current")).state === "current", await s.ev(Q.update));
        check("timeline pages stay within the bounds", fake.requests.filter((r) => r.includes("timelines")).length <= 14);
        reportErrors(s);
      } finally { s.close(); }
    }
    for (const [width, height] of [[1366, 768], [390, 844]]) {
      // Many posts a day, a slow server: the first edition can't wait for all of them.
      const tag = `[${width}]`;
      const fake = server({ timeline: Array.from({ length: 640 }, (_, i) => rawStatus(9000 - i, 1 + i * 2, EVENING)), delayMs: 2000 });
      const s = await session("first-long", { width, height, seed: seedScript(), route: fake.route, before: STATES });
      try {
        const early = await s.until(Q.update, (u) => u.state === "filling", 40_000);
        const shown = await s.ev(Q.order);
        check(`${tag} a busy feed: the first edition says that older news are still coming`, early.state === "filling" && (await s.ev(Q.state)) === DE.update.filling && shown.length > 0, [early, await s.ev(Q.state)]);
        await s.shot("filling");
        const whole = await s.until(Q.update, (u) => u.state === "complete", 60_000);
        check(`${tag} …when they are there, the whole edition is offered; nothing has moved`, whole.label === DE.update.showComplete && JSON.stringify(await s.ev(Q.order)) === JSON.stringify(shown), whole);
        const said = await s.ev("window.__states");
        check(`${tag} …and until then nobody claimed to be up to date`, !said.includes("current") && !said.includes("none"), said);
        await s.shot("complete");
        const small = await s.ev(Q.small);
        check(`${tag} …fits, and is big enough to hit`, small.length === 0 && (await s.ev(Q.overflow)) <= 0, small);
        await s.ev("[...document.querySelectorAll('.update .btn, .top button')].find((b) => b.offsetParent && b.textContent.includes('Vollständige')).click()");
        await s.until(Q.update, (u) => u.state === "current");
        check(`${tag} …and takes the first one's place, not a place after it`, (await s.ev(Q.update)).state === "current" && (await s.ev(`window.__fedi.storage.get('CACHE', 'pastEditions', ${REV.pastEditions}).then((p) => p?.length ?? 0)`)) === 0, await s.ev(Q.update));
        reportErrors(s);
      } finally { s.close(); }
    }
    {
      const fake = server({ apiStatus: 503 });
      const s = await session("first-error", { width: 390, seed: seedScript(), route: fake.route });
      try {
        const title = await s.until("document.querySelector('.empty__title')?.textContent ?? null", Boolean, 30_000);
        check("a first load that fails: said in words, with a way on", title === DE.app.loadFailed && (await s.ev("document.querySelector('.empty .btn').textContent")) === DE.errors.tryAgain, title);
        await s.shot("card");
        fake.set({ apiStatus: 200, timeline: day.slice(0, 30) });
        await s.click(".empty .btn");
        check("…which works once the server is back", (await s.until(Q.order, (o) => o.length > 0, 40_000)).length > 0);
        reportErrors(s);
      } finally { s.close(); }
    }
    {
      const fake = server({ timeline: [] });
      const s = await session("no-news", { seed: seedScript(), route: fake.route });
      try {
        const title = await s.until("document.querySelector('.empty__title')?.textContent ?? null", Boolean, 30_000);
        check("a feed without news explains itself", title === DE.empty.title && (await s.ev("[...document.querySelectorAll('.empty .btn')].map((b) => b.textContent)")).includes(DE.empty.findSources), title);
        // Discover opens by itself in this tab, once, and asks whom the user follows: that is not the next tab's doing.
        for (let i = 0; i < 50 && !fake.requests.some((r) => r.includes("/following")); i++) await sleep(100);
        const before = fake.requests.length;
        await s.ev("window.__fedi.storage.set('CACHE', 'discover:offered', true, 1)");
        await reload(s.send);
        await s.until("document.querySelector('.empty__title') !== null", Boolean);
        await sleep(1500);
        check("…and costs no further request in the next tab", before > 0 && fake.requests.length === before, fake.requests);
        reportErrors(s);
      } finally { s.close(); }
    }
    {
      const fake = server({ timeline: day.slice(0, 20) });
      const s = await session("missing-list", { seed: seedScript({ items: pool(40, EVENING), lastFetchAt: EVENING - 20 * MINUTE, profile: { feedSource: [{ kind: "list", listId: "99" }, 1] } }), route: fake.route });
      try {
        check("a deleted list falls back to everyone followed", (await s.until("window.__fedi.settings.feedSource.kind", (k) => k === "home", 20_000)) === "home");
        const order = await s.until(Q.order, (o) => o.some((t) => t.startsWith("Fresh story")), 40_000);
        check("…with an edition of that feed", order.length > 0 && order.every((t) => t.startsWith("Fresh story")), order);
        reportErrors(s);
      } finally { s.close(); }
    }
  },

  /** Several tabs. */
  async tabs() {
    const s = await session("tabs", { seed: ready() });
    try {
      // A second tab, as another document of the same origin.
      await s.ev(`new Promise((r) => { const f = document.createElement("iframe"); f.id = "tab2"; f.style.cssText = "position:fixed;left:-3000px;width:1300px;height:900px"; f.onload = r; f.src = location.href; document.body.append(f); }).then(() => 1)`);
      const in2 = (expr) => s.ev(`(() => { const window = globalThis.document.querySelector("#tab2").contentWindow; const document = window.document; return ${expr}; })()`);
      for (let i = 0; i < 100 && !(await in2("!!document.querySelector('.view .story')")); i++) await sleep(100);
      const first = await in2("document.querySelector('.title').textContent");
      const own = await s.ev(Q.order);
      check("both tabs show the same edition", first === own[0]);
      await s.click(".lead .title a");
      await sleep(600);
      check("read here: the other tab, being looked at, doesn't change", (await in2("document.querySelectorAll('.is-read').length")) === 0);
      await in2(`(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new window.Event("visibilitychange")); return 0; })()`);
      check("…once hidden, it knows", (await (async () => { for (let i = 0; i < 40; i++) { if ((await in2("document.querySelectorAll('.is-read').length")) > 0) return true; await sleep(100); } return false; })()));
      await s.refreshed(fresh(8));
      await s.until(Q.update, (v) => v.state === "new");
      await s.click(".update .btn");
      const now = await s.until(Q.order, (o) => o[0] !== own[0]);
      let other = "";
      for (let i = 0; i < 60 && other !== now[0]; i++) { other = await in2("document.querySelector('.view:not([hidden]) .title')?.textContent"); await sleep(100); }
      check("a new edition made here reaches the hidden tab", other === now[0], [other, now[0]]);
      reportErrors(s);
    } finally { s.close(); }
  },

  /** Left open and come back to: a new edition after a night, but never under somebody who is using the page. */
  async comeBack() {
    const MORNING = new Date(2026, 11, 26, 7, 0).getTime();
    const show = (s, on) => s.ev(`(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => ${!on} }); document.dispatchEvent(new Event("visibilitychange")); return 0; })()`);
    const pageId = "window.__fedi.page()?.id ?? null";
    {
      const fake = server({ timeline: [], delayMs: 700 });
      const s = await session("come-back", { seed: ready(), route: fake.route });
      try {
        await s.until(Q.state, (v) => v === DE.update.upToDate);
        const id = await s.ev(pageId);
        await show(s, false);
        await sleep(300);
        fake.set({ timeline: Array.from({ length: 30 }, (_, k) => rawStatus(9200 + k, 20 + 5 * k, MORNING)) });
        await s.ev(`__later(${MORNING - EVENING})`);
        await show(s, true);
        const now = await s.until(pageId, (v) => v !== null && v !== id, 25_000);
        check("a tab left open overnight: a new edition for whoever comes back", now !== null && now !== id && (await s.ev(Q.order)).some((t) => t.startsWith("Fresh story")), await s.ev(Q.order));
        check("…and the page knows what day it is", (await s.ev("document.querySelector('.when__date').textContent")).includes("26.") && (await s.ev(Q.line)).startsWith("Morgenausgabe"), await s.ev("document.querySelector('.when').textContent"));
        reportErrors(s);
      } finally { s.close(); }
    }
    {
      const s = await session("come-back-busy", { seed: ready() });
      try {
        await s.until(Q.state, (v) => v === DE.update.upToDate);
        const id = await s.ev(pageId);
        await show(s, false);
        await s.refreshed(fresh(8, 900, EVENING + 50 * MINUTE));
        await sleep(300);
        await s.ev(`__later(${50 * MINUTE}); window.__fedi.storage.set("CACHE", "lastFetchAt", Date.now(), 1)`);
        await show(s, true);
        await s.ev("window.dispatchEvent(new WheelEvent('wheel')); 0");
        await s.until(Q.update, (u) => u.state === "new", 15_000);
        await sleep(1500);
        check("back after a break and reading already: the page stays, the news are offered", (await s.ev(pageId)) === id && (await s.ev(Q.update)).state === "new", [id, await s.ev(pageId), await s.ev(Q.update)]);
        reportErrors(s);
      } finally { s.close(); }
    }
    {
      // Yesterday's edition without a connection, over midnight, then online again.
      const fake = server({ timeline: Array.from({ length: 30 }, (_, k) => rawStatus(9200 + k, 20 + 5 * k, MORNING)) });
      const s = await session("back-online", { seed: ready(), route: fake.route, before: "try { Object.defineProperty(navigator, 'onLine', { get: () => !localStorage.offline }); } catch {}" });
      try {
        await s.ev(`localStorage.setItem("clock", ${MORNING}); localStorage.setItem("offline", "1"); window.__fedi.storage.set("CACHE", "lastSeenAt", ${EVENING}, 1).then(() => window.__fedi.storage.set("CACHE", "lastFetchAt", ${EVENING}, 1))`);
        await reload(s.send);
        await s.until(Q.notice, Boolean);
        await sleep(1000); // the page has settled: from now on nothing may move
        await s.ev("localStorage.removeItem('offline'); window.dispatchEvent(new Event('online')); 0");
        await s.until(Q.update, (u) => u.state === "new", 20_000);
        check("online again: the message is gone, its room is kept", (await s.ev("getComputedStyle(document.querySelector('.notice')).visibility")) === "hidden");
        await s.click("#tab-national");
        check("…and no other says that nothing arrives, for it does", (await s.ev(Q.notice)) === null, await s.ev(Q.notice));
        reportErrors(s);
      } finally { s.close(); }
    }
    {
      // The first edition, made of half a pool: complete by now, but somebody is in the middle of it.
      const s = await session("provisional", { seed: ready() });
      try {
        await s.until(Q.state, (v) => v === DE.update.upToDate);
        const id = await s.ev(pageId);
        await s.ev(`window.__fedi.storage.get('CACHE', 'edition', ${REV.edition}).then((e) => window.__fedi.storage.set('CACHE', 'edition', { ...e, provisional: true }, ${REV.edition}))`);
        await s.ev("scrollTo(0, 300)");
        await s.until("window.__fedi.storage.get('CACHE', 'frontPagePlace', 3).then((p) => p?.y ?? 0)", (y) => y === 300);
        await reload(s.send);
        await s.until(pageId, Boolean);
        check("a first edition somebody is reading isn't replaced by the complete one", (await s.ev(pageId)) === id && (await s.until(Q.scroll, (y) => y === 300)) === 300, [id, await s.ev(pageId)]);
        await s.ev(`localStorage.setItem("clock", Date.now() + ${40 * MINUTE}); window.__fedi.storage.set("CACHE", "lastFetchAt", Date.now() + ${40 * MINUTE}, 1)`);
        await reload(s.send);
        check("…but once they were away", (await s.until(pageId, (v) => v !== null && v !== id)) !== id);
        reportErrors(s);
      } finally { s.close(); }
    }
  },

  /** What arrives by itself, on every width: the stories on the screen stay where they are. */
  async arrivals() {
    const { seen } = Q;
    for (const [width, height] of [[390, 844], [911, 700], [1093, 520], [1366, 650]]) {
      for (const [where, y] of [["at the top", 0], ["further down", 700]]) {
        const s = await session("arrivals", { width, height, seed: ready() });
        try {
          if (y === 0) check(`[${width}] a page that opens stands at its very top`, (await s.ev(Q.scroll)) === 0, await s.ev(Q.scroll));
          await s.until("[...document.images].every((i) => i.loading === 'lazy' || i.complete)", Boolean);
          await s.until(Q.state, (v) => v === DE.update.upToDate);
          await s.ev(`scrollTo(0, ${y})`);
          await sleep(600);
          const before = await s.ev(seen);
          await s.refreshed(fresh(9));
          await s.until(Q.update, (u) => u.state === "new");
          await sleep(400);
          const after = await s.ev(seen);
          const moved = Object.keys(before).filter((u) => before[u] !== after[u]);
          check(`[${width}] news arrive, ${where}: no story moves on the screen`, moved.length === 0, moved.slice(0, 1).map((u) => `${before[u]} -> ${after[u]}`));
          if (y > 0) {
            check(`[${width}] …more tabs than room run out at the edge`, (await s.ev("(() => { const t = document.querySelector('.tabs'); return t.classList.contains('is-cut') === t.scrollWidth > t.clientWidth + 1; })()")) === true);
            await s.click("#tab-more");
            const back = "Math.round([...document.querySelectorAll('.view:not([hidden]) .end .btn')].find((b) => b.textContent === " + JSON.stringify(DE.view.backToOverview) + ").getBoundingClientRect().top - document.querySelector('.view:not([hidden]) .end').getBoundingClientRect().top)";
            const at = await s.ev(back);
            await s.ev("document.querySelector('.end__new').hidden = true");
            check(`[${width}] …nor the button at the end one is about to press`, (await s.ev(back)) === at, [at, await s.ev(back)]);
          }
          reportErrors(s);
        } finally { s.close(); }
      }
    }
  },

  /** What goes wrong: a first start without a connection, a full disk, a word that can't be kept. */
  async trouble() {
    const day = Array.from({ length: 60 }, (_, i) => rawStatus(9000 - i, 1 + i * 7, EVENING));
    const FULL = "try { const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (...a) { if (localStorage.full) throw new DOMException('full', 'QuotaExceededError'); return put.apply(this, a); }; } catch {}";
    {
      const fake = server({ apiStatus: 503 });
      const s = await session("offline-start", { seed: seedScript({ profile: { simpleMode: [true, 1] } }), route: fake.route, before: "try { Object.defineProperty(navigator, 'onLine', { get: () => !localStorage.offline }); } catch {}" });
      try {
        await s.ev("localStorage.setItem('offline', '1')");
        await reload(s.send);
        await s.until("!!document.querySelector('.empty__title')", Boolean, 20_000);
        fake.set({ apiStatus: 200, timeline: day });
        await s.ev("localStorage.removeItem('offline'); window.dispatchEvent(new Event('online')); 0");
        check("a first start offline: the news come by themselves once there is a connection", (await s.until(Q.order, (o) => o.length > 0, 30_000)).length > 0);
        check("…and nobody in simple mode is sent to look for sources", (await s.ev(Q.dialog)) === null);
        reportErrors(s);
      } finally { s.close(); }
    }
    {
      // An update has discarded the saved pool, the edition is still there.
      const fake = server({ apiStatus: 503 });
      const s = await session("no-pool", { seed: ready(), route: fake.route });
      try {
        await s.ev(`window.__fedi.storage.delete("CACHE", "wallItems").then(() => window.__fedi.storage.set("CACHE", "lastFetchAt", ${EVENING} - ${4 * 60 * MINUTE}, 1))`);
        await reload(s.send);
        await s.until("!!document.querySelector('.view .story')", Boolean);
        await s.until(Q.update, (u) => u.state === "idle");
        await sleep(1500);
        check("the server is out of reach: nobody claims to be up to date", (await s.ev(Q.state)) === "", await s.ev(Q.state));
        await s.click(".update .btn");
        const said = await s.until(Q.notice, Boolean);
        check("…and asked for news, the page says that none come", (said ?? "").includes("keine neuen Nachrichten"), said);
        reportErrors(s);
      } finally { s.close(); }
    }
    {
      const s = await session("full-disk", { seed: ready(), before: FULL });
      try {
        const before = await s.ev(Q.order);
        await s.refreshed(fresh(8));
        await s.until(Q.update, (u) => u.state === "new");
        await s.ev("localStorage.setItem('full', '1')");
        await s.click(".item .save");
        check("a story that can't be kept isn't marked as saved", (await s.until("document.querySelectorAll('.is-saved').length", (n) => n === 0)) === 0 && (await s.until("(() => { const t = document.querySelector('.toast'); return t.hidden ? null : t.textContent; })()", Boolean))?.includes(DE.toast.notKept), await s.ev("document.querySelector('.toast').textContent"));
        await s.click(".update .btn");
        check("the disk is full: a new edition is shown all the same", (await s.until(Q.order, (o) => o.join() !== before.join())).join() !== before.join());
        const real = s.errors.filter((e) => /EXC/.test(e));
        check("…without an exception", real.length === 0, real.slice(0, 2));
      } finally { s.close(); }
    }
    {
      const MORNING = new Date(2026, 11, 26, 7, 0).getTime();
      const s = await session("full-morning", { seed: ready(), route: server({ timeline: Array.from({ length: 30 }, (_, k) => rawStatus(9200 + k, 20 + 5 * k, MORNING)) }).route, before: FULL });
      try {
        await s.ev(`localStorage.setItem("clock", ${MORNING}); window.__fedi.storage.set("CACHE", "lastSeenAt", ${EVENING}, 1).then(() => window.__fedi.storage.set("CACHE", "lastFetchAt", ${EVENING}, 1)).then(() => localStorage.setItem("full", "1"))`);
        await reload(s.send);
        check("…and nobody is left with an empty page in the morning", (await s.until(Q.order, (o) => o.length > 0, 25_000)).length > 0);
      } finally { s.close(); }
    }
    {
      // A stored edition nobody can draw.
      const s = await session("damaged", { seed: ready() });
      try {
        await s.ev(`window.__fedi.storage.get('CACHE', 'edition', ${REV.edition}).then((e) => window.__fedi.storage.set('CACHE', 'edition', { ...e, page: { id: e.page.id } }, ${REV.edition}))`);
        await reload(s.send);
        check("a damaged edition is made anew instead of leaving the page blank", (await s.until(Q.order, (o) => o.length > 0)).length > 0);
      } finally { s.close(); }
    }
  },

  /** Hands: arrow keys that scroll, the middle button, where the keyboard is after Back, two tabs, the setup again. */
  async hands() {
    const s = await session("hands", { seed: ready() });
    try {
      await s.click("#tab-national");
      await s.ev("document.querySelector('#tab-national').focus()");
      await s.key("ArrowDown");
      check("Down scrolls the page, it doesn't turn it", (await s.ev(Q.tab)) === "national");
      await s.ev("(() => { const a = document.querySelector('.view:not([hidden]) .item .title a'); a.focus(); window.__left = a; return 0; })()");
      await s.ev(`[...document.querySelectorAll(".view:not([hidden]) .end .btn")].find((b) => b.textContent === ${JSON.stringify(goTo(DE.view.names.world))}).focus(); 0`);
      await s.key("Enter");
      await s.until(Q.tab, (t) => t === "world");
      await s.ev("history.back()");
      await s.until(Q.tab, (t) => t === "national");
      check("after Back the keyboard is where it was", (await s.until("document.activeElement.textContent", (t) => t === goTo(DE.view.names.world))) === goTo(DE.view.names.world), await s.ev("document.activeElement.tagName + document.activeElement.id"));
      const at = await s.ev("(() => { scrollTo(0, 0); const a = document.querySelector('.view:not([hidden]) .item .title a'); const r = a.getBoundingClientRect(); return [r.left + 20, r.top + 10]; })()");
      for (const type of ["mousePressed", "mouseReleased"]) await s.send("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], button: "middle", clickCount: 1 });
      check("a story opened with the middle button is read, too", (await s.until("document.querySelector('.view:not([hidden]) .item').classList.contains('is-read')", Boolean)) === true);

      // Another tab hides an outlet; this one makes the next edition.
      await s.click("#tab-overview");
      await s.ev(`new Promise((r) => { const f = document.createElement("iframe"); f.id = "tab2"; f.style.cssText = "position:fixed;left:-3000px;width:1300px;height:900px"; f.onload = r; f.src = location.href; document.body.append(f); }).then(() => 1)`);
      const in2 = (expr) => s.ev(`(() => { const window = globalThis.document.querySelector("#tab2").contentWindow; const document = window.document; return ${expr}; })()`);
      for (let i = 0; i < 100 && !(await in2("!!document.querySelector('.view .story')")); i++) await sleep(100);
      await in2("(document.querySelectorAll('.view:not([hidden]) .item [aria-haspopup=menu]')[2].click(), document.querySelector('.menu [data-action=block]').click(), 1)");
      const [blocked] = await s.until("window.__fedi.storage.get('PROFILE', 'blockedOutlets', 1)", (b) => b?.length === 1);
      await s.refreshed(fresh(9));
      await s.until(Q.update, (u) => u.state === "new");
      // A topic hidden just now, with no refresh since that would score the stories anew.
      await s.ev("window.__fedi.topicStore.setInterest('topic3', -1)");
      await s.click(".update .btn");
      await s.until(Q.notice, Boolean);
      check("a topic hidden a moment ago is gone from the next edition", (await s.ev("window.__fedi.page().blocks.flatMap((b) => b.stories).filter((x) => x.topics.includes('topic3')).length")) === 0);
      check("hidden in one tab, gone from the edition made in another", (await s.ev(`window.__fedi.page().blocks.flatMap((b) => b.stories).filter((x) => x.outletDomain === ${JSON.stringify(blocked)}).length`)) === 0, blocked);
      await s.ev("document.querySelector('#tab2').remove()");

      // Sent away, then the setup is gone through once more.
      await s.click(".view:not([hidden]) .item [aria-haspopup=menu]");
      await s.click(".menu [data-action=less]");
      await s.until("document.querySelectorAll('.stub').length", (n) => n === 1);
      await s.ev("window.__fedi.storage.set('PROFILE', 'setupState', { steps: { sources: 'done', languages: 'done', sharedPosts: 'done', primarySources: 'skipped', town: 'skipped', region: 'skipped', textSize: 'done', extras: 'done' }, running: false, offered: true }, 5)");
      for (const button of ["#settings-btn", "#settings-tab-simple", "#settings-setup"]) {
        await s.click(button);
        await sleep(300);
      }
      await s.until("!!document.querySelector('#setup-finish')", Boolean);
      await s.click("#setup-finish");
      await s.until("!document.querySelector('#setup')", Boolean);
      await sleep(600);
      check("after the setup a story sent away is still away", (await s.ev("document.querySelectorAll('.stub').length")) === 1);
      check("simple mode: the menu's button has no word", (await s.ev("[...document.querySelectorAll('.view:not([hidden]) .act__word')].filter((e) => e.offsetParent !== null).length")) === 0);
      reportErrors(s);
    } finally { s.close(); }
  },

  /** Topics followed automatically: from the switch to the block on the overview, and every way back. */
  async hashtags() {
    const T = DE.hashtags;
    const state = `window.__fedi.storage.get('PROFILE', 'hashtagFollow', ${REV.hashtagFollow})`;
    const visible = (sel) => `(document.querySelector(${JSON.stringify(sel)})?.offsetParent ?? null) !== null`;
    const settings = async (s) => {
      await s.click("#settings-btn");
      await s.until(visible("#settings-tab-topics"), Boolean);
      await s.click("#settings-tab-topics");
    };
    const list = "[...document.querySelectorAll('#settings-hashtag-list li')].map((l) => l.querySelector('span')?.innerText ?? l.innerText)";
    /** Close the dialog, and wait for the step back in the history that goes with it. */
    const closed = async (s) => {
      await s.key("Escape");
      await s.until(Q.dialog, (d) => d === null);
      await sleep(400);
    };
    const button = (label) => `#settings-hashtag-list [aria-label=${JSON.stringify(label)}]`;
    /** Strangers' posts with the tag: on outlets the user's sources bring, except the last. */
    const strangers = (from, n) => Array.from({ length: n }, (_, i) => {
      const post = rawStatus(from + i, 2 + i, EVENING);
      const unknown = i === n - 1;
      return { ...post, language: "de", tags: [{ name: "raumfahrt" }], account: { ...post.account, id: String(50 + i), acct: `fremd${i}@far.example`, created_at: "2020-01-01T00:00:00.000Z" }, card: { ...post.card, title: `Raumfahrt ${post.card.title}`, ...(unknown ? { url: "https://unbekannt.example/s/1" } : {}) } };
    });
    for (const [width, height, simple] of [[1366, 768, false], [390, 844, true]]) {
      const fake = server({ timeline: [], tagPosts: strangers(8000, 12) });
      const reading = weeksOfReading({ topic: "Raumfahrt", tag: "raumfahrt", now: EVENING });
      const s = await session("hashtags", { width, height, seed: seedScript({ items: pool(60, EVENING), lastFetchAt: EVENING, profile: { simpleMode: [simple, 1] } }), route: fake.route });
      const tag = `[${width}${simple ? ", simple mode" : ""}]`;
      try {
        await s.until(Q.state, (v) => v === DE.update.upToDate);
        check(`${tag} off: nothing is noted, nothing asked`, (await s.ev(state)) === null && (await s.ev("window.__fedi.storage.list('CACHE', 'hashtag')")).length === 0 && fake.requests.length === 0, fake.requests);
        if (simple) {
          await s.click("#settings-btn");
          await s.until(Q.dialog, Boolean);
          check(`${tag} the switch is not in the short settings`, !(await s.ev(visible("#settings-hashtags"))));
          await s.click("#settings-all");
          await s.click("#settings-tab-topics");
        } else await settings(s);
        check(`${tag} …it is off, with a sentence on what it does`, (await s.ev("document.querySelector('#settings-hashtags').checked")) === false && (await s.ev("document.querySelector('#settings-page-topics').innerText")).includes(T.hint));
        await s.shot("off");
        await s.click("#settings-hashtags");
        await s.until("document.querySelector('#settings-hashtags')?.checked && !document.querySelector('#settings-hashtags').disabled", Boolean);
        check(`${tag} switched on: nothing followed yet, and why that takes time`, (await s.ev(list)).join() === T.none && (await s.ev(`${state}.then((h) => [h.enabled, h.accountId, h.tags.length].join())`)) === "true,1,0" && fake.posts.length === 0, await s.ev(list));
        await s.shot("on");
        await closed(s);

        // What is looked at is noted: the stories on the screen, not the ones below or in other views.
        await s.ev("(() => { const e = window.__fedi.config.hashtagFollow; e.evidence.flushMs = 50; e.evidence.dwellMs = 150; e.notice.seenMs = 700; scrollTo(0, 0); return 0; })()");
        await s.click("#tab-national");
        const zones = "window.__fedi.storage.get('CACHE', 'hashtagEvidence', 1).then((l) => (l ?? []).map((x) => x.zone))";
        const noted = await s.until(zones, (z) => z.includes("sectionLead") && z.includes("row"));
        const onScreen = await s.ev("[...document.querySelectorAll('.story')].filter((e) => { const r = e.getBoundingClientRect(); return r.height > 0 && Math.min(r.bottom, innerHeight) - Math.max(r.top, 0) >= r.height / 2; }).length");
        const all = await s.ev("window.__fedi.page().blocks.flatMap((b) => b.stories).length");
        check(`${tag} what was on the screen is noted, by its place — and only that`, noted.includes("sectionLead") && noted.length <= onScreen + 8 && noted.length < all / 2, [noted, onScreen, all]);
        await s.click(".view:not([hidden]) .lead .title a");
        const opened = await s.until("window.__fedi.storage.get('CACHE', 'hashtagEvidence', 1).then((l) => l.filter((x) => x.opened).map((x) => x.zone).join())", Boolean);
        check(`${tag} …and what was opened`, opened === "sectionLead", opened);

        // Weeks later (its own clock would take them), a refresh.
        await s.ev(`Promise.all(${JSON.stringify(Object.entries(reading))}.map(([k, [v, rev]]) => window.__fedi.storage.set("CACHE", k, v, rev))).then(() => 1)`);
        await s.click("#tab-overview");
        await s.until("[...document.images].every((i) => i.loading === 'lazy' || i.complete)", Boolean);
        await sleep(800);
        const boxes = JSON.stringify(await s.ev(Q.seen));
        const before = fake.requests.length;
        fake.set({ timeline: [rawStatus(7900, 0, EVENING)] });
        await s.click(".update .btn");
        await s.until(`${state}.then((h) => h.notice?.kind ?? null)`, Boolean, 20_000);
        await sleep(500);
        check(`${tag} the hashtag of what is read a lot is followed`, fake.state.followed.join() === "raumfahrt" && fake.posts.join() === "/api/v1/tags/raumfahrt/follow", [fake.posts, await s.ev(state)]);
        const asked = fake.requests.slice(before).filter((r) => /tag|verify/.test(r));
        check(`${tag} …for five requests, inside the refresh`, asked.length === 5, asked);
        check(`${tag} …while the page is looked at nothing moves, and nothing is said yet`, JSON.stringify(await s.ev(Q.seen)) === boxes && (await s.ev(Q.notice)) === null, [await s.ev(Q.notice), boxes.slice(0, 120), JSON.stringify(await s.ev(Q.seen)).slice(0, 120)]);
        await s.click("#tab-world");
        const said = await s.until(Q.notice, Boolean);
        check(`${tag} with the next view: said in one line, with the way back`, said === "Neu abonniert: #raumfahrt – weil Sie oft darüber lesen." && (await s.ev("document.querySelector('.notice__action').textContent")) === T.undo, said);
        await s.shot("notice");
        check(`${tag} …seen, so no other tab says it again`, (await s.until(`${state}.then((h) => h.notice)`, (n) => n === null)) === null && (await s.ev(Q.notice)) === said);
        const world = JSON.stringify(await s.ev(Q.boxes));
        if (simple) {
          await s.click("#tab-sports");
          check(`${tag} …and gone with the next step`, (await s.ev(Q.notice)) === null);
        } else {
          await s.click(".notice__action");
          await s.until(`${state}.then((h) => h.tags.length)`, (n) => n === 0);
          check(`${tag} "Undo" unfollows it`, fake.state.followed.length === 0 && fake.posts.at(-1) === "/api/v1/tags/raumfahrt/unfollow", fake.posts);
          check(`${tag} …says so, and moves no story`, (await s.until("document.querySelector('.toast').innerText", Boolean)).includes("#raumfahrt ist nicht mehr abonniert.") && JSON.stringify(await s.ev(Q.boxes)) === world);
        }
        reportErrors(s);
      } finally { s.close(); }
    }

    for (const [width, height] of [[1366, 768], [390, 844]]) {
      const tag = `[${width}]`;
      // Followed for a while: two of its stories come in with the next refresh, and one of nobody's.
      const own = Array.from({ length: 12 }, (_, k) => rawStatus(8100 + k, k, EVENING));
      const fake = server({ timeline: [...own, ...strangers(8200, 4)], followed: ["raumfahrt", "garten"] });
      const { sourceBook } = weeksOfReading({ topic: "Raumfahrt", tag: "raumfahrt", now: EVENING });
      const hashtagFollow = [hashtagState({ tags: [managedTag("raumfahrt", EVENING), managedTag("schach", EVENING)], manual: ["garten"], nextEvalAt: EVENING + 24 * HOUR }), REV.hashtagFollow];
      const s = await session("hashtags-block", { width, height, seed: seedScript({ items: pool(60, EVENING), lastFetchAt: EVENING, cache: { sourceBook }, profile: { hashtagFollow } }), route: fake.route });
      try {
        await s.until(Q.state, (v) => v === DE.update.upToDate);
        await s.click(".update .btn");
        await s.until(Q.update, (u) => u.state === "new", 30_000);
        await s.click(".update .btn");
        await s.until(Q.notice, Boolean);
        const block = "(() => { const b = document.querySelector('[aria-labelledby=title-topics]'); return b && { title: b.querySelector('h2').textContent, metas: [...b.querySelectorAll('.meta')].map((m) => m.innerText), via: [...b.querySelectorAll('.meta__via')].map((m) => m.innerText), pictures: b.querySelectorAll('img').length, before: [...b.parentElement.children].indexOf(b) < [...b.parentElement.children].findIndex((e) => e.matches('.contents')) }; })()";
        const seen = await s.ev(block);
        check(`${tag} "On your topics": at most two of one hashtag, each says where it comes from`, seen?.title === DE.overview.yourTopics && seen.via.length === 2 && seen.via.every((v) => v === "über #raumfahrt") && seen.metas.every((m) => m.endsWith("über #raumfahrt")) && seen.pictures === 0 && seen.before, seen);
        const via = await s.ev("window.__fedi.page().blocks.map((b) => [b.kind, b.stories.filter((x) => x.viaTag).length])");
        check(`${tag} …and nowhere else`, via.every(([kind, n]) => (kind === "topics" ? n === 2 : n === 0)), via);
        check(`${tag} …nothing from a website nobody the user follows has brought`, !(await s.ev("JSON.stringify(window.__fedi.page())")).includes("unbekannt.example"));
        check(`${tag} …no sideways scrolling, every control at least 44 px`, (await s.ev(Q.overflow)) <= 0 && (await s.ev(Q.small)).length === 0, await s.ev(Q.small));
        await s.ev("document.querySelector('[aria-labelledby=title-topics]').scrollIntoView({ block: 'center' })");
        await s.shot("block");
        await s.click("[aria-labelledby=title-topics] [aria-haspopup=menu]");
        await s.click(".menu [data-action=why]");
        await s.until(Q.dialog, Boolean);
        check(`${tag} "Why am I seeing this?": the hashtag, no stranger's post`, (await s.ev("document.querySelector('.why li').textContent")).includes("#raumfahrt") && (await s.ev("document.querySelector('.why__post')")) === null);
        await closed(s);

        await settings(s);
        const rows = await s.ev(list);
        check(`${tag} the settings: each hashtag with its reason, and all at once`, rows[0].replace(/\s+/g, " ") === "#raumfahrt 12 von 15 Meldungen gelesen in 3 Wochen" && rows[1].startsWith("#schach") && rows[2] === T.stopAll && rows.length === 3, rows);
        check(`${tag} …fits`, (await s.ev(Q.cut)).length === 0 && (await s.ev(Q.small)).length === 0, [await s.ev(Q.cut), await s.ev(Q.small)]);
        const narrowest = await s.ev("Math.min(...[...document.querySelectorAll('#settings-hashtag-list li > span')].map((e) => e.getBoundingClientRect().width))");
        check(`${tag} …with room for the names`, narrowest >= 110, narrowest);
        await s.shot("settings");
        await s.click(button("#schach nie abonnieren"));
        const never = await s.until(list, (r) => r.length === 2 && r.some((x) => x.includes(T.neverNote)));
        check(`${tag} "Never": unfollowed, and remembered with a way back`, never.length === 2 && fake.posts.includes("/api/v1/tags/schach/unfollow"), [never, fake.posts, fake.requests.slice(-5), s.errors]);
        await s.click(button("#schach wieder erlauben"));
        await s.until(list, (r) => r.length === 1);
        await s.click("#settings-hashtags");
        await s.until(`${state}.then((h) => !h.enabled && h.tags.length === 0)`, Boolean);
        check(`${tag} switched off: what the app followed is gone, what the user follows stays`, fake.state.followed.join() === "garten", fake.state.followed);
        await s.until("window.__fedi.storage.list('CACHE', 'hashtagEvidence')", (k) => k.length === 0);
        check(`${tag} …and so is what was noted`, (await s.ev("window.__fedi.storage.list('CACHE', 'hashtagEvidence')")).length === 0);
        await closed(s);
        check(`${tag} the edition on the page stays as it is`, (await s.ev(block)) !== null);
        fake.set({ timeline: Array.from({ length: 12 }, (_, k) => rawStatus(8300 + k, 0, EVENING)) });
        await s.click(".update .btn");
        await s.until(Q.update, (u) => u.state === "new", 30_000);
        const was = await s.ev("window.__fedi.page().id");
        await s.click(".update .btn");
        await s.until("window.__fedi.page()?.id ?? null", (id) => id !== null && id !== was);
        check(`${tag} …the next one does without them`, (await s.ev(block)) === null, await s.ev(block));
        reportErrors(s);
      } finally { s.close(); }
    }

    // Signing out: kept with the settings, unfollowed with them.
    for (const keep of [true, false]) {
      const fake = server({ followed: ["raumfahrt", "garten"] });
      const hashtagFollow = [hashtagState({ tags: [managedTag("raumfahrt", EVENING)], manual: ["garten"], nextEvalAt: EVENING + 24 * HOUR }), REV.hashtagFollow];
      const s = await session("hashtags-out", { seed: seedScript({ items: pool(60, EVENING), lastFetchAt: EVENING, profile: { hashtagFollow } }), route: fake.route });
      try {
        await s.click("#settings-btn");
        await s.until(visible("#settings-tab-account"), Boolean);
        await s.click("#settings-tab-account");
        await s.click("#settings-logout");
        await s.until(Q.dialog, (d) => /logout/.test(d ?? ""));
        await s.click(keep ? "#logout-keep" : "#logout-delete");
        await leaving(s.send);
        await s.click("#logout-confirm");
        await started(s.send);
        await s.until("!!document.querySelector('#login-title')", Boolean);
        const stored = await s.ev(state);
        check(`signed out, settings ${keep ? "kept: the hashtag stays, with the record of it" : "deleted: it is unfollowed first, the user's own isn't"}`, fake.state.followed.join() === (keep ? "raumfahrt,garten" : "garten") && (keep ? stored?.tags.length === 1 : stored === null), [fake.state.followed, stored]);
        reportErrors(s);
      } finally { s.close(); }
    }

    // Signed in before the app could follow: said where it is switched on.
    {
      const s = await session("hashtags-permission", { seed: `${ready()}.then((r) => window.__fedi.storage.set("SECRET", "tokenScopes", ["read"], 1).then(() => r))` });
      try {
        await settings(s);
        await s.click("#settings-hashtags");
        const allow = await s.until("document.querySelector('#settings-hashtags-allow')?.textContent ?? null", Boolean);
        check("without the permission to follow: said, with the button that asks for it", allow === DE.discover.permissionButton && (await s.ev("document.querySelector('.hashtags__problem').innerText")).includes(T.problem.permission), allow);
        await s.shot("permission");
        reportErrors(s);
      } finally { s.close(); }
    }
  },

  /** The user's region: none until a village is typed and confirmed; then a section of its own, and gone again without it. */
  async region() {
    // Stories from two of the region's villages, filed under anything; the others name none.
    const there = ["Alpbach", "Innerwald"];
    const items = pool(60, EVENING).map((i, k) => {
      const { near, ...rest } = i;
      return { ...rest, filed: { section: i.section === "region" ? "business" : (i.section ?? "world") }, ...(i.section === "region" ? { title: `${there[k % 2]}: ${i.title}`, kind: "article", video: undefined } : {}) };
    });
    const fake = server({ regionNames: ["Innerwald"] });
    const s = await session("region", { route: fake.route, seed: seedScript({ items, lastFetchAt: EVENING, region: false }) });
    try {
      await s.until(Q.order, (o) => o.length > 0);
      const names = "[...document.querySelectorAll('.tab[id^=tab-]')].map((t) => t.textContent)";
      check("no region set: no tab for one, and nobody was asked", !(await s.ev(Q.tabs)).includes("region") && fake.regionAsked.length === 0, await s.ev(Q.tabs));
      check("…home news under the country's own name", (await s.ev(names))[1] === "Deutschland", await s.ev(names));
      await s.click("#settings-btn");
      await s.until(Q.dialog, Boolean);
      await s.click("#settings-tab-sources");
      await s.click("#settings-region");
      check("settings: no outlets of a region to choose, without one", await s.ev("document.querySelector('.region-outlets').offsetParent === null"));
      await s.ev("(() => { document.querySelector('#settings-region-town').value = 'Alpbach'; return 0; })()");
      await s.click("#settings-region-search");
      const found = await s.until("[...document.querySelectorAll('.region-picker .places .btn')].map((b) => b.textContent)", (l) => l.length > 0);
      check("a village: what was found, with its region", found.join() === "Alpbach, Bezirk Kufstein, Österreich (Region: Tirol)", found);
      await s.shot("found");
      await s.click(".region-picker .places .btn");
      check("confirmed: said, with the region it means", (await s.until("document.querySelector('.region-now')?.textContent ?? ''", Boolean)).startsWith("Tirol (Alpbach)") && (await s.until("document.querySelector('#settings-region-note').textContent", (t) => t === DE.region.saved)) === DE.region.saved, [await s.ev("document.querySelector('.region-now')?.textContent"), await s.ev("document.querySelector('#settings-region-note').textContent")]);
      check("…and now there are outlets of the region to choose", await s.ev("document.querySelector('.region-outlets').offsetParent !== null"));
      check("one search, three questions for its places", fake.regionAsked.join() === "search,places,places,places", fake.regionAsked);
      check("nothing is cut off or too small", (await s.ev(Q.cut)).length === 0 && (await s.ev(Q.small)).length === 0, [await s.ev(Q.cut), await s.ev(Q.small)]);
      await s.shot("set");
      await s.key("Escape");
      check("the settings say which it is", (await s.until("document.querySelector('#settings-region').closest('.set').textContent", (t) => t.includes("Tirol"))).includes("Tirol (Alpbach)"));
      await s.key("Escape");
      const tabs = await s.until(Q.tabs, (t) => t.includes("region"), 30_000);
      check("closed: a new edition with the section", tabs.includes("region"), tabs);
      await s.click("#tab-region");
      const titles = await s.until(Q.order, (o) => o.length > 0);
      check("…every story of it names one of its places", titles.length >= 3 && titles.every((t) => there.some((p) => t.includes(p))), titles);
      await s.shot("section");
      await reload(s.send);
      await s.until(Q.tabs, (t) => t.length > 0);
      check("opened again: the section is there, and nobody was asked", (await s.ev(Q.tabs)).includes("region") && fake.regionAsked.length === 4, fake.regionAsked);
      await s.click("#settings-btn");
      await s.until(Q.dialog, Boolean);
      await s.click("#settings-tab-sources");
      await s.click("#settings-region");
      await s.click("#settings-region-clear");
      await s.until("document.querySelector('.region-now')?.textContent ?? 'x'", (t) => t === "");
      check("removed: nothing about it is kept", (await s.ev("window.__fedi.storage.list('PROFILE')")).every((k) => k !== "homeRegion") && !(await s.ev("window.__fedi.storage.list('CACHE')")).includes("regionPlaces"));
      await s.key("Escape");
      await s.key("Escape");
      check("…and the section is gone", !(await s.until(Q.tabs, (t) => !t.includes("region"), 30_000)).includes("region"));
      check("asked nobody again", fake.regionAsked.length === 4, fake.regionAsked);
      reportErrors(s);
    } finally { s.close(); }
  },

  /** A region is set, and its section isn't there: the page says why, and no text has a token left — the lookup failed, the places come with a later refresh, too few stories. */
  async regionLate() {
    const there = ["Alpbach", "Innerwald"];
    const news = (count) => {
      let left = count;
      return pool(60, EVENING).map((i) => {
        const { near, ...rest } = i;
        const local = i.section === "region" && i.kind === "article" && left-- > 0;
        return { ...rest, filed: { section: i.section === "region" ? "business" : (i.section ?? "world") }, ...(local ? { title: `${there[left % 2]}: ${i.title}`, popularity: 0, score: 0 } : {}) };
      });
    };
    const set = async (s) => {
      await s.click("#settings-btn");
      await s.until(Q.dialog, Boolean);
      await s.click("#settings-tab-sources");
      await s.click("#settings-region");
      await s.ev("(() => { document.querySelector('#settings-region-town').value = 'Alpbach'; return 0; })()");
      await s.click("#settings-region-search");
      await s.until("document.querySelectorAll('.region-picker .places .btn').length", Boolean);
      await s.click(".region-picker .places .btn");
    };
    const close = async (s) => {
      await s.key("Escape");
      await s.key("Escape");
      await s.until(Q.dialog, (d) => d === null);
    };
    const filled = (form, more = {}) => Object.entries({ count: "3", ...more }).reduce((t, [k, v]) => t.replace(`{${k}}`, v), form);

    {
      // Wikidata is down. The names come with a refresh of the news in another tab, or the background.
      const fake = server({ regionNames: ["Innerwald"], wikidataStatus: 503, settings: (c) => { c.region.gazetteer.retryAfterMs = 0; } });
      const s = await session("region-later", { route: fake.route, seed: seedScript({ items: news(20), lastFetchAt: EVENING, region: false }) });
      try {
        await s.until(Q.order, (o) => o.length > 0);
        await set(s);
        check("the lookup failed: said in the window", (await s.until("document.querySelector('#settings-region-note').textContent", (t) => t === DE.region.savedLater)) === DE.region.savedLater);
        check("…with what it takes for a section", (await s.ev("document.querySelector('.region-now .hint')?.textContent")) === filled(DE.region.sectionFrom.other), await s.ev("document.querySelector('.region-now')?.textContent"));
        check("…nothing cut off or too small, no token left", (await s.ev(Q.cut)).length === 0 && (await s.ev(Q.small)).length === 0 && (await s.ev(Q.raw)).length === 0, [await s.ev(Q.cut), await s.ev(Q.small), await s.ev(Q.raw)]);
        await s.shot("window");
        await close(s);
        const later = await s.until(Q.notice, Boolean);
        const { onPage } = DE.region;
        const dictionary = (await s.ev(Q.tabs)).includes("region");
        check("the settings closed: the page says that the region is still being set up", later === onPage.waiting && !dictionary, [later, await s.ev(Q.tabs)]);
        check("…no token left", (await s.ev(Q.raw)).length === 0 && (await s.ev("document.querySelector('.contents__go').textContent")) === "Weiter: Deutschland", await s.ev(Q.raw));
        await s.shot("later");
        await s.click("#tab-world");
        check("…and says it on the next view as well", (await s.ev(Q.notice)) === onPage.waiting);
        await reload(s.send);
        await s.until(Q.order, (o) => o.length > 0);
        check("…and after a reload: nothing else on the page would explain the missing section", (await s.until(Q.notice, Boolean)) === onPage.waiting && !(await s.ev(Q.tabs)).includes("region"), await s.ev(Q.notice));
        await s.click("#tab-overview");
        const before = JSON.stringify(await s.ev(Q.order));
        await s.ev(`Promise.all([window.__fedi.storage.set("CACHE", "regionPlaces", { subject: "2763586", value: { region: 42880, names: [["Tirol", 42880, 0], ["Alpbach", 660585, 0], ["Innerwald", 900000, 0]] }, fetchedAt: Date.now(), triedAt: Date.now(), failed: false }, 1), window.__fedi.storage.set("CACHE", "editionOutdated", true, 1)]).then(() => { new BroadcastChannel("fedi-news:wall").postMessage({ type: "region" }); return 1; })`);
        check("they come with somebody else's refresh: offered, the page stands still", (await s.until(Q.notice, (n) => n === onPage.ready)) === onPage.ready && JSON.stringify(await s.ev(Q.order)) === before, await s.ev(Q.notice));
        await s.click(".notice__action");
        const tabs = await s.until(Q.tabs, (t) => t.includes("region"));
        // The notice goes a moment after the edition is there: what is still to be said is read from storage first.
        const said = await s.until(Q.notice, (n) => n === null);
        check("…pressed: the section, and nothing more to say", tabs.includes("region") && said === null, [tabs, said]);
        check("…with the keyboard at the new edition", (await s.ev("document.activeElement?.id")) === "view-overview", await s.ev("document.activeElement?.id"));
        reportErrors(s);
      } finally { s.close(); }
    }

    for (const [width, height, simple] of [[1366, 768, false], [390, 844, true]]) {
      const tag = `[${width}${simple ? ", simple mode" : ""}]`;
      const s = await session("region-few", { width, height, route: server({ regionNames: ["Innerwald"] }).route, seed: seedScript({ items: news(2), lastFetchAt: EVENING, region: false, profile: { simpleMode: [simple, 1] } }) });
      try {
        await s.until(Q.order, (o) => o.length > 0);
        if (simple) {
          await s.click("#settings-btn");
          await s.until(Q.dialog, Boolean);
          await s.click("#settings-all");
          await s.key("Escape");
          await s.until(Q.dialog, (d) => d === null);
          // The setup has the same picker; here through the message a refresh sends.
          await s.ev(`Promise.all([window.__fedi.storage.set("PROFILE", "homeRegion", { place: "Alpbach", name: "Tirol", country: "DE", id: 2763586 }, 1), window.__fedi.storage.set("CACHE", "regionPlaces", { subject: "2763586", value: { region: 42880, names: [["Alpbach", 660585, 0], ["Innerwald", 900000, 0]] }, fetchedAt: Date.now(), triedAt: Date.now(), failed: false }, 1), window.__fedi.storage.set("CACHE", "editionOutdated", true, 1)]).then(() => { new BroadcastChannel("fedi-news:wall").postMessage({ type: "region" }); return 1; })`);
          await s.until(Q.notice, (n) => n === DE.region.onPage.ready);
          await s.click(".notice__action");
        } else {
          await set(s);
          await s.until("document.querySelector('#settings-region-note').textContent", (t) => t === DE.region.saved);
          await close(s);
        }
        const few = filled(DE.region.onPage.few.other, { region: "Tirol" });
        const said = await s.until("document.querySelector('.notice__text p')?.textContent ?? null", (n) => n === few);
        check(`${tag} two stories from there: no section, and the page says what is missing`, said === few && !(await s.ev(Q.tabs)).includes("region"), [said, await s.ev(Q.tabs)]);
        const help = await s.ev("(() => { const h = document.querySelector('.notice__helper'); return { hidden: h.hidden, text: h.querySelector('p').textContent, button: h.querySelector('button').textContent }; })()");
        check(`${tag} …and what helps`, help.hidden === simple && help.text === DE.region.onPage.fewHelp && help.button === DE.settings.findSources, help);
        check(`${tag} …it fits, no token left`, (await s.ev(Q.overflow)) <= 0 && (await s.ev(Q.cut)).every((c) => c.startsWith("contents__first")) && (await s.ev(Q.raw)).length === 0, [await s.ev(Q.cut), await s.ev(Q.raw)]);
        await s.shot("few");
        await s.click("#tab-world");
        check(`${tag} …and gone with the next step`, (await s.ev(Q.notice)) === null, await s.ev(Q.notice));
        // Once per edition. It used to come a moment after the stories: wait for longer than that.
        const again = async (what) => {
          await reload(s.send);
          await s.until(Q.order, (o) => o.length > 0);
          await sleep(1500);
          check(`${tag} …${what}`, (await s.ev(Q.notice)) === null && !(await s.ev(Q.tabs)).includes("region"), await s.ev(Q.notice));
        };
        await again("a reload or a new tab doesn't say it again");
        await again("nor the next one");
        // The edition after it is another one: once more, and that was that.
        const id = await s.ev("window.__fedi.page().id");
        await s.ev(`window.__fedi.storage.set("CACHE", "editionOutdated", true, 1).then(() => 1)`);
        await reload(s.send);
        const next = await s.until("window.__fedi.page()?.id ?? null", (v) => v !== null && v !== id);
        check(`${tag} …the next edition does`, next !== id && (await s.until("document.querySelector('.notice__text p')?.textContent ?? null", (n) => n === few)) === few, await s.ev(Q.notice));
        await again("once, too");
        if (!simple) {
          await s.click("#settings-btn");
          await s.until(Q.dialog, Boolean);
          await s.click("#settings-tab-sources");
          await s.click("#settings-region");
          check(`${tag} …the region's window in the settings always says what it takes`, (await s.until("document.querySelector('.region-now .hint')?.textContent ?? null", Boolean)) === filled(DE.region.sectionFrom.other), await s.ev("document.querySelector('.region-now')?.textContent"));
          await close(s);
        }
        reportErrors(s);
      } finally { s.close(); }
    }
  },

  /** No text ever shows a "{token}" nobody filled in, whatever is known of the user's country: every view, the settings, the setup, the explanation, past editions. */
  async tokens() {
    const weather = { name: "Bern", region: "Kanton Bern, Schweiz", lat: 46.9, lon: 7.4 };
    const region = { place: "Alpbach", name: "Tirol", country: "AT", id: 2763586 };
    const without = (key) => `window.__fedi.storage.get("CACHE", "edition", ${REV.edition}).then((e) => { ${key}; return window.__fedi.storage.set("CACHE", "edition", e, ${REV.edition}); }).then(() => 1)`;
    const cases = [
      ["neither weather nor region", {}, null, "Deutschland"],
      ["only the weather", { weatherPlace: [weather, 1] }, null, "Schweiz"],
      ["only a region", { homeRegion: [region, 1] }, null, "Österreich"],
      ["both", { weatherPlace: [weather, 1], homeRegion: [region, 1] }, null, "Österreich"],
      ["the English page", { uiLocale: ["en-US", 1], homeRegion: [region, 1] }, null, "Austria"],
      ["an edition from before the country was known", {}, without("delete e.page.country; delete e.edition.country"), DE.view.homeNews],
      ["an edition with a country nobody has a name for", {}, without('e.page.country = "QQ"'), DE.view.homeNews],
    ];
    for (const [what, profile, change, called] of cases) {
      const past = change !== null;
      const s = await session("tokens", { route: server({ regionNames: ["Innerwald"] }).route, seed: seedScript({ items: pool(60, EVENING), lastFetchAt: EVENING, region: false, profile: { explainRanking: [past, 1], ...profile } }) });
      try {
        await s.until(Q.order, (o) => o.length > 0);
        if (change) {
          await s.ev(change);
          // The same page once more, as an edition of the day before.
          await s.ev(`window.__fedi.storage.get("CACHE", "edition", ${REV.edition}).then((e) => window.__fedi.storage.set("CACHE", "pastEditions", [{ ...e.page, id: "before", composedAt: e.page.composedAt - ${24 * HOUR} }], ${REV.pastEditions})).then(() => 1)`);
          await reload(s.send);
          await s.until(Q.order, (o) => o.length > 0);
        }
        const raw = {};
        const look = async (where) => {
          const found = [...(await s.ev(Q.raw)), ...((await s.ev(ELSEWHERE)) ?? [])];
          if (found.length > 0) raw[where] = found;
        };
        await look("overview");
        const said = await s.ev("[document.querySelector('#tab-national').textContent, document.querySelector('.contents li[data-view=national] b').textContent, document.querySelector('.contents__go').textContent]");
        const button = goTo(called, strings(profile.uiLocale ? "en-US" : "de-DE"));
        check(`${what}: tab, contents and the button below them say "${called}"`, said.join("|") === [called, called, button].join("|"), said);
        for (const tab of await s.ev(Q.tabs)) {
          await s.click(`#tab-${tab}`);
          await look(`view ${tab}`);
          if (tab === "national") check(`${what}: …and so does its end`, (await s.ev("document.querySelector('.view:not([hidden]) .end__title').textContent")).includes(called));
        }
        // Read through, "Next" by "Next": the button in the contents goes on to other sections.
        await s.click("#tab-overview");
        for (const tab of (await s.ev(Q.tabs)).slice(1)) {
          await s.click("#tab-overview");
          await s.click(".view:not([hidden]) .contents__go");
          await look(`contents before ${tab}`);
          await s.click(".view:not([hidden]) .end .btn");
          await look(`after ${tab}`);
        }
        if (past) {
          await s.click("#tab-national");
          await s.click(".view:not([hidden]) .story [aria-haspopup=menu]");
          await s.click(".menu [data-action=why]");
          await s.until("(document.querySelector('#why-dialog .rank')?.innerText ?? '').length > 200", Boolean);
          await look("the explanation");
          await s.key("Escape");
          await s.until(Q.dialog, (d) => d === null);
          await s.click(".when");
          await s.until("document.querySelectorAll('.editions button').length", (n) => n > 1);
          await look("the list of editions");
          await s.ev("[...document.querySelectorAll('.editions button')].at(-1).click()");
          await s.until(Q.notice, (n) => (n ?? "").includes("gestern"));
          await look("a past edition");
          check(`${what}: a past edition, too`, (await s.ev("document.querySelector('#tab-national').textContent")) === called, await s.ev("document.querySelector('#tab-national').textContent"));
          await s.click(".notice__action");
          await s.until(Q.notice, (n) => !(n ?? "").includes("gestern"));
        }
        await s.click("#settings-btn");
        await s.until(Q.dialog, Boolean);
        await look("the settings");
        await s.click("#settings-region");
        await s.ev("(() => { document.querySelector('#settings-region-town').value = 'Alpbach'; return 0; })()");
        await s.click("#settings-region-search");
        await s.until("document.querySelectorAll('.region-picker .places .btn').length", Boolean);
        await look("the region's window");
        await s.key("Escape");
        await s.click("#settings-primary");
        await look("the window with the main sources");
        await s.key("Escape");
        await s.until("document.querySelectorAll('dialog[open]').length", (n) => n === 1);
        await s.click("#settings-tab-simple");
        await s.click("#settings-setup");
        await s.until("!!document.querySelector('#setup')", Boolean);
        for (let i = 0; i < 12 && (await s.ev("!!document.querySelector('#setup [data-next]')")); i++) {
          await look(`the setup, step ${i + 1}`);
          await s.click("#setup [data-next]");
        }
        await look("the setup, at its end");
        check(`${what}: no text with a token nobody filled in`, Object.keys(raw).length === 0, raw);
        reportErrors(s);
      } finally { s.close(); }
    }
  },

  /** Satire: an outlet nobody marked, by the shipped data; then one marked in the settings, and the mark taken off again. */
  async satire() {
    {
      // First start of an account that follows a satire outlet among others. Its posts are the best loved, its card says "Blogger", its pages can't be read.
      const jokes = ["Regierung schafft Montage ab", "Bahn meldet pünktlichen Zug", "Forscher finden Ende des Regenbogens"];
      const funny = (id, title) => {
        const s = rawStatus(id, 2 + (9100 - id), EVENING);
        return { ...s, favourites_count: 900, reblogs_count: 400, account: { ...s.account, id: "7", acct: "derpostillon@mastodon.social", display_name: "Der Postillon 📯" }, card: { ...s.card, url: `https://www.der-postillon.com/2026/12/meldung-${id}.html`, title, provider_name: "Blogger" } };
      };
      const fake = server({ timeline: [...jokes.map((t, i) => funny(9100 - i, t)), ...Array.from({ length: 36 }, (_, k) => rawStatus(9000 - k, 8 + 9 * k, EVENING))] });
      const s = await session("satire-unmarked", { height: 650, seed: seedScript({ region: false }), route: fake.route });
      try {
        await s.until(Q.order, (o) => o.length > 0, 30_000);
        const views = await s.ev(Q.tabs);
        const seen = {};
        for (const v of views) {
          await s.click(`#tab-${v}`);
          seen[v] = await s.ev("[...document.querySelectorAll('.view:not([hidden]) .story')].map((x) => ({ title: x.querySelector('.title').textContent, flag: x.querySelector('.meta__flag')?.textContent ?? null, from: x.querySelector('.meta__src')?.textContent ?? null, large: x.matches('.lead') || !!x.closest('.lead') }))");
          if (v === "more" || v === "overview") await s.shot(v);
        }
        const found = Object.entries(seen).flatMap(([v, l]) => l.filter((x) => jokes.includes(x.title)).map((x) => ({ v, ...x })));
        check("a satire outlet nobody marked: its stories are there, and each says \"Satire\"", found.length > 0 && found.every((x) => x.flag === DE.story.flag.satire), found);
        check("…under \"More news\" only, none large", found.every((x) => x.v === "more" && !x.large), found);
        check("…the overview has other stories, and a big one", seen.overview.length > 3 && seen.overview.some((x) => x.large) && !seen.overview.some((x) => jokes.includes(x.title)), seen.overview.map((x) => x.title));
        check("…and it goes by its name, not its software's", found.every((x) => x.from === "Der Postillon"), found.map((x) => x.from));
        await s.click("#settings-btn");
        await s.until(Q.dialog, Boolean);
        await s.click("#settings-tab-sources");
        check("the settings have it ticked already", (await s.until("document.querySelector('#settings-primary').closest('.set').textContent", Boolean)).includes("Der Postillon"));
        await s.click("#settings-primary");
        const was = await s.ev("window.__fedi.page().id");
        await s.ev("[...document.querySelectorAll('.satire-outlets .check')].find((l) => l.textContent === 'Der Postillon').querySelector('input').click()");
        await s.key("Escape");
        await s.key("Escape");
        await s.until("window.__fedi.page()?.id ?? null", (id) => id !== null && id !== was, 30_000);
        const after = (await s.ev("window.__fedi.page().blocks.flatMap((b) => b.stories.map((x) => ({ block: b.kind, title: x.title, satire: x.flags?.satire === true })))")).filter((x) => jokes.includes(x.title));
        check("unticked, \"this is no satire\": stories like any other, whatever the data says", after.length > 0 && after.every((x) => !x.satire), after);
        reportErrors(s);
      } finally { s.close(); }
    }
    const s = await session("satire", { seed: seedScript({ items: pool(60, EVENING), lastFetchAt: EVENING }) });
    try {
      const source = await s.until("document.querySelector('.view:not([hidden]) .lead .meta__src')?.textContent ?? null", Boolean);
      const mark = async () => {
        const was = await s.ev("window.__fedi.page().id");
        await s.click("#settings-btn");
        await s.until(Q.dialog, Boolean);
        await s.click("#settings-tab-sources");
        await s.click("#settings-primary");
        await s.until("!!document.querySelector('.satire-outlets .checks')", Boolean);
        await s.ev("(document.querySelector('.satire-outlets').scrollIntoView(), 0)");
        await s.shot("pick");
        await s.ev(`[...document.querySelectorAll(".satire-outlets .check")].find((l) => l.textContent === ${JSON.stringify(source)}).querySelector("input").click()`);
        const fits = [await s.ev(Q.cut), await s.ev(Q.small)];
        await s.key("Escape");
        const said = await s.until("document.querySelector('#settings-primary').closest('.set').textContent", Boolean);
        await s.key("Escape");
        await s.until("window.__fedi.page()?.id ?? null", (id) => id !== null && id !== was, 30_000);
        return { fits, said };
      };
      const stories = "window.__fedi.page().blocks.flatMap((b) => b.stories.map((x) => ({ block: b.kind, outlet: x.outlet, satire: x.flags?.satire === true, lead: b.lead === x.url })))";
      const { fits, said } = await mark();
      check("marked in the settings: said there, nothing cut off or too small", said.includes(source) && fits.every((l) => l.length === 0), [said, fits]);
      const after = (await s.ev(stories)).filter((x) => x.outlet === source);
      check("…all its stories bear the mark, at once", after.length > 0 && after.every((x) => x.satire), after);
      check("…none is on the overview, none is a big picture", after.every((x) => x.block !== "briefing" && !x.lead), after);
      await mark();
      const again = (await s.ev(stories)).filter((x) => x.outlet === source);
      check("the mark taken off: stories like any other", again.length > 0 && again.every((x) => !x.satire) && again.some((x) => x.block === "briefing"), again);
      reportErrors(s);
    } finally { s.close(); }
  },

  /** Settings: simple mode, looks, sources, hidden websites; saved stories; a rebuild; signing out. */
  async settings() {
    const fake = server({ timeline: Array.from({ length: 40 }, (_, k) => rawStatus(9000 + k, 5 + 9 * k, EVENING)) });
    const s = await session("settings", { seed: seedScript({ items: pool(60, EVENING), lastFetchAt: EVENING, profile: { helperName: ["Anna", 1], simpleMode: [true, 1], blockedOutlets: [["outlet9.example"], 1] } }), route: fake.route });
    const visible = (sel) => `(document.querySelector(${JSON.stringify(sel)})?.offsetParent ?? null) !== null`;
    try {
      check("simple mode: no sources, no interests at the top", !(await s.ev(visible("#discover-btn"))) && !(await s.ev(visible("#interests-btn"))) && (await s.ev(visible("#saved-btn"))));
      await s.click(".item [aria-haspopup=menu]");
      check("…and a shorter menu", (await s.ev("[...document.querySelectorAll('.menu button')].map((b) => b.dataset.action).join()")) === "less,block,why");
      await s.click(".menu [data-action=why]");
      await s.until(Q.dialog, Boolean);
      check("\"Why am I seeing this?\" answers", (await s.ev("document.querySelectorAll('.why li').length")) >= 2 && (await s.ev("document.querySelector('.why__post').textContent")) === DE.why.showPost);
      await s.shot("why");
      await s.key("Escape");
      await s.click("#settings-btn");
      await s.until(Q.dialog, Boolean);
      check("settings: text size and look — all of them behind one button", (await s.ev(visible("#settings-all"))) && !(await s.ev(visible("#settings-hours"))) && (await s.ev("document.querySelector('#settings-short').textContent")).includes(DE.settings.all) && (await s.ev(ELSEWHERE)) === null, await s.ev(ELSEWHERE));
      await s.shot("simple");
      const size = () => s.ev("parseFloat(getComputedStyle(document.documentElement).fontSize)");
      check("normal text is the default", (await size()) === 16, await size());
      await s.click("input[name=settings-short-size][value=xlarge]");
      check("very large, at once", (await size()) === 20);
      await s.click("input[name=settings-short-theme][value=dark]");
      check("dark, at once", (await s.ev("getComputedStyle(document.body).backgroundColor")) === "rgb(17, 19, 22)");
      await s.click("input[name=settings-short-size][value=normal]");
      await s.click("input[name=settings-short-theme][value=light]");
      await s.click("#settings-all");
      const pages = await s.ev("[...document.querySelectorAll('.sets__nav button')].map((b) => b.textContent)");
      check("\"All settings\": seven short pages", JSON.stringify(pages) === JSON.stringify(Object.values(DE.settings.groups)), pages);
      await s.key("ArrowDown");
      check("…the arrow keys move between them", (await s.ev("document.activeElement.id")) === "settings-tab-news" && (await s.ev(visible("#settings-hours"))) && !(await s.ev(visible("#settings-language"))));
      await s.click("#settings-tab-sources");
      await s.shot("helper");
      check("the hidden website is listed", (await s.ev("document.querySelector('#settings-hidden').textContent")).includes("Landbote") || (await s.ev("document.querySelector('#settings-hidden').textContent")).includes("Outlet9"));
      await s.click("#settings-hidden button");
      check("…and can be shown again", (await s.until("window.__fedi.storage.get('PROFILE', 'blockedOutlets', 1)", (b) => b.length === 0)).length === 0);
      await s.click("#settings-primary");
      await s.until(Q.dialog, (d) => /pick/.test(d ?? ""));
      check("main sources: the outlets of the news, by name", (await s.ev("[...document.querySelectorAll('#pick-dialog .check')].map((c) => c.textContent)")).includes("Weltspiegel"));
      for (const n of [1, 2, 3]) await s.click(`#pick-dialog .check:nth-child(${n}) input`);
      check("…three at most", (await s.ev("document.querySelectorAll('#pick-dialog input:disabled').length")) > 0);
      check("…stored in the order chosen, and the setup step with them", (await s.until("window.__fedi.storage.get('PROFILE', 'primarySources', 1)", (p) => p?.length === 3))?.length === 3 && (await s.until("window.__fedi.storage.get('PROFILE', 'setupState', 5)", (v) => v?.steps.primarySources === "done"))?.steps.primarySources === "done");
      await s.click("#pick-done");
      check("…and named in the settings, which are still open", (await s.until("document.querySelector('#settings-page-sources .set__value').textContent", (t) => t.split(",").length === 3)).split(",").length === 3 && /settings/.test(await s.ev(Q.dialog)));
      await s.click("#settings-tab-simple");
      await s.click("#settings-simple");
      await s.until("window.__fedi.storage.get('PROFILE', 'simpleMode', 1)", (v) => v === false);
      await s.key("Escape");
      await s.until(Q.dialog, (d) => d === null);
      check("simple mode off: everything is back at the top", await s.until(visible("#discover-btn"), Boolean));

      await s.click(".item .save");
      await s.until("window.__fedi.storage.get('PROFILE', 'savedStories', 1)", (l) => l?.length === 1);
      check("the first story saved: where to find it", (await s.ev("document.querySelector('.toast p').textContent")) === DE.toast.firstSaved);
      await s.click(".lead .title a");
      await sleep(300);
      await s.click("#saved-btn");
      await s.until(Q.dialog, Boolean);
      check("\"Saved\" lists it", (await s.ev("document.querySelectorAll('#saved-panel-saved .rows li').length")) === 1);
      await s.shot("saved");
      await s.click("#saved-tab-read");
      check("\"Recently read\" lists what was opened, by day", (await s.ev("document.querySelectorAll('#saved-panel-read .rows li').length")) === 1 && (await s.ev(visible("#saved-panel-read .rows"))) && (await s.ev("document.querySelector('#saved-panel-read .day').textContent")) === DE.saved.today);
      await s.shot("read");
      await s.click("#saved-tab-saved");
      const removed = await s.ev("document.querySelector('#saved-panel-saved .rows__main').textContent");
      await s.click("#saved-panel-saved .act");
      await s.until("document.querySelectorAll('#saved-panel-saved .rows li').length", (n) => n === 0);
      await s.click(".toast button");
      check("…removed, and brought back with Undo, on the page too", (await s.until("document.querySelector('#saved-panel-saved .rows__main')?.textContent", Boolean)) === removed && (await s.ev("document.querySelectorAll('.is-saved').length")) === 1);
      await s.click("#saved-panel-saved .act");
      check("…removed again, on the page too", (await s.until("document.querySelectorAll('#saved-panel-saved .rows li').length", (n) => n === 0)) === 0 && (await s.ev("document.querySelectorAll('.is-saved').length")) === 0);
      await s.key("Escape");

      await s.ev(`window.__fedi.storage.set("PROFILE", "topics:tree", ${JSON.stringify(TOPICS)}, 3)`);
      const lists = "[...document.querySelectorAll('#interests-dialog section')].map((s) => s.querySelector('h3').textContent + ': ' + [...s.querySelectorAll('li')].map((l) => l.dataset.topic + ' ' + l.querySelector('output').textContent).join(', '))";
      const topic = (id) => s.ev(`window.__fedi.tree().then((t) => [t[${JSON.stringify(id)}].interest, t[${JSON.stringify(id)}].locked].join())`);
      await s.click("#interests-btn");
      await s.until(Q.dialog, Boolean);
      const [chosen, learned, more] = await s.ev(lists);
      check("interests: what was chosen, then what was learned, the strongest first", chosen === "Von Ihnen gewählt: wissenschaft Viel mehr, promis Ausgeblendet" && learned.startsWith("Aus dem, was Sie lesen: raumfahrt Mehr, klimawandel Mehr, fußball-bundesliga Weniger") && !more, [chosen, learned, more]);
      await s.shot("interests");
      await s.click("[data-topic=raumfahrt] .step button:last-child");
      await s.until("window.__fedi.tree().then((t) => t.raumfahrt.locked)", Boolean);
      check("…a step more is stored, and holds from now on", (await topic("raumfahrt")) === "1,true" && (await s.ev(lists))[1].includes("raumfahrt Viel mehr"));
      await s.click("[data-topic=promis] .act");
      await s.until("window.__fedi.tree().then((t) => t.promis.locked)", (v) => v === false);
      check("…\"Reset\" hands the topic back to learning", (await topic("promis")) === "0,false" && (await s.ev(lists))[0].includes("promis Normal"));
      await s.ev("(() => { const i = document.querySelector('#interests-search'); i.value = 'VERK'; i.dispatchEvent(new Event('input')); return 0; })()");
      check("…the search finds every topic", JSON.stringify(await s.ev(lists)) === JSON.stringify(["Weitere Themen: verkehr Normal"]), await s.ev(lists));
      await s.key("Escape");
      await s.until(Q.dialog, (d) => d === null);

      const old = await s.ev(Q.order);
      await s.click("#settings-btn");
      await s.until(visible("#settings-tab-news"), Boolean);
      await s.ev("(() => { const i = document.querySelector('#settings-hours'); i.value = '12'; i.dispatchEvent(new Event('change')); return 0; })()");
      await s.key("Escape");
      const rebuilt = await s.until(Q.order, (o) => o.length > 0 && o.every((t) => t.startsWith("Fresh")), 40_000);
      check("another time span: a new pool and a new edition when Settings closes", rebuilt.length > 0 && rebuilt[0] !== old[0], rebuilt);
      check("…no edition of the old feed is left", (await s.ev(`window.__fedi.storage.get('CACHE', 'pastEditions', ${REV.pastEditions})`)) === null);

      await s.click("#settings-btn");
      await s.until(visible("#settings-tab-account"), Boolean);
      await s.click("#settings-tab-account");
      await s.click("#settings-logout");
      await s.until(Q.dialog, (d) => /logout/.test(d ?? ""));
      await s.shot("logout");
      await leaving(s.send);
      await s.click("#logout-confirm");
      await started(s.send);
      check("signed out: the sign-in page, editions and reading history gone, settings kept", (await s.until("!!document.querySelector('#login-title')", Boolean)) && (await s.ev("window.__fedi.storage.list('CACHE')")).length === 0 && (await s.ev("window.__fedi.storage.list('PROFILE')")).includes("primarySources"), [await s.ev("document.querySelector('#app').innerText.slice(0, 80)"), await s.ev("window.__fedi.storage.list('CACHE')"), await s.ev("window.__fedi.storage.list('PROFILE')")]);
      await s.shot("login");
      reportErrors(s);
    } finally { s.close(); }
  },
};

for (const [name, run] of Object.entries(scenarios)) {
  if (only.length && !only.includes(name)) continue;
  console.log(`\n# ${name}`);
  try {
    await run();
  } catch (err) {
    check(`${name} ran`, false, String(err?.stack ?? err).slice(0, 400));
  }
}
console.log(`\n${failed ? `${failed} check(s) FAILED, ${passed} passed` : `all ${passed} checks passed`} — screenshots in ${outDir}`);
process.exit(failed ? 1 : 0);

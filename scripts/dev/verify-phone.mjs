/**
 * Browser check of the Android app's layout and of what a phone does to it, in the app's own
 * bundle on a stand-in for its bridge (android-page.mjs), in headless Chrome with touch: upright
 * and sideways, with a camera cut-out and system bars, on tablets, turned round, in every text
 * size. It fails if anything hangs over the edge, stands under the cut-out or a bar, is too small
 * for a finger, if the lines at the top eat a short screen, or a window's buttons can't be reached.
 *
 *   npm run build && node scripts/build-android.mjs
 *   node --experimental-websocket scripts/dev/verify-phone.mjs [outDir]
 *
 * One line per check; exits non-zero if any failed. Pictures land in outDir.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { phone } from "./android-page.mjs";
import { sleep } from "./cdp.mjs";
import { HOUR, REV, TOPICS, item, manyTabs, pool, rawStatus, server } from "./front-page.fixtures.mjs";
import { parseForecast } from "../../public/dist/startpage/weather/OpenMeteoProvider.js";

const outDir = process.argv[2] ?? join(tmpdir(), "fedi-phone");
mkdirSync(outDir, { recursive: true });
const NOW = new Date(2026, 11, 27, 17, 5).getTime();
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const report = parseForecast(JSON.parse(read("scripts/fixtures/startpage/open-meteo.week.json")));
const ARTICLE = read("scripts/fixtures/reader/article.html");

/** The lines at the top may take this share of the height. */
const CHROME_SHORT = 0.15;
const CHROME_TALL = 0.18;
const FINGER = 43.5;

let failed = 0;
let passed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${!cond && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 900)}` : ""}`);
  cond ? passed++ : failed++;
}

const PHONES = [
  { name: "sideways, three buttons right", width: 800, height: 360, insets: { top: 24, right: 48 } },
  { name: "sideways, camera left", width: 915, height: 412, insets: { top: 24, left: 48, bottom: 21 } },
  { name: "sideways, small, camera left", width: 740, height: 360, insets: { left: 44, bottom: 21 } },
  { name: "upright", width: 360, height: 800, insets: { top: 40, bottom: 24 } },
  { name: "upright, large", width: 412, height: 915, insets: { top: 48, bottom: 24 } },
  { name: "small tablet upright", width: 600, height: 960, insets: { top: 24, bottom: 24 } },
  { name: "tablet upright", width: 800, height: 1280, insets: { top: 24, bottom: 24 } },
  { name: "tablet sideways", width: 1280, height: 800, insets: { top: 24, bottom: 24 } },
];
const PROFILE = {
  weatherPlace: [{ name: "Köln", region: "Nordrhein-Westfalen, Deutschland", lat: 50.9, lon: 7 }, 1],
  "topics:tree": [TOPICS, 3],
};
const CACHE = { weather: [{ subject: "50.9,7", value: report, fetchedAt: NOW - HOUR, triedAt: NOW, failed: false }, REV.weather] };

async function start(over) {
  const base = server({ timeline: [] });
  const s = await phone({
    now: NOW, items: pool(60, NOW), cache: CACHE, ...over, profile: { ...PROFILE, ...over.profile },
    route: over.route ?? (async (req) => (/^outlet\d\.example$/.test(new URL(req.url).host) ? { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" }, body: ARTICLE } : base.route(req))),
  });
  await s.until("!!document.querySelector('.beside__weather:not([hidden])')");
  return s;
}

/**
 * What is wrong with what can be seen in `root`: words, pictures and buttons outside the safe area
 * or the window, buttons too small for a finger or covered. In a list that can be pushed along
 * sideways, only what stands in its window counts.
 */
const faults = (root, { width, height, insets: { top = 0, right = 0, bottom = 0, left = 0 } }) => `(() => {
  const area = { left: ${left} - 1, right: ${width} - ${right} + 1, top: ${top} - 1, bottom: ${height} - ${bottom} + 1 };
  const root = document.querySelector(${JSON.stringify(root)});
  const out = [];
  const name = (e) => (e.id ? "#" + e.id : e.className?.baseVal ?? e.className ?? "") + " " + (e.getAttribute?.("aria-label") ?? e.textContent ?? "").trim().slice(0, 24);
  // The screen's own size: a phone's window grows with what hangs over its edge, and all would seem well.
  if (document.documentElement.scrollWidth > ${width} || innerWidth > ${width}) out.push(["the page is wider than the screen", document.documentElement.scrollWidth, innerWidth]);
  const strip = (e) => { for (let p = e.parentElement; p && p !== root.parentElement; p = p.parentElement) { const c = getComputedStyle(p); if (/auto|scroll/.test(c.overflowX) && p.scrollWidth > p.clientWidth + 1) return p; } return null; };
  for (const e of root.querySelectorAll("*")) {
    if (e.closest(".vh, svg, option, template") || !e.checkVisibility({ visibilityProperty: true })) continue;
    const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) || e.matches("img, button, input, select, a");
    if (!own) continue;
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.top >= ${height}) continue;
    if (getComputedStyle(e).clipPath !== "none") continue; // for a screen reader only
    if (strip(e)) continue;
    if (r.left < area.left || r.right > area.right) out.push(["outside at the side", name(e), Math.round(r.left), Math.round(r.right)]);
  }
  for (const e of root.querySelectorAll("button, input, select")) {
    if (!e.checkVisibility({ visibilityProperty: true }) || getComputedStyle(e).clipPath !== "none") continue;
    if (e.matches(".choice input, .switch input, .check input, .pickone input")) continue; // the label around it is what is pressed
    const r = e.getBoundingClientRect();
    const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
    if (y < area.top || y > area.bottom || x < area.left || x > area.right) continue; // scrolled away
    // A button may reach further than it looks: what counts is what a finger hits.
    const hits = (px, py) => { const at = document.elementFromPoint(px, py); return !!at && (e === at || e.contains(at) || at.contains(e)); };
    const half = ${FINGER} / 2 - 1;
    const tall = r.height >= ${FINGER} || (hits(x, y - half) && hits(x, y + half));
    const wide = r.width >= ${FINGER} || (hits(x - half, y) && hits(x + half, y));
    if (!tall || !wide) out.push(["too small for a finger", name(e), Math.round(r.width), Math.round(r.height)]);
  }
  return out;
})()`;

/** Whether everything that is to be pressed in a window's head and foot is on the screen, clear of bars and camera, and not covered. */
const reach = (dialog, { width, height, insets: { top = 0, right = 0, bottom = 0, left = 0 } }) => `(() => {
  const d = document.querySelector(${JSON.stringify(dialog)});
  return [...d.querySelectorAll(".dlg__head button, .dlg__foot button, .reading__bar button")].filter((b) => b.checkVisibility()).flatMap((b) => {
    const r = b.getBoundingClientRect();
    const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    const ok = r.top >= ${top} - 1 && r.bottom <= ${height} - ${bottom} + 1 && r.left >= ${left} - 1 && r.right <= ${width} - ${right} + 1 && at && b.contains(at);
    return ok ? [] : [[b.textContent, Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom), at?.className ?? null]];
  });
})()`;

/** Scroll what scrolls in a window to its end; whether its last line is above the lower edge then. */
const toEnd = (dialog, bottom = 0) => `(() => {
  const d = document.querySelector(${JSON.stringify(dialog)});
  const boxes = [d, ...d.querySelectorAll("*")].filter((e) => e.checkVisibility() && /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1);
  for (const b of boxes) b.scrollTop = b.scrollHeight;
  const floor = Math.min(innerHeight - ${bottom}, ...[...d.querySelectorAll(".dlg__foot")].filter((f) => f.checkVisibility()).map((f) => f.getBoundingClientRect().top));
  const words = [...d.querySelectorAll(".dlg__body *, .sets__page *, .reading__page *")].filter((e) => e.checkVisibility() && !e.closest(".vh, svg, option") && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()));
  const low = words.filter((e) => e.getBoundingClientRect().bottom > floor + 1).map((e) => [e.textContent.slice(0, 30), Math.round(e.getBoundingClientRect().bottom)]);
  for (const b of boxes) b.scrollTop = 0;
  return low;
})()`;

const click = async (s, selector) => {
  await s.ev(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await sleep(350);
};
const chrome = "(() => { const first = [...document.querySelectorAll('main .view:not([hidden]) :is(.story, .stub)')][0].getBoundingClientRect().top + scrollY; return first; })()";

async function layouts() {
  for (const p of PHONES) {
    const isShort = p.height < 500;
    console.log(`\n${p.name}, ${p.width}×${p.height}`);
    const s = await start(p);
    try {
      check("sideways it has the short layout, else not", (await s.ev("document.documentElement.hasAttribute('data-short')")) === isShort);
      const top = await s.ev(chrome);
      const share = (top - (p.insets.top ?? 0)) / p.height;
      check(`the lines at the top take ${Math.round(share * 100)} % of the height`, share <= (isShort ? CHROME_SHORT : CHROME_TALL), top);
      if (p.width < 500 || isShort) check("…which is one line and the tabs, or one for both", (await s.ev("(() => { const r = [...document.querySelectorAll('.when, #weather-btn, #menu-btn')].map((e) => { const b = e.getBoundingClientRect(); return b.y + b.height / 2; }); return Math.max(...r) - Math.min(...r); })()")) < 8);
      const bad = await s.ev(faults(".app", p));
      check("the overview keeps clear of edges, camera and bars; every button is a finger wide", bad.length === 0, bad);
      check("the tabs are one line that can be pushed along", await s.ev("(() => { const t = document.querySelector('.tabs'); const ys = new Set([...t.children].map((c) => Math.round(c.getBoundingClientRect().y))); return ys.size === 1 && (t.scrollWidth <= t.clientWidth + 1 || getComputedStyle(t).overflowX === 'auto'); })()"));
      await s.shot(join(outDir, `start-${p.width}.png`));
      const ticks = await s.ev("[...document.querySelectorAll('.view:not([hidden]) .story')].filter((c) => { const cell = c.getBoundingClientRect(), d = c.querySelector('.done').getBoundingClientRect(); return d.right > cell.right + 1; }).length");
      check("a story read keeps its tick within its own column", ticks === 0, ticks);

      // Reading on: the bar goes on a short screen, stays else; and back.
      for (const y of [40, 90, 160]) { await s.ev(`scrollTo(0, ${y})`); await sleep(60); }
      await sleep(300);
      const away = "document.querySelector('.bar').getBoundingClientRect().bottom";
      if (isShort) {
        check("reading on, the bar makes way", (await s.ev(away)) <= 1, await s.ev(away));
        await s.ev("scrollTo(0, 130)");
        await sleep(300);
        check("a move up brings it back", (await s.ev(away)) > 40);
      }
      const bar = await s.ev("document.querySelector('.bar').getBoundingClientRect().top");
      check("the bar never stands under the clock", bar >= (p.insets.top ?? 0) - 1, bar);
      const under = await s.ev(`(() => { const at = document.elementFromPoint(innerWidth / 2, ${(p.insets.top ?? 0) / 2}); return ${p.insets.top ?? 0} === 0 || getComputedStyle(document.body, "::before").height === "${p.insets.top ?? 0}px"; })()`);
      check("nothing scrolls past behind the clock", under);
      await s.ev("scrollTo(0, 0)");

      if (isShort) {
        const wide = await s.ev("(() => { const l = document.querySelector('.lead'), [p, t] = [l.querySelector('.pic'), l.querySelector('.story__text')].map((e) => e.getBoundingClientRect()); const g = document.querySelector('.view .grid').children; return { beside: p.right <= t.left && Math.abs(p.top - t.top) < 12, two: g[0].getBoundingClientRect().top === g[1].getBoundingClientRect().top, lead: l.getBoundingClientRect().height }; })()");
        check("the width is used: picture beside text, stories in two columns", wide.beside && wide.two, wide);
        check("the large story fits on the screen below the bar", wide.lead <= p.height - (p.insets.top ?? 0) - 44, wide.lead);
      }

      for (const tab of ["world", "videos", "more"]) {
        await click(s, `#tab-${tab}`);
        const wrong = await s.ev(faults(".app", p));
        check(`"${tab}" as well`, wrong.length === 0, wrong);
      }
      await click(s, "#tab-overview");
      await s.ev("scrollTo(0, 1e6)");
      await sleep(200);
      const end = await s.ev(faults(".app", p));
      check("…and its end", end.length === 0, end);
      check("the last line stands above the gesture bar", (await s.ev("Math.max(...[...document.querySelectorAll('.foot a, .contents__go')].filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect().bottom))")) <= p.height - (p.insets.bottom ?? 0) + 1);
      await s.ev("scrollTo(0, 0)");
      await windows(s, p);
      check("no exceptions", s.real().length === 0, s.real());
    } finally { s.close(); }
    await sleep(500);
  }
}

/** Every window there is: inside, reachable, to its last line. */
async function windows(s, p) {
  const look = async (name, dialog) => {
    await sleep(150);
    check(`${name}: open, and its buttons can be reached`, (await s.ev(`document.querySelector(${JSON.stringify(dialog)}).open`)) && (await s.ev(reach(dialog, p))).length === 0, await s.ev(reach(dialog, p)));
    const wrong = await s.ev(faults(dialog, p));
    check(`…nothing over the edge, every button a finger wide`, wrong.length === 0, wrong);
    const cut = await s.ev(toEnd(dialog, p.insets.bottom ?? 0));
    check("…and all of it can be scrolled to", cut.length === 0, cut);
  };
  const shut = async () => {
    await s.back();
    await sleep(150);
  };
  if (await s.ev("document.querySelector('#menu-btn').checkVisibility()")) {
    await s.tap("#menu-btn");
    const wrong = await s.ev(faults("#top-actions", p));
    const inside = await s.ev(`(() => { const r = document.querySelector('#top-actions').getBoundingClientRect(); return r.bottom <= innerHeight - ${p.insets.bottom ?? 0} && r.height > 100; })()`);
    check("the menu: all of it on the screen", wrong.length === 0 && inside, wrong);
    check("…with the lists and the settings, and the way to look for news", (await s.ev("['#discover-btn', '#interests-btn', '#saved-btn', '#settings-btn'].every((q) => document.querySelector(q).checkVisibility()) && [...document.querySelectorAll('.top__check, .top__again')].some((b) => b.checkVisibility())")) === true);
    await s.back();
    check("Back closes it, and leaves the app open", !(await s.ev("document.querySelector('#saved-btn').checkVisibility()")) && (await s.notes()).minimized === 0);
    await s.tap("#menu-btn");
    await s.tap("#saved-btn");
    await s.until("document.querySelector('#saved-dialog')?.open");
    check("from it to a window, and back to it", !(await s.ev("document.querySelector('#top-actions').checkVisibility()")));
    await shut();
    check("…with the focus on its button", (await s.ev("document.activeElement?.id")) === "menu-btn", await s.ev("document.activeElement?.id"));
  }
  await click(s, "#settings-btn");
  for (const page of ["display", "news", "sources", "topics", "extras", "simple", "account"]) {
    await click(s, `#settings-tab-${page}`);
    await look(`settings, ${page}`, "#settings-dialog");
    if (page === "display") await s.shot(join(outDir, `settings-${p.width}.png`));
  }
  await click(s, "#settings-tab-sources");
  await click(s, "#settings-primary");
  await look("a list to tick, over the settings", "#pick-dialog");
  await shut();
  await click(s, "#settings-tab-account");
  await click(s, "#settings-logout");
  await look("the question before signing out", "dialog[open]:has(.pickone)");
  await shut();
  for (const [name, button, dialog] of [["interests", "#interests-btn", "#interests-dialog"], ["saved and read", "#saved-btn", "#saved-dialog"], ["the weather", "#weather-btn", "#weather-dialog"], ["news sources", "#discover-btn", "dialog[open]"]]) {
    await click(s, button);
    await s.until(`document.querySelector(${JSON.stringify(dialog)})?.open`);
    await look(name, dialog);
    await shut();
  }
  await s.ev("document.querySelector('.lead [aria-haspopup=menu]').click()");
  await sleep(150);
  const menu = await s.ev(`(() => { const r = document.querySelector('.menu').getBoundingClientRect(); return [r.left >= ${p.insets.left ?? 0}, r.right <= innerWidth - ${p.insets.right ?? 0}, r.top >= ${p.insets.top ?? 0}, r.bottom <= innerHeight - ${p.insets.bottom ?? 0}]; })()`);
  check("a story's menu is all on the screen", menu.every(Boolean), menu);
  await click(s, ".menu [data-action=why]");
  await look("why am I seeing this", "#why-dialog");
  await shut();
  await click(s, ".lead .title a");
  await s.until("!!document.querySelector('.reading__source')");
  await look("the reading view", ".reading");
  const measure = await s.ev("(() => { const p = [...document.querySelectorAll('.reading__text > p')].find((e) => e.textContent.length > 300); const range = document.createRange(); range.selectNodeContents(p); const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size; const box = document.querySelector('.reading__page').getBoundingClientRect(); return { chars: Math.round(p.textContent.length / lines), off: Math.abs(box.left + box.right - innerWidth) }; })()");
  check(`…${measure.chars} characters to a line, the column in the middle`, measure.chars <= 75 && (p.width < 700 || measure.chars >= 45) && measure.off <= Math.abs((p.insets.left ?? 0) - (p.insets.right ?? 0)) + 1, measure);
  await s.shot(join(outDir, `reading-${p.width}.png`));
  await shut();
  await click(s, "#tab-videos");
  await click(s, "#view-videos .watch .btn");
  await s.until("document.querySelector('.video-dialog__stage')?.dataset.state === 'playing'");
  const player = await s.ev(`(() => { const st = document.querySelector('.video-dialog__stage').getBoundingClientRect(); const free = { w: innerWidth - ${(p.insets.left ?? 0) + (p.insets.right ?? 0)}, h: innerHeight - ${(p.insets.top ?? 0) + (p.insets.bottom ?? 0)} };
    const out = [...document.querySelectorAll('.video-dialog button')].filter((b) => b.checkVisibility() && getComputedStyle(b).visibility !== 'hidden').filter((b) => { const r = b.getBoundingClientRect(); return r.right > innerWidth - ${p.insets.right ?? 0} + 1 || r.left < ${p.insets.left ?? 0} - 1 || r.top < ${p.insets.top ?? 0} - 1 || r.height < ${FINGER} || r.width < ${FINGER} || (innerHeight < 500 && r.bottom > innerHeight - ${p.insets.bottom ?? 0} + 1); }).map((b) => b.textContent);
    return { high: st.height / free.h, wide: st.width / free.w, right: st.right, out }; })()`);
  check("the player: its buttons clear of camera and bars, a finger high", player.out.length === 0, player);
  if (p.height < 500) check("…and the picture has the screen", player.high > 0.92 || player.wide > 0.84, player);
  check("the phone's bars make way for it", (await s.notes()).bars.at(-1) === "hide");
  await s.shot(join(outDir, `player-${p.width}.png`));
  await shut();
  check("…and come back after it", (await s.notes()).bars.at(-1) === "show");
  await click(s, "#tab-overview");
}

/** Larger text, where room is shortest. */
async function sizes() {
  for (const p of [PHONES[0], PHONES[2], PHONES[3]]) {
    for (const textSize of ["large", "xlarge"]) {
      console.log(`\n${p.name}, text ${textSize}`);
      const s = await start({ ...p, profile: { appearance: [{ textSize, theme: "dark" }, 1] } });
      try {
        const bad = await s.ev(faults(".app", p));
        check("nothing over the edge", bad.length === 0, bad);
        const share = ((await s.ev(chrome)) - (p.insets.top ?? 0)) / p.height;
        check(`the lines at the top take ${Math.round(share * 100)} %`, share <= 0.2, share);
        await s.shot(join(outDir, `start-${p.width}-${textSize}.png`));
        await click(s, "#settings-btn");
        check("the settings can be left", (await s.ev(reach("#settings-dialog", p))).length === 0);
        const wrong = await s.ev(faults("#settings-dialog", p));
        check("…and nothing hangs over", wrong.length === 0, wrong);
        await s.back();
        await click(s, ".lead .title a");
        await s.until("!!document.querySelector('.reading__source')");
        const over = await s.ev(faults(".reading", p));
        check("the reading view fits", over.length === 0 && (await s.ev(reach(".reading", p))).length === 0, over);
        await s.shot(join(outDir, `reading-${p.width}-${textSize}.png`));
      } finally { s.close(); }
      await sleep(400);
    }
  }
}

/** As many sections as there can be, a long rest behind the line at the end of one, and stories that arrive meanwhile. */
async function sections() {
  const items = manyTabs(NOW, 160);
  const fresh = Array.from({ length: 12 }, (_, k) => item(900 + k, { ageMin: 0, section: ["national", "world", "business", "culture"][k % 4], popularity: 0.95, score: 0.95 }, NOW));
  const strip = `(() => {
    const row = document.querySelector(".tabs"), box = row.getBoundingClientRect(), now = row.querySelector("[aria-selected=true]").getBoundingClientRect(), all = [...row.children].map((t) => Math.round(t.getBoundingClientRect().top));
    return { tabs: row.children.length, lines: new Set(all).size, room: Math.round(box.width), inView: now.left >= box.left - 1 && now.right <= box.right + 1, cut: row.scrollWidth > row.clientWidth + 1, faded: getComputedStyle(row).maskImage !== "none",
      arrows: [...document.querySelectorAll(".strip__end")].filter((b) => b.checkVisibility()).length, bar: Math.round(document.querySelector(".bar").getBoundingClientRect().height) };
  })()`;
  /** Where "Check for news" is: on the page, and in the menu. */
  const checks = "(() => { const seen = (q) => [...document.querySelectorAll(q)].filter((b) => b.checkVisibility({ visibilityProperty: true })).map((b) => b.className.match(/top__check|top__again|btn--text/)?.[0]); return seen('.top__check, .top__again, .update .btn--text'); })()";
  for (const p of [PHONES[0], PHONES[2], PHONES[3], PHONES[5], PHONES[7]]) {
    const isShort = p.height < 500;
    const hasMenu = isShort || p.width < 700;
    console.log(`\ntwelve sections, ${p.name}, ${p.width}×${p.height}`);
    const s = await start({ ...p, items });
    try {
      const first = await s.ev(strip);
      check(`twelve tabs in one line of ${first.room} px, which fades where it goes on`, first.tabs === 12 && first.lines === 1 && first.cut === first.faded && first.cut === p.width < 1200 && first.room >= 200 && (!isShort || first.bar <= 48), first);
      check("…without the arrows a mouse gets", first.arrows === 0, first);
      const where = await s.ev(checks);
      check(`one way to check for news: ${where.join() || "in the menu"}`, where.join() === (isShort || (hasMenu && p.width >= 544) ? "top__again" : hasMenu ? "" : "top__check"), where);
      if (hasMenu) {
        await s.tap("#menu-btn");
        const inMenu = await s.ev("[...document.querySelectorAll('#top-actions button')].filter((b) => b.checkVisibility())[0].className.includes('top__check')");
        check("…it is the first thing in the menu, where the line has no room for it", inMenu === (where.length === 0), inMenu);
        await s.back();
      }
      const lost = [];
      for (const tab of await s.ev("[...document.querySelectorAll('.tab')].map((t) => t.id)")) {
        await click(s, `#${tab}`);
        const now = await s.ev(strip);
        if (!now.inView || now.lines !== 1 || now.bar !== first.bar) lost.push([tab, now]);
        const wrong = await s.ev(faults(".app", p));
        if (wrong.length) lost.push([tab, wrong]);
      }
      check("each of them, once chosen: its tab in view, nothing over the edge", lost.length === 0, lost);

      await click(s, "#tab-national");
      const stories = "document.querySelectorAll('#view-national .story').length";
      const before = await s.ev(stories);
      await s.ev(`scrollTo(0, document.querySelector("#view-national .rest").getBoundingClientRect().top + scrollY - ${p.height * 0.6})`);
      await sleep(400);
      const line = await s.ev("(() => { const l = document.querySelector('#view-national .rest'), r = l.getBoundingClientRect(); return { height: r.height, wide: r.width / document.querySelector('#view-national').clientWidth, text: l.textContent }; })()");
      check(`"${line.text}": a line as wide as the page, easy to hit`, line.height >= 48 && line.wide > 0.98 && /^Deutschland: \d+ weitere Meldungen$/.test(line.text), line);
      await s.shot(join(outDir, `rest-closed-${p.width}.png`));
      const y = await s.ev("scrollY");
      await s.tap("#view-national .rest");
      await s.until(`${stories} >= ${before} + 30 && !document.querySelector('.room')`);
      await sleep(200);
      const opened = await s.ev(`(() => { const all = [...document.querySelectorAll('#view-national .story')].slice(${before}, ${before} + 4).map((e) => Math.round(e.getBoundingClientRect().left)); return { columns: new Set(all).size, line: document.querySelector('#view-national .rest')?.textContent }; })()`);
      const counts = [line.text, opened.line ?? ""].map((t) => Number(/\d+/.exec(t)?.[0]));
      check(`opened in place: thirty of them, "${opened.line}", and the page stays where it is`, (await s.ev("scrollY")) === y && counts[1] === counts[0] - 30, [y, await s.ev("scrollY"), counts]);
      check("…in as many columns as the list above", opened.columns === (isShort || p.width >= 1200 ? 2 : 1), opened);
      const wrong = await s.ev(faults(".app", p));
      check("…and nothing over the edge", wrong.length === 0, wrong);
      await s.shot(join(outDir, `rest-open-${p.width}.png`));

      await s.ev("scrollTo(0, 1e6)");
      await sleep(400);
      const end = await s.ev("(() => { const e = document.querySelector('#view-national .end'), b = [...e.querySelectorAll('.btn')].map((x) => x.getBoundingClientRect()); return { height: e.getBoundingClientRect().height, tall: Math.min(...b.map((r) => r.height)), row: Math.abs(b[0].top + b[0].height / 2 - b[1].top - b[1].height / 2) < 2, text: b.length }; })()");
      check("the section's end: both ways on, a finger high", end.text === 2 && end.tall >= FINGER, end);
      if (isShort) check("…side by side, all of it on one screen", end.row && end.height < p.height - 44 - (p.insets.top ?? 0) - (p.insets.bottom ?? 0), end);
      const low = await s.ev(faults(".app", p));
      check("…and nothing over the edge there", low.length === 0, low);
      await s.shot(join(outDir, `rest-end-${p.width}.png`));

      await s.ev("scrollTo(0, 0)");
      await click(s, "#tab-culture");
      await s.ev(`new BroadcastChannel("fedi-news:wall").postMessage({ type: "refreshed", at: Date.now() + Math.random(), newItems: ${JSON.stringify(fresh)}, updated: [] }); 0`);
      await s.until("document.querySelector('.update')?.dataset.state === 'new'", Boolean, 20_000);
      await sleep(300);
      const offered = await s.ev(strip);
      const button = await s.ev("(() => { const b = document.querySelector('.update .btn'), r = b.getBoundingClientRect(); return { seen: b.checkVisibility() && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.btn') === b, text: b.innerText.trim() }; })()");
      check(`stories arrive: "${button.text}" where one sees it, the current tab still in view`, button.seen && offered.inView && offered.lines === 1 && offered.room >= 120 && (!isShort || offered.bar <= 48), [offered, button]);
      const over = await s.ev(faults(".app", p));
      check("…and nothing over the edge", over.length === 0, over);
      await s.shot(join(outDir, `offer-${p.width}.png`));
      check("no exceptions", s.real().length === 0, s.real());
    } finally { s.close(); }
    await sleep(500);
  }

  // A handful of stories: one view, hence no tabs. The control stands in the top line then.
  console.log("\nhardly any news, upright");
  const s = await start({ ...PHONES[3], items: pool(2, NOW).map((i) => ({ ...i, filed: undefined, section: undefined })) });
  try {
    check("one view needs no tabs", !(await s.ev("document.querySelector('.bar').checkVisibility()")));
    await s.ev(`new BroadcastChannel("fedi-news:wall").postMessage({ type: "refreshed", at: Date.now() + Math.random(), newItems: ${JSON.stringify(fresh)}, updated: [] }); 0`);
    await s.until("document.querySelector('.top__new')?.checkVisibility() ?? false", Boolean, 20_000);
    const at = await s.ev("(() => { const [w, m, n] = ['.when', '#menu-btn', '.top__new'].map((q) => document.querySelector(q).getBoundingClientRect()); return { line: Math.abs(w.top + w.height / 2 - m.top - m.height / 2), menu: m.right, below: n.top >= w.bottom - 1 && n.top >= m.bottom - 1 }; })()");
    check("new stories: the button below the line, the menu still at its end", at.line < 8 && at.menu > PHONES[3].width - 24 && at.below, at);
  } finally { s.close(); }
}

/** Turned round, the phone stays at what is being read. */
async function turning() {
  console.log("\nturned round");
  const upright = { width: 412, height: 915, insets: { top: 48, bottom: 24 } };
  const s = await start({ ...upright, items: manyTabs(NOW, 160) });
  try {
    const edge = (bar) => `(document.querySelector("${bar}").classList.contains("is-away") ? 0 : document.querySelector("${bar}").getBoundingClientRect().bottom)`;
    /** Remember the first piece that can be read below the bar… */
    const mark = (bar, pieces) => s.ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(pieces)})].find((x) => x.checkVisibility() && x.getBoundingClientRect().bottom > ${edge(bar)} + 1); window.__piece = e; return e.textContent.trim().slice(0, 40); })()`);
    /** …and whether it is still what one reads: at the edge, or begun close below it. */
    const still = async (bar) => {
      const { top, bottom, from, height } = await s.ev(`(() => { const r = window.__piece.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, from: ${edge(bar)}, height: innerHeight }; })()`);
      return { ok: bottom > from && top < from + height / 4, top, bottom, from };
    };
    const scrollTo = async (scroller, y) => {
      await s.ev(scroller === "page" ? `scrollTo(0, ${y})` : `document.querySelector(${JSON.stringify(scroller)}).scrollTop = ${y}`);
      await sleep(200);
    };
    const [sideways, back] = [() => s.turn(915, 412, { left: 48, bottom: 21 }), () => s.turn(412, 915, { top: 48, bottom: 24 })];
    let at;
    await click(s, "#tab-world");
    for (const y of [500, 900, 1300]) {
      await scrollTo("page", y);
      const story = await mark(".bar", ".view:not([hidden]) .story");
      await sideways();
      at = await still(".bar");
      check(`${y} px down: sideways, the same story ("${story}")`, at.ok, at);
      await back();
      at = await still(".bar");
      check("…and upright again", at.ok, at);
    }
    await sideways();
    check("sideways it is the short layout, the top line in the bar", await s.ev("document.documentElement.hasAttribute('data-short') && !!document.querySelector('.bar .top')"));
    await back();
    check("upright everything is back in its place", await s.ev("!document.querySelector('.bar .top') && document.querySelector('.top').nextElementSibling.nextElementSibling === document.querySelector('.bar') && !document.querySelector('.bar').classList.contains('is-away')"));
    // Deep in the rest of a section, opened before.
    await click(s, "#tab-national");
    for (let press = 0; press < 5; press++) {
      const had = await s.ev("document.querySelectorAll('#view-national .story').length");
      await s.ev("document.querySelector('#view-national .rest').click()");
      await s.until(`document.querySelectorAll('#view-national .story').length >= ${had} + 30 && !document.querySelector('.room')`);
    }
    await sleep(300);
    for (const y of [6000, 19000]) {
      await scrollTo("page", y);
      const story = await mark(".bar", "#view-national .story");
      await sideways();
      at = await still(".bar");
      check(`${y} px down, the rest open: sideways, the same story ("${story}")`, at.ok && (await s.ev("document.querySelectorAll('#view-national .story').length")) > 120, at);
      await s.shot(join(outDir, `rest-turned-${y}.png`));
      await back();
      at = await still(".bar");
      check("…and upright again", at.ok, at);
    }
    const from = await s.ev("scrollY");
    await s.ev("[...document.querySelectorAll('#view-national .story')].find((e) => e.getBoundingClientRect().top > 100).querySelector('.title a').click()");
    await s.until("document.querySelector('.reading')?.open");
    await s.back();
    check("one of them read, and back: at the same place, all still open", Math.abs((await s.ev("scrollY")) - from) <= 1 && (await s.ev("document.querySelectorAll('#view-national .story').length")) > 120, [from, await s.ev("scrollY")]);
    // The app was ended there, and starts again.
    await sleep(500);
    const line = "(() => { const e = [...document.querySelectorAll('#view-national .story')].find((x) => x.getBoundingClientRect().bottom > 120); return e ? [e.dataset.url, Math.round(e.getBoundingClientRect().top)] : null; })()";
    const was = await s.ev(line);
    await s.send("Page.navigate", { url: "https://localhost/#neu" });
    await s.send("Page.navigate", { url: "https://localhost/" });
    await s.until("document.querySelectorAll('#view-national .story').length > 120 && !document.querySelector('.room')", Boolean, 30_000);
    const is = await s.ev(line);
    check("started again: the same story in the same place, the rest open", was[0] === is[0] && Math.abs(was[1] - is[1]) <= 2, [was, is]);
    check("…and the bar with the tabs hasn't gone for it", !(await s.ev("document.querySelector('.bar').classList.contains('is-away')")));
    await scrollTo("page", 0);
    await sideways();
    check("at the top it stays at the top", (await s.ev("scrollY")) === 0);
    await back();

    await click(s, "#tab-overview");
    await click(s, ".lead .title a");
    await s.until("!!document.querySelector('.reading__source')");
    for (const y of [700, 1500, 2300]) {
      await scrollTo(".reading__scroll", y);
      const line = await mark(".reading__bar", ".reading__lead, .reading__text > *, .reading__more");
      await sideways();
      at = await still(".reading__bar");
      check(`${y} px down an article: sideways, the same paragraph ("${line}")`, at.ok, at);
      await back();
      at = await still(".reading__bar");
      check("…and upright again", at.ok, at);
    }
    check("no exceptions", s.real().length === 0, s.real());
  } finally { s.close(); }
}

/** The Back key, press by press, through the real app. */
async function backKey() {
  console.log("\nthe Back key");
  const s = await start(PHONES[3]);
  try {
    const open = "[...document.querySelectorAll('dialog[open]')].map((d) => d.id || d.className).join()";
    const view = "document.querySelector('.tab[aria-selected=true]').id";
    await click(s, "#tab-world");
    await click(s, "#tab-culture");
    await click(s, "#saved-btn");
    await s.until("document.querySelector('#saved-dialog').open");
    await s.back();
    check("a window closes first", (await s.ev(open)) === "" && (await s.ev(view)) === "tab-culture", [await s.ev(open), await s.ev(view)]);
    await click(s, "#settings-btn");
    await click(s, "#settings-tab-sources");
    await click(s, "#settings-region");
    check("two windows, one over the other", (await s.ev(open)) === "settings-dialog,pick-dialog", await s.ev(open));
    await s.back();
    check("…close one by one", (await s.ev(open)) === "settings-dialog");
    await s.back();
    check("…and the view stays", (await s.ev(open)) === "" && (await s.ev(view)) === "tab-culture");
    await s.ev("document.querySelector('.view:not([hidden]) [aria-haspopup=menu]').click()");
    await s.back();
    check("a story's menu", (await s.ev("document.querySelector('.menu')")) === null && (await s.ev(view)) === "tab-culture");
    await s.back();
    check("then a view back", (await s.until(view, (v) => v === "tab-world")) === "tab-world");
    await s.back();
    check("…to the start", (await s.until(view, (v) => v === "tab-overview")) === "tab-overview" && (await s.notes()).minimized === 0);
    await s.back();
    check("from there it leaves the app, to the background", (await s.notes()).minimized === 1 && (await s.ev(view)) === "tab-overview");
    await click(s, "#tab-national");
    await click(s, "#tab-overview");
    await s.back();
    check("however one got to the start: it is where the app is left from", (await s.notes()).minimized === 2 && (await s.ev(view)) === "tab-overview", await s.ev(view));
    check("no exceptions", s.real().length === 0, s.real());
  } finally { s.close(); }
  await sleep(500);

  // Opened again where one was: there is no way back in the history, but there is one to the start.
  const again = await start({ ...PHONES[3], cache: CACHE });
  try {
    await click(again, "#tab-science");
    await sleep(600);
    await again.send("Page.navigate", { url: "https://localhost/#neu" });
    await again.send("Page.navigate", { url: "https://localhost/" });
    await again.until("document.querySelector('.tab[aria-selected=true]')?.id === 'tab-science'");
    await again.ev("history.replaceState(null, '')");
    await again.back();
    check("opened in the middle: Back leads to the start, not out", (await again.until("document.querySelector('.tab[aria-selected=true]').id", (v) => v === "tab-overview")) === "tab-overview" && (await again.notes()).minimized === 0);
  } finally { again.close(); }
  await sleep(500);

  const login = await phone({ ...PHONES[3], signedIn: false, now: NOW, route: server({ timeline: [] }).route });
  try {
    await login.back();
    check("on the sign-in page it leaves the app", (await login.notes()).minimized === 1);
    const bad = await login.ev(faults(".app", PHONES[3]));
    check("…which fits, too", bad.length === 0, bad);
  } finally { login.close(); }
}

/** Signing in, a file for the settings, the setup: what goes through the bridge. */
async function bridge() {
  console.log("\nthrough the bridge");
  const now = NOW;
  const fake = server({ timeline: Array.from({ length: 30 }, (_, i) => rawStatus(900 - i, 5 + i * 20, now)) });
  const s = await phone({ ...PHONES[0], signedIn: false, now, route: fake.route });
  try {
    await s.ev("(() => { const i = document.querySelector('input'); i.value = 'social.invalid'; i.dispatchEvent(new Event('input', { bubbles: true })); i.closest('form').requestSubmit(); })()");
    const page = await s.until("window.__phone.opened[0] ?? null");
    check("signing in opens the server's page in the browser's tab", /^https:\/\/social\.invalid\/oauth\/authorize\?/.test(page ?? "") && new URL(page).searchParams.get("redirect_uri") === "de.jakobheinrich.fedinews://oauth", page);
    await s.ev("window.__fire('Browser:browserFinished')");
    check("closing that tab ends it, with a sentence", /nicht abgeschlossen/.test((await s.until("document.body.innerText.match(/Die Anmeldung wurde nicht abgeschlossen[^\\n]*/)?.[0] ?? null", Boolean, 5000)) ?? ""));
    await s.ev("document.querySelector('form').requestSubmit()");
    const second = await s.until("window.__phone.opened[1] ?? null");
    const state = new URL(second).searchParams.get("state");
    await s.ev(`window.__fire('App:appUrlOpen', { url: 'de.jakobheinrich.fedinews://oauth?code=abc&state=${state}' })`);
    check("saying yes there leads into the app, to the setup", !!(await s.until("document.querySelector('#setup')?.checkVisibility() ?? false", Boolean, 20_000)));
    await sleep(600);
    const bad = await s.ev(faults("#setup", PHONES[0]));
    check("the setup fits a phone held sideways", bad.length === 0, bad);
    await s.shot(join(outDir, "setup-800.png"));
    await s.back();
    check("Back leaves the setup for later, not the app", (await s.until("!document.querySelector('#setup')")) === true && (await s.notes()).minimized === 0);
    await s.until("!!document.querySelector('main .story')", Boolean, 30_000);
    await click(s, "#settings-btn");
    await click(s, "#settings-tab-account");
    await click(s, "#settings-export");
    const file = await s.until("window.__phone.saved[0] ?? null");
    check("the settings go into a file the user places", /^fedi-news-settings-.*\.json$/.test(file?.name ?? "") && JSON.parse(file.text).app === "fedi-news-dashboard" && !/abc|secret|social\.invalid/.test(file.text), file?.name);
    check("…and that is said", /Gespeichert, wo Sie es ausgewählt haben/.test(await s.ev("document.querySelector('#settings-transfer-message').textContent")));
    check("no exceptions", s.real().length === 0, s.real());
  } finally { s.close(); }
}

const parts = { layouts, sizes, sections, turning, backKey, bridge };
const wanted = (process.env.PARTS ?? Object.keys(parts).join()).split(",");
process.setMaxListeners(50); // one browser after another, each with its own way out
for (const name of wanted) {
  try {
    await parts[name]();
  } catch (err) {
    check(`${name} ran through`, false, String(err?.stack ?? err));
  }
  await sleep(500);
}
console.log(`\n${failed ? `${failed} check(s) FAILED, ` : ""}${passed} passed — pictures in ${outDir}`);
await sleep(700);
process.exit(failed ? 1 : 0);

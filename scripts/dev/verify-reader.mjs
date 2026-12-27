/**
 * Browser check of the reading view, in the Android app's own bundle on a stand-in for its
 * bridge (android-page.mjs) in headless Chrome: Mozilla's real Readability and the browser's real
 * parser on made-up pages, hostile ones among them; what is asked of whom; every reason there can
 * be for showing none; the way back, out, on and to other reports.
 *
 *   npm run build && node scripts/build-android.mjs
 *   node --experimental-websocket scripts/dev/verify-reader.mjs [outDir]
 *
 * One line per check; exits non-zero if any failed. Pictures land in outDir.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { phone } from "./android-page.mjs";
import { sleep } from "./cdp.mjs";
import { sanitizeIn } from "./reader-in-page.mjs";
import { pool, server } from "./front-page.fixtures.mjs";
import { BASE, CASES, QUIRKS, breaches, written } from "../reader.fixtures.mjs";

const outDir = process.argv[2] ?? join(tmpdir(), "fedi-reader");
mkdirSync(outDir, { recursive: true });
const NOW = new Date(2026, 11, 27, 17, 5).getTime();
const file = (name) => readFileSync(new URL(`../fixtures/reader/${name}`, import.meta.url), "utf8");
const ARTICLE = file("article.html");
const HOSTILE = file("hostile.html");

let failed = 0;
let passed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${!cond && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  cond ? passed++ : failed++;
}

const html = (body, more = {}) => ({ status: 200, headers: { "Content-Type": "text/html; charset=utf-8" }, body, ...more });
const R = {
  open: "document.querySelector('.reading')?.open === true",
  text: "document.querySelector('.reading__text:not(.reading__wait)')?.innerText ?? null",
  why: "document.querySelector('.reading__problem')?.dataset.why ?? null",
  title: "document.querySelector('.reading__title')?.textContent",
  busy: "document.querySelector('.reading__page').getAttribute('aria-busy')",
  size: "Math.round(parseFloat(getComputedStyle(document.querySelector('.reading__text')).fontSize) * 10) / 10",
};

/** A pool in which story 1 is the lead, told by three outlets; `pages`: what each outlet's site answers. */
async function start(pages, over = {}) {
  const base = server({ timeline: [] });
  const items = over.items ?? pool(60, NOW);
  return phone({
    width: 360, height: 800, insets: { top: 40, bottom: 24 }, now: NOW, items, ...over,
    route: async (req) => {
      const u = new URL(req.url);
      const page = pages[u.host] ?? (/^outlet\d\.example$/.test(u.host) ? pages.other : undefined);
      if (page !== undefined) return typeof page === "function" ? page(req) : page;
      return base.route(req);
    },
  });
}
const openLead = async (s) => {
  await s.ev("(() => { const a = document.querySelector('.lead .title a'); a.focus(); a.click(); })()");
  await s.until(`${R.open} && document.querySelector('.reading__page').getAttribute('aria-busy') === null`);
  await sleep(150);
};
const asked = (s, host) => s.asked.filter((r) => new URL(r.url).host === host);

/** The sanitiser and the extraction, through the browser's parser. */
async function parser() {
  console.log("\nwhat is let through, with a real parser");
  const s = await start({});
  try {
    const run = await sanitizeIn(s);
    let bad = [];
    for (const { name, html: markup, want } of CASES) {
      const out = await run(markup, BASE);
      if (written(out) !== want || breaches(out).length > 0) bad.push([name, written(out), breaches(out)]);
    }
    check(`${CASES.length} cases come out as written down`, bad.length === 0, bad);
    bad = [];
    for (const markup of QUIRKS) {
      const out = await run(markup, BASE);
      if (breaches(out).length > 0) bad.push([markup.slice(0, 60), breaches(out)]);
    }
    check(`${QUIRKS.length} odd ones: nothing forbidden comes out`, bad.length === 0, bad);
    check("no code of theirs has run", (await s.ev("window.__alerted ?? 0")) === 0);
  } finally { s.close(); }
}

async function article() {
  console.log("\nan article");
  const s = await start({ "outlet1.example": html(ARTICLE), other: html(ARTICLE.replaceAll("Radio Nord", "Weltspiegel")) });
  try {
    check("nothing is fetched before anybody opens it", s.asked.every((r) => !/^outlet/.test(new URL(r.url).host)) && (await s.ev("document.querySelector('script[src*=Readability]')")) === null);
    await openLead(s);
    const text = await s.ev(R.text);
    check("opens in the app, not in the browser", (await s.ev(R.open)) && (await s.notes()).opened.length === 0);
    check("the text is there, to its end", /150 Kilometern in der Stunde/.test(text) && /neben dem Weihnachtsbaum/.test(text) && /Fähren fallen bis Dienstag aus/.test(text), text?.slice(0, 200));
    check("…and nothing of what stands around it", !/Cookies|Newsletter|Impressum|Hochwasser|Anzeige|142 Partner/.test(text), text?.match(/.{30}(?:Cookies|Newsletter|Impressum|Hochwasser|Anzeige).{20}/)?.[0]);
    check("outlet and time above the headline", /^Radio Nord\s+16:53 Uhr$/.test(await s.ev("document.querySelector('.reading__words .meta').innerText")) && (await s.ev(R.title)) === "Schwerer Sturm reißt Leuchtturm auf Helgoland um");
    check("the author, once", (await s.ev("document.querySelector('.reading__page').innerText.match(/Jule Martens/g).length")) === 1);
    check("one lead picture, of a sensible size, with its caption", (await s.ev("document.querySelector('.reading__lead img').src")) === "https://pictures.example/leuchtturm-1280.png" && /alte Leuchtturm am Morgen/.test(await s.ev("document.querySelector('.reading__lead figcaption').textContent")) && !(await s.ev("[...document.querySelectorAll('.reading__text img')].some((i) => i.src.includes('leuchtturm'))")));
    check("list, quote and table are what they are", await s.ev("['ul li', 'blockquote', 'table th'].every((q) => document.querySelector('.reading__text ' + q))"));
    check("in the language of the page", (await s.ev("document.querySelector('.reading__page').lang")) === "de");
    const [req, ...more] = (await s.notes()).http.filter((r) => r.url.includes("outlet1.example"));
    check("one request to the publisher, with nothing in it but a range and what any browser says", more.length === 0 && asked(s, "outlet1.example").length === 1 && Object.keys(req.headers).sort().join() === "Range,User-Agent" && /Android 10; K/.test(req.headers["User-Agent"]) && !/fedi/i.test(JSON.stringify(req)), req);
    check("and none to the trackers, frames and forms of the page", !s.asked.some((r) => /tracker|ads|newsletter/.test(r.url)), s.asked.filter((r) => /tracker|ads|newsletter/.test(r.url)));
    check("nothing of the page has run", (await s.ev("window.tracked")) === undefined && (await s.ev("document.title")) === "Nachrichten");
    await s.shot(join(outDir, "article.png"));

    console.log("\nits links, its size, saving");
    await s.ev("document.querySelector('.reading__text a').click()");
    check("a link in it leaves through the browser, and the article stays", (await s.notes()).opened.join() === "https://outlet1.example/wetter/dienst" && (await s.ev(R.open)), (await s.notes()).opened);
    check("no link can lead the app away by itself", (await s.ev("[...document.querySelectorAll('.reading a')].every((a) => !a.target && a.href.startsWith('http'))")) === true);
    await s.tap(".reading__out");
    check("\"Im Browser\" opens the page itself", (await s.notes()).opened.at(-1) === "https://outlet1.example/story-1");
    const sizes = [await s.ev(R.size)];
    for (let i = 0; i < 3; i++) {
      await s.tap(".reading__size");
      sizes.push(await s.ev(R.size));
    }
    check("three text sizes, and round again", sizes[0] < sizes[1] && sizes[1] < sizes[2] && sizes[3] === sizes[0], sizes);
    await s.tap(".reading__size");
    await s.tap(".reading__save");
    check("saved, here and on the page behind", (await s.ev("document.querySelector('.reading__save').getAttribute('aria-pressed')")) === "true" && (await s.ev("document.querySelector('.lead').classList.contains('is-saved')")));
    await sleep(300);

    console.log("\nother reports, and the way back");
    check("the other outlets' reports stand below", (await s.ev("[...document.querySelectorAll('.reading__more .rows a')].map((a) => a.textContent).join('|')")).includes("Weltspiegel"));
    /** What stands at the upper edge of the text, and how far it reaches above. */
    const left = () => s.ev("(() => { const edge = document.querySelector('.reading__scroll').getBoundingClientRect().top; const e = [...document.querySelectorAll('.reading__lead, .reading__text > *')].find((x) => x.getBoundingClientRect().bottom > edge + 1), r = e.getBoundingClientRect(); return { text: e.textContent.trim().slice(0, 40), above: Math.round(edge - r.top), share: (edge - r.top) / r.height }; })()");
    await s.ev("document.querySelector('.reading__scroll').scrollTop = 900");
    await sleep(100);
    const was = await left();
    await s.ev("document.querySelector('.reading__more .rows a').click()");
    await s.until("document.querySelector('.reading__title').textContent.startsWith('Sturm auf Helgoland') && document.querySelector('.reading__page').getAttribute('aria-busy') === null");
    check("one of them opens in the same place, from its top", (await s.ev(R.open)) && (await s.ev("document.querySelector('.reading__scroll').scrollTop")) === 0 && (await s.ev("document.querySelectorAll('dialog[open]').length")) === 1);
    check("…at the text size chosen", (await s.ev(R.size)) === sizes[1], await s.ev(R.size));
    await s.back();
    await s.until("document.querySelector('.reading__title').textContent.startsWith('Schwerer Sturm')");
    check("Back leads to the first article, which is asked for no more", (await s.ev(R.open)) && asked(s, "outlet1.example").length === 1);
    await s.until("document.querySelector('.reading__scroll').scrollTop > 0");
    const is = await left();
    check(`…to where it was left ("${was.text}")`, is.text === was.text && Math.abs(is.above - was.above) <= 1, [was, is]);
    await s.ev("document.querySelector('.reading__more .rows a').click()");
    await s.until("document.querySelector('.reading__title').textContent.startsWith('Sturm auf Helgoland') && document.querySelector('.reading__page').getAttribute('aria-busy') === null");
    await s.tap(".reading__size");
    await s.back();
    await s.until("document.querySelector('.reading__title').textContent.startsWith('Schwerer Sturm') && document.querySelector('.reading__scroll').scrollTop > 0");
    const larger = await left();
    check("…also if the letters have become larger meanwhile", larger.text === was.text && Math.abs(larger.share - was.share) < 0.05 && (await s.ev(R.size)) === sizes[2], [was, larger]);
    await s.back();
    check("Back again closes the view", (await s.until(`!(${R.open})`)) === true);
    check("the story is read, the focus back on it", (await s.ev("document.querySelector('.lead').classList.contains('is-read')")) && (await s.ev("document.activeElement?.closest('.lead') !== null")));
    await sleep(300);
    await openLead(s);
    await s.ev("history.back()");
    check("the browser's Back closes it as well", (await s.until(`!(${R.open})`)) === true);
    check("…and stays on the page", (await s.ev("location.pathname")) === "/" && (await s.ev("document.querySelectorAll('main .story').length")) > 3);
    check("no exceptions", s.real().length === 0, s.real());
  } finally { s.close(); }
}

async function hostile() {
  console.log("\na page that means harm");
  const s = await start({ "outlet1.example": html(HOSTILE) });
  try {
    await openLead(s);
    check("its text can be read", /harmloser Satz/.test(await s.ev(R.text)), await s.ev(R.why));
    await sleep(500);
    check("none of its code has run", (await s.ev("window.__alerted ?? 0")) === 0 && (await s.ev("window.Capacitor.isNativePlatform()")) === true);
    const allowed = ["href", "src", "alt", "width", "height", "colspan", "rowspan", "start", "class", "loading", "decoding", "referrerpolicy", "tabindex"];
    const odd = await s.ev(`[...document.querySelectorAll('.reading__page *')].flatMap((e) => [...e.attributes].filter((a) => !${JSON.stringify(allowed)}.includes(a.name) && !['lang', 'dir', 'aria-hidden', 'viewBox', 'd', 'type', 'role'].includes(a.name)).map((a) => e.tagName + ' ' + a.name))`);
    check("no attribute but those the app sets", odd.length === 0, odd);
    check("no script, frame, form or style in the view", (await s.ev("document.querySelectorAll('.reading :is(script, iframe, object, embed, form, input, style, link, meta, base, video, audio, svg:not(.i))').length")) === 0);
    check("its classes and ids dress up as nothing", (await s.ev("document.querySelectorAll('.reading__text [id], .reading__text [style], .reading__text .dlg').length")) === 0);
    const strict = await s.ev("document.querySelector('meta[http-equiv]').content");
    check("the page's own policy: no script, object, base or form of others", ["script-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'"].every((d) => strict.includes(d)), strict);
    check("nobody else was asked anything", !s.asked.some((r) => /evil/.test(r.url)), s.asked.filter((r) => /evil/.test(r.url)));
    await s.ev("(() => { const b = document.createElement('b'); b.innerHTML = '<img src=\"data:,\" onerror=\"window.__alerted = 9\">'; document.body.append(b); })()");
    await s.ev("(() => { const f = document.createElement('form'); f.action = 'https://evil.example/'; document.body.append(f); f.submit(); const b = document.createElement('base'); b.href = 'https://evil.example/'; document.head.prepend(b); })()");
    await sleep(300);
    check("even markup that got into the page would run nothing, lead nowhere and bend no address", (await s.ev("window.__alerted ?? 0")) === 0 && (await s.ev("location.origin")) === "https://localhost" && (await s.ev("document.baseURI")).startsWith("https://localhost/"), await s.ev("document.baseURI"));
    check("the app is still itself", (await s.ev("document.querySelectorAll('main .story').length")) > 3 && (await s.ev("location.href")).startsWith("https://localhost/"));
    await s.back();
  } finally { s.close(); }
}

async function problems() {
  console.log("\nwhen there is nothing to show");
  const filler = "<p>Ein ganzer Satz, der lang genug ist, um als Fließtext durchzugehen, und noch einer dazu. ".repeat(12);
  const cases = [
    ["a video page", "media", html("<!doctype html><title>V</title><meta property='og:type' content='video.other'><p>Ein Clip.</p>"), false],
    ["hardly any text", "noText", html("<!doctype html><title>G</title><p>Zehn Bilder.</p>"), false],
    ["for subscribers", "paywalled", html(`<!doctype html><script type="application/ld+json">{"@type":"NewsArticle","headline":"T","isAccessibleForFree":false}</script><article>${filler}</article>`), false],
    ["a PDF", "noText", { status: 200, headers: { "Content-Type": "application/pdf" }, body: "%PDF-1.7" }, false],
    ["too large", "tooLarge", html(`<!doctype html><article>${filler}</article><!--${"x".repeat(4_300_000)}-->`), false],
    ["refused", "failed", { status: 403, headers: { "Content-Type": "text/html" }, body: "Zugriff verweigert" }, true],
    ["no answer at all", "failed", { fail: "NameNotResolved" }, true],
  ];
  for (const [name, want, answer, again] of cases) {
    const s = await start({ "outlet1.example": answer });
    try {
      await openLead(s);
      check(`${name}: "${want}"`, (await s.ev(R.why)) === want, await s.ev(R.why));
      const seen = await s.ev("(() => { const b = document.querySelector('.reading__problem .btn'); const r = b.getBoundingClientRect(); return { sentence: document.querySelector('.reading__why').textContent, button: b.textContent, inView: r.top >= 0 && r.bottom <= innerHeight, again: !!document.querySelector('.reading__again'), title: document.querySelector('.reading__title').textContent }; })()");
      check(`…one sentence, the headline, and the browser as the main button${again ? ", or once more" : ""}`, /^[^.]+\.$/.test(seen.sentence) && seen.button === "Im Browser öffnen" && seen.inView && seen.title !== "" && seen.again === again, seen);
      if (name === "a video page") {
        await s.shot(join(outDir, "problem.png"));
        await s.tap(".reading__problem .btn");
        check("the button opens the page", (await s.notes()).opened.join() === "https://outlet1.example/story-1");
      }
    } finally { s.close(); }
  }
  {
    // Slow, then gone, then there again.
    let answers = 0;
    const s = await start({ "outlet1.example": async () => { answers++; if (answers === 1) await sleep(14_500); return html(ARTICLE); } });
    try {
      await s.ev("document.querySelector('.lead .title a').click()");
      await s.until(R.open);
      await sleep(400);
      const waiting = await s.ev("({ busy: document.querySelector('.reading__page').getAttribute('aria-busy'), title: document.querySelector('.reading__title').textContent, teaser: document.querySelector('.reading__wait')?.innerText ?? '', lines: document.querySelectorAll('.reading__line').length })");
      check("while it loads: headline, teaser and the shape of a text", waiting.busy === "true" && waiting.title.startsWith("Schwerer Sturm") && /Verletzt wurde niemand/.test(waiting.teaser) && waiting.lines > 3, waiting);
      await s.shot(join(outDir, "waiting.png"));
      check("no answer in time: said so", (await s.until(R.why, Boolean, 20_000)) === "timeout", await s.ev(R.why));
      await s.tap(".reading__again");
      check("once more, and it is there", /150 Kilometern/.test((await s.until(R.text)) ?? "") && answers === 2, answers);
    } finally { s.close(); }
  }
  {
    // Known to be for subscribers, switched off, closed before it came.
    const items = pool(60, NOW);
    for (const i of items) if (i.section === "world") i.flags = { paywalled: true };
    let release;
    const slow = new Promise((r) => (release = r));
    const s = await start({ "outlet1.example": async () => { await slow; return html(ARTICLE); }, other: html(ARTICLE) }, { items });
    try {
      await s.ev("document.querySelector('#tab-world').click()");
      await sleep(300);
      const at = s.asked.length;
      await s.ev("document.querySelector('#view-world .item .title a').click()");
      await sleep(500);
      check("a story known to be for subscribers goes straight to the browser, unfetched", !(await s.ev(R.open)) && (await s.notes()).opened.length === 1 && !s.asked.slice(at).some((r) => /^outlet/.test(new URL(r.url).host)));
      await s.ev("document.querySelector('#tab-overview').click()");
      await sleep(300);
      await s.ev("document.querySelector('.lead .title a').click()");
      await s.until(R.open);
      await s.back();
      release();
      await sleep(600);
      check("closed before it came: it stays closed", !(await s.ev(R.open)) && (await s.ev("document.querySelector('.reading__page').childElementCount")) === 0);
      await s.ev("document.querySelector('#settings-btn').click()");
      await s.until("document.querySelector('#settings-dialog')?.open");
      await s.ev("document.querySelector('#settings-tab-extras').click()");
      check("the switch for it is in the settings, in words for the app", /hier in der App/.test(await s.ev("document.querySelector('#settings-page-extras').innerText")));
      await s.ev("document.querySelector('#settings-reader').click()");
      await sleep(300);
      await s.back();
      await sleep(400);
      await s.ev("document.querySelector('.lead .title a').click()");
      await sleep(600);
      check("switched off: articles open in the browser", !(await s.ev(R.open)) && (await s.notes()).opened.length === 2, (await s.notes()).opened);
      check("no exceptions", s.real().length === 0, s.real());
    } finally { s.close(); }
  }
}

for (const part of [parser, article, hostile, problems]) {
  try {
    await part();
  } catch (err) {
    check(`${part.name} ran through`, false, String(err?.stack ?? err));
  }
  await sleep(500);
}
console.log(`\n${failed ? `${failed} check(s) FAILED, ` : ""}${passed} passed — pictures in ${outDir}`);
await sleep(700);
process.exit(failed ? 1 : 0);

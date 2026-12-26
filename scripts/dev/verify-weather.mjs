/**
 * Browser check of the weather view (dev page, headless Chrome): what a click on the
 * weather in the top line shows, with a real answer of the service in the cache and a
 * stubbed network. The same click in a real Firefox: verify-start-page.mjs.
 *
 *   npm run build && npm run serve      # in another terminal (port 8080; else URL=…)
 *   node --experimental-websocket scripts/dev/verify-weather.mjs [outDir]
 *
 * One line per check; exits non-zero if any failed. Pictures land in outDir.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, evaluate, sleep, stubNetwork, started, reload } from "./cdp.mjs";
import { HOUR, REV, clockScript, pool, seedScript, server } from "./front-page.fixtures.mjs";
import { parseForecast } from "../../public/dist/startpage/weather/OpenMeteoProvider.js";

const URL_ = process.env.URL || "http://localhost:8080/";
const outDir = process.argv[2] ?? join(tmpdir(), "fedi-weather");
mkdirSync(outDir, { recursive: true });
const json = (path) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));
const report = parseForecast(json("scripts/fixtures/startpage/open-meteo.week.json"));
const place = { name: "Köln", region: "Nordrhein-Westfalen, Deutschland", lat: 50.9, lon: 7 };
const NOW = new Date(2026, 11, 26, 14, 5).getTime();

let failed = 0;
let passed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${!cond && detail !== "" ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  cond ? passed++ : failed++;
}

const D = "document.querySelector('#weather-dialog')";
const Q = {
  open: `${D}?.open === true`,
  glance: "(() => { const b = document.querySelector('.beside__weather:not([hidden]) button'); if (!b) return null; const r = b.getBoundingClientRect(); return { text: b.textContent.replace(/\\u00a0/g, ' '), name: b.getAttribute('aria-label'), height: Math.round(r.height), width: Math.round(r.width), popup: b.getAttribute('aria-haspopup') }; })()",
  onGlance: "document.activeElement?.id === 'weather-btn'",
  /** Where everything on the page stands. */
  page: "JSON.stringify([scrollY, innerWidth, document.documentElement.scrollWidth, document.querySelector('.tab[aria-selected=true]')?.id, ...[...document.querySelectorAll('.top *, .bar *, main .story, main .story *')].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(); })])",
  parts: `[...${D}.querySelectorAll('.parts__name')].map((e) => e.textContent)`,
  days: `[...${D}.querySelectorAll('.days__name')].map((e) => e.textContent)`,
  /** Out of its window, wider than its box, too small to press, or too small to read. */
  cut: `(() => { const d = ${D}, edge = d.getBoundingClientRect(), body = d.querySelector('.dlg__body'); return [...(body.scrollWidth > body.clientWidth ? ['scrolls sideways'] : []), ...[...d.querySelectorAll('*')].filter((e) => !e.closest('.vh, svg')).filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > edge.right + 1 || r.left < edge.left - 1); }).map((e) => e.className || e.tagName)]; })()`,
  overlaps: `[...${D}.querySelectorAll('.parts li, .days li')].flatMap((li) => {
    const seen = [...li.querySelectorAll('svg, span:not(.vh), b')].flatMap((e) => (e.matches('svg') ? [e.getBoundingClientRect()] : [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => { const r = document.createRange(); r.selectNode(n); return r.getBoundingClientRect(); })));
    return seen.flatMap((p, i) => seen.slice(i + 1).filter((q) => p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 4 && q.top < p.bottom - 4).map(() => li.innerText));
  })`,
  small: `[...${D}.querySelectorAll('button, a')].filter((e) => e.offsetParent).map((e) => { const r = e.getBoundingClientRect(); return [e.textContent, Math.round(r.width), Math.round(r.height)]; }).filter(([, w, h]) => w < 43.5 || h < 43.5)`,
  tiny: `[...${D}.querySelectorAll('*')].filter((e) => !e.closest('.vh, svg') && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && parseFloat(getComputedStyle(e).fontSize) < 15).map((e) => e.textContent)`,
  /** Text whose colour doesn't stand out enough (WCAG AA: 4.5) from what is behind it. */
  faint: `(() => { const rgb = (c) => c.match(/[\\d.]+/g).map(Number); const lum = (c) => { const [r, g, b] = rgb(c).map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const behind = (e) => { for (let n = e; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if (!/, 0\\)$/.test(c)) return c; } return 'rgb(255, 255, 255)'; };
    return [...${D}.querySelectorAll('*')].filter((e) => !e.closest('.vh, svg') && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())).map((e) => { const [a, b] = [lum(getComputedStyle(e).color), lum(behind(e))].sort((x, y) => y - x); return [e.textContent, Math.round((a + 0.05) / (b + 0.05) * 10) / 10]; }).filter(([, c]) => c < 4.5); })()`,
};

async function session({ width = 1366, height = 650, lang = "de-DE", theme = "light", weather = report, fetchedAt = NOW - HOUR, simple = false } = {}) {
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
  await send("Page.navigate", { url: URL_ });
  await started(send);
  const ev = (expr) => evaluate(send, expr);
  const until = async (expr, want = Boolean, ms = 15_000) => {
    let v;
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(60)) if (want((v = await ev(expr)))) return v;
    return v;
  };
  const seed = seedScript({
    items: pool(60, NOW), lastFetchAt: NOW,
    profile: { simpleMode: [simple, 1], ...(weather ? { weatherPlace: [place, 1] } : {}) },
    cache: weather ? { weather: [{ subject: "50.9,7", value: weather, fetchedAt, triedAt: NOW, failed: false }, REV.weather] } : {},
  });
  if ((await ev(seed)) !== "seeded") throw new Error("couldn't seed the page's storage");
  await reload(send);
  await until("!!document.querySelector('.view')");
  await sleep(600);
  const key = async (k, code, vk) => {
    for (const type of ["rawKeyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: vk });
  };
  /** A real click: it moves the focus as one. */
  const click = async (selector) => {
    const p = await ev(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + Math.min(20, r.width / 2), y: r.y + r.height / 2 }; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...p, button: "left", clickCount: 1 });
  };
  const shot = async (name) => {
    await ev("Promise.allSettled(document.getAnimations().map((a) => a.finished)).then(() => 1)");
    const r = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(outDir, `${name}.png`), Buffer.from(r.result.data, "base64"));
  };
  const show = async () => {
    await click("#weather-btn");
    return until(Q.open);
  };
  const real = () => browser.errors.filter((e) => !/\.invalid|\.example|ERR_|Failed to load resource|net::/.test(e));
  return { ...browser, ev, until, key, click, shot, show, requests, real };
}

/** Opening and closing, in every way there is. */
async function opening() {
  console.log("\nopening and closing");
  const s = await session();
  try {
    const g = await s.ev(Q.glance);
    check("the weather is a button that says what it shows", g?.text === "Köln 11° · morgen 10°" && g.name === "Köln 11° · morgen 10°. Wetter für Köln anzeigen" && g.popup === "dialog", g);
    check("…44 px high", g.height >= 44, g);
    await s.ev("window.scrollTo(0, 0)");
    const before = await s.ev(Q.page);
    const entry = await s.ev("JSON.stringify(history.state)");
    s.requests.length = 0;
    check("a click opens the view", await s.show());
    await sleep(1200);
    check("…from what is stored: not one request", s.requests.length === 0, s.requests);
    check("…on the page as it stands: nothing moved", (await s.ev(Q.page)) === before);
    check("the next four parts of the day", (await s.ev(Q.parts)).join() === "Nachmittag,Abend,Nacht,Morgen Vormittag", await s.ev(Q.parts));
    check("seven days, by name", (await s.ev(Q.days)).join() === "Heute,Morgen,Montag,Dienstag,Mittwoch,Donnerstag,Freitag", await s.ev(Q.days));
    const text = await s.ev(`${D}.innerText`);
    check("one sentence, when it was fetched, and where it comes from", /In der Nacht ist Regen wahrscheinlich\./.test(text) && /Stand 13:05 Uhr/.test(text) && /Wetterdaten: Open-Meteo/.test(text), text);
    check("the source is a link", (await s.ev(`${D}.querySelector('.weather__foot a').href`)) === "https://open-meteo.com/");
    check("a screen reader hears a word for every symbol and drop", (await s.ev(`[...${D}.querySelectorAll('.days li')].every((li) => li.querySelectorAll('.vh').length >= 3)`)) === true);

    await s.key("Escape", "Escape", 27);
    check("Esc closes it", (await s.until(`!(${Q.open})`)) === true);
    check("…and the focus is back on the weather", (await s.until(Q.onGlance)) === true, await s.ev("document.activeElement?.outerHTML.slice(0, 80)"));
    await s.until(`JSON.stringify(history.state) === ${JSON.stringify(entry)}`);
    check("…on the same place in the history", (await s.ev("JSON.stringify(history.state)")) === entry);

    await s.show();
    await s.ev("history.back()");
    check("Back closes it, and stays on the page", (await s.until(`!(${Q.open})`)) === true && (await s.ev(Q.page)) === before);
    check("…focus as well", (await s.until(Q.onGlance)) === true);

    await s.show();
    // While it is open a refresh in another tab brings the weather anew: the button is still the same.
    await s.ev(`new BroadcastChannel("fedi-news:wall").postMessage({ type: "startPage" }); 0`);
    await sleep(400);
    await s.click("#weather-dialog .dlg__close");
    check("\"Schließen\" closes it", (await s.until(`!(${Q.open})`)) === true);
    check("…and the focus returns, though the weather was drawn again meanwhile", (await s.until(Q.onGlance)) === true);
    check("nothing on the page has moved in all this", (await s.ev(Q.page)) === before);
    await s.key("Enter", "Enter", 13);
    await s.ev("document.activeElement.click()"); // what Enter does to a button
    check("by keyboard as well", await s.until(Q.open));

    const change = `[...${D}.querySelectorAll('.weather__foot button')].map((b) => b.textContent).join()`;
    check("still not one request", s.requests.length === 0, s.requests);
    check("with all settings on show: a way to the town", (await s.ev(change)) === "Ort ändern");
    await s.click("#weather-dialog .weather__foot button");
    check("…which ends in the field for it", (await s.until("document.activeElement?.id === 'settings-town'")) === true && !(await s.ev(Q.open)), await s.ev("document.activeElement?.id"));
    check("no page exceptions", s.real().length === 0, s.real());
  } finally { s.close(); }
}

/** The states besides the usual one. */
async function states() {
  console.log("\nstates");
  let s = await session({ simple: true });
  try {
    await s.show();
    check("simple mode: to be read, nothing to set", (await s.ev(`${D}.querySelectorAll('.weather__foot button').length`)) === 0 && (await s.ev(Q.parts)).length === 4);
  } finally { s.close(); }
  s = await session({ fetchedAt: NOW - 20 * HOUR });
  try {
    await s.show();
    const text = await s.ev(`${D}.innerText`);
    check("an old forecast says so, with its day", /schon etwas älter/.test(text) && /Stand Freitag, 18:05 Uhr/.test(text), text);
    await s.shot("old-1366");
  } finally { s.close(); }
  s = await session({ weather: { ...report, hours: [], days: report.days.slice(0, 2) } });
  try {
    await s.show();
    check("little data: what there is, and that more will come", (await s.ev(Q.days)).length === 2 && /nächsten Aktualisierung/.test(await s.ev(`${D}.innerText`)) && (await s.ev(`${D}.querySelector('.weather__today').hidden`)) === true);
    await s.shot("partial-1366");
  } finally { s.close(); }
  s = await session({ weather: null });
  try {
    check("no town: no button", (await s.ev(Q.glance)) === null);
    await s.ev("document.querySelector('.when').focus()");
    await s.key("Tab", "Tab", 9);
    check("…nor does the keyboard stop at one", (await s.ev(Q.onGlance)) === false && (await s.ev("document.activeElement?.closest('.top__do') !== null")), await s.ev("document.activeElement?.outerHTML.slice(0, 80)"));
  } finally { s.close(); }
  // Rain that comes only at night, in the line of the day before it.
  const nightly = { ...report, days: report.days.map((d, i) => ({ ...d, condition: "clear", precipitation: [0, 0.1, 0, 0.3, 0.7, 0, 0, 0][i], night: [0.7, 0, 1, 0.8, 0.7, 0.2, 0, 0][i] })) };
  for (const [lang, width, height, want] of [
    ["de-DE", 1366, 650, "nachts 70 %||nachts 100 %|30 %+nachts 80 %|70 %|nachts 20 %|"], ["en-US", 1366, 650, "night 70%||night 100%|30%+night 80%|70%|night 20%|"], ["de-DE", 390, 780, "nachts 70 %||nachts 100 %|30 %+nachts 80 %|70 %|nachts 20 %|"],
  ]) {
    s = await session({ weather: nightly, lang, width, height });
    try {
      await s.show();
      const lines = await s.ev(`[...${D}.querySelectorAll('.days li')].map((li) => [...li.querySelectorAll('.chance > [aria-hidden=true]:not(svg)')].map((e) => e.textContent.replace(/\u00a0/g, ' ')).join('+')).join('|')`);
      check(`[${lang}, ${width}] rain at night says so, beside the day's symbol`, lines === want, lines);
      for (const text of ["normal", "large", "xlarge"]) {
        await s.ev(`document.documentElement.dataset.text = ${JSON.stringify(text)}`);
        const bad = { cut: await s.ev(Q.cut), overlaps: await s.ev(Q.overlaps), tiny: await s.ev(Q.tiny) };
        check(`[${lang}, ${width}] …${text}: it fits`, Object.values(bad).every((l) => l.length === 0), bad);
        await s.shot(`nights-${lang.slice(0, 2)}-${width}-${text}`);
      }
      check(`[${lang}, ${width}] …and is read out in full`, (await s.ev(`${D}.querySelector('.days li .vh:not(:first-of-type)') !== null && [...${D}.querySelectorAll('.days .chance .vh')][0].textContent`)).replace(/\u00a0/g, " ") === (lang === "de-DE" ? "Regen oder Schnee in der Nacht: 70 %" : "Rain or snow at night: 70%"));
    } finally { s.close(); }
  }
}

/** Little room in the top line: the weather gets shorter, but is always there, to be seen, hit and reached by the keyboard. */
async function room() {
  const G = `(() => {
    const box = document.querySelector(".beside__weather"), b = document.querySelector("#weather-btn");
    const [p, r] = [box.getBoundingClientRect(), b.getBoundingClientRect()];
    const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    const others = [...document.querySelectorAll(".when, .top__do .act")].filter((e) => e.offsetParent && getComputedStyle(e).visibility !== "hidden").map((e) => e.getBoundingClientRect());
    return {
      text: b.innerText.replace(/\\u00a0/g, " ").trim(), symbol: !!b.querySelector("svg.sky"), name: b.getAttribute("aria-label"), width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10,
      whole: r.left >= p.left - 1 && r.right <= p.right + 1 && r.top >= p.top - 1 && r.bottom <= p.bottom + 1 && r.left >= 0 && r.right <= innerWidth,
      hit: !!at && b.contains(at), covers: others.some((o) => o.left < r.right - 1 && r.left < o.right - 1 && o.top < r.bottom - 8 && r.top < o.bottom - 8), wide: document.documentElement.scrollWidth - innerWidth,
      stop: b.tabIndex === 0 && b.offsetParent !== null && getComputedStyle(b).visibility === "visible", top: Math.round(document.querySelector(".top").getBoundingClientRect().height),
    };
  })()`;
  for (const lang of ["de-DE", "en-US"]) {
    console.log(`\nroom, ${lang}`);
    const s = await session({ lang });
    const name = lang === "de-DE" ? "Köln 11° · morgen 10°. Wetter für Köln anzeigen" : "Köln 11° · 10° tomorrow. Show the weather for Köln";
    const forms = new Set();
    try {
      for (const [width, height] of [[1366, 650], [1093, 520], [911, 700], [768, 1024], [390, 780], [360, 740]]) {
        await s.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
        const said = [];
        const bad = [];
        for (const text of ["normal", "large", "xlarge"]) {
          await s.ev(`document.documentElement.dataset.text = ${JSON.stringify(text)}; scrollTo(0, 0)`);
          await sleep(250);
          const g = await s.ev(G);
          const form = /·/.test(g.text) ? "town, now and tomorrow" : /Köln/.test(g.text) ? "town and now" : g.symbol && g.text === "11°" ? "symbol and now" : g.symbol && g.text === "" ? "symbol" : "?";
          forms.add(form);
          said.push(`${text}: ${form}`);
          if (!(g.whole && g.hit && g.stop && !g.covers && g.wide <= 0 && g.width >= 43.5 && g.height >= 43.5 && g.name === name && form !== "?")) bad.push([text, g]);
          await s.shot(`top-${lang.slice(0, 2)}-${width}-${text}`);
        }
        check(`[${width}] the weather is there at every text size, whole, 44 px, by its full name — ${said.join("; ")}`, bad.length === 0, bad);
      }
      check("…and gets shorter step by step", forms.has("town, now and tomorrow") && forms.has("town and now") && forms.size >= 3, [...forms]);
      // Where it is shortest: by keyboard there and into the view, and back.
      await s.ev("document.querySelector('.when').focus()");
      await s.key("Tab", "Tab", 9);
      check("Tab leads from the date to the weather", await s.ev(Q.onGlance), await s.ev("document.activeElement?.id"));
      check("…which can be seen to have the focus", (await s.ev("getComputedStyle(document.activeElement).outlineStyle")) !== "none");
      await s.ev("document.activeElement.click()");
      check("…and opens the view", await s.until(Q.open));
      await s.key("Escape", "Escape", 27);
      check("…back on it, in the same short form", (await s.until(Q.onGlance)) === true);
      // The weather is drawn anew under the focus, and the window grows again.
      await s.ev(`new BroadcastChannel("fedi-news:wall").postMessage({ type: "startPage" }); 0`);
      await sleep(400);
      check("new weather doesn't take the focus away", await s.ev(Q.onGlance));
      await s.send("Emulation.setDeviceMetricsOverride", { width: 1366, height: 650, deviceScaleFactor: 1, mobile: false });
      await s.ev("document.documentElement.dataset.text = 'normal'");
      check("room again: all of it is back", (await s.until(G, (g) => /·/.test(g.text))).whole === true && (await s.ev(Q.onGlance)));
      check("no page exceptions", s.real().length === 0, s.real());
    } finally { s.close(); }
  }
}

/** Every window, language and theme, at the largest text; the usual ones at normal size for the eye. */
async function looks() {
  for (const [width, height] of [[1366, 650], [1093, 520], [390, 780]]) {
    for (const lang of ["de-DE", "en-US"]) {
      const theme = lang === "de-DE" ? "light" : "dark";
      console.log(`\n${width}×${height}, ${lang}`);
      const s = await session({ width, height, lang, theme });
      try {
        for (const text of ["normal", "large", "xlarge"]) {
          await s.ev(`document.documentElement.dataset.text = ${JSON.stringify(text)}; window.scrollTo(0, 0)`);
          await s.until("document.querySelector('#weather-btn').offsetParent !== null");
          await sleep(200); // as long as the top line needs to settle
          const before = await s.ev(Q.page);
          await s.ev("document.querySelector('#weather-btn').click()");
          await s.until(Q.open);
          check(`${text}: it opens at its beginning, wherever it was left`, (await s.ev(`${D}.querySelector('.dlg__body').scrollTop`)) === 0);
          const bad = { cut: await s.ev(Q.cut), overlaps: await s.ev(Q.overlaps), small: await s.ev(Q.small), tiny: await s.ev(Q.tiny), faint: await s.ev(Q.faint) };
          check(`${text}: all of it inside, nothing on top of another, under 44 px, under 15 px or faint`, Object.values(bad).every((l) => l.length === 0), bad);
          if (width === 1366) check(`${text}: all at once, no scrolling`, (await s.ev(`(() => { const b = ${D}.querySelector('.dlg__body'); return b.scrollHeight - b.clientHeight; })()`)) <= 0);
          check(`${text}: the page behind stands still`, (await s.ev(Q.page)) === before);
          for (const t of ["light", "dark"]) {
            await s.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: t }] });
            if (t !== theme) check(`${text}: readable in ${t}, too`, (await s.ev(Q.faint)).length === 0, await s.ev(Q.faint));
            await s.shot(`${lang.slice(0, 2)}-${width}-${t}-${text}`);
          }
          if (width === 390) {
            await s.ev(`${D}.querySelector('.dlg__body').scrollTop = 9999`);
            await s.shot(`${lang.slice(0, 2)}-${width}-dark-${text}-end`);
          }
          await s.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
          await s.key("Escape", "Escape", 27);
          await s.until(`!(${Q.open})`);
          await sleep(150); // the step back in the history
        }
        check("no page exceptions", s.real().length === 0, s.real());
      } finally { s.close(); }
      await sleep(600);
    }
  }
}

for (const part of [opening, states, room, looks]) {
  try {
    await part();
  } catch (err) {
    check(`${part.name} ran through`, false, String(err?.stack ?? err));
  }
}
console.log(`\n${failed ? `${failed} check(s) FAILED, ` : ""}${passed} passed — pictures in ${outDir}`);
await sleep(700);
process.exit(failed ? 1 : 0);

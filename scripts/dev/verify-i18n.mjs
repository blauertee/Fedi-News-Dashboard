/**
 * Browser check of the language support: locale choice, the German UI, and German
 * labels fitting their buttons.
 *
 *   npm run build && npm run serve      # in another terminal (port 8080)
 *   node --experimental-websocket scripts/dev/verify-i18n.mjs [outDir] [scenario…]
 *
 * Each scenario launches a fresh headless Chrome with a given browser language
 * (`--lang` + `--accept-lang`), optionally plants a fake session and news pool
 * and stubs the fake instance (front-page.fixtures.mjs), then checks the DOM
 * against public/lang/<tag>.json. Screenshots land in outDir at 1280px and 390px;
 * every scenario also checks for horizontal page overflow and for visible buttons /
 * labels whose text is cut off (German runs longer than English).
 *
 * Scenarios: loginDe, loginEn, loginSwitch, pageDe, errorsDe, emptyDe,
 * storedChoice, standalone (needs `make app`), extension (needs
 * `make extension`). Default: all.
 */
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch, evaluate, sleep, stubNetwork, started, leaving, reload } from "./cdp.mjs";
import { INSTANCE, MINUTE, pool, seedScript, server } from "./front-page.fixtures.mjs";

const URL_ = process.env.URL || "http://localhost:8080/";
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const lang = (tag) => JSON.parse(readFileSync(join(repo, `public/lang/${tag}.json`), "utf8"));
const DE = lang("de-DE");
const EN = lang("en-US");
const [outDir = join(tmpdir(), "fedi-i18n"), ...only] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

let failed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failed++;
}

const Q = {
  lang: "document.documentElement.lang",
  title: "document.title",
  loginTitle: "document.querySelector('.login__title')?.textContent ?? null",
  options: (id) => `[...document.querySelectorAll('#${id} option')].map((o) => o.textContent)`,
  selected: (id) => `document.querySelector('#${id}')?.value ?? null`,
  state: "document.querySelector('.beside__state')?.textContent ?? ''",
  notice: "document.querySelector('.notice__text')?.textContent ?? null",
  empty: "document.querySelector('.empty__title')?.textContent ?? null",
  emptyText: "document.querySelector('.empty__text')?.textContent ?? ''",
  emptyButtons: "[...document.querySelectorAll('.empty button')].map((b) => b.textContent)",
  // Against the emulated width: a mobile viewport widens itself to fit
  // overflowing content, so `innerWidth` alone would hide the overflow.
  overflow: (width) => `document.documentElement.scrollWidth > ${width} || window.innerWidth > ${width}`,
  // Visible controls whose own text doesn't fit (ellipsis/clipping or spill). A
  // tab carries its bold width along, a story's address may be cut on purpose.
  clipped: `[...document.querySelectorAll('button, select, .set__name, .login__language-label, .notice__text, .end__title')]
    .filter((el) => el.offsetParent !== null && el.getClientRects().length > 0 && !el.matches('.contents__line, .editions button'))
    .filter((el) => el.scrollWidth > el.clientWidth + 1)
    .map((el) => (el.className || el.tagName) + ': ' + (el.textContent || el.value).trim().slice(0, 40))`,
};

async function session(name, { width = 1280, height = 900, locale, seed, route, url = URL_, args = [], waitFor } = {}) {
  const browser = await launch({
    width, height, quiet: true, waitFor,
    args: ["--disable-web-security", `--lang=${locale}`, `--accept-lang=${locale}`, ...args],
  });
  const { send } = browser;
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  await send("Page.enable");
  if (route) await stubNetwork(browser, route);
  if (url) {
    await send("Page.navigate", { url });
    await started(send);
  }
  if (seed) {
    if ((await evaluate(send, seed)) !== "seeded") throw new Error("couldn't seed the page's storage");
    await reload(send);
    await until((expr) => evaluate(send, expr), "!!document.querySelector('.view .story, .empty')", Boolean, 15000);
  }
  const ev = (expr) => evaluate(send, expr);
  const shot = async (label) => {
    const r = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(outDir, `${name}-${label}-${width}.png`), Buffer.from(r.result.data, "base64"));
  };
  const click = (selector) => ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
  /** Choose in a language select; the app then reloads by itself (`reloaded`). */
  const pick = async (selector, value) => (await leaving(send)) && ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('change')); return true; })()`);
  const reloaded = async () => {
    await started(send);
    await sleep(1500);
  };
  return { ...browser, width, ev, shot, click, pick, reloaded };
}

async function until(ev, expr, want, ms = 15000) {
  const t0 = Date.now();
  let v;
  while (Date.now() - t0 < ms) {
    v = await ev(expr);
    if (want(v)) return v;
    await sleep(200);
  }
  return v;
}

async function fits(s, label) {
  check(`${label}: no horizontal overflow`, (await s.ev(Q.overflow(s.width))) === false);
  const clipped = await s.ev(Q.clipped);
  check(`${label}: no cut-off labels`, clipped.length === 0, clipped.join(" | "));
}

function reportErrors(s) {
  const real = s.errors.filter((e) => !/social\.invalid|ERR_|Failed to load resource|net::/.test(e));
  check("no page exceptions", real.length === 0, real.slice(0, 2).join(" | "));
}

const run = async (s, body) => {
  try {
    await body();
    reportErrors(s);
  } finally {
    s.close();
  }
};

// ---- scenarios -------------------------------------------------------------------

const scenarios = {
  async loginDe() {
    for (const width of [1280, 390]) {
      const s = await session("loginDe", { width, locale: "de-DE" });
      await run(s, async () => {
        check(`[${width}] first run in a German browser → German login`, (await s.ev(Q.loginTitle)) === DE.login.title, await s.ev(Q.loginTitle));
        check(`[${width}] <html lang> is de-DE`, (await s.ev(Q.lang)) === "de-DE");
        check(`[${width}] document title from the locale`, (await s.ev(Q.title)) === DE.app.documentTitle);
        const options = await s.ev(Q.options("login-language"));
        check(`[${width}] language switch: Automatisch (Deutsch) / Deutsch / English`, JSON.stringify(options) === JSON.stringify(["Automatisch (Deutsch)", "Deutsch", "English"]), JSON.stringify(options));
        check(`[${width}] …set to automatic`, (await s.ev(Q.selected("login-language"))) === "auto");
        await s.click(".login__submit");
        await sleep(200);
        check(`[${width}] empty submit → German hint`, (await s.ev("document.querySelector('#login-status').textContent")) === DE.login.missingInstance);
        await fits(s, `[${width}] login`);
        await s.shot("login");
      });
    }
  },

  async loginEn() {
    const s = await session("loginEn", { locale: "en-US" });
    await run(s, async () => {
      check("English browser → English login", (await s.ev(Q.loginTitle)) === EN.login.title);
      check("<html lang> is en-US", (await s.ev(Q.lang)) === "en-US");
      check("language switch: Automatic (English) / Deutsch / English", JSON.stringify(await s.ev(Q.options("login-language"))) === JSON.stringify(["Automatic (English)", "Deutsch", "English"]));
      await s.shot("login");
    });
  },

  async loginSwitch() {
    const s = await session("loginSwitch", { locale: "de-AT" });
    await run(s, async () => {
      check("de-AT browser → German (primary-subtag match)", (await s.ev(Q.loginTitle)) === DE.login.title);
      await s.pick("#login-language", "en-US");
      await s.reloaded();
      check("picking English on the login screen reloads in English", (await s.ev(Q.loginTitle)) === EN.login.title && (await s.ev(Q.lang)) === "en-US");
      check("…and stores the choice", (await s.ev("window.__fedi.storage.get('PROFILE', 'uiLocale', 1)")) === "en-US");
      await leaving(s.send);
      await s.send("Page.reload");
      await s.reloaded();
      check("…which survives a reload", (await s.ev(Q.loginTitle)) === EN.login.title);
      check("…with English selected in the switch", (await s.ev(Q.selected("login-language"))) === "en-US");
      await s.pick("#login-language", "auto");
      await s.reloaded();
      check("back to automatic → German again", (await s.ev(Q.loginTitle)) === DE.login.title);
    });
  },

  async pageDe() {
    for (const width of [1280, 390]) {
      const s = await session("pageDe", { width, locale: "de-DE", seed: seedScript({ items: pool(60), lastFetchAt: Date.now(), profile: { feedSource: [{ kind: "home" }, 1] } }), route: server({ lists: [{ id: "7", title: "Zeitungen" }] }).route });
      await run(s, async () => {
        const state = await until(s.ev, Q.state, (v) => v !== "");
        check(`[${width}] "${DE.update.upToDate}"`, state === DE.update.upToDate, state);
        check(`[${width}] the tabs, short and with their full names`, JSON.stringify(await s.ev("[...document.querySelectorAll('.tab[id^=tab-]')].map((t) => [t.textContent, t.getAttribute('aria-label')])")) === JSON.stringify(["overview", "germany", "world", "region", "economy", "science", "culture", "sport", "videos", "more"].map((v) => [DE.view.tabs[v], DE.view.names[v]])));
        check(`[${width}] the top buttons`, JSON.stringify(await s.ev("[...document.querySelectorAll('.top__do .act[id]')].map((b) => b.textContent)")) === JSON.stringify([DE.top.sources, DE.top.interests, DE.top.saved, DE.top.settings]));
        check(`[${width}] the edition by its part of the day`, new RegExp(`^(${Object.values(DE.edition.names).join("|")}) · Stand \\d{1,2}:\\d{2}$`).test(await s.ev("document.querySelector('.when__edition').textContent")), await s.ev("document.querySelector('.when__edition').textContent"));
        check(`[${width}] times with "Uhr"`, /\d{1,2}:\d{2} Uhr|gestern/.test(await s.ev("document.querySelector('.meta').textContent")), await s.ev("document.querySelector('.meta').textContent"));
        check(`[${width}] a story's buttons`, (await s.ev("document.querySelector('.save__word').textContent")) === DE.story.save && (await s.ev("document.querySelector('.act__word').textContent")) === DE.story.options);
        await fits(s, `[${width}] overview`);
        await s.shot("overview");
        await s.click("#tab-more");
        check(`[${width}] the end of the edition`, (await s.ev("document.querySelector('.view:not([hidden]) .end').textContent")).includes(DE.edition.next));
        await fits(s, `[${width}] last view`);
        await s.click("#settings-btn");
        await until(s.ev, "!!document.querySelector('#settings-dialog[open] #settings-language')", Boolean);
        check(`[${width}] Settings dialog in German`, (await s.ev("document.querySelector('#settings-dialog h2').textContent")) === DE.settings.title);
        const opts = await s.ev(Q.options("settings-language"));
        check(`[${width}] Settings language select`, JSON.stringify(opts) === JSON.stringify(["Automatisch (Deutsch)", "Deutsch", "English"]), JSON.stringify(opts));
        const sources = await until(s.ev, Q.options("settings-feed-source"), (v) => v.some((o) => o.includes("Zeitungen")));
        check(`[${width}] list option in German`, sources.includes("Liste: Zeitungen"), sources.join(" | "));
        for (const page of Object.keys(DE.settings.groups)) {
          await s.click(`#settings-tab-${page}`);
          await fits(s, `[${width}] settings, ${page}`);
          await s.shot(`settings-${page}`);
        }
        await s.click("#settings-logout");
        await until(s.ev, "!!document.querySelector('dialog[open] #logout-confirm')", Boolean);
        check(`[${width}] logout dialog in German`, (await s.ev("document.querySelector('dialog[open] h2').textContent")) === DE.logout.title);
        await fits(s, `[${width}] logout`);
        await s.shot("logout");
        await s.ev("document.querySelector('dialog[open]').close()");
        await s.click("#interests-btn");
        await until(s.ev, "!!document.querySelector('dialog[open]')", Boolean);
        await sleep(500);
        await fits(s, `[${width}] interests`);
        await s.shot("interests");
      });
    }
  },

  async errorsDe() {
    const items = pool(40);
    const due = (route) => ({ locale: "de-DE", seed: seedScript({ items, lastFetchAt: Date.now() - 20 * MINUTE }), route: server(route).route });
    const s401 = await session("errorsDe", { width: 390, ...due({ apiStatus: 401 }) });
    await run(s401, async () => {
      const said = await until(s401.ev, Q.notice, Boolean);
      check("401 → a German message for the user", said.endsWith(DE.startPage.status.askSomeone), said);
      await s401.click(".notice__toggle");
      check("…and one for the helper, with 'Erneut anmelden'", (await s401.ev("document.querySelector('.notice__helper').textContent")) === DE.errors.auth.replace("{instance}", INSTANCE) + DE.errors.signInAgain, await s401.ev("document.querySelector('.notice__helper').textContent"));
      await fits(s401, "[390] auth error");
      await s401.shot("auth");
    });
    const reset = new Date(Date.now() + 10 * MINUTE).toISOString();
    const s429 = await session("errorsDe", due({ apiStatus: 429, headers: { "X-RateLimit-Reset": reset, "Access-Control-Expose-Headers": "X-RateLimit-Reset" } }));
    await run(s429, async () => {
      // A short pause is nothing to bother anybody with — unless they ask.
      await sleep(1500);
      check("429 → no message by itself", (await s429.ev(Q.notice)) === null, await s429.ev(Q.notice));
      await s429.click(".update .btn");
      const text = await until(s429.ev, "document.querySelector('.notice__helper p')?.textContent ?? ''", (v) => v !== "");
      check("…asked for news: a German note with a 24-hour clock time", /um \d{1,2}:\d{2} Uhr\.$/.test(text), text);
      await s429.click(".notice__toggle");
      await fits(s429, "[1280] rate limit");
      await s429.shot("rateLimit");
    });
    const cold = await session("errorsDe", { width: 390, locale: "de-DE", seed: seedScript(), route: server({ apiStatus: 503 }).route });
    await run(cold, async () => {
      const title = await until(cold.ev, Q.empty, (v) => v !== null);
      check("cold-start failure → German page", title === DE.app.loadFailed, title);
      check("…offering 'Noch einmal versuchen'", JSON.stringify(await cold.ev(Q.emptyButtons)) === JSON.stringify([DE.errors.tryAgain]));
      await fits(cold, "[390] error page");
      await cold.shot("cold");
    });
  },

  async emptyDe() {
    for (const width of [1280, 390]) {
      const s = await session("emptyDe", { width, locale: "de-DE", seed: seedScript({ cache: { "discover:offered": [true, 1] } }), route: server().route });
      await run(s, async () => {
        const title = await until(s.ev, Q.empty, (v) => v !== null, 20000);
        check(`[${width}] empty timeline → "${DE.empty.title}"`, title === DE.empty.title && (await s.ev(Q.emptyText)) === DE.empty.text, title);
        check(`[${width}] …German actions`, (await s.ev(Q.emptyButtons))[0] === DE.empty.findSources, (await s.ev(Q.emptyButtons)).join(" | "));
        await fits(s, `[${width}] empty state`);
        await s.shot("empty");
      });
    }
    const items = pool(8);
    const hidden = await session("emptyDe", { width: 390, locale: "de-DE", seed: seedScript({ items, lastFetchAt: Date.now(), profile: { blockedOutlets: [items.map((i) => i.outletDomain), 1] } }), route: server().route });
    await run(hidden, async () => {
      check("all hidden → German explanation", (await hidden.ev(Q.emptyText)) === DE.empty.allHidden, await hidden.ev(Q.emptyText));
      check("…and the way to the hidden websites", (await hidden.ev(Q.emptyButtons)).includes(DE.empty.showHidden));
      await fits(hidden, "[390] hidden state");
      await hidden.shot("hidden");
    });
  },

  async storedChoice() {
    const s = await session("storedChoice", { locale: "de-DE", seed: seedScript({ items: pool(60), lastFetchAt: Date.now(), profile: { uiLocale: ["en-US", 1] } }), route: server().route });
    await run(s, async () => {
      const first = await s.ev("[...document.querySelectorAll('.title')].map((t) => t.textContent).join()");
      const state = await until(s.ev, Q.state, (v) => v !== "");
      check("stored English beats the German browser", state === EN.update.upToDate && (await s.ev(Q.lang)) === "en-US", state);
      await s.click("#settings-btn");
      await until(s.ev, "!!document.querySelector('#settings-dialog[open] #settings-language')", Boolean);
      check("Settings shows English selected", (await s.ev(Q.selected("settings-language"))) === "en-US");
      await s.pick("#settings-language", "de-DE");
      await s.reloaded();
      const german = await until(s.ev, Q.state, (v) => v !== "");
      check("picking Deutsch in Settings reloads in German", german === DE.update.upToDate && (await s.ev(Q.lang)) === "de-DE", german);
      check("…and stores it", (await s.ev("window.__fedi.storage.get('PROFILE', 'uiLocale', 1)")) === "de-DE");
      await leaving(s.send);
      await s.send("Page.reload");
      await s.reloaded();
      check("…which survives a reload", (await until(s.ev, Q.state, (v) => v !== "")) === DE.update.upToDate);
      check("the edition survives a language change", (await s.ev("[...document.querySelectorAll('.title')].map((t) => t.textContent).join()")) === first);
    });
  },

  async standalone() {
    const file = join(repo, "build/index.html");
    if (!existsSync(file)) return check("standalone build present (make app)", false);
    for (const [locale, L, auto] of [["de-DE", DE, "Automatisch (Deutsch)"], ["en-US", EN, "Automatic (English)"]]) {
      const s = await session("standalone", { width: 390, locale, url: pathToFileURL(file).href });
      await run(s, async () => {
        check(`file:// standalone in a ${locale} browser → ${locale} login`, (await s.ev(Q.loginTitle)) === L.login.title && (await s.ev(Q.lang)) === locale, await s.ev(Q.loginTitle));
        check(`…with the language switch (${auto})`, (await s.ev(Q.options("login-language")))[0] === auto);
        await s.shot(locale);
      });
    }
  },

  async extension() {
    const ext = join(repo, "dist-ext/chrome");
    if (!existsSync(join(ext, "manifest.json"))) return check("extension build present (make extension)", false);
    // Chrome on Linux takes its UI locale — which picks the extension's
    // _locales — from the environment, not --lang.
    const env = { LANGUAGE: process.env.LANGUAGE, LANG: process.env.LANG };
    Object.assign(process.env, { LANGUAGE: "de", LANG: "de_DE.UTF-8" });
    const s = await session("extension", {
      locale: "de-DE",
      url: null,
      args: [`--load-extension=${ext}`, `--disable-extensions-except=${ext}`],
      waitFor: (t) => t.url.endsWith("/background.js"),
    }).finally(() => {
      for (const [k, v] of Object.entries(env)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
    await run(s, async () => {
      const sw = s.targets.find((t) => t.url.endsWith("/background.js"));
      if (!sw) return check("extension service worker found", false);
      const id = new URL(sw.url).host;
      await s.send("Page.navigate", { url: `chrome-extension://${id}/dashboard.html` });
      await sleep(3000);
      check("extension page in a German browser → German login", (await s.ev(Q.loginTitle)) === DE.login.title, await s.ev(Q.loginTitle));
      check("…html lang de-DE, debug hook absent", (await s.ev(Q.lang)) === "de-DE" && (await s.ev("typeof window.__fedi")) === "undefined");
      await s.send("Page.navigate", { url: "chrome://extensions/" });
      await sleep(1500);
      const name = await s.ev(`(() => { const m = document.querySelector('extensions-manager'); const list = m?.shadowRoot?.querySelector('extensions-item-list'); const item = list?.shadowRoot?.querySelector('extensions-item'); return item?.shadowRoot?.querySelector('#name')?.textContent?.trim() + ' | ' + item?.shadowRoot?.querySelector('#description')?.textContent?.trim(); })()`);
      check("manifest name/description localised (__MSG_*__ → German)", typeof name === "string" && name.includes("Fedi News Dashboard") && name.includes("denen Sie"), name);
      await s.shot("extensions");
    });
  },
};

for (const [name, fn] of Object.entries(scenarios)) {
  if (only.length && !only.includes(name)) continue;
  console.log(`\n# ${name}`);
  try {
    await fn();
  } catch (err) {
    check(`${name} ran`, false, String(err?.stack ?? err).slice(0, 300));
  }
}
console.log(failed ? `\n${failed} check(s) FAILED — screenshots in ${outDir}` : `\nall checks passed — screenshots in ${outDir}`);
process.exit(failed ? 1 : 0);

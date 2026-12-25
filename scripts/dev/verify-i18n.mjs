/**
 * Browser check of the language support (work package 4): locale choice, the
 * German UI, and German labels fitting their buttons.
 *
 *   npm run build && npm run serve      # in another terminal (port 8080)
 *   node --experimental-websocket scripts/dev/verify-i18n.mjs [outDir] [scenario…]
 *
 * Each scenario launches a fresh headless Chrome with a given browser language
 * (`--lang` + `--accept-lang`), optionally plants a fake session + cached wall
 * through the dev debug hook and stubs the fake instance `social.invalid`
 * (like verify-wall.mjs), then checks the DOM against public/lang/<tag>.json.
 * Screenshots land in outDir at 1280px and 390px; every scenario also checks
 * for horizontal page overflow and for visible buttons / labels whose text is
 * cut off (German runs longer than English).
 *
 * Scenarios: loginDe, loginEn, loginSwitch, wallDe, errorsDe, emptyDe,
 * storedChoice, standalone (needs `make app`), extension (needs
 * `make extension`). Default: all.
 */
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch, evaluate, sleep, stubNetwork, started, leaving, reload } from "./cdp.mjs";

const URL_ = process.env.URL || "http://localhost:8080/";
const INSTANCE = "social.invalid";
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

// ---- fixtures (a trimmed copy of verify-wall's) ------------------------------------

function seedScript({ count = 0, blocked = [], due = false, locale = null } = {}) {
  return `(async () => {
    const s = window.__fedi.storage;
    const items = [];
    for (let i = 0; i < ${count}; i++) {
      items.push({
        canonicalUrl: "https://news.example/a" + i,
        postUrl: "https://${INSTANCE}/@n/" + (5000 + i),
        sharers: { [String(5000 + i)]: { favourites: i % 7, reblogs: 1, at: Date.now() } },
        sourcePostCreatedAt: new Date(Date.now() - i * 60000).toISOString(),
        kind: i % 5 === 0 ? "video" : "article",
        title: "Schlagzeile " + i + " — eine Meldung über etwas, das heute passiert ist",
        description: "Eine kurze Beschreibung der Meldung unter der Überschrift.",
        imageUrl: null,
        outletDomain: "news.example",
        tags: ["politics"], topics: ["politics"],
        engagement: { favourites: i % 7, reblogs: 1 },
        popularity: i % 3 === 0 ? 0.8 : 0.5, score: 1 - i / ${Math.max(1, count) * 2},
        interestSignal: i === 1 ? -0.5 : 0, gatingTopic: i === 1 ? "politics" : null, read: false,
      });
    }
    await s.set("SECRET", "instance", "${INSTANCE}", 1);
    await s.set("SECRET", "accessToken", "x", 1);
    if (items.length) {
      await s.set("CACHE", "wallItems", items, 5);
      await s.set("CACHE", "lastFetchAt", Date.now() - (${due} ? 2 * 3600000 : 0), 1);
    }
    ${blocked.length ? `await s.set("PROFILE", "blockedOutlets", ${JSON.stringify(blocked)}, 1);` : ""}
    ${locale ? `await s.set("PROFILE", "uiLocale", ${JSON.stringify(locale)}, 1);` : ""}
    return "seeded";
  })()`;
}

/** A fake instance: an empty home timeline, or every API call failing with `apiStatus`. */
function instanceRoute({ apiStatus = 200, headers = {} } = {}) {
  return (req) => {
    const u = new URL(req.url);
    if (u.host !== INSTANCE) return null;
    if (apiStatus !== 200) return { status: apiStatus, body: { error: "stubbed" }, headers };
    if (u.pathname === "/api/v1/accounts/verify_credentials") {
      return { status: 200, body: { id: "1", acct: "me", display_name: "", url: "", followers_count: 0 } };
    }
    if (u.pathname === "/api/v1/lists") return { status: 200, body: [{ id: "7", title: "Zeitungen" }] };
    if (u.pathname === "/api/v1/timelines/home") return { status: 200, body: [] };
    return { status: 404, body: { error: "not stubbed" } };
  };
}

const Q = {
  lang: "document.documentElement.lang",
  title: "document.title",
  loginTitle: "document.querySelector('.login__title')?.textContent ?? null",
  loginSubmit: "document.querySelector('.login__submit')?.textContent ?? null",
  options: (id) => `[...document.querySelectorAll('#${id} option')].map((o) => o.textContent)`,
  selected: (id) => `document.querySelector('#${id}')?.value ?? null`,
  header: "[...document.querySelectorAll('.app__actions .btn')].map((b) => b.textContent)",
  wallLabel: "document.querySelector('#tile-wall')?.getAttribute('aria-label')",
  status: "document.querySelector('.status__text')?.textContent ?? ''",
  refresh: "document.querySelector('.status__refresh-label')?.textContent ?? ''",
  action: "(() => { const b = document.querySelector('.status__action'); return b && !b.hidden ? b.textContent : null; })()",
  footer: "document.querySelector('.wall-footer__button')?.textContent ?? null",
  empty: "document.querySelector('.wall-empty .wall-empty__title')?.textContent ?? null",
  emptyText: "document.querySelector('.wall-empty .wall-empty__text')?.textContent ?? ''",
  emptyButtons: "[...document.querySelectorAll('.wall-empty button')].map((b) => b.textContent)",
  pop: "document.querySelector('.tile__pop')?.textContent ?? ''",
  // Against the emulated width: a mobile viewport widens itself to fit
  // overflowing content, so `innerWidth` alone would hide the overflow.
  overflow: (width) => `document.documentElement.scrollWidth > ${width} || window.innerWidth > ${width}`,
  // Visible controls whose own text doesn't fit (ellipsis/clipping or spill).
  clipped: `[...document.querySelectorAll('button, select, .status__text, .settings__label, .login__language-label, .wall-footer__note')]
    .filter((el) => el.offsetParent !== null && el.getClientRects().length > 0)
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
    await sleep(2000);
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

async function until(ev, expr, want, ms = 8000) {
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
        check(`[${width}] header buttons in German`, JSON.stringify(await s.ev(Q.header)) === JSON.stringify([DE.app.discover, DE.app.interests, DE.app.settings]));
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

  async wallDe() {
    for (const width of [1280, 390]) {
      const s = await session("wallDe", { width, locale: "de-DE", seed: seedScript({ count: 30 }), route: instanceRoute() });
      await run(s, async () => {
        check(`[${width}] status: "${DE.status.updatedJustNow}"`, (await s.ev(Q.status)) === DE.status.updatedJustNow, await s.ev(Q.status));
        check(`[${width}] refresh button in German`, (await s.ev(Q.refresh)) === DE.status.refresh);
        check(`[${width}] wall aria-label from the locale`, (await s.ev(Q.wallLabel)) === DE.app.wallAriaLabel);
        check(`[${width}] tile actions in German`, (await s.ev("document.querySelector('.tile__ni-main').textContent")) === DE.tile.notInterested);
        check(`[${width}] popularity in German notation`, /\d\s%$/.test(await s.ev(Q.pop)), await s.ev(Q.pop));
        await s.ev("window.scrollTo(0, document.documentElement.scrollHeight)");
        await sleep(600);
        check(`[${width}] footer in German`, (await s.ev(Q.footer)) === DE.wallFooter.loadOlder || (await s.ev(Q.footer)) === DE.wallFooter.showMore, await s.ev(Q.footer));
        await fits(s, `[${width}] wall`);
        await s.shot("footer");
        await s.ev("window.scrollTo(0, 0)");
        await sleep(300);
        await fits(s, `[${width}] header`);
        await s.shot("top");
        // An older refresh time: "Aktualisiert vor 5 Minuten".
        await s.ev(`window.__fedi.storage.set('CACHE', 'lastFetchAt', Date.now() - 5 * 60000 - 1000, 1)`);
        await s.click("#settings-btn");
        await sleep(400);
        check(`[${width}] Settings dialog in German`, (await s.ev("document.querySelector('.settings-dialog[open] .settings__title')?.textContent")) === DE.settings.title);
        const opts = await s.ev(Q.options("settings-language"));
        check(`[${width}] Settings language select`, JSON.stringify(opts) === JSON.stringify(["Automatisch (Deutsch)", "Deutsch", "English"]), JSON.stringify(opts));
        check(`[${width}] list option in German`, (await s.ev(Q.options("settings-feed-source"))).includes("Liste: Zeitungen"));
        await s.ev("document.querySelector('.settings__advanced').open = true");
        await sleep(200);
        await fits(s, `[${width}] settings`);
        await s.shot("settings");
        await s.click("#settings-logout");
        await sleep(400);
        check(`[${width}] logout dialog in German`, (await s.ev("document.querySelector('.logout-dialog[open] .settings__title')?.textContent")) === DE.logout.title);
        await fits(s, `[${width}] logout`);
        await s.shot("logout");
        await s.ev("document.querySelector('dialog[open]').close()");
        await s.click("#interests-btn");
        await sleep(500);
        await fits(s, `[${width}] interests`);
        await s.shot("interests");
      });
    }
  },

  async errorsDe() {
    const s401 = await session("errorsDe", { width: 390, locale: "de-DE", seed: seedScript({ count: 24, due: true }), route: instanceRoute({ apiStatus: 401 }) });
    await run(s401, async () => {
      const action = await until(s401.ev, Q.action, (v) => v === DE.errors.signInAgain);
      check("401 → 'Erneut anmelden'", action === DE.errors.signInAgain, action);
      check("…with the German message", (await s401.ev(Q.status)) === DE.errors.auth.replace("{instance}", INSTANCE), await s401.ev(Q.status));
      await fits(s401, "[390] auth error header");
      await s401.shot("auth");
    });
    const reset = new Date(Date.now() + 10 * 60_000).toISOString();
    const s429 = await session("errorsDe", {
      locale: "de-DE",
      seed: seedScript({ count: 24, due: true }),
      route: instanceRoute({ apiStatus: 429, headers: { "X-RateLimit-Reset": reset, "Access-Control-Expose-Headers": "X-RateLimit-Reset" } }),
    });
    await run(s429, async () => {
      const text = await until(s429.ev, Q.status, (v) => /Kurze Pause/.test(v));
      check("429 → German note with a 24-hour clock time", /um \d{2}:\d{2} Uhr\.$/.test(text), text);
      await fits(s429, "[1280] rate-limit header");
      await s429.shot("rateLimit");
    });
    const cold = await session("errorsDe", { width: 390, locale: "de-DE", seed: seedScript({ count: 0 }), route: instanceRoute({ apiStatus: 503 }) });
    await run(cold, async () => {
      const title = await until(cold.ev, Q.empty, (v) => v !== null);
      check("cold-start failure → German error card", title === DE.app.timelineErrorTitle, title);
      check("…offering 'Noch einmal versuchen'", JSON.stringify(await cold.ev(Q.emptyButtons)) === JSON.stringify([DE.errors.tryAgain]));
      await fits(cold, "[390] error card");
      await cold.shot("cold");
    });
  },

  async emptyDe() {
    for (const width of [1280, 390]) {
      const s = await session("emptyDe", { width, locale: "de-DE", seed: seedScript({ count: 0 }), route: instanceRoute() });
      await run(s, async () => {
        const title = await until(s.ev, Q.empty, (v) => v !== null, 10000);
        check(`[${width}] empty timeline → "${DE.tileWall.emptyTitle}"`, title === DE.tileWall.emptyTitle, title);
        check(`[${width}] …German plural for the time span`, /in den letzten \d+ Stunden/.test(await s.ev(Q.emptyText)), await s.ev(Q.emptyText));
        check(`[${width}] …German actions`, (await s.ev(Q.emptyButtons)).includes(DE.tileWall.emptySettings));
        await fits(s, `[${width}] empty state`);
        await s.shot("empty");
      });
    }
    const hidden = await session("emptyDe", { width: 390, locale: "de-DE", seed: seedScript({ count: 5, blocked: ["news.example"] }), route: instanceRoute() });
    await run(hidden, async () => {
      check("all hidden → German title", (await hidden.ev(Q.empty)) === DE.tileWall.emptyHiddenTitle);
      check("…German plural with the count", (await hidden.ev(Q.emptyText)).startsWith("Alle 5 Nachrichten"), await hidden.ev(Q.emptyText));
      await fits(hidden, "[390] hidden state");
      await hidden.shot("hidden");
    });
  },

  async storedChoice() {
    const s = await session("storedChoice", { locale: "de-DE", seed: seedScript({ count: 24, locale: "en-US" }), route: instanceRoute() });
    await run(s, async () => {
      check("stored English beats the German browser", (await s.ev(Q.status)) === EN.status.updatedJustNow && (await s.ev(Q.lang)) === "en-US", await s.ev(Q.status));
      await s.click("#settings-btn");
      await sleep(300);
      check("Settings shows English selected", (await s.ev(Q.selected("settings-language"))) === "en-US");
      await s.pick("#settings-language", "de-DE");
      await s.reloaded();
      check("picking Deutsch in Settings reloads in German", (await s.ev(Q.status)) === DE.status.updatedJustNow && (await s.ev(Q.lang)) === "de-DE", await s.ev(Q.status));
      check("…and stores it", (await s.ev("window.__fedi.storage.get('PROFILE', 'uiLocale', 1)")) === "de-DE");
      await leaving(s.send);
      await s.send("Page.reload");
      await s.reloaded();
      check("…which survives a reload", (await s.ev(Q.status)) === DE.status.updatedJustNow);
      check("the wall survives a language change", (await s.ev("document.querySelectorAll('#tile-wall > .tile').length")) === 20);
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

/**
 * Browser check of the wall features (work package 3) against the dev page,
 * with a seeded cache and a stubbed network — no real instance needed.
 *
 *   npm run build && npm run serve      # in another terminal (port 8080)
 *   node --experimental-websocket scripts/dev/verify-wall.mjs [outDir] [scenario…]
 *
 * Each scenario launches a fresh headless Chrome (clean profile, web security
 * off like the dev surface), plants a fake session + cached wall through the
 * dev debug hook, stubs `social.invalid` (the fake instance) and the news
 * pages through the CDP Fetch domain, then drives the page and checks the
 * DOM. Screenshots land in outDir (default: the OS temp dir) at 1280px and
 * 390px. Prints one line per check and exits non-zero if any failed.
 *
 * Scenarios: showMore, loadOlder, auth, server, rateLimit, coldError, hidden,
 * noNews, pill, autoApply, dismiss, filterEmpty, discardedWall, olderGap, startPage, missingList, logout, rebuild, pool (default: all).
 *
 * Locale-pinned: Chrome runs with --lang/--accept-lang en-US, so the app's
 * "Automatic" language is English and the checks read English text (some
 * straight from public/lang/en-US.json). The German UI is checked by
 * scripts/dev/verify-i18n.mjs.
 */
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, evaluate, sleep, stubNetwork, started, leaving, reload } from "./cdp.mjs";

const URL_ = process.env.URL || "http://localhost:8080/";
const INSTANCE = "social.invalid";
const LOCALE = "en-US";
const L = JSON.parse(readFileSync(new URL(`../../public/lang/${LOCALE}.json`, import.meta.url), "utf8"));
const [outDir = join(tmpdir(), "fedi-verify"), ...only] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

let failed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failed++;
}

// ---- fixtures ------------------------------------------------------------------

/** Page-side seed: a session, `count` cached items (every fifth a video, playable with `clips`), optional blocks / due refresh. */
function seedScript({ count = 0, blocked = [], due = false, titlePrefix = "Story", clips = false } = {}) {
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
        ...(${clips} && i % 5 === 0 ? { video: { kind: "file", src: "https://news.example/clip" + i + ".mp4", poster: null, width: 0, height: 0, durationSec: 0, provider: "", rule: "file" } } : {}),
        title: "${titlePrefix} " + i + " — a headline about something happening today",
        description: "A short description of the story that appears beneath the headline.",
        imageUrl: null,
        outletDomain: "news.example",
        tags: ["politics"], topics: ["politics"],
        engagement: { favourites: i % 7, reblogs: 1 },
        popularity: 0.5, score: 1 - i / ${Math.max(1, count) * 2},
        interestSignal: 0, gatingTopic: null, read: false,
      });
    }
    await s.set("SECRET", "instance", "${INSTANCE}", 1);
    await s.set("SECRET", "accessToken", "x", 1);
    if (items.length) {
      await s.set("CACHE", "wallItems", items, 5);
      await s.set("CACHE", "lastFetchAt", Date.now() - (${due} ? 2 * 3600000 : 0), 1);
    }
    ${blocked.length ? `await s.set("PROFILE", "blockedOutlets", ${JSON.stringify(blocked)}, 1);` : ""}
    return "seeded";
  })()`;
}

/** A raw Mastodon status linking `https://older.example/s/<id>`. */
function rawStatus(id, minutesAgo) {
  return {
    id: String(id),
    uri: `https://${INSTANCE}/s/${id}`,
    url: `https://${INSTANCE}/@a/${id}`,
    created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    content: "<p>post</p>",
    favourites_count: 3,
    reblogs_count: 1,
    card: { type: "link", url: `https://older.example/s/${id}`, title: `Older story ${id}`, description: "An older story.", image: null, provider_name: "" },
    tags: [{ name: "politics" }],
    reblog: null,
    media_attachments: [],
    account: { id: "1", acct: "a", display_name: "", url: "", followers_count: 0 },
  };
}

const articleHtml = (id) =>
  `<html><head><title>Older story ${id}</title><script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "NewsArticle",
    headline: `Older story ${id}`,
    keywords: "politics",
  })}</script></head><body></body></html>`;

/** A fake instance serving `timeline` (raw statuses) with since/max/limit paging. */
function instanceRoute(opts = {}) {
  const state = { timeline: [], apiStatus: 200, headers: {}, ...opts };
  const requests = [];
  const route = (req) => {
    const { timeline, apiStatus, headers } = state;
    const u = new URL(req.url);
    if (u.host === "older.example") {
      return { status: 200, body: articleHtml(u.pathname.split("/").pop()), headers: { "Content-Type": "text/html" } };
    }
    if (u.host !== INSTANCE) return null;
    requests.push(req.url);
    if (apiStatus !== 200) return { status: apiStatus, body: { error: "stubbed" }, headers };
    if (u.pathname === "/api/v1/accounts/verify_credentials") {
      return { status: 200, body: { id: "1", acct: "me", display_name: "", url: "", followers_count: 0 } };
    }
    if (u.pathname === "/api/v1/lists") return { status: 200, body: [] };
    if (u.pathname === "/api/v1/timelines/home") {
      const since = u.searchParams.get("since_id");
      const max = u.searchParams.get("max_id");
      const limit = Number(u.searchParams.get("limit") || 40);
      const out = timeline
        .filter((s) => (!since || +s.id > +since) && (!max || +s.id < +max))
        .sort((a, b) => +b.id - +a.id)
        .slice(0, limit);
      return { status: 200, body: out };
    }
    return { status: 404, body: { error: "not stubbed" } };
  };
  /** `set({ apiStatus, timeline })` changes the fake instance mid-scenario. */
  return { route, requests, set: (next) => Object.assign(state, next) };
}

// ---- page helpers -----------------------------------------------------------------

const Q = {
  tiles: "document.querySelectorAll('#tile-wall > .tile:not(.tile--placeholder)').length",
  footer: "document.querySelector('.wall-footer')?.dataset.state ?? null",
  footerText: "document.querySelector('.wall-footer')?.innerText ?? ''",
  status: "document.querySelector('.status__text')?.textContent ?? ''",
  action: "(() => { const b = document.querySelector('.status__action'); return b && !b.hidden ? b.textContent : null; })()",
  pill: "(() => { const p = document.querySelector('.update-pill'); return p && !p.hidden ? p.innerText.replace(/\\s+/g, ' ').trim() : null; })()",
  firstTitle: "document.querySelector('#tile-wall > .tile .tile__title')?.textContent ?? ''",
  lastTitle: "[...document.querySelectorAll('#tile-wall > .tile .tile__title')].at(-1)?.textContent ?? ''",
  empty: "document.querySelector('.wall-empty .wall-empty__title')?.textContent ?? null",
  emptyButtons: "[...document.querySelectorAll('.wall-empty button')].map((b) => b.textContent)",
  openDialog: "document.querySelector('dialog[open]')?.className ?? null",
  scrollY: "Math.round(window.scrollY)",
  overflow: "document.documentElement.scrollWidth > window.innerWidth",
};

async function session(name, { width = 1280, height = 900, seed, route } = {}) {
  const browser = await launch({ width, height, args: ["--disable-web-security", `--lang=${LOCALE}`, `--accept-lang=${LOCALE}`], quiet: true });
  const { send } = browser;
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  await send("Page.enable");
  if (route) await stubNetwork(browser, route);
  await send("Page.navigate", { url: URL_ });
  await started(send);
  if (seed) {
    if ((await evaluate(send, seed)) !== "seeded") throw new Error("couldn't seed the page's storage");
    await reload(send);
    await sleep(2000);
  }
  const ev = (expr) => evaluate(send, expr);
  const shot = async (label) => {
    const r = await send("Page.captureScreenshot", { format: "png" });
    const file = join(outDir, `${name}-${label}-${width}.png`);
    writeFileSync(file, Buffer.from(r.result.data, "base64"));
    return file;
  };
  const click = (selector) => ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
  return { ...browser, ev, shot, click };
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

function reportErrors(s) {
  const real = s.errors.filter((e) => !/social\.invalid|older\.example|ERR_|Failed to load resource|net::/.test(e));
  check("no page exceptions", real.length === 0, real.slice(0, 2).join(" | "));
}

// ---- scenarios -------------------------------------------------------------------

const scenarios = {
  async showMore() {
    for (const width of [1280, 390]) {
      const s = await session("showMore", { width, seed: seedScript({ count: 48 }), route: instanceRoute().route });
      try {
        check(`[${width}] warm start shows ui.tile.maxVisible (20) tiles`, (await s.ev(Q.tiles)) === 20);
        check(`[${width}] footer offers "Show more"`, (await s.ev(Q.footer)) === "showMore");
        check(`[${width}] status reads "Updated just now"`, (await s.ev(Q.status)) === "Updated just now");
        check(`[${width}] headlines are links, for keyboard and new-tab clicks`, (await s.ev("document.querySelectorAll('.tile .tile__link[href^=\"https://news.example/\"]').length")) === 20);
        await s.ev("window.open = (url) => { window.__opened = [...(window.__opened ?? []), url]; }; document.querySelector('.tile__link').click()");
        check(`[${width}] …a plain click opens the story once, through the opener`, JSON.stringify(await s.ev("window.__opened")) === '["https://news.example/a0"]');
        await s.shot("top");
        await s.ev("window.scrollTo(0, document.documentElement.scrollHeight)");
        const auto = await until(s.ev, Q.tiles, (n) => n > 20, 4000);
        check(`[${width}] reaching the end reveals the next batch automatically`, auto === 32, `tiles=${auto}`);
        await s.click(".wall-footer__button");
        await sleep(300);
        const clicked = await s.ev(Q.tiles);
        check(`[${width}] "Show more" adds another batch`, clicked === 44, `tiles=${clicked}`);
        await s.click(".wall-footer__button");
        await sleep(300);
        check(`[${width}] the reserve is exhausted at 48`, (await s.ev(Q.tiles)) === 48);
        check(`[${width}] footer then offers "Load older"`, (await s.ev(Q.footer)) === "loadOlder");
        check(`[${width}] the first tile never moved`, (await s.ev(Q.firstTitle)).startsWith("Story 0 "));
        check(`[${width}] no horizontal overflow`, (await s.ev(Q.overflow)) === false);
        await s.ev("window.scrollTo(0, document.documentElement.scrollHeight)");
        await sleep(400);
        await s.shot("bottom");
        reportErrors(s);
      } finally {
        s.close();
      }
    }
  },

  async loadOlder() {
    const timeline = Array.from({ length: 40 }, (_, k) => rawStatus(100 + k, 600 + k * 10));
    const fake = instanceRoute({ timeline });
    const s = await session("loadOlder", { seed: seedScript({ count: 24 }), route: fake.route });
    try {
      await s.ev("window.scrollTo(0, document.documentElement.scrollHeight)");
      await until(s.ev, Q.footer, (v) => v === "loadOlder", 4000);
      check("all 24 cached tiles shown, footer offers Load older", (await s.ev(Q.tiles)) === 24 && (await s.ev(Q.footer)) === "loadOlder");
      await s.click(".wall-footer__button");
      const state = await until(s.ev, Q.footer, (v) => v === "end" || v === "loadOlder", 15000);
      const tiles = await s.ev(Q.tiles);
      const maxIds = fake.requests.filter((u) => u.includes("timelines/home")).map((u) => new URL(u).searchParams.get("max_id"));
      check("load older pages below the oldest sharer id", maxIds[0] === "5000", `max_id=${maxIds.join(",")}`);
      check("older stories appended at the end of the wall", tiles === 64 && (await s.ev(Q.lastTitle)).startsWith("Older story"), `tiles=${tiles}`);
      check("the first tile never moved", (await s.ev(Q.firstTitle)).startsWith("Story 0 "));
      check("bottom of the timeline → clear end state", state === "end" && (await s.ev(Q.footerText)).includes("all caught up"), `state=${state}`);
      const cursor = await s.ev("window.__fedi.storage.get('CACHE', 'olderCursor', 3)");
      check("older cursor persisted as exhausted", cursor?.exhausted === true, JSON.stringify(cursor));
      await s.ev("window.scrollTo(0, document.documentElement.scrollHeight)");
      await sleep(400);
      await s.shot("end");
      reportErrors(s);
    } finally {
      s.close();
    }
  },

  async auth() {
    for (const width of [1280, 390]) {
      const s = await session("auth", { width, seed: seedScript({ count: 24, due: true }), route: instanceRoute({ apiStatus: 401 }).route });
      try {
        const action = await until(s.ev, Q.action, (v) => v === "Sign in again");
        check(`[${width}] 401 → "Sign in again" action visible`, action === "Sign in again");
        check(`[${width}] friendly text, no raw HTTP`, /expired/.test(await s.ev(Q.status)) && !/HTTP|401/.test(await s.ev(Q.status)), await s.ev(Q.status));
        check(`[${width}] the cached wall stays up`, (await s.ev(Q.tiles)) === 20);
        check(`[${width}] no horizontal overflow`, (await s.ev(Q.overflow)) === false);
        await s.shot("header");
        reportErrors(s);
      } finally {
        s.close();
      }
    }
  },

  async server() {
    const fake = instanceRoute({ apiStatus: 503 });
    const s = await session("server", { seed: seedScript({ count: 24, due: true }), route: fake.route });
    try {
      const action = await until(s.ev, Q.action, (v) => v === "Try again");
      check('5xx → "Try again" action visible', action === "Try again");
      check("…with a calm message", /having problems/.test(await s.ev(Q.status)), await s.ev(Q.status));
      const before = fake.requests.length;
      await s.click(".status__action");
      for (let i = 0; i < 40 && fake.requests.length === before; i++) await sleep(200);
      check('"Try again" retries through the refresh path', fake.requests.length > before, `${before} → ${fake.requests.length}`);
      check("…and lands back on the error state", (await until(s.ev, Q.action, (v) => v === "Try again")) === "Try again");
      await s.shot("header");
      reportErrors(s);
    } finally {
      s.close();
    }
  },

  async rateLimit() {
    const reset = new Date(Date.now() + 10 * 60_000).toISOString();
    const s = await session("rateLimit", {
      seed: seedScript({ count: 24, due: true }),
      route: instanceRoute({ apiStatus: 429, headers: { "X-RateLimit-Reset": reset, "Access-Control-Expose-Headers": "X-RateLimit-Reset" } }).route,
    });
    try {
      const text = await until(s.ev, Q.status, (v) => /Paused/.test(v));
      check("429 → calm 'paused, trying again at HH:MM' note", /Paused/.test(text) && /\d{1,2}:\d{2}/.test(text), text);
      check("…with no action button", (await s.ev(Q.action)) === null);
      await s.shot("header");
      reportErrors(s);
    } finally {
      s.close();
    }
  },

  async coldError() {
    const fake = instanceRoute({ apiStatus: 503 });
    const s = await session("coldError", { width: 390, seed: seedScript({ count: 0 }), route: fake.route });
    try {
      const title = await until(s.ev, Q.empty, (v) => v !== null);
      check("first load failing → error card, not raw HTTP", title === L.app.timelineErrorTitle && !/HTTP|503/.test(await s.ev("document.querySelector('.wall-empty').innerText")), title);
      check("…offering Try again", JSON.stringify(await s.ev(Q.emptyButtons)) === JSON.stringify(["Try again"]));
      await s.shot("card");
      fake.set({ apiStatus: 200, timeline: Array.from({ length: 12 }, (_, k) => rawStatus(300 + k, 5 + k)) });
      await s.click(".wall-empty button");
      const tiles = await until(s.ev, Q.tiles, (n) => n === 12, 15000);
      check("Try again loads the wall once the server is back", tiles === 12, `tiles=${tiles}`);
      // Tiles stream in before the load finishes; give the header its moment.
      const recovered = await until(s.ev, Q.status, (v) => /Updated/.test(v), 5000);
      check("…and the header recovers", (await s.ev(Q.action)) === null && /Updated/.test(recovered), recovered);
      reportErrors(s);
    } finally {
      s.close();
    }
  },

  async hidden() {
    const s = await session("hidden", { seed: seedScript({ count: 24, blocked: ["news.example"] }), route: instanceRoute().route });
    try {
      check("every cached story blocked → explained empty state (not a blank page)", (await s.ev(Q.empty)) === "Everything here is hidden");
      const buttons = await s.ev(Q.emptyButtons);
      check("…offering to adjust interests or unblock the websites", JSON.stringify(buttons) === JSON.stringify([L.tileWall.emptyInterests, L.tileWall.emptyUnblock]), JSON.stringify(buttons));
      check("…and no footer underneath", (await s.ev(Q.footer)) === "hidden");
      await s.shot("empty");
      await s.click(".wall-empty button");
      await sleep(500);
      check("the first action opens the Interests dialog", /interests/.test((await s.ev(Q.openDialog)) ?? ""), await s.ev(Q.openDialog));
      await s.ev("document.querySelector('dialog[open]').close()");
      await s.ev("[...document.querySelectorAll('.wall-empty button')].at(-1).click()");
      const tiles = await until(s.ev, Q.tiles, (n) => n > 0, 3000);
      check("'Unblock all websites' brings the stories back", tiles === 20 && (await s.ev(Q.empty)) === null, `tiles=${tiles}`);
      check("…and the block list is empty", (await s.ev("window.__fedi.storage.get('PROFILE', 'blockedOutlets', 1)"))?.length === 0);
      reportErrors(s);
    } finally {
      s.close();
    }
  },

  async noNews() {
    for (const width of [1280, 390]) {
      const s = await session("noNews", { width, seed: seedScript({ count: 0 }), route: instanceRoute({ timeline: [] }).route });
      try {
        const title = await until(s.ev, Q.empty, (v) => v !== null);
        check(`[${width}] empty timeline → "No news to show yet"`, title === "No news to show yet");
        const buttons = await s.ev(Q.emptyButtons);
        check(`[${width}] …with load-older / settings / find-accounts actions`, buttons.length === 3, JSON.stringify(buttons));
        check(`[${width}] …explaining the time span`, /last 24 hours/.test(await s.ev("document.querySelector('.wall-empty__text').textContent")));
        check(`[${width}] no horizontal overflow`, (await s.ev(Q.overflow)) === false);
        await s.shot("empty");
        await s.ev("[...document.querySelectorAll('.wall-empty button')].find((b) => /time span/.test(b.textContent)).click()");
        await sleep(500);
        check(`[${width}] "Change time span or list" opens Settings at the time-span field`,
          /settings-dialog/.test((await s.ev(Q.openDialog)) ?? "") && (await s.ev("document.activeElement?.id")) === "settings-min-hours");
        reportErrors(s);
      } finally {
        s.close();
      }
    }
  },

  async pill() {
    const broadcast = `(() => {
      const fresh = [0, 1, 2].map((i) => ({
        canonicalUrl: "https://fresh.example/" + i, postUrl: null,
        sharers: { ["9" + i]: { favourites: 50, reblogs: 9, at: Date.now() } },
        sourcePostCreatedAt: new Date().toISOString(), kind: "article",
        title: "Fresh story " + i, description: "Just in.", imageUrl: null, outletDomain: "fresh.example",
        tags: [], topics: [], engagement: { favourites: 50, reblogs: 9 }, popularity: 0.9,
        score: 5 - i, interestSignal: 0, gatingTopic: null, read: false,
      }));
      new BroadcastChannel("fedi-news:wall").postMessage({ type: "refreshed", at: Date.now() + 1000, newItems: fresh, updated: [] });
      return "posted";
    })()`;
    for (const width of [1280, 390]) {
      const s = await session("pill", { width, seed: seedScript({ count: 30 }), route: instanceRoute().route });
      try {
        await s.ev("window.scrollTo(0, 1500)");
        await sleep(400);
        const firstBefore = await s.ev(Q.firstTitle);
        await s.ev(broadcast);
        const pill = await until(s.ev, Q.pill, (v) => v !== null, 3000);
        check(`[${width}] another tab's refresh while scrolled → pill "3 new stories"`, /3 new stories/.test(pill ?? ""), pill);
        check(`[${width}] …and nothing on the wall moved`, (await s.ev(Q.firstTitle)) === firstBefore && Math.abs((await s.ev(Q.scrollY)) - 1500) < 5);
        check(`[${width}] the old "wall order is out of date" banner is gone`, (await s.ev("document.querySelector('.reorder-banner')")) === null);
        await s.shot("pill");
        await s.click(".update-pill__apply");
        await until(s.ev, Q.scrollY, (y) => y === 0, 4000);
        await sleep(600);
        check(`[${width}] clicking it scrolls to the top`, (await s.ev(Q.scrollY)) === 0);
        check(`[${width}] …and applies the new stories`, (await s.ev(Q.firstTitle)) === "Fresh story 0", await s.ev(Q.firstTitle));
        check(`[${width}] …and the pill is gone`, (await s.ev(Q.pill)) === null);
        check(`[${width}] the wall keeps its length`, (await s.ev(Q.tiles)) === 20);
        await s.shot("applied");
        reportErrors(s);
      } finally {
        s.close();
      }
    }
  },

  async autoApply() {
    const s = await session("autoApply", { seed: seedScript({ count: 30 }), route: instanceRoute().route });
    try {
      await s.ev("window.__fedi.config.ui.wall.idleMs = 0");
      await s.ev(`new BroadcastChannel("fedi-news:wall").postMessage({ type: "refreshed", at: Date.now() + 1000, updated: [], newItems: [{
        canonicalUrl: "https://fresh.example/x", postUrl: null, sharers: {}, sourcePostCreatedAt: new Date().toISOString(),
        kind: "article", title: "Fresh at the top", description: "", imageUrl: null, outletDomain: "fresh.example", tags: [], topics: [],
        engagement: { favourites: 0, reblogs: 0 }, popularity: 0.9, score: 9, interestSignal: 0, gatingTopic: null, read: false }] })`);
      const first = await until(s.ev, Q.firstTitle, (v) => v === "Fresh at the top", 3000);
      check("at the top and idle → new story applied in place, no pill", first === "Fresh at the top" && (await s.ev(Q.pill)) === null, first);
      check("…the wall keeps its length", (await s.ev(Q.tiles)) === 20);
      reportErrors(s);
    } finally {
      s.close();
    }
  },

  async dismiss() {
    const s = await session("dismiss", { seed: seedScript({ count: 24 }), route: instanceRoute().route });
    const has = (title) => `[...document.querySelectorAll('.tile__title')].some((t) => t.textContent.startsWith(${JSON.stringify(title)}))`;
    try {
      // A second tab, as another document of the same origin.
      await s.ev(`new Promise((r) => { const f = document.createElement("iframe"); f.id = "tab2"; f.style.cssText = "width:1280px;height:900px"; f.onload = () => setTimeout(r, 1500); f.src = location.href; document.body.append(f); })`);
      const inTab2 = (expr) => s.ev(`(() => { const document = window.top.document.querySelector("#tab2").contentDocument; return ${expr}; })()`);
      check("both tabs show the story", (await s.ev(has("Story 0 "))) && (await inTab2(has("Story 0 "))));
      await s.click("#tile-wall > .tile .tile__ni-main");
      await sleep(600);
      check("dismissed: gone here", !(await s.ev(has("Story 0 "))));
      check("…and in the other tab", !(await inTab2(has("Story 0 "))));
      // The other tab saves its wall (any later change does), then a new tab opens.
      await s.ev(`document.querySelector("#tab2").contentDocument.querySelector("#tile-wall > .tile .tile__ni-main").click()`);
      await sleep(400);
      await reload(s.send);
      await sleep(2000);
      check("…and stays away in a new tab", (await s.ev(Q.tiles)) === 20 && !(await s.ev(has("Story 0 "))));
      // Somebody else shares the same article: another tab's refresh brings it as new.
      await s.ev(`new BroadcastChannel("fedi-news:wall").postMessage({ type: "refreshed", at: Date.now() + 1000, updated: [], newItems: [{
        canonicalUrl: "https://news.example/a0", postUrl: null, sharers: {}, sourcePostCreatedAt: new Date().toISOString(),
        kind: "article", title: "Story 0 again", description: "", imageUrl: null, outletDomain: "news.example", tags: [], topics: [],
        engagement: { favourites: 0, reblogs: 0 }, popularity: 0.9, score: 9, interestSignal: 0, gatingTopic: null, read: false }] })`);
      await sleep(500);
      check("…even when somebody else shares it later", (await s.ev(Q.pill)) === null && !(await s.ev("window.__fedi.items().some((i) => i.title.startsWith('Story 0'))")));
      reportErrors(s);
    } finally {
      s.close();
    }
  },

  async filterEmpty() {
    // Six stories, two of them videos; the wall shows only videos.
    const s = await session("filterEmpty", { seed: seedScript({ count: 6, clips: true }), route: instanceRoute().route });
    try {
      await s.click('.wall-filter__option[data-filter="videos"]');
      await sleep(300);
      check("the filter shows the two videos", (await s.ev(Q.tiles)) === 2);
      await s.click("#tile-wall > .tile .tile__ni-main");
      await sleep(400);
      check("one dismissed: no card yet", (await s.ev(Q.empty)) === null);
      await s.click("#tile-wall > .tile:not(.tile--placeholder) .tile__ni-main");
      const title = await until(s.ev, Q.empty, (v) => v !== null, 3000);
      check("the last video dismissed: the page explains itself instead of blank slots", title === L.tileWall.emptyVideosTitle, title);
      await s.shot("videos");
      await s.ev(`[...document.querySelectorAll(".wall-empty button")].find((b) => b.textContent === ${JSON.stringify(L.tileWall.emptyShowAll)})?.click()`);
      await sleep(300);
      check("…and leads back to the articles", (await s.ev(Q.tiles)) === 4);
      reportErrors(s);
    } finally {
      s.close();
    }
  },

  async discardedWall() {
    // An update changed the item shape: the saved wall is unreadable, the recent
    // refresh time isn't. That is no "nothing to show": the wall loads anew.
    const timeline = Array.from({ length: 12 }, (_, k) => rawStatus(200 + k, 5 + k));
    const s = await session("discardedWall", {
      seed: seedScript({ count: 24 }).replace('"wallItems", items, 5)', '"wallItems", items, 1)'),
      route: instanceRoute({ timeline }).route,
    });
    try {
      const first = await until(s.ev, Q.firstTitle, (v) => v.startsWith("Older story"), 10000);
      check("a discarded wall is loaded again at once", first.startsWith("Older story"), first);
      check("…in full", (await until(s.ev, Q.tiles, (n) => n === 12, 5000)) === 12);
      reportErrors(s);
    } finally {
      s.close();
    }
  },

  async pool() {
    // A cold start on a day of posts: the last hours paint first, the rest of
    // the day follows by itself — also posts with a picture and no card.
    const day = Array.from({ length: 200 }, (_, i) => rawStatus(9000 - i, 1 + i * 7));
    const picture = {
      ...rawStatus(9001, 1),
      card: null,
      content: '<p>Ladenburg<br />A picture post with a headline of its own<br /><a href="https://older.example/s/picture-post-2026">https://older.example/s/picture-post-2026</a></p>',
      media_attachments: [{ type: "image", url: "https://social.invalid/m/full.png", preview_url: "https://social.invalid/m/small.png", remote_url: null, meta: null }],
      favourites_count: 50,
    };
    const fake = instanceRoute({ timeline: [picture, ...day] });
    const s = await session("pool", { seed: seedScript({ count: 0, due: true }), route: fake.route });
    try {
      const saved = "window.__fedi.storage.get('CACHE', 'wallItems', 5).then((w) => w?.length ?? 0)";
      check("cold start paints the wall", (await until(s.ev, Q.tiles, (n) => n === 20, 10000)) === 20);
      const all = await until(s.ev, saved, (n) => n >= 201, 20000);
      check("…and the whole day follows without a click", all === 201, `stories=${all}`);
      const items = await s.ev("window.__fedi.storage.get('CACHE', 'wallItems', 5).then((w) => w.filter((i) => /picture-post/.test(i.canonicalUrl)))");
      check("a picture post is a story, under its page's title", items.length === 1 && items[0].title === "Older story picture-post-2026", JSON.stringify(items[0]?.title));
      check("…with the account that posted it", Object.values(items[0]?.sharers ?? {})[0]?.acct === "a@social.invalid");
      const pages = fake.requests.filter((u) => u.includes("timelines/home"));
      check("timeline pages stay within the bounds", pages.length <= 14, `pages=${pages.length}`);
      const taps = await s.ev("[window.__fedi.samples.section?.length, window.__fedi.samples.engagement?.at(-1)]").catch(() => null);
      check("debug taps: section and engagement", taps?.[0] > 0 && typeof taps?.[1]?.zeroPercent === "number", JSON.stringify(taps));
      await s.shot("filled");
      reportErrors(s);
    } finally {
      s.close();
    }
  },

  async olderGap() {
    // Another tab's (or the background's) refresh left a stretch unfetched after
    // this tab had reached the end: "Load older" is back.
    const s = await session("olderGap", { seed: seedScript({ count: 10 }), route: instanceRoute().route });
    try {
      const cursor = { source: "home", maxId: "1", oldestAt: 1, exhausted: true };
      await s.ev(`window.__fedi.storage.set("CACHE", "olderCursor", ${JSON.stringify(cursor)}, 3)`);
      await reload(s.send);
      await sleep(2000);
      check("the wall is at its end", (await s.ev(Q.footer)) === "end", await s.ev(Q.footer));
      await s.ev(`window.__fedi.storage.set("CACHE", "olderCursor", ${JSON.stringify({ ...cursor, gap: { maxId: "900", oldestAt: 1, sinceId: "800" } })}, 3)`);
      await s.ev(`new BroadcastChannel("fedi-news:wall").postMessage({ type: "refreshed", at: Date.now() + 1000, updated: [], newItems: [] })`);
      const footer = await until(s.ev, Q.footer, (v) => v === "loadOlder", 3000);
      check("a refresh elsewhere that skipped a stretch brings Load older back", footer === "loadOlder", footer);
      reportErrors(s);
    } finally {
      s.close();
    }
  },

  async startPage() {
    // A feed without news: opening more tabs must not fetch it again each time.
    const quiet = instanceRoute({ timeline: [] });
    let s = await session("startPage", { seed: seedScript({ count: 0 }), route: quiet.route });
    try {
      await until(s.ev, Q.empty, (v) => v !== null);
      const before = quiet.requests.length;
      await reload(s.send);
      await sleep(2000);
      check("empty feed: a new tab explains itself without another fetch", (await s.ev(Q.empty)) === L.tileWall.emptyTitle && before > 0 && quiet.requests.length === before, `${before} → ${quiet.requests.length}`);
      reportErrors(s);
    } finally {
      s.close();
    }
    // Automatic refresh switched off: the same goes for a filled wall.
    const off = instanceRoute({ timeline: [] });
    s = await session("startPage", { seed: seedScript({ count: 24 }), route: off.route });
    try {
      await s.ev(`window.__fedi.storage.set("PROFILE", "progressiveKnobs", { REFRESH_INTERVAL_MS: 0 }, 1)`);
      const before = off.requests.length;
      await reload(s.send);
      await sleep(2000);
      check("refresh off: a new tab soon after a refresh fetches nothing", (await s.ev(Q.tiles)) === 20 && off.requests.length === before, `${before} → ${off.requests.length}`);
      reportErrors(s);
    } finally {
      s.close();
    }
    // Another tab saves its refresh exactly while this one reads the cache.
    s = await session("startPage", { seed: seedScript({ count: 24 }), route: instanceRoute().route });
    try {
      await s.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
        const get = IDBObjectStore.prototype.get;
        let done = false;
        IDBObjectStore.prototype.get = function (key) {
          const req = get.call(this, key);
          if (key === "CACHE:wallItems" && !done) {
            done = true;
            const store = this.transaction.db.transaction("kv", "readwrite").objectStore("kv");
            const read = get.call(store, key);
            read.onsuccess = () => {
              const wall = read.result;
              wall.value.push({ ...wall.value[0], canonicalUrl: "https://fresh.example/x", title: "Fresh from the other tab" });
              store.put(wall, key);
              store.put({ rev: 1, value: Date.now() }, "CACHE:lastFetchAt");
            };
          }
          return req;
        };
      })()` });
      await reload(s.send);
      await sleep(2000);
      const saved = await s.ev(`window.__fedi.storage.get("CACHE", "wallItems", 5).then((w) => w.some((i) => i.title.startsWith("Fresh")))`);
      check("a tab opening during another's save keeps the newer wall", saved === true);
      await s.ev(`document.dispatchEvent(new Event("visibilitychange"))`);
      await sleep(500);
      check("…and catches up with it", await s.ev(`window.__fedi.items().some((i) => i.title.startsWith("Fresh"))`));
      reportErrors(s);
    } finally {
      s.close();
    }
  },

  async missingList() {
    // The list the feed shows was deleted on the server: back to the home timeline.
    const timeline = Array.from({ length: 12 }, (_, k) => rawStatus(400 + k, 5 + k));
    for (const count of [24, 0]) {
      const fake = instanceRoute({ timeline });
      const seed = seedScript({ count, due: true }).replace('return "seeded"', 'await s.set("PROFILE", "feedSource", { kind: "list", listId: "99" }, 1); return "seeded"');
      const s = await session("missingList", { seed, route: fake.route });
      try {
        const first = await until(s.ev, Q.firstTitle, (v) => v.startsWith("Older story"), 15000);
        check(`[${count ? "refresh" : "first load"}] a deleted list falls back to everyone I follow`, first.startsWith("Older story"), first);
        check("…and the setting follows", (await s.ev("window.__fedi.settings.feedSource.kind")) === "home");
        check("…with no error left in the header", (await until(s.ev, Q.status, (v) => /Updated/.test(v), 5000)).includes("Updated"));
        reportErrors(s);
      } finally {
        s.close();
      }
    }
  },

  async logout() {
    for (const width of [1280, 390]) {
      const s = await session("logout", { width, seed: seedScript({ count: 24 }), route: instanceRoute().route });
      try {
        await s.click("#settings-btn");
        await sleep(300);
        await s.click("#settings-logout");
        await sleep(500);
        check(`[${width}] Log out asks first`, /logout-dialog/.test((await s.ev(Q.openDialog)) ?? ""));
        check(`[${width}] "keep my interests" is ticked by default`, (await s.ev("document.querySelector('#logout-keep').checked")) === true);
        await s.shot("dialog");
        if (width === 390) {
          // Wipe-everything path: untick, confirm → profile gone, login screen.
          await s.ev("window.__fedi.storage.set('PROFILE', 'blockedOutlets', ['x.example'], 1)");
          await s.ev("document.querySelector('#logout-keep').checked = false");
          await leaving(s.send);
          await s.click("#logout-confirm");
          await started(s.send);
          await sleep(500);
          check("unticked → profile wiped", (await s.ev("window.__fedi.storage.list('PROFILE')")).length === 0);
          check("…and back at the login screen", (await s.ev("!!document.querySelector('.login')")) === true);
        } else {
          await s.ev("window.__fedi.storage.set('PROFILE', 'blockedOutlets', ['x.example'], 1)");
          await s.ev("window.__fedi.storage.set('PROFILE', 'feedSource', { kind: 'list', listId: '7' }, 1)");
          await leaving(s.send);
          await s.click("#logout-confirm");
          await started(s.send);
          await sleep(500);
          const keys = await s.ev("window.__fedi.storage.list('PROFILE')");
          check("kept → interests/blocks survive logout", keys.includes("blockedOutlets"), JSON.stringify(keys));
          check("…but the account-bound list choice is reset", !keys.includes("feedSource"));
          check("…session + cache wiped", (await s.ev("window.__fedi.storage.list('SECRET')")).length === 0 && (await s.ev("window.__fedi.storage.list('CACHE')")).length === 0);
        }
        reportErrors(s);
      } finally {
        s.close();
      }
    }
  },

  async rebuild() {
    const timeline = Array.from({ length: 30 }, (_, k) => rawStatus(200 + k, 5 + k));
    const fake = instanceRoute({ timeline });
    const s = await session("rebuild", { seed: seedScript({ count: 24 }), route: fake.route });
    try {
      check("starts from the cached wall", (await s.ev(Q.firstTitle)).startsWith("Story 0"));
      await s.click("#settings-btn");
      await sleep(300);
      await s.ev("(() => { const i = document.querySelector('#settings-min-hours'); i.value = '6'; i.dispatchEvent(new Event('change')); })()");
      await s.ev("document.querySelector('dialog[open] form button[type=submit]').click()");
      const first = await until(s.ev, Q.firstTitle, (v) => v.startsWith("Older story"), 15000);
      check("changing the time span rebuilds the wall when Settings closes", first.startsWith("Older story"), first);
      check("…old items gone", !(await s.ev("[...document.querySelectorAll('.tile__title')].some((t) => t.textContent.startsWith('Story '))")));
      const reqs = fake.requests.filter((u) => u.includes("timelines/home"));
      check("…with a full fetch (cursor reset: no since_id)", reqs.length > 0 && !reqs[0].includes("since_id"), reqs[0]);
      check("…and the new window persisted", (await s.ev("window.__fedi.settings.feedKnobs.MIN_TIME_WINDOW_MS")) === 6 * 3600000);
      reportErrors(s);
    } finally {
      s.close();
    }
  },
};

for (const [name, run] of Object.entries(scenarios)) {
  if (only.length && !only.includes(name)) continue;
  console.log(`\n# ${name}`);
  try {
    await run();
  } catch (err) {
    check(`${name} ran`, false, String(err?.stack ?? err).slice(0, 300));
  }
}
console.log(`\n${failed ? `${failed} check(s) FAILED` : "all checks passed"} — screenshots in ${outDir}`);
process.exit(failed ? 1 : 0);

/**
 * Browser check of Discover (work package 1F), with every network answer
 * stubbed: Wikidata (a trimmed real answer from scripts/fixtures/discover/),
 * the publisher directory on ard.social, each account's home server (public
 * profile lookups, answered with a delay so rows stream in) and the user's
 * instance `social.invalid` (search, follow, lists, account statuses).
 *
 *   npm run build && npm run serve      # in another terminal (or URL=…)
 *   node --experimental-websocket scripts/dev/verify-discover.mjs [outDir] [scenario…]
 *
 * Scenarios (default: all), each at 1280 px and 390 px:
 *   firstRunDe — German, a pre-Discover (read-only) session with an empty
 *                wall: Discover opens by itself, rows stream in, the
 *                "allow following" prompt shows and a Follow click points at it.
 *   followDe   — German, follow permission granted: one Follow, "Follow all"
 *                with confirmation and a 429 mid-way, closing fills the wall.
 *   listEn     — English, list mode: the list note, filters + search, the
 *                address field, follow-then-list order on the wire.
 *   carefulDe  — German: a double-click follows once, unfollowing asks first,
 *                "Follow all" does exactly what it named, can be stopped, and
 *                survives an account the server refuses; closing ends the
 *                lookups; a failed permission sign-in is said in the panel.
 *   errorsEn   — English: Wikidata failing (retry works), an empty result.
 * Screenshots land in outDir (look at them).
 */
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, evaluate, sleep, stubNetwork, reload } from "./cdp.mjs";

const URL_ = process.env.URL || "http://localhost:8080/";
const INSTANCE = "social.invalid";
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const json = (path) => JSON.parse(readFileSync(join(repo, path), "utf8"));
const DE = json("public/lang/de-DE.json");
const EN = json("public/lang/en-US.json");
const SPARQL = json("scripts/fixtures/discover/sparql-de.json");
const ACCOUNTS = json("scripts/fixtures/discover/accounts.json");
// Satire with most followers, and a fresh account in a famous outlet's entry.
const wdRow = (id, acct, classes, label) => ({
  item: { value: `http://www.wikidata.org/entity/${id}` }, acct: { value: acct }, sitelinks: { value: "40" },
  classes: { value: classes }, countries: { value: "Q183" }, label: { value: label }, description: { value: `Eintrag zu ${label}` },
});
SPARQL.results.bindings.push(
  wdRow("Q1196249", "derpostillon@mastodon.social", "Q1002697 Q2943864", "Der Postillon"),
  wdRow("Q131478", "derspiegel_news@mastodon.social", "Q41298", "Der Spiegel"),
);
const HEISE = ["heiseonline", "redakteurin", "irgendwer"].map((u, i) => ({
  id: String(70 + i), acct: u, username: u, display_name: u, followers_count: 90000 - i, statuses_count: 9, last_status_at: new Date().toISOString().slice(0, 10), url: `https://social.heise.de/@${u}`,
}));
const KINDS = { results: { bindings: [
  { acct: { value: "heiseonline@social.heise.de" } },
  { acct: { value: "redakteurin@social.heise.de" }, human: { value: "http://www.wikidata.org/entity/Q5" } },
] } };
const [outDir = join(tmpdir(), "fedi-discover"), ...only] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

let failed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failed++;
}

// ---- the fake internet ------------------------------------------------------------

/** A deterministic follower count / last post per address, so rows sort the same each run. */
function profileFor(acct) {
  const [user, host] = acct.split("@");
  let h = 0;
  for (const c of acct) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const inactive = user.startsWith("vorwaerts");
  if (user === "derpostillon") h = 59999;
  return {
    id: String(1000 + (h % 9000)),
    username: user,
    acct: user,
    display_name: user,
    note: "",
    url: `https://${host}/@${user}`,
    avatar_static: "",
    followers_count: 500 + (h % 60000),
    statuses_count: 1000,
    last_status_at: inactive ? "2024-03-01" : new Date(Date.now() - (h % 5) * 86400000).toISOString().slice(0, 10),
    created_at: user === "derspiegel_news" ? new Date(Date.now() - 5 * 86400000).toISOString() : "2022-11-01T00:00:00.000Z",
    fields: [],
  };
}

function rawStatus(id, accountId) {
  return {
    id: String(id),
    uri: `https://${INSTANCE}/s/${id}`,
    url: `https://${INSTANCE}/@src/${id}`,
    created_at: new Date(Date.now() - (id % 50) * 60000).toISOString(),
    content: "<p>Eine Meldung</p>",
    favourites_count: id % 9,
    reblogs_count: id % 3,
    card: {
      type: "link",
      url: `https://news${accountId}.example/meldung/${id}`,
      title: `Meldung ${id} von Quelle ${accountId}`,
      description: "Kurze Zusammenfassung.",
      image: null,
      provider_name: "",
    },
    tags: [],
    reblog: null,
    media_attachments: [],
    account: { id: String(accountId), acct: `src${accountId}`, display_name: "", url: "", followers_count: 0 },
  };
}

/**
 * Route every request. `opts`: wikidata ("ok" | "fail" | "empty"), lookupDelayMs,
 * rateLimitAfter (the n-th follow answers 429), refuseNth (…a 403 "not
 * allowed"), followDelayMs, listId (list mode).
 */
function makeRoute(opts = {}) {
  const wire = [];
  let follows = 0;
  let wikidataCalls = 0;
  const route = async (req) => {
    const u = new URL(req.url);
    if (u.protocol === "data:" || u.host.startsWith("localhost") || u.host.startsWith("127.0.0.1")) return null;
    wire.push(`${req.method} ${u.host}${u.pathname}`);
    if (u.host === "query.wikidata.org" && u.searchParams.get("query").includes("STRENDS")) {
      return opts.wikidata === "fail" ? { status: 500, body: "" } : { status: 200, body: KINDS };
    }
    if (u.host === "query.wikidata.org") {
      wikidataCalls++;
      await sleep(600);
      if (opts.wikidata === "fail" && wikidataCalls === 1) return { status: 500, body: "<html>timeout</html>" };
      if (opts.wikidata === "empty") return { status: 200, body: { head: SPARQL.head, results: { bindings: [] } } };
      return { status: 200, body: SPARQL, headers: { "Access-Control-Allow-Origin": "*" } };
    }
    if (u.host === "ard.social" && u.pathname === "/api/v1/directory") {
      return opts.wikidata === "empty" ? { status: 200, body: [] } : { status: 200, body: ACCOUNTS.directoryArd };
    }
    if (u.host === "social.heise.de" && u.pathname === "/api/v1/directory") return { status: 200, body: HEISE };
    if (u.pathname === "/api/v1/accounts/lookup" && u.host !== INSTANCE) {
      await sleep(opts.lookupDelayMs ?? 150 + Math.random() * 900);
      const acct = `${u.searchParams.get("acct")}@${u.host}`;
      if (acct.startsWith("ZDF@")) return { status: 200, body: ACCOUNTS.zdfLookup };
      return { status: 200, body: profileFor(acct) };
    }
    if (u.host === "commons.wikimedia.org") return { status: 404, body: "" };
    if (u.host.endsWith(".example") && u.pathname.startsWith("/meldung/")) return { status: 404, body: "" };
    if (u.host !== INSTANCE) return { status: 404, body: { error: "not stubbed" } };

    // The user's instance.
    const p = u.pathname;
    if (p === "/api/v1/accounts/verify_credentials") return { status: 200, body: { id: "1", acct: "me", display_name: "Me", url: "", followers_count: 0 } };
    if (p === "/api/v1/timelines/home" || p.startsWith("/api/v1/timelines/list/")) return { status: 200, body: [] };
    if (p === "/api/v1/accounts/1/following") return { status: 200, body: [{ id: "42", acct: "BR24@ard.social" }] };
    if (p === "/api/v1/lists" && req.method === "GET") return { status: 200, body: [{ id: "7", title: "Zeitungen" }] };
    if (p === "/api/v2/search") {
      const q = (u.searchParams.get("q") ?? "").replace(/^@/, "");
      let h = 0;
      for (const c of q) h = (h * 31 + c.charCodeAt(0)) >>> 0;
      return { status: 200, body: { accounts: [{ id: String(5000 + (h % 4000)), acct: q, username: q.split("@")[0] }], statuses: [], hashtags: [] } };
    }
    const follow = /^\/api\/v1\/accounts\/(\d+)\/(follow|unfollow)$/.exec(p);
    if (follow && req.method === "POST") {
      if (follow[2] === "follow") {
        follows++;
        const nth = follows;
        if (opts.followDelayMs) await sleep(opts.followDelayMs);
        if (nth === opts.refuseNth) return { status: 403, body: { error: "This action is not allowed" } };
        if (opts.rateLimitAfter && follows === opts.rateLimitAfter) {
          return { status: 429, body: { error: "Too many requests" }, headers: { "X-RateLimit-Reset": new Date(Date.now() + 15 * 60000).toISOString(), "X-RateLimit-Remaining": "0" } };
        }
      }
      return { status: 200, body: { id: follow[1], following: follow[2] === "follow", requested: false } };
    }
    if (/^\/api\/v1\/lists\/\w+\/accounts$/.test(p) && req.method === "POST") return { status: 200, body: {} };
    const statuses = /^\/api\/v1\/accounts\/(\d+)\/statuses$/.exec(p);
    if (statuses) {
      const id = Number(statuses[1]);
      return { status: 200, body: [0, 1, 2].map((k) => rawStatus(id * 10 + k, id)) };
    }
    return { status: 404, body: { error: "not stubbed" } };
  };
  return { route, wire };
}

/** `count` cached wall items (a warm start). */
function wallItems(count) {
  return Array.from({ length: count }, (_, i) => ({
    canonicalUrl: `https://news.example/a${i}`,
    postUrl: `https://${INSTANCE}/@n/${5000 + i}`,
    sharers: { [String(5000 + i)]: { favourites: 1, reblogs: 1, at: Date.now() } },
    sourcePostCreatedAt: new Date(Date.now() - i * 60000).toISOString(),
    kind: "article",
    title: `Headline ${i}`,
    description: "A short description.",
    imageUrl: null,
    outletDomain: "news.example",
    tags: [],
    topics: [],
    engagement: { favourites: 1, reblogs: 1 },
    popularity: 0.5,
    score: 1 - i / 100,
    interestSignal: 0,
    gatingTopic: null,
    read: false,
  }));
}

function seedScript({ scopes = null, listId = null, wall = 0 } = {}) {
  return `(async () => {
    const s = window.__fedi.storage;
    await s.set("SECRET", "instance", "${INSTANCE}", 1);
    await s.set("SECRET", "accessToken", "x", 1);
    ${scopes ? `await s.set("SECRET", "tokenScopes", ${JSON.stringify(scopes)}, 1);` : ""}
    ${listId ? `await s.set("PROFILE", "feedSource", { kind: "list", listId: ${JSON.stringify(listId)} }, 1);` : ""}
    ${wall ? `await s.set("CACHE", "wallItems", ${JSON.stringify(wallItems(wall))}, 5); await s.set("CACHE", "lastFetchAt", Date.now(), 1);` : ""}
    return "seeded";
  })()`;
}

async function session(name, { width, locale, seed, route }) {
  const height = width < 600 ? 844 : 900;
  const browser = await launch({ width, height, quiet: true, args: ["--mute-audio", "--disable-web-security", `--lang=${locale}`, `--accept-lang=${locale}`] });
  const { send } = browser;
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  await send("Page.enable");
  await stubNetwork(browser, route);
  await send("Page.navigate", { url: URL_ });
  for (let i = 0; i < 100 && (await evaluate(send, "!!window.__fedi?.storage")) !== true; i++) await sleep(150);
  if ((await evaluate(send, seed)) !== "seeded") throw new Error("couldn't seed the page's storage");
  await reload(send);
  await sleep(1500);
  const ev = (expr) => evaluate(send, expr);
  const shot = async (label) => {
    const r = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(outDir, `${name}-${label}-${width}.png`), Buffer.from(r.result.data, "base64"));
  };
  const click = (selector) =>
    ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
  /** A real mouse click (`times` = 2: a double-click), as opposed to `click()`. */
  const mouse = async (selector, times = 1) => {
    const at = await ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el?.scrollIntoView({ block: "center" }); const b = el?.getBoundingClientRect(); return b && { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
    if (!at) return false;
    for (let clickCount = 1; clickCount <= times; clickCount++) {
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount });
      await sleep(120);
    }
    return true;
  };
  return { ...browser, width, ev, shot, click, mouse };
}

async function until(ev, expr, want, ms = 10000) {
  const t0 = Date.now();
  let v;
  while (Date.now() - t0 < ms) {
    v = await ev(expr);
    if (want(v)) return v;
    await sleep(150);
  }
  return v;
}

const Q = {
  open: "!!document.querySelector('dialog.discover[open]')",
  rows: "document.querySelectorAll('.discover-row').length",
  names: "[...document.querySelectorAll('.discover-row__name')].map((n) => n.textContent)",
  followers: "[...document.querySelectorAll('.discover-row')].map((r) => r.querySelector('.discover-row__meta')?.textContent ?? '')",
  status: "document.querySelector('.discover__status')?.textContent ?? ''",
  message: "(() => { const m = document.querySelector('.discover__message'); return m && !m.hidden ? m.textContent : ''; })()",
  permission: "(() => { const p = document.querySelector('.discover__permission'); return p && !p.hidden ? p.textContent : ''; })()",
  title: "document.querySelector('.discover__title')?.textContent ?? ''",
  buttons: (key) => `document.querySelector('.discover-row[data-key="${key}"] .discover-row__follow')?.textContent ?? null`,
  overflow: (width) => `document.documentElement.scrollWidth > ${width} || window.innerWidth > ${width} || (() => { const b = document.querySelector('.discover__body'); return !!b && b.scrollWidth > b.clientWidth + 1; })()`,
  widest: `(() => { const b = document.querySelector('.discover__body'); const right = b.getBoundingClientRect().left + b.clientWidth - b.scrollLeft;
    return [...b.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > right).map((el) => el.className || el.tagName).slice(0, 6).join(', '); })()`,
  clipped: `[...document.querySelectorAll('dialog.discover button, dialog.discover select, dialog.discover .discover__label')]
    .filter((el) => el.offsetParent !== null && el.getClientRects().length > 0)
    .filter((el) => el.scrollWidth > el.clientWidth + 1)
    .map((el) => (el.className || el.tagName) + ': ' + el.textContent.trim().slice(0, 40))`,
  tiles: "document.querySelectorAll('#tile-wall .tile:not(.tile--placeholder)').length",
};

async function fits(s, label) {
  const over = await s.ev(Q.overflow(s.width));
  check(`${label}: no horizontal overflow`, over === false, over ? String(await s.ev(Q.widest)) : "");
  const clipped = await s.ev(Q.clipped);
  check(`${label}: no cut-off labels`, clipped.length === 0, clipped.join(" | "));
}

function reportErrors(s) {
  const real = s.errors.filter((e) => !/social\.invalid|ERR_|Failed to load resource|net::|404|500|429/.test(e));
  check("no page exceptions", real.length === 0, real.slice(0, 3).join(" | "));
}

async function run(s, body) {
  try {
    await body();
    reportErrors(s);
  } finally {
    s.close();
  }
}

// ---- scenarios -------------------------------------------------------------------

const scenarios = {
  async firstRunDe() {
    for (const width of [1280, 390]) {
      const { route } = makeRoute();
      const s = await session("firstRunDe", { width, locale: "de-DE", seed: seedScript(), route });
      await run(s, async () => {
        check(`[${width}] empty first wall → Discover opens by itself`, await until(s.ev, Q.open, (v) => v === true, 6000));
        check(`[${width}] German title`, (await s.ev(Q.title)) === DE.discover.title);
        const loading = await s.ev(Q.status);
        check(`[${width}] loading status in German`, loading === DE.discover.loadingSources || loading.startsWith("Konten werden geprüft"), loading);
        await s.shot("loading");
        await until(s.ev, Q.rows, (n) => n >= 3, 8000);
        await s.shot("streaming");
        const done = await until(s.ev, Q.status, (t) => /^\d+ Quellen$/.test(t), 15000);
        check(`[${width}] all rows in: "${done}"`, /^\d+ Quellen$/.test(done));
        const rows = await s.ev(Q.rows);
        check(`[${width}] Wikidata + directory rows, merged by address`, rows >= 14, `rows ${rows}`);
        const meta = await s.ev(Q.followers);
        const names = await s.ev(Q.names);
        const postillon = `[...document.querySelectorAll('.discover-row')].findIndex((r) => r.dataset.key === 'derpostillon@mastodon.social')`;
        check(`[${width}] satire is labelled`, (await s.ev(`document.querySelector('.discover-row[data-key="derpostillon@mastodon.social"] .discover-row__tag')?.textContent`)) === DE.discover.satire);
        check(`[${width}] …and last of the outlets, despite the most followers`, (await s.ev(postillon)) === (await s.ev("document.querySelector('.discover__list').children.length")) - 1);
        check(`[${width}] journalists in their own group`, JSON.stringify(await s.ev("[...document.querySelectorAll('.discover__people .discover-row__name')].map((n) => n.textContent)")) === '["redakteurin","irgendwer"]');
        check(`[${width}] heise online stays an outlet`, names.indexOf("heiseonline") >= 0 && names.indexOf("heiseonline") < names.indexOf("Der Postillon"), names.join());
        check(`[${width}] a new, unconfirmed account is warned about`, (await s.ev(`document.querySelector('.discover-row[data-key="derspiegel_news@mastodon.social"] .discover-row__flag')?.textContent`)) === DE.discover.newAccount);
        const outletMeta = meta.slice(0, meta.length - 3); // satire + two journalists
        const counts = outletMeta.map((m) => Number((/^([\d.]+) Follower/.exec(m)?.[1] ?? "-1").replace(/\./g, "")));
        check(`[${width}] sorted by followers (German number format)`, counts.every((c, i) => i === 0 || counts[i - 1] >= c), meta.slice(0, 4).join(" / "));
        check(`[${width}] tagesschau (from ard.social's directory) is listed`, (await s.ev(Q.names)).includes("tagesschau"));
        check(`[${width}] ZDF website confirmed`, (await s.ev(`document.querySelector('.discover-row[data-key="zdf@zdf.social"] .discover-row__verified')?.textContent ?? ''`)).endsWith("zdf.de"));
        check(`[${width}] inactive account flagged`, (await s.ev(`document.querySelector('.discover-row[data-key="vorwaerts@dju.social"] .discover-row__flag')?.textContent ?? ''`)) === DE.discover.inactive);
        check(`[${width}] already followed (BR24) shows "${DE.discover.following}"`, ((await s.ev(Q.buttons("br24@ard.social"))) ?? "").includes(DE.discover.following));
        check(`[${width}] read-only session → permission prompt`, (await s.ev(Q.permission)).includes(DE.discover.permissionTitle));
        check(`[${width}] source named`, (await s.ev("document.querySelector('.discover__source')?.textContent")) === DE.discover.sourceNote);
        await fits(s, `[${width}] list`);
        await s.shot("rows");
        // The page's own header is wider than a phone at this size and would widen the panel with it.
        await s.ev("document.querySelector('.app__bar').style.display = 'none'; document.documentElement.style.fontSize = '26px'; document.querySelector('.discover__list').scrollIntoView()");
        await fits(s, `[${width}] large text`);
        await s.shot("large-text");
        await s.ev("document.querySelector('.discover__people').scrollIntoView(); document.documentElement.style.fontSize = ''; document.querySelector('.app__bar').style.display = ''");
        await sleep(200);
        await s.ev("document.querySelector('.discover-row[data-key=\"derpostillon@mastodon.social\"]').scrollIntoView()");
        await s.shot("groups");
        await s.click('.discover-row[data-key="zdf@zdf.social"] .discover-row__follow');
        await sleep(400);
        check(`[${width}] Follow without permission focuses "Folgen erlauben"`, (await s.ev("document.activeElement?.id")) === "discover-allow");
        check(`[${width}] …and changes nothing`, (await s.ev(Q.buttons("zdf@zdf.social"))) === DE.discover.follow);
        await s.shot("permission");
        await s.click(".discover__close");
        await sleep(300);
        check(`[${width}] closes`, (await s.ev(Q.open)) === false);
        check(`[${width}] empty-state button opens Discover again`, (await s.ev(`(() => { const b = [...document.querySelectorAll('.wall-empty button')].find((x) => x.textContent === ${JSON.stringify(DE.tileWall.emptyFollow)}); b?.click(); return !!b; })()`)) && (await until(s.ev, Q.open, (v) => v === true, 2000)));
        check(`[${width}] reopened instantly from memory`, (await s.ev(Q.rows)) === rows);
      });
    }
  },

  async followDe() {
    for (const width of [1280, 390]) {
      const net = makeRoute({ lookupDelayMs: 50 });
      const s = await session("followDe", { width, locale: "de-DE", seed: seedScript({ scopes: ["read", "write:follows", "write:lists"] }), route: net.route });
      await run(s, async () => {
        await until(s.ev, Q.open, (v) => v === true, 6000);
        await until(s.ev, Q.status, (t) => /^\d+ Quellen$/.test(t), 15000);
        check(`[${width}] no permission prompt with the follow scope`, (await s.ev(Q.permission)) === "");
        await s.click('.discover-row[data-key="zdf@zdf.social"] .discover-row__follow');
        const state = await until(s.ev, Q.buttons("zdf@zdf.social"), (t) => (t ?? "").includes(DE.discover.following), 4000);
        check(`[${width}] Follow → "${DE.discover.following}"`, (state ?? "").includes(DE.discover.following), state);
        const allLabel = await s.ev("document.querySelector('.discover__follow-all-btn')?.textContent ?? ''");
        check(`[${width}] "Follow all" offers the rest; inactive, satire, new and personal accounts left out`, allLabel === DE.discover.followAll.other.replace("{count}", "10"), allLabel);
        await s.click(".discover__follow-all-btn");
        await sleep(200);
        check(`[${width}] asks first`, /Quellen folgen\?$/.test(await s.ev("document.querySelector('.discover__confirm')?.textContent ?? ''")));
        const named = await s.ev("document.querySelector('.discover__confirm-names')?.textContent ?? ''");
        check(`[${width}] …naming them`, named.split(", ").length === 10 && named.includes("tagesschau") && !/Spiegel|Postillon|redakteurin/.test(named), named);
        check(`[${width}] …with the focus on Cancel`, (await s.ev("document.activeElement?.textContent")) === DE.discover.confirmNo);
        await fits(s, `[${width}] confirm`);
        await s.shot("confirm");
        await s.click(".discover__confirm-box .btn--primary");
        const msg = await until(s.ev, Q.message, (t) => t.startsWith("Sie folgen jetzt"), 10000);
        check(`[${width}] summary after "Follow all"`, msg === "Sie folgen jetzt 10 neuen Quellen. Deren Nachrichten erscheinen nach und nach auf Ihrer Seite.", msg);
        check(`[${width}] the button is gone (nothing left to follow)`, (await s.ev("document.querySelector('.discover__follow-all')?.hidden")) === true);
        await fits(s, `[${width}] after follow all`);
        await s.shot("followed");
        await s.click('.discover-row[data-key="zdf@zdf.social"] .discover-row__follow');
        check(`[${width}] unfollowing asks first`, (await s.ev(`document.querySelector('.discover-row[data-key="zdf@zdf.social"] .discover-row__question')?.textContent`)) === DE.discover.unfollowConfirm);
        await fits(s, `[${width}] unfollow question`);
        await s.ev(`document.querySelector('.discover-row[data-key="zdf@zdf.social"]').scrollIntoView({ block: "center" })`);
        await s.shot("unfollow");
        await s.click('.discover-row[data-key="zdf@zdf.social"] .discover-row__unfollow');
        const off = await until(s.ev, Q.buttons("zdf@zdf.social"), (t) => t === DE.discover.follow, 4000);
        check(`[${width}] …then unfollows`, off === DE.discover.follow, off);
        await s.click(".discover__close");
        const tiles = await until(s.ev, Q.tiles, (n) => n > 0, 10000);
        check(`[${width}] the wall fills from the new sources' posts`, tiles > 0, `tiles ${tiles}`);
        const statusCalls = net.wire.filter((w) => /\/accounts\/\d+\/statuses$/.test(w)).length;
        check(`[${width}] seeding within budget`, statusCalls > 0 && statusCalls <= 25, `requests ${statusCalls}`);
        await sleep(800);
        await s.shot("wall");
      });
    }
  },

  async pausedDe() {
    for (const width of [1280, 390]) {
      const net = makeRoute({ rateLimitAfter: 4, lookupDelayMs: 50 });
      const s = await session("pausedDe", { width, locale: "de-DE", seed: seedScript({ scopes: ["read", "write:follows", "write:lists"] }), route: net.route });
      await run(s, async () => {
        await until(s.ev, Q.open, (v) => v === true, 6000);
        await until(s.ev, Q.status, (t) => /^\d+ Quellen$/.test(t), 15000);
        await s.click(".discover__follow-all-btn");
        await sleep(200);
        await s.click(".discover__confirm-box .btn--primary");
        const msg = await until(s.ev, Q.message, (t) => t.includes("Kurze Pause"), 10000);
        await until(s.ev, "document.querySelector('.discover__stop')?.hidden", (v) => v === true, 3000);
        const said = await s.ev(Q.message);
        check(`[${width}] …and says how many it managed`, said.startsWith("Sie folgen jetzt 3 neuen Quellen."), said);
        check(`[${width}] 429 mid-way pauses with the time`, /Kurze Pause: social\.invalid .* Ab \d\d:\d\d Uhr können Sie weitermachen\.$/.test(msg), msg);
        const following = await s.ev(`[...document.querySelectorAll('.discover-row__follow--on')].length`);
        check(`[${width}] the follows before the pause stuck, the rest untouched`, following === 4, `following ${following}`);
        const sent = net.wire.filter((w) => /\/follow$/.test(w)).length;
        check(`[${width}] no more follow requests after the 429`, sent === 4, `sent ${sent}`);
        await fits(s, `[${width}] paused`);
        await s.shot("paused");
      });
    }
  },

  async listEn() {
    for (const width of [1280, 390]) {
      const net = makeRoute({ lookupDelayMs: 30 });
      const s = await session("listEn", { width, locale: "en-US", seed: seedScript({ scopes: ["read", "write:follows", "write:lists"], listId: "7", wall: 12 }), route: net.route });
      await run(s, async () => {
        check(`[${width}] a warm start doesn't open Discover`, (await s.ev(Q.open)) === false);
        check(`[${width}] …nor ask Wikidata`, !net.wire.some((w) => w.includes("wikidata")));
        await until(s.ev, Q.tiles, (n) => n > 0, 8000); // the wall is up, so the button is wired
        await s.click("#discover-btn");
        await until(s.ev, Q.open, (v) => v === true, 3000);
        await until(s.ev, Q.status, (t) => /^\d+ sources$/.test(t), 15000);
        check(`[${width}] list mode note`, (await s.ev("document.querySelector('.discover__list-info')?.textContent ?? ''")).includes("“Zeitungen”"));
        check(`[${width}] outlet language defaults to the UI's (English)`, (await s.ev("document.querySelector('#discover-language').value")) === "en");
        // The fixture is German; switch the outlet language and filter.
        await s.ev("(() => { const el = document.querySelector('#discover-language'); el.value = 'de'; el.dispatchEvent(new Event('change')); })()");
        await until(s.ev, Q.status, (t) => !/^\d+ sources$/.test(t), 3000);
        await until(s.ev, Q.status, (t) => /^\d+ sources$/.test(t), 15000);
        const categories = await s.ev("[...document.querySelectorAll('#discover-category option')].map((o) => o.textContent)");
        check(`[${width}] type filter offers only types present`, categories[0] === EN.discover.categoryAll && categories.includes(EN.discover.category.publicBroadcaster) && !categories.includes(EN.discover.category.agency), categories.join(", "));
        await s.ev("(() => { const el = document.querySelector('#discover-category'); el.value = 'publicBroadcaster'; el.dispatchEvent(new Event('change')); })()");
        await sleep(200);
        const filtered = await s.ev(Q.status);
        check(`[${width}] filter: "${filtered}"`, /^\d+ of \d+ sources$/.test(filtered));
        await s.ev("(() => { const el = document.querySelector('#discover-search'); el.value = 'zdf'; el.dispatchEvent(new Event('input')); })()");
        await sleep(200);
        check(`[${width}] search narrows to ZDF`, JSON.stringify(await s.ev(Q.names)) === '["ZDF"]', JSON.stringify(await s.ev(Q.names)));
        await fits(s, `[${width}] filtered`);
        await s.shot("filtered");
        await s.click('.discover-row[data-key="zdf@zdf.social"] .discover-row__follow');
        await until(s.ev, Q.buttons("zdf@zdf.social"), (t) => (t ?? "").includes(EN.discover.following), 4000);
        const order = net.wire.filter((w) => /search|\/follow$|\/lists\/7\/accounts/.test(w)).map((w) => w.replace(/\d{3,}/g, "N"));
        check(`[${width}] follow first, then add to the list`, order.join(" > ") === `GET ${INSTANCE}/api/v2/search > POST ${INSTANCE}/api/v1/accounts/N/follow > POST ${INSTANCE}/api/v1/lists/7/accounts`, order.join(" > "));
        await s.ev("document.querySelector('.discover__add').open = true");
        await s.ev("(() => { const el = document.querySelector('#discover-add'); el.value = 'not an address'; })()");
        await s.click(".discover__add-form button");
        await sleep(200);
        check(`[${width}] bad address explained`, (await s.ev("document.querySelector('.discover__add-error').textContent")) === EN.discover.addInvalid);
        await s.ev("(() => { const el = document.querySelector('#discover-add'); el.value = 'https://mastodon.social/@someone'; })()");
        await s.click(".discover__add-form button");
        await until(s.ev, "!!document.querySelector('.discover-row--manual')", (v) => v === true, 4000);
        check(`[${width}] address added on top`, (await s.ev("document.querySelector('.discover-row')?.dataset.key")) === "someone@mastodon.social");
        await fits(s, `[${width}] added`);
        await s.shot("added");
      });
    }
  },

  async carefulDe() {
    const scopes = ["read", "write:follows", "write:lists"];
    const zdf = '.discover-row[data-key="zdf@zdf.social"]';
    for (const width of [1280, 390]) {
      const net = makeRoute({ lookupDelayMs: 30, followDelayMs: 300, refuseNth: 3 });
      const sent = (action) => net.wire.filter((w) => w.endsWith(`/${action}`)).length;
      const s = await session("carefulDe", { width, locale: "de-DE", seed: seedScript({ scopes }), route: net.route });
      await run(s, async () => {
        await until(s.ev, Q.open, (v) => v === true, 6000);
        await until(s.ev, Q.status, (t) => /^\d+ Quellen$/.test(t), 15000);
        await sleep(700);
        await s.mouse(`${zdf} .discover-row__follow`, 2);
        await until(s.ev, Q.buttons("zdf@zdf.social"), (t) => (t ?? "").includes(DE.discover.following), 4000);
        await sleep(400);
        check(`[${width}] a double-click on Follow follows once`, sent("follow") === 1 && sent("unfollow") === 0 && (await s.ev(Q.buttons("zdf@zdf.social"))).includes(DE.discover.following));
        await s.mouse(`${zdf} .discover-row__follow`, 2);
        await sleep(300);
        check(`[${width}] a double-click on "${DE.discover.following}" only asks`, sent("unfollow") === 0 && (await s.ev(`!!document.querySelector('${zdf} .discover-row__question')`)));
        await s.mouse(`${zdf} .discover-row__follow`);
        await sleep(200);
        check(`[${width}] Cancel is where the button was, and keeps following`, sent("unfollow") === 0 && (await s.ev(Q.buttons("zdf@zdf.social"))).includes(DE.discover.following));

        await s.click(".discover__follow-all-btn");
        await s.ev("(() => { const el = document.querySelector('#discover-search'); el.value = 'x'; el.dispatchEvent(new Event('input')); el.value = ''; el.dispatchEvent(new Event('input')); })()");
        await sleep(300);
        check(`[${width}] filtering withdraws the question`, (await s.ev("document.querySelector('.discover__confirm-box').hidden")) === true);
        await s.click(".discover__follow-all-btn");
        await sleep(100);
        await s.click(".discover__confirm-box .btn--primary");
        await until(s.ev, "document.querySelector('.discover__stop').hidden", (v) => v === false, 2000);
        await s.shot("running");
        await until(s.ev, "0", () => sent("follow") >= 4, 6000);
        await s.click(".discover__stop");
        await until(s.ev, "document.querySelector('.discover__stop').hidden", (v) => v === true, 4000);
        const at = sent("follow");
        await sleep(900);
        check(`[${width}] Stop ends it after the current one`, at <= 5 && sent("follow") === at, `sent ${at} → ${sent("follow")}`);
        const msg = await s.ev(Q.message);
        check(`[${width}] says what worked and what didn't`, /^Sie folgen jetzt \d neuen Quellen\..*Bei einer Quelle hat es nicht geklappt/.test(msg), msg);
        check(`[${width}] the refused account says so, no permission prompt`, (await s.ev("document.querySelector('.discover-row__error')?.textContent ?? ''")).startsWith("social.invalid lässt nicht zu") && (await s.ev(Q.permission)) === "");
        await fits(s, `[${width}] stopped`);
        await s.shot("stopped");
      });

      const slow = makeRoute({ lookupDelayMs: 1500 });
      const s2 = await session("closeDe", { width, locale: "de-DE", seed: seedScript(), route: slow.route });
      await run(s2, async () => {
        await until(s2.ev, Q.open, (v) => v === true, 6000);
        const lookups = () => slow.wire.filter((w) => w.endsWith("/accounts/lookup")).length;
        await until(s2.ev, "0", () => lookups() > 0, 6000);
        await s2.click(".discover__close");
        await sleep(400);
        const n = lookups();
        await sleep(2500);
        check(`[${width}] closing ends the lookups`, n <= 8 && lookups() === n, `${n} → ${lookups()}`);
        await s2.click("#discover-btn");
        const done = await until(s2.ev, Q.status, (t) => /^\d+ Quellen$/.test(t), 15000);
        check(`[${width}] opening again finishes the list: ${done}`, /^\d+ Quellen$/.test(done));
        // The instance has no /api/v1/apps here, so the sign-in for the permission fails.
        await s2.click("#discover-allow");
        const note = await until(s2.ev, "document.querySelector('.discover__permission-note').textContent", (t) => t === DE.discover.permissionFailed, 5000);
        check(`[${width}] a failed permission sign-in is said in the panel`, note === DE.discover.permissionFailed, note);
        await fits(s2, `[${width}] permission failed`);
        await s2.shot("permission-failed");
      });
    }
  },

  async errorsEn() {
    for (const width of [1280, 390]) {
      const { route } = makeRoute({ wikidata: "fail" });
      const s = await session("errorsEn", { width, locale: "en-US", seed: seedScript({ scopes: ["read", "write:follows"] }), route });
      await run(s, async () => {
        await until(s.ev, Q.open, (v) => v === true, 6000);
        // English has no publisher servers configured, so Wikidata failing leaves nothing.
        const err = await until(s.ev, Q.status, (t) => t === EN.discover.loadFailed, 10000);
        check(`[${width}] Wikidata failing → "${EN.discover.loadFailed}"`, err === EN.discover.loadFailed, err);
        check(`[${width}] …with "Try again"`, (await s.ev("(() => { const b = document.querySelector('.discover__retry'); return b && !b.hidden ? b.textContent : ''; })()")) === EN.discover.retry);
        await fits(s, `[${width}] error`);
        await s.shot("error");
        await s.click(".discover__retry");
        const ok = await until(s.ev, Q.status, (t) => /^\d+ sources$/.test(t), 15000);
        check(`[${width}] "Try again" works: ${ok}`, /^\d+ sources$/.test(ok));
      });
      const empty = makeRoute({ wikidata: "empty" });
      const s2 = await session("emptyEn", { width, locale: "en-US", seed: seedScript({ scopes: ["read", "write:follows"] }), route: empty.route });
      await run(s2, async () => {
        await until(s2.ev, Q.open, (v) => v === true, 6000);
        const t = await until(s2.ev, Q.status, (v) => v === EN.discover.noSources, 10000);
        check(`[${width}] empty result explained`, t === EN.discover.noSources, t);
        await fits(s2, `[${width}] empty`);
        await s2.shot("empty");
      });
    }
  },
};

for (const [name, fn] of Object.entries(scenarios)) {
  if (only.length && !only.includes(name)) continue;
  console.log(`\n# ${name}`);
  await fn();
}
console.log(failed ? `\n${failed} check(s) FAILED — screenshots in ${outDir}` : `\nall checks passed — screenshots in ${outDir}`);
process.exit(failed ? 1 : 0);

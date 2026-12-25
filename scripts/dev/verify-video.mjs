/**
 * Browser check of inline video playback (work package 6) in Chrome: the dev
 * page and the Chrome extension build. Firefox has the same checks in
 * `verify-firefox.mjs --video`.
 *
 *   npm run build && npm run serve      # in another terminal (port 8080)
 *   make extension                      # for the `extension` scenario
 *   node --experimental-websocket scripts/dev/verify-video.mjs [--offline] [outDir] [scenario…]
 *
 * Scenarios:
 *   fixtures   the resolver tables of scripts/video.fixtures.mjs through the
 *              real DOMParser (card snippets, hostile HTML, trimmed real page
 *              heads → MetadataEnricher.parsePage → resolveVideo)
 *   wall       dev page, English + German, 1280px + 390px: play affordances,
 *              the All / Articles / Videos filter (applied without a fetch,
 *              remembered on reload), the player dialog (built iframe
 *              attributes, Esc / ✕ / backdrop / Back close it, focus returns,
 *              teardown, "Next video", the interest nudge) — and no request
 *              to any video host before play. Screenshots of each.
 *   hostile    dev page: a site that only claims to be PeerTube, played — it
 *              can't leave the page, open pop-ups, prompt or get a device, and
 *              its own history entries don't break Back; the ways a mouse must
 *              not close the player; a player that is slow, or gets ready late
 *   play       [network] dev page: every provider in the seeded wall loads in
 *              the player; YouTube reaches playback (no "Error 153"); the
 *              mp4s play (currentTime advances)
 *   extension  [network for the play parts] the Chrome extension: YouTube gets
 *              its Referer from the tab-scoped session rule and plays; the
 *              rule is gone after closing; the mp4 plays; no video-host
 *              request before play
 *
 * `--offline` skips everything marked [network]. Screenshots land in outDir
 * (default: the OS temp dir). Exits non-zero if any check failed.
 */
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, evaluate, sleep, stubNetwork } from "./cdp.mjs";
import { VIDEOS, VIDEO_HOSTS, seedItems } from "./video-wall.mjs";
import { resolverCases, pageCases } from "../video.fixtures.mjs";

const URL_ = process.env.URL || "http://localhost:8080/";
const INSTANCE = "social.invalid";
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const lang = (tag) => JSON.parse(readFileSync(join(repo, `public/lang/${tag}.json`), "utf8"));
const config = JSON.parse(readFileSync(join(repo, "public/config.json"), "utf8"));
const argv = process.argv.slice(2);
const offline = argv.includes("--offline");
const [outDir = join(tmpdir(), "fedi-video"), ...only] = argv.filter((a) => a !== "--offline");
mkdirSync(outDir, { recursive: true });

let failed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failed++;
}
const skip = (name) => console.log(`  skip ${name} (--offline)`);
/** Playback checks a host's bot protection made impossible to judge (reported, not failed). */
const inconclusive = [];

const isVideoHost = (url) => {
  try {
    const host = new URL(url).hostname;
    return VIDEO_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
};
const VIDEO_FILES = Object.values(VIDEOS).filter((v) => v.video.kind === "file").map((v) => v.video.src);

// ---- sessions ---------------------------------------------------------------------

/** Dev-page seed through the debug hook (keys/revisions as the app writes them). */
const devSeed = (items, extra = "") => `(async () => {
  for (let i = 0; i < 100 && !window.__fedi?.storage; i++) await new Promise((r) => setTimeout(r, 200)); // a busy machine boots slowly
  const s = window.__fedi.storage;
  await s.set("SECRET", "instance", "${INSTANCE}", 1);
  await s.set("SECRET", "accessToken", "x", 1);
  await s.set("CACHE", "wallItems", ${JSON.stringify(items)}, 5);
  await s.set("CACHE", "lastFetchAt", Date.now(), 1);
  ${extra}
  return "seeded";
})()`;

/** A site that calls itself PeerTube, and what it tries once it is framed. */
const HOSTILE = "hostile.example";
const HOSTILE_PAGE = `<!doctype html><title>hostile</title><script>
  const report = (k, v) => parent.postMessage({ hostile: k, value: String(v) }, "*");
  for (let i = 0; i < 3; i++) history.pushState({}, "", "#" + i);
  try { top.location = "https://phish.example/"; report("topNavigation", "allowed"); } catch (e) { report("topNavigation", e.name); }
  addEventListener("click", () => { let w = null; try { w = window.open("https://phish.example/"); } catch {} report("popup", w ? "allowed" : "blocked"); });
  report("modal", confirm("x"));
  navigator.mediaDevices.getUserMedia({ audio: true }).then(() => report("microphone", "allowed"), (e) => report("microphone", e.name));
</script><body style="margin:0;height:100vh;background:#a00">`;

/** One that is usable long before it has finished loading. */
const SLOW = "slow.example";
const SLOW_PAGE = `<!doctype html><title>slow</title><body style="margin:0;height:100vh;background:#060"><img src="https://${SLOW}/last.png">`;
const SLOW_MS = 4000;

/** A fake instance: verify_credentials / lists / an empty timeline. */
const instanceRoute = async (req) => {
  const u = new URL(req.url);
  if (u.host === HOSTILE) return { status: 200, headers: { "Content-Type": "text/html" }, body: HOSTILE_PAGE };
  if (u.host === SLOW) {
    if (!["/last.png", "/clip.mp4"].includes(u.pathname)) return { status: 200, headers: { "Content-Type": "text/html" }, body: SLOW_PAGE };
    await sleep(SLOW_MS);
    return { status: 404, body: "" };
  }
  if (u.host !== INSTANCE) return null;
  if (u.pathname.endsWith("/verify_credentials")) return { status: 200, body: { id: "1", acct: "me", display_name: "", url: "", followers_count: 0 } };
  if (u.pathname.includes("/timelines/")) return { status: 200, body: [] };
  return { status: 200, body: [] };
};

async function session(name, { width = 1280, height = 900, locale = "en-US", ext = null } = {}) {
  const args = [`--lang=${locale}`, `--accept-lang=${locale}`];
  if (ext) args.push(`--load-extension=${ext}`, `--disable-extensions-except=${ext}`);
  else args.push("--disable-web-security");
  const browser = await launch({
    width,
    height,
    args,
    quiet: true,
    ...(ext ? { waitFor: (t) => t.url.endsWith("/background.js") } : {}),
  });
  const { send, on } = browser;
  // Vimeo's bot protection refuses the "HeadlessChrome" user agent outright
  // ("We couldn't verify the security of your connection"); present the plain
  // Chrome one — to the page and to every player frame.
  const version = await send("Browser.getVersion");
  const userAgent = version.result.userAgent.replace("HeadlessChrome", "Chrome");
  const major = /Chrome\/(\d+)/.exec(userAgent)?.[1] ?? "0";
  // …and the client-hint brands, which say "HeadlessChrome" too.
  const ua = {
    userAgent,
    userAgentMetadata: {
      brands: [{ brand: "Chromium", version: major }, { brand: "Google Chrome", version: major }, { brand: "Not(A:Brand", version: "99" }],
      platform: "Linux",
      platformVersion: "",
      architecture: "x86",
      model: "",
      mobile: false,
    },
  };
  await send("Emulation.setUserAgentOverride", ua);
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  await send("Page.enable");
  await send("Network.enable");
  // Every request the page or any of its frames makes, with the headers as sent.
  const requests = [];
  const frames = new Map(); // sessionId -> url
  on("Network.requestWillBeSent", (p, sid) => requests.push({ url: p.request.url, at: Date.now(), sid, id: p.requestId, type: p.type, headers: {} }));
  on("Network.requestWillBeSentExtraInfo", (p) => {
    const r = requests.findLast((x) => x.id === p.requestId);
    if (r) r.headers = Object.fromEntries(Object.entries(p.headers).map(([k, v]) => [k.toLowerCase(), v]));
  });
  on("Target.attachedToTarget", async (p) => {
    if (p.targetInfo.type !== "iframe") return;
    frames.set(p.sessionId, p.targetInfo.url);
    await send("Emulation.setUserAgentOverride", ua, p.sessionId);
    await send("Network.enable", {}, p.sessionId);
    if (!ext) await send("Fetch.enable", { patterns: [{ urlPattern: `https://${SLOW}/*` }] }, p.sessionId);
    await send("Runtime.runIfWaitingForDebugger", {}, p.sessionId);
  });
  on("Target.detachedFromTarget", (p) => frames.delete(p.sessionId));
  await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  if (!ext) await stubNetwork(browser, instanceRoute);

  const ev = (expr) => evaluate(send, expr);
  const shot = async (label) => {
    const r = await send("Page.captureScreenshot", { format: "png" });
    const file = join(outDir, `${name}-${label}-${locale}-${width}.png`);
    writeFileSync(file, Buffer.from(r.result.data, "base64"));
    return file;
  };
  /** A real (trusted) mouse click in the middle of the element — a user gesture. */
  const realClick = async (selector) => {
    const box = await ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null;
      el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!box) return false;
    await sleep(150);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
    }
    return true;
  };
  const key = async (k, code = k) => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: k === "Escape" ? 27 : 0 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: k === "Escape" ? 27 : 0 });
  };
  /** Evaluate inside the player iframe (an out-of-process frame). */
  const inFrame = async (expr) => {
    for (const sid of frames.keys()) {
      const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }, sid);
      if (r.result?.result && "value" in r.result.result) return r.result.result.value;
    }
    return undefined;
  };
  return { ...browser, ev, shot, realClick, key, inFrame, requests, frames };
}

async function until(fn, want, ms = 10000) {
  const t0 = Date.now();
  let v;
  while (Date.now() - t0 < ms) {
    v = await fn();
    if (want(v)) return v;
    await sleep(250);
  }
  return v;
}

const Q = {
  tiles: "document.querySelectorAll('#tile-wall > .tile:not(.tile--placeholder)').length",
  titles: "[...document.querySelectorAll('#tile-wall > .tile .tile__title')].map((t) => t.textContent)",
  bigPlay: "document.querySelectorAll('.tile__play--big').length",
  pill: "document.querySelectorAll('.tile__play--pill').length",
  marks: "document.querySelectorAll('.tile__play-mark').length",
  badges: "[...document.querySelectorAll('.tile__vbadge')].map((b) => b.textContent)",
  badgesVisible: "[...document.querySelectorAll('.tile__vbadge')].filter((b) => b.offsetParent && getComputedStyle(b).display !== 'none').map((b) => b.innerText)",
  playOverlap: `(() => { let worst = 0; for (const t of document.querySelectorAll('.tile')) { const p = t.querySelector('.tile__play--big'); const b = t.querySelector('.tile__vbadge'); if (!p || !b || !b.offsetParent) continue;
    const r1 = p.getBoundingClientRect(), r2 = b.getBoundingClientRect(); const w = Math.min(r1.right, r2.right) - Math.max(r1.left, r2.left), h = Math.min(r1.bottom, r2.bottom) - Math.max(r1.top, r2.top);
    if (w > 0 && h > 0) worst = Math.max(worst, w * h); } return worst; })()`,
  filter: "[...document.querySelectorAll('.wall-filter__option')].map((b) => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : ''))",
  dialogOpen: "Boolean(document.querySelector('dialog.video-dialog[open]'))",
  media: "(() => { const m = document.querySelector('.video-dialog__media'); return m ? { tag: m.localName, src: m.getAttribute('src'), sandbox: m.getAttribute('sandbox'), allow: m.getAttribute('allow'), referrerpolicy: m.getAttribute('referrerpolicy'), fullscreen: m.hasAttribute('allowfullscreen') } : null; })()",
  stage: "document.querySelector('.video-dialog__stage')?.dataset.state ?? null",
  anyMedia: "document.querySelectorAll('video, iframe').length",
  focus: "(() => { const a = document.activeElement; return a ? a.className + '@' + (a.closest('.tile')?.dataset.url ?? '') : null; })()",
  overflow: "document.documentElement.scrollWidth > window.innerWidth",
  dialogTitle: "document.querySelector('.video-dialog__title')?.textContent ?? ''",
  dialogButtons: "[...document.querySelectorAll('.video-dialog button')].filter((b) => !b.hidden && b.offsetParent).map((b) => b.textContent.trim())",
  videoState: "(() => { const v = document.querySelector('video.video-dialog__media'); return v ? { t: v.currentTime, paused: v.paused, ready: v.readyState, err: v.error && v.error.code } : null; })()",
};
const playSel = (url) => `.tile[data-url="${url}"] .tile__play`;

/**
 * [network] Open every playable item of the seeded wall in the player and
 * prove it plays: a file's currentTime advances; a provider frame shows no
 * error page and its <video> advances (a player that doesn't autoplay gets
 * its own play button pressed). `refererCheck(key, request)` judges the
 * player document's request headers. Each one is closed and torn down after.
 */
async function playEach(s, label, refererCheck, skipKeys = []) {
  for (const [key, v] of Object.entries(VIDEOS)) {
    if (skipKeys.includes(key)) continue;
    let clickedIntoPlayer = false;
    await s.realClick(playSel(v.canonicalUrl));
    await until(() => s.ev(Q.dialogOpen), Boolean, 3000);
    const state = await until(() => s.ev(Q.stage), (x) => x === "playing" || x === "failed", 25000);
    check(`[${label}] ${key}: the player loads (state ${state})`, state === "playing");
    if (v.video.kind === "file") {
      const vs = await until(() => s.ev(Q.videoState), (x) => x && x.t > 0.5, 15000);
      check(`[${label}] ${key}: the mp4 plays (currentTime ${vs?.t?.toFixed(2)})`, vs?.t > 0.5, JSON.stringify(vs));
    } else {
      await sleep(6000);
      const probe = "({ text: document.body?.innerText.slice(0, 200) ?? '', video: (() => { const x = document.querySelector('video'); return x ? { t: x.currentTime, paused: x.paused } : null; })() })";
      let frame = await s.inFrame(probe);
      check(`[${label}] ${key}: no player error page`, frame && !/Error 15\d|configuration error|Forbidden|couldn't verify/i.test(frame.text), JSON.stringify(frame)?.slice(0, 200));
      if (!(frame?.video?.t > 0)) {
        // A player that doesn't autoplay (ARD): press its own play button, as a person would.
        await s.realClick(".video-dialog__stage");
        clickedIntoPlayer = true;
        frame = await until(() => s.inFrame(probe), (f) => f?.video?.t > 0, 15000);
      }
      if (!(frame?.video?.t > 0) && /couldn't verify the security of your connection/i.test(frame?.text ?? "")) {
        // Vimeo's (Cloudflare) bot check sometimes refuses the automated
        // headless browser outright. That says nothing about the app.
        inconclusive.push(`${label} ${key}`);
        console.log(`  ????  [${label}] ${key}: INCONCLUSIVE — the host's bot check refused this headless browser ("We couldn't verify the security of your connection")`);
      } else {
        check(`[${label}] ${key}: reaches playback (video currentTime ${frame?.video?.t?.toFixed?.(2)})`, frame?.video?.t > 0, JSON.stringify(frame?.video));
      }
      const doc = s.requests.findLast((r) => r.type === "Document" && r.url.startsWith(v.video.src.split("?")[0]));
      if (doc) refererCheck(key, doc);
    }
    await s.shot(`play-${key}`);
    // Keys typed into a cross-origin player stay in that frame, so after
    // clicking into one, Esc is the player's: close with ✕ as a person would.
    if (clickedIntoPlayer) await s.realClick(".video-dialog__close");
    else await s.key("Escape");
    await sleep(500);
    check(`[${label}] ${key}: closed and torn down`, !(await s.ev(Q.dialogOpen)) && (await s.ev(Q.anyMedia)) === 0);
  }
}

// ---- scenarios ---------------------------------------------------------------------

const scenarios = {
  /** The resolver tables through the real DOMParser (dev page modules). */
  async fixtures() {
    const s = await session("fixtures");
    try {
      await s.send("Page.navigate", { url: URL_ });
      await sleep(1500);
      const res = await s.ev(`(async () => {
        const { loadConfig } = await import("./dist/config/Config.js");
        await loadConfig();
        const V = await import("./dist/pipeline/VideoResolver.js");
        const E = await import("./dist/pipeline/stages/MetadataEnricher.js");
        const cases = ${JSON.stringify(resolverCases)};
        const pages = ${JSON.stringify(pageCases)};
        return {
          cases: cases.map((c) => V.resolveVideo(c.sources)),
          pages: pages.map((p) => {
            const meta = E.parsePage(new DOMParser().parseFromString(p.html, "text/html"));
            return { kind: meta.contentKind, video: V.resolveVideo({ pageUrl: p.pageUrl, page: meta.video ?? null, outlet: new URL(p.pageUrl).hostname.replace(/^www\\./, "") }) };
          }),
        };
      })()`);
      const same = (got, expect) => (expect === null ? got === null : got !== null && Object.entries(expect).every(([k, v]) => got[k] === v));
      resolverCases.forEach((c, i) => check(`DOMParser: ${c.name}`, same(res.cases[i], c.expect), JSON.stringify(res.cases[i])?.slice(0, 160)));
      pageCases.forEach((p, i) => {
        check(`page: ${p.name} — kind ${p.expectKind}`, res.pages[i].kind === p.expectKind, String(res.pages[i].kind));
        check(`page: ${p.name} — video`, same(res.pages[i].video, p.expect), JSON.stringify(res.pages[i].video)?.slice(0, 160));
      });
    } finally {
      s.close();
    }
  },

  /** The wall + player UI on the dev page, both languages, both widths. */
  async wall() {
    for (const locale of ["en-US", "de-DE"]) {
      const L = lang(locale);
      for (const width of [1280, 390]) {
        const s = await session("wall", { width, height: width < 600 ? 844 : 900, locale });
        const tag = `[${locale} ${width}]`;
        try {
          await s.send("Page.navigate", { url: URL_ });
          await sleep(1500);
          await s.ev(devSeed(seedItems(INSTANCE)));
          const t0 = Date.now();
          await s.send("Page.reload");
          await until(() => s.ev(Q.tiles), (n) => n > 0);
          await sleep(1500);

          // ---- tiles + filter -----------------------------------------------------
          const playable = Object.values(VIDEOS).filter((v) => v.kind === "video").length;
          check(`${tag} every playable video tile has the big ▶`, (await s.ev(Q.bigPlay)) === playable, `${await s.ev(Q.bigPlay)} of ${playable}`);
          check(`${tag} the article with a clip has the "▶ ${L.tile.playVideoShort}" button`, (await s.ev(Q.pill)) === 1);
          check(`${tag} the unplayable Dailymotion video keeps the quiet marker`, (await s.ev(Q.marks)) === 1);
          const badges = await s.ev(Q.badges);
          check(`${tag} badges name length and host`, badges.some((b) => b === "YouTube") && badges.includes("1:48:07 · PeerTube") && badges.includes("4:37 · tagesschau.de"), JSON.stringify(badges));
          check(`${tag} …visible without covering the ▶`, (await s.ev(Q.playOverlap)) === 0, `overlap ${await s.ev(Q.playOverlap)}px² — ${JSON.stringify(await s.ev(Q.badgesVisible))}`);
          const aria = await s.ev(`document.querySelector(${JSON.stringify(playSel(VIDEOS.youtube.canonicalUrl))})?.getAttribute('aria-label')`);
          check(`${tag} the ▶ is a labelled button`, aria === L.tile.playVideo, aria);
          check(`${tag} filter: ${L.wallFilter.all} / ${L.wallFilter.articles} / ${L.wallFilter.videos}, All pressed`,
            JSON.stringify(await s.ev(Q.filter)) === JSON.stringify([`${L.wallFilter.all}*`, L.wallFilter.articles, L.wallFilter.videos]), JSON.stringify(await s.ev(Q.filter)));
          check(`${tag} no horizontal overflow`, (await s.ev(Q.overflow)) === false);
          await s.ev("window.scrollTo(0, 0)");
          await s.shot("tiles");

          const before = s.requests.length;
          await s.realClick('.wall-filter__option[data-filter="videos"]');
          await sleep(400);
          const vids = await s.ev(Q.titles);
          check(`${tag} Videos: only what plays here, the article with a clip included`, vids.length === Object.keys(VIDEOS).length && Object.values(VIDEOS).every((v) => vids.includes(v.title)), `${vids.length} tiles`);
          await s.shot("filter-videos");
          await s.realClick('.wall-filter__option[data-filter="articles"]');
          await sleep(400);
          const arts = await s.ev(Q.titles);
          check(`${tag} Articles: only articles`, arts.length === 11 && arts.includes(VIDEOS.article.title), `${arts.length} tiles`);
          const apiCalls = s.requests.slice(before).filter((r) => r.url.includes(INSTANCE));
          check(`${tag} switching the filter fetches nothing`, apiCalls.length === 0, apiCalls.map((r) => r.url).join(", "));
          await s.realClick('.wall-filter__option[data-filter="videos"]');
          await sleep(300);
          await s.send("Page.reload");
          await until(() => s.ev(Q.tiles), (n) => n > 0);
          check(`${tag} the filter is remembered on this device`, (await s.ev(Q.filter))[2] === `${L.wallFilter.videos}*`);
          const stored = await s.ev("window.__fedi.storage.get('PROFILE', 'wallFilter', 1)");
          check(`${tag} …in PROFILE, revisioned`, stored === "videos", JSON.stringify(stored));

          // ---- zero video-host requests before play ---------------------------------
          const early = s.requests.filter((r) => r.at >= t0 && (isVideoHost(r.url) || VIDEO_FILES.includes(r.url)));
          check(`${tag} no request to a video host before play`, early.length === 0, early.map((r) => r.url).join(", "));

          // ---- the player ------------------------------------------------------------
          const affinity0 = await s.ev("window.__fedi.topicStore.getInterest('news')");
          await s.realClick(playSel(VIDEOS.youtube.canonicalUrl));
          await until(() => s.ev(Q.dialogOpen), Boolean, 3000);
          check(`${tag} pressing ▶ opens the player`, await s.ev(Q.dialogOpen));
          const media = await until(() => s.ev(Q.media), Boolean, 3000);
          const vp = config.ui.videoPlayer;
          check(`${tag} the player iframe is built here: youtube-nocookie src`, media?.src === VIDEOS.youtube.video.src, media?.src);
          check(`${tag} …sandbox / allow / referrerpolicy / allowfullscreen from config`,
            media?.sandbox === vp.iframeSandbox && media?.allow === vp.iframeAllow && media?.referrerpolicy === vp.referrerPolicy && media?.fullscreen, JSON.stringify(media));
          check(`${tag} title under the player`, (await s.ev(Q.dialogTitle)) === VIDEOS.youtube.title);
          const buttons = await s.ev(Q.dialogButtons);
          const site = L.video.openOnSite.replace("{site}", "YouTube");
          check(`${tag} "${L.video.notPlaying}" + "${site}" + "${L.video.viewPost}" + "${L.video.next}" + close`,
            buttons.some((b) => b.startsWith(site)) && buttons.some((b) => b.startsWith(L.video.viewPost)) && buttons.some((b) => b.startsWith(L.video.next)) &&
              (await s.ev(`document.querySelector('.video-dialog__help-label')?.textContent`)) === L.video.notPlaying, JSON.stringify(buttons));
          await sleep(1500);
          await s.shot("player");
          await s.key("Escape");
          await sleep(500);
          check(`${tag} Esc closes the player`, !(await s.ev(Q.dialogOpen)));
          check(`${tag} …and removes the player completely`, (await s.ev(Q.anyMedia)) === 0);
          const focus = await s.ev(Q.focus);
          check(`${tag} …focus back on the tile's ▶`, focus?.includes("tile__play") && focus.endsWith(VIDEOS.youtube.canonicalUrl), focus);

          await s.realClick(playSel(VIDEOS.youtube.canonicalUrl));
          await until(() => s.ev(Q.dialogOpen), Boolean, 3000);
          await s.realClick(".video-dialog__close");
          await sleep(400);
          check(`${tag} ✕ closes it`, !(await s.ev(Q.dialogOpen)) && (await s.ev(Q.anyMedia)) === 0);

          await s.realClick(playSel(VIDEOS.youtube.canonicalUrl));
          await until(() => s.ev(Q.dialogOpen), Boolean, 3000);
          // A point on the backdrop: outside the dialog's box (beneath it on a phone).
          const spot = await s.ev("(() => { const r = document.querySelector('.video-dialog').getBoundingClientRect(); return r.left > 4 ? { x: 3, y: 3 } : { x: innerWidth / 2, y: Math.min(innerHeight - 3, r.bottom + 10) }; })()");
          await s.send("Input.dispatchMouseEvent", { type: "mousePressed", ...spot, button: "left", clickCount: 1 });
          await s.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...spot, button: "left", clickCount: 1 });
          await sleep(400);
          check(`${tag} a click on the backdrop closes it`, !(await s.ev(Q.dialogOpen)) && (await s.ev(Q.anyMedia)) === 0);

          await s.realClick(playSel(VIDEOS.youtube.canonicalUrl));
          await until(() => s.ev(Q.dialogOpen), Boolean, 3000);
          await s.ev("history.back()");
          await sleep(600);
          check(`${tag} the browser's Back closes it (and stays on the page)`, !(await s.ev(Q.dialogOpen)) && (await s.ev("location.href")) === URL_);

          await s.realClick(playSel(VIDEOS.youtube.canonicalUrl));
          await until(() => s.ev(Q.dialogOpen), Boolean, 3000);
          await s.realClick(".video-dialog__next");
          await sleep(600);
          check(`${tag} "${L.video.next}" steps to the next video in wall order (PeerTube)`, (await s.ev(Q.dialogTitle)) === VIDEOS.peertube.title && (await s.ev(Q.media))?.src === VIDEOS.peertube.video.src);
          check(`${tag} …exactly one player at a time`, (await s.ev(Q.anyMedia)) === 1);
          await s.key("Escape");
          await sleep(400);
          const affinity1 = await s.ev("window.__fedi.topicStore.getInterest('news')");
          check(`${tag} playing counts as opening: the item's topic is nudged`, affinity1 !== affinity0, `${affinity0} → ${affinity1}`);

          // A portrait native video: the dialog at its real aspect.
          await s.realClick(playSel(VIDEOS.native.canonicalUrl));
          await until(() => s.ev(Q.dialogOpen), Boolean, 3000);
          const nativeMedia = await s.ev(Q.media);
          check(`${tag} a native video plays in a <video> with controls`, nativeMedia?.tag === "video" && nativeMedia.src === VIDEOS.native.video.src);
          const native = await s.ev(Q.dialogButtons);
          check(`${tag} …its only link is "${L.video.viewPost}" (the post is its page)`, native.filter((b) => b.startsWith(L.video.viewPost)).length === 1, JSON.stringify(native));
          const fits = await s.ev("(() => { const d = document.querySelector('.video-dialog').getBoundingClientRect(); const st = document.querySelector('.video-dialog__stage').getBoundingClientRect(); return st.height <= innerHeight && d.width <= innerWidth && st.width / st.height < 0.7; })()");
          check(`${tag} …portrait stage, inside the viewport`, fits);
          const helpOnScreen = await s.ev("(() => { const b = document.querySelector('.video-dialog__site').getBoundingClientRect(); return b.bottom <= innerHeight && b.top >= 0; })()");
          check(`${tag} …"${L.video.notPlaying}" and its button stay on screen without scrolling`, helpOnScreen);
          await sleep(1500);
          await s.shot("player-portrait");
          await s.key("Escape");
          await sleep(300);

          // Filter empty state: no story with a video under "Articles"-only wall? Use Videos on a plain wall.
          check(`${tag} no horizontal overflow at the end`, (await s.ev(Q.overflow)) === false);
          const errs = s.errors.filter((e) => !/social\.invalid|ERR_|Failed to load|net::|youtube|vimeo|peertube|arte|ard|tagesschau|mastodon/i.test(e));
          check(`${tag} no page exceptions`, errs.length === 0, errs.slice(0, 2).join(" | "));
        } finally {
          s.close();
        }
      }
    }
    // The filter's own empty state: "Videos" on a wall without any video.
    const s = await session("wall-empty");
    try {
      await s.send("Page.navigate", { url: URL_ });
      await sleep(1500);
      await s.ev(devSeed(seedItems(INSTANCE).filter((i) => i.kind === "article" && !i.video), `await s.set("PROFILE", "wallFilter", "videos", 1);`));
      await s.send("Page.reload");
      const L = lang("en-US");
      const title = await until(() => s.ev("document.querySelector('.wall-empty__title')?.textContent ?? null"), Boolean, 6000);
      check("Videos on a wall without videos: explains itself", title === L.tileWall.emptyVideosTitle, title);
      await s.shot("filter-empty");
      await s.realClick(".wall-empty button");
      await sleep(400);
      check(`…"${L.tileWall.emptyShowAll}" brings everything back and resets the switch`, (await s.ev(Q.tiles)) === 10 && (await s.ev(Q.filter))[0] === `${L.wallFilter.all}*`, `${await s.ev(Q.tiles)} tiles`);
      check("…and is remembered", (await s.ev("window.__fedi.storage.get('PROFILE', 'wallFilter', 1)")) === "all");
    } finally {
      s.close();
    }
  },

  /** A hostile "PeerTube" site in the player, and the player's own rough edges. */
  async hostile() {
    const s = await session("hostile", { width: 1800, height: 1700 });
    try {
      await s.send("Page.navigate", { url: URL_ });
      await sleep(1500);
      const [youtube, peertube] = [VIDEOS.youtube, VIDEOS.peertube];
      const evil = {
        ...peertube,
        canonicalUrl: `https://${HOSTILE}/w/abcdefgh`,
        title: "Hostile",
        outletDomain: HOSTILE,
        video: { ...peertube.video, src: `https://${HOSTILE}/videos/embed/abcdefgh?autoplay=1&p2p=0` },
      };
      const short = {
        ...youtube,
        canonicalUrl: "https://youtu.be/zgWVsSY8yRk",
        video: { ...youtube.video, rule: "youtu.be" },
      };
      const rest = seedItems(INSTANCE);
      const items = rest.map((item, i) => (i === 0 ? { ...item, ...evil } : i === 1 ? { ...item, ...short } : item));
      await s.ev(devSeed(items));
      await s.send("Page.reload");
      await until(() => s.ev(Q.tiles), (n) => n > 0);
      await sleep(800);
      await s.ev("window.__reports = {}; addEventListener('message', (e) => { if (e.data?.hostile) window.__reports[e.data.hostile] = e.data.value; }); 0");
      const open = () => s.ev(Q.dialogOpen);
      const start = async (item) => {
        await s.realClick(playSel(item.canonicalUrl));
        await until(open, Boolean, 3000);
      };
      check("a youtu.be link has its ▶", await s.ev(`Boolean(document.querySelector(${JSON.stringify(playSel(short.canonicalUrl))}))`));

      await start(evil);
      const vp = config.ui.videoPlayer;
      const media = await until(() => s.ev(Q.media), Boolean, 3000);
      check("an unvetted host gets the tighter sandbox / allow", media?.sandbox === vp.anyHostIframeSandbox && media?.allow === vp.anyHostIframeAllow, JSON.stringify(media));
      await until(() => s.ev("Object.keys(window.__reports).length"), (n) => n >= 3, 6000);
      await s.realClick(".video-dialog__stage");
      const got = await until(() => s.ev("window.__reports"), (r) => r.popup, 4000);
      check("…it can't navigate the page away", got.topNavigation === "SecurityError" && (await s.ev("location.href")) === URL_, JSON.stringify(got));
      check("…nor open a pop-up, even on a click", got.popup === "blocked", got.popup);
      check("…nor show a dialog", got.modal === "false", got.modal);
      check("…nor get the microphone", got.microphone === "NotAllowedError", got.microphone);
      const { result: trail } = await s.send("Page.getNavigationHistory");
      check("(control) it added history entries of its own", trail.entries.length >= 5, String(trail.entries.length));
      await s.realClick(".video-dialog__close");
      await sleep(600);
      check("closing leaves the player's history entry all the same", (await s.ev("history.state")) === null, JSON.stringify(await s.ev("history.state")));
      await start(short);
      await s.ev("history.back()");
      await sleep(600);
      check("…so Back closes the next video at once", !(await open()) && (await s.ev("location.href")) === URL_);

      // Reload with the player open: no second entry piles up, Back still closes.
      await start(short);
      await s.send("Page.reload");
      await until(() => s.ev(Q.tiles), (n) => n > 0);
      await sleep(500);
      const before = await s.ev("history.length");
      await start(short);
      check("reopened after a reload: no extra history entry", (await s.ev("history.length")) === before);
      await s.ev("history.back()");
      await sleep(600);
      check("…and Back closes it", !(await open()));

      // The mouse.
      const mouse = (type, x, y, clickCount = 1) => s.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: 1, clickCount });
      await s.ev("scrollTo(0, 0)");
      await start(short);
      const title = await s.ev("(() => { const r = document.querySelector('.video-dialog__title').getBoundingClientRect(); return { x: r.left + 5, y: r.top + 5 }; })()");
      await mouse("mousePressed", title.x, title.y);
      await mouse("mouseMoved", 4, title.y);
      await mouse("mouseReleased", 4, title.y);
      await sleep(300);
      check("a drag that ends on the backdrop doesn't close the player", await open());
      await s.key("Escape");
      await sleep(500);
      await s.ev("scrollTo(0, 0)");
      const edge = await s.ev(`(() => { const all = [...document.querySelectorAll('.tile__play--big')].map((b) => b.getBoundingClientRect()).filter((r) => r.top > 0 && r.bottom < innerHeight); const r = all.sort((a, b) => a.top - b.top)[0]; return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      for (const n of [1, 2]) {
        await mouse("mousePressed", edge.x, edge.y, n);
        await mouse("mouseReleased", edge.x, edge.y, n);
      }
      await sleep(400);
      const top = await s.ev("document.querySelector('.video-dialog').getBoundingClientRect().top");
      check("a double click on ▶ opens the player and leaves it open", edge.y < top && (await open()), `▶ at y=${Math.round(edge.y)}, dialog from y=${Math.round(top)}`);
      await s.key("Escape");
      await sleep(500);
      check("closed", !(await open()) && (await s.ev(Q.anyMedia)) === 0);

      // A player that takes longer than the timeout: the site is offered, the
      // player stays. Then one that fails after it, and a dialog the browser closes itself.
      const slow = { ...rest[0], ...evil, canonicalUrl: `https://${SLOW}/w/abcdefgh`, outletDomain: SLOW, video: { ...evil.video, src: evil.video.src.replace(HOSTILE, SLOW) } };
      await s.ev(`(async () => {
        const { VideoPlayerDialog } = await import("./dist/ui/VideoPlayerDialog.js");
        const { getConfig } = await import("./dist/config/Config.js");
        getConfig().ui.videoPlayer.loadTimeoutMs = 300;
        const root = document.createElement("div");
        root.id = "late";
        document.body.append(root);
        window.__ready = true;
        window.__late = new VideoPlayerDialog(root, {
          embeds: { canEmbed: () => true, prepare: () => new Promise((r) => setTimeout(() => r(window.__ready), 1000)), release: async () => {} },
          onOpenExternal() {}, onOpen() {},
        });
        window.__lateState = () => {
          const stage = root.querySelector(".video-dialog__stage");
          const bar = stage.querySelector(".video-dialog__status");
          const r = stage.getBoundingClientRect();
          const [x, y] = [r.left + r.width / 2, r.bottom - r.height * 0.25];
          return {
            state: stage.dataset.state, media: stage.querySelectorAll("iframe, video").length,
            offer: [...bar.querySelectorAll("p, button")].filter((e) => e.offsetParent).map((e) => e.textContent).join(" "),
            // What a click in the lower part of the stage reaches.
            hit: document.elementFromPoint(x, y)?.localName, bar: bar.offsetHeight / stage.offsetHeight,
            title: root.querySelector(".video-dialog__title").textContent,
            queue: root.querySelector(".video-dialog__queue").hidden ? null : root.querySelector(".video-dialog__queue").dataset.phase,
            next: root.querySelector(".video-dialog__next.btn--primary:not([hidden])") !== null,
          };
        };
        window.__late.open(${JSON.stringify(slow)});
      })()`);
      const lateState = () => s.ev("window.__lateState()");
      const V = lang("en-US").video;
      const offer = [V.slowTitle, V.slowText, V.openOnSite].join(" ").replaceAll("{site}", evil.video.provider);
      const waiting = await until(lateState, (x) => x.state === "slow", 900);
      check("not ready in time: offers the site prominently", waiting.state === "slow" && waiting.media === 0 && waiting.offer === offer, JSON.stringify(waiting));
      const shown = await until(lateState, (x) => x.media === 1, 3000);
      check("…and still starts the player, in view and in reach under the offer", shown.state === "slow" && shown.media === 1 && shown.hit === "iframe" && shown.offer === offer, JSON.stringify(shown));
      await sleep(500);
      await s.shot("slow");
      const ready = await until(lateState, (x) => x.state === "playing", SLOW_MS + 5000);
      check("…once it is ready the offer goes and the player stays", ready.state === "playing" && ready.media === 1 && ready.offer === "" && ready.hit === "iframe", JSON.stringify(ready));
      await s.ev(`window.__late.close(); window.__ready = false; window.__late.open(${JSON.stringify(slow)})`);
      const refused = await until(lateState, (x) => x.state === "failed", 4000);
      check("a player that fails after the timeout: the message, and nothing behind it", refused.state === "failed" && refused.media === 0 && refused.offer.startsWith(V.failedTitle), JSON.stringify(refused));
      await sleep(400);
      check("…for good", (await lateState()).media === 0);

      // "Watch all" over a file that takes long and then turns out to be gone.
      const file = { ...rest[1], canonicalUrl: `https://${SLOW}/clip`, title: "Slow clip", video: { kind: "file", src: `https://${SLOW}/clip.mp4`, poster: null, width: 0, height: 0, durationSec: 0, provider: "", rule: "file" } };
      await s.ev(`window.__late.close(); window.__ready = true; window.__late.openQueue(${JSON.stringify([file, { ...slow, title: "After it" }])})`);
      const stuck = await until(lateState, (x) => x.state === "slow", 2000);
      check("queue: a clip that loads slowly offers its site and the next video", stuck.title === "Slow clip" && stuck.queue === "playing" && stuck.next && stuck.offer.startsWith(V.slowTitle), JSON.stringify(stuck));
      const gone = await until(lateState, (x) => x.state === "failed", SLOW_MS + 4000);
      await sleep(config.ui.videoPlayer.queueGapMs + 500);
      const waits = await lateState();
      check("queue: …then fails: it says so and waits for the click", gone.state === "failed" && waits.title === "Slow clip" && waits.queue === "playing" && waits.next, JSON.stringify(waits));
      await s.ev("document.querySelector('#late .video-dialog__next').click()");
      const after = await until(lateState, (x) => x.media === 1, 4000);
      check("queue: 'Next video' goes on", after.title === "After it" && after.media === 1, JSON.stringify(after));
      const native = await s.ev(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const root = document.querySelector("#late");
        window.__late.close();
        await wait(300);
        window.__late.open(${JSON.stringify({ ...rest[3] })});
        await wait(200);
        const playing = root.querySelectorAll("video").length;
        root.querySelector("dialog").close();
        await wait(300);
        const after = root.querySelectorAll("video").length;
        root.remove();
        return { playing, after, history: history.state };
      })()`);
      check("a dialog the browser closes itself is torn down too", native.playing === 1 && native.after === 0 && native.history === null, JSON.stringify(native));
    } finally {
      s.close();
    }
  },

  /** [network] Every provider of the seeded wall in the dev page's player. */
  async play() {
    if (offline) return skip("play");
    const s = await session("play");
    try {
      await s.send("Page.navigate", { url: URL_ });
      await sleep(1500);
      await s.ev(devSeed(seedItems(INSTANCE)));
      await s.send("Page.reload");
      await until(() => s.ev(Q.tiles), (n) => n > 0);
      await playEach(s, "dev", (key, doc) =>
        check(`[dev] ${key}: player request Referer = the page origin only`, doc.headers.referer === URL_ || doc.headers.referer === new URL(URL_).origin + "/", doc.headers.referer));
    } finally {
      s.close();
    }
  },

  /** The Chrome extension build: Referer rule, playback, teardown. */
  async extension() {
    const ext = join(repo, "dist-ext/chrome");
    if (!existsSync(join(ext, "manifest.json"))) {
      check("dist-ext/chrome exists (run `make extension`)", false);
      return;
    }
    const s = await session("extension", { ext });
    try {
      const sw = s.targets.find((t) => t.url.endsWith("/background.js"));
      const id = new URL(sw.url).host;
      const dash = `chrome-extension://${id}/dashboard.html`;
      await s.send("Page.navigate", { url: dash });
      await sleep(1500);
      const items = seedItems(INSTANCE);
      await s.ev(`(async () => {
        await chrome.storage.local.set({ instance: { rev: 1, value: "${INSTANCE}" }, accessToken: { rev: 1, value: "x" } });
        await new Promise((resolve, reject) => {
          const req = indexedDB.open("fedi-news-cache", 1);
          req.onupgradeneeded = () => req.result.createObjectStore("kv");
          req.onerror = () => reject(String(req.error));
          req.onsuccess = () => {
            const tx = req.result.transaction("kv", "readwrite");
            tx.objectStore("kv").put({ rev: 5, value: ${JSON.stringify(items)} }, "wallItems");
            tx.objectStore("kv").put({ rev: 1, value: Date.now() }, "lastFetchAt");
            tx.oncomplete = () => { req.result.close(); resolve(); };
          };
        });
        return "seeded";
      })()`);
      const t0 = Date.now();
      await s.send("Page.reload");
      await until(() => s.ev(Q.tiles), (n) => n > 0);
      await sleep(2500);
      check("[chrome ext] the wall paints with the play buttons", (await s.ev(Q.bigPlay)) >= 6);
      // ARD Mediathek's player admits only web parents (frame-ancestors *): not offered here.
      const ard = `.tile[data-url="${VIDEOS.ard.canonicalUrl}"]`;
      check("[chrome ext] ARD Mediathek (refuses chrome-extension:// parents) opens on the site instead: quiet marker, no ▶ button",
        (await s.ev(`Boolean(document.querySelector('${ard} .tile__play-mark')) && !document.querySelector('${ard} .tile__play')`)) === true);
      await s.realClick('.wall-filter__option[data-filter="videos"]');
      await sleep(400);
      const vids = await s.ev(Q.titles);
      check("[chrome ext] …and isn't listed under Videos", vids.length === Object.keys(VIDEOS).length - 1 && !vids.includes(VIDEOS.ard.title), `${vids.length} tiles`);
      await s.realClick('.wall-filter__option[data-filter="all"]');
      await sleep(400);
      const early = s.requests.filter((r) => r.at >= t0 && (isVideoHost(r.url) || VIDEO_FILES.includes(r.url) || /^https?:/.test(r.url) && !r.url.includes("files.mastodon.social")));
      check("[chrome ext] startup: no request to a video host (nor anything but posters)", early.length === 0, early.map((r) => r.url).join(", "));
      check("[chrome ext] no Referer rule before play", JSON.stringify(await s.ev("chrome.declarativeNetRequest.getSessionRules()")) === "[]");
      await s.shot("wall");

      await s.realClick(playSel(VIDEOS.youtube.canonicalUrl));
      await until(() => s.ev(Q.media), Boolean, 5000);
      const rules = await s.ev("chrome.declarativeNetRequest.getSessionRules()");
      const tab = await s.ev("chrome.tabs.getCurrent().then((t) => t.id)");
      check("[chrome ext] pressing ▶ on YouTube installs one Referer rule, for this tab and this page's own frames only",
        rules.length === 1 && rules[0].condition.tabIds?.[0] === tab && rules[0].condition.urlFilter === "|https://www.youtube-nocookie.com/embed/" &&
          rules[0].condition.initiatorDomains?.join() === id &&
          rules[0].action.requestHeaders[0].value === config.extension.embedReferer, JSON.stringify(rules));
      if (offline) {
        skip("[chrome ext] YouTube playback");
      } else {
        await until(() => s.ev(Q.stage), (x) => x === "playing" || x === "failed", 20000);
        await sleep(7000);
        // The player document itself (its own sub-requests carry the player URL as Referer).
        const doc = s.requests.findLast((r) => r.type === "Document" && r.url.startsWith("https://www.youtube-nocookie.com/embed/"));
        check("[chrome ext] the embed request carries the Referer", doc?.headers.referer === config.extension.embedReferer, doc?.headers.referer);
        const frame = await s.inFrame("({ text: document.body?.innerText.slice(0, 200) ?? '', video: (() => { const x = document.querySelector('video'); return x ? { t: x.currentTime, paused: x.paused, ready: x.readyState } : null; })() })");
        check("[chrome ext] YouTube: no Error 153", frame && !/Error 15\d|configuration error/i.test(frame.text), JSON.stringify(frame)?.slice(0, 200));
        check("[chrome ext] YouTube reaches playback (currentTime > 0)", frame?.video?.t > 0, JSON.stringify(frame?.video));
        await s.shot("youtube");
      }
      await s.key("Escape");
      await sleep(600);
      check("[chrome ext] closing removes the player", (await s.ev(Q.anyMedia)) === 0);
      check("[chrome ext] …and the Referer rule", JSON.stringify(await s.ev("chrome.declarativeNetRequest.getSessionRules()")) === "[]");

      if (offline) {
        skip("[chrome ext] mp4 playback");
      } else {
        await s.realClick(playSel(VIDEOS.native.canonicalUrl));
        const vs = await until(() => s.ev(Q.videoState), (x) => x && x.t > 0.5, 20000);
        check(`[chrome ext] the native mp4 plays (currentTime ${vs?.t?.toFixed(2)})`, vs?.t > 0.5, JSON.stringify(vs));
        check("[chrome ext] no Referer rule for a plain file", JSON.stringify(await s.ev("chrome.declarativeNetRequest.getSessionRules()")) === "[]");
        await s.shot("native");
        await s.key("Escape");
        await sleep(400);
        check("[chrome ext] closed and torn down", (await s.ev(Q.anyMedia)) === 0);
        // Every other provider in the extension page, too.
        await playEach(
          s,
          "chrome ext",
          (key, doc) => {
            const want = key === "youtube" ? config.extension.embedReferer : undefined;
            check(`[chrome ext] ${key}: player request Referer ${want ? "= the app's" : "absent (none from an extension page)"}`, doc.headers.referer === want, String(doc.headers.referer));
          },
          ["ard"],
        );
        check("[chrome ext] no Referer rule left behind", JSON.stringify(await s.ev("chrome.declarativeNetRequest.getSessionRules()")) === "[]");
      }
      const errs = s.errors.filter((e) => !/social\.invalid|ERR_|Failed to load|net::/i.test(e));
      check("[chrome ext] no page exceptions", errs.length === 0, errs.slice(0, 2).join(" | "));
    } finally {
      s.close();
    }
  },
};

const names = only.length ? only : Object.keys(scenarios);
for (const name of names) {
  console.log(`\n${name}`);
  try {
    await scenarios[name]();
  } catch (err) {
    console.log("  FAIL", err.stack ?? err);
    failed++;
  }
}
if (inconclusive.length) console.log(`\ninconclusive (host bot check): ${inconclusive.join(", ")}`);
console.log(`\n${failed ? `${failed} check(s) FAILED` : "all checks passed"} — screenshots in ${outDir}`);
process.exit(failed ? 1 : 0);

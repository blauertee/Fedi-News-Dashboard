/**
 * Browser check of "Back up or move your settings": the Settings
 * controls in German and English at 1280px and 390px, a real download of the
 * profile file, and loading that file back (confirmation → replace → reload).
 *
 *   npm run build && npm run serve      # in another terminal (port 8080; or URL=…)
 *   TMPDIR=/tmp/x node --experimental-websocket scripts/dev/verify-profile.mjs [outDir]
 *
 * Plants a fake session for the stub instance `social.invalid` plus a profile
 * (topic affinities + a lock, hidden websites, knobs) through the dev debug
 * hook, like verify-i18n.mjs. Downloads go to `outDir/downloads` via
 * `Browser.setDownloadBehavior`; the file picker is answered with
 * `Page.setInterceptFileChooserDialog` + `DOM.setFileInputFiles`.
 * Screenshots land in outDir.
 */
import { writeFileSync, mkdirSync, readFileSync, readdirSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, evaluate, sleep, stubNetwork, started, leaving, reload } from "./cdp.mjs";
import { REV } from "./front-page.fixtures.mjs";

const URL_ = process.env.URL || "http://localhost:8080/";
const INSTANCE = "social.invalid";
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const lang = (tag) => JSON.parse(readFileSync(join(repo, `public/lang/${tag}.json`), "utf8"));
const STRINGS = { "de-DE": lang("de-DE"), "en-US": lang("en-US") };
const [outDir = join(tmpdir(), "fedi-profile")] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

let failed = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failed++;
}

const TREE = {
  technology: { id: "technology", label: "Technology", parents: [], children: [], df: 9, interest: 0.7, locked: true },
  sports: { id: "sports", label: "Sports", parents: [], children: [], df: 4, interest: -0.5, locked: false },
};
const BLOCKED = ["tabloid.example", "spam.example"];
const FEED = { MIN_TIME_WINDOW_MS: 6 * 3600000 };
const PROGRESSIVE = { REFRESH_INTERVAL_MS: 0 };

const seed = `(async () => {
  const s = window.__fedi.storage;
  await s.set("SECRET", "instance", "${INSTANCE}", 1);
  await s.set("SECRET", "accessToken", "tok-SECRET-123", 1);
  await s.set("CACHE", "lastFetchAt", Date.now(), 1);
  await s.set("PROFILE", "topics:tree", ${JSON.stringify(TREE)}, 3);
  await s.set("PROFILE", "blockedOutlets", ${JSON.stringify(BLOCKED)}, 1);
  await s.set("PROFILE", "feedKnobs", ${JSON.stringify(FEED)}, 1);
  await s.set("PROFILE", "progressiveKnobs", ${JSON.stringify(PROGRESSIVE)}, ${REV.progressiveKnobs});
  await s.set("PROFILE", "feedSource", { kind: "list", listId: "7" }, 1);
  return "seeded";
})()`;

const readProfile = `(async () => {
  const s = window.__fedi.storage;
  return {
    tree: await s.peek("PROFILE", "topics:tree"),
    blocked: await s.peek("PROFILE", "blockedOutlets"),
    feed: await s.peek("PROFILE", "feedKnobs"),
    progressive: await s.peek("PROFILE", "progressiveKnobs"),
    source: await s.peek("PROFILE", "feedSource"),
    token: await s.peek("SECRET", "accessToken"),
  };
})()`;

function instanceRoute(req) {
  const u = new URL(req.url);
  if (u.host !== INSTANCE) return null;
  if (u.pathname === "/api/v1/accounts/verify_credentials") {
    return { status: 200, body: { id: "1", acct: "me", display_name: "", url: "", followers_count: 0 } };
  }
  if (u.pathname === "/api/v1/lists") return { status: 200, body: [{ id: "7", title: "Zeitungen" }] };
  if (u.pathname.startsWith("/api/v1/timelines/")) return { status: 200, body: [] };
  return { status: 404, body: { error: "not stubbed" } };
}

async function session(locale, width) {
  const height = width < 600 ? 844 : 900;
  const browser = await launch({
    width, height, quiet: true,
    args: ["--mute-audio", "--disable-web-security", `--lang=${locale}`, `--accept-lang=${locale}`],
  });
  const { send } = browser;
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  await send("Page.enable");
  await send("DOM.enable");
  // Before any click: a picker opened while this is still in flight is a real one.
  await send("Page.setInterceptFileChooserDialog", { enabled: true });
  await stubNetwork(browser, instanceRoute);
  await send("Page.navigate", { url: URL_ });
  await until(() => evaluate(send, "typeof window.__fedi?.storage"), (v) => v === "object", 15000);
  const seeded = await evaluate(send, seed);
  if (seeded !== "seeded") throw new Error(`seeding failed: ${JSON.stringify(seeded)}`);
  await reload(send);
  await sleep(1500);
  const ev = (expr) => evaluate(send, expr);
  const shot = async (label) => {
    const r = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(outDir, `${locale}-${label}-${width}.png`), Buffer.from(r.result.data, "base64"));
  };
  // With a user gesture, as a real click: Chrome opens a file picker only then.
  const click = async (sel) =>
    (await send("Runtime.evaluate", {
      expression: `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`,
      userGesture: true,
      returnByValue: true,
    })).result?.result?.value;
  const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
  return { ...browser, ev, shot, click, text, width };
}

async function until(fn, want, ms = 8000) {
  const t0 = Date.now();
  let v;
  while (Date.now() - t0 < ms) {
    v = await fn();
    if (want(v)) return v;
    await sleep(200);
  }
  return v;
}

const clipped = `[...document.querySelectorAll('#settings-transfer button, #settings-transfer .settings__label, #transfer-confirm button')]
  .filter((el) => el.offsetParent !== null && el.getClientRects().length > 0)
  .filter((el) => el.scrollWidth > el.clientWidth + 1)
  .map((el) => el.textContent.trim().slice(0, 40))`;
const overflow = (w) => `document.documentElement.scrollWidth > ${w} || window.innerWidth > ${w}`;

/** Answer the next file chooser with `path` (resolves false if none opens). Interception is on from `session`. */
function answerFileChooser(s, path) {
  let settled = false; // handlers can't be removed: a settled one ignores later choosers
  return new Promise((done) => {
    s.on("Page.fileChooserOpened", async ({ backendNodeId }) => {
      if (settled) return;
      settled = true;
      await s.send("DOM.setFileInputFiles", { files: [path], backendNodeId });
      done(true);
    });
    setTimeout(() => {
      if (settled) return;
      settled = true;
      done(false);
    }, 15000);
  });
}

/** The nodes a user can see and set, compared by affinity + lock (the hierarchy recompute adds seed roots). */
const prefs = (tree) =>
  JSON.stringify(Object.fromEntries(["technology", "sports"].map((id) => [id, [tree?.[id]?.interest ?? 0, tree?.[id]?.locked ?? false]])));

for (const locale of (process.env.LOCALES ?? "en-US,de-DE").split(",")) {
  const t = STRINGS[locale].profileTransfer;
  for (const width of [1280, 390]) {
    const tag = `[${locale} ${width}]`;
    const s = await session(locale, width);
    try {
      await s.click("#settings-btn");
      await sleep(400);
      await s.click("#settings-tab-account");
      check(`${tag} section heading`, (await s.text("#settings-transfer .set__name")) === t.heading, await s.text("#settings-transfer .set__name"));
      check(`${tag} save button`, (await s.text("#settings-export")) === t.exportButton);
      check(`${tag} load button`, (await s.text("#settings-import")) === t.importButton);
      check(`${tag} explanation`, (await s.text("#settings-transfer .hint")) === t.hint);
      await s.ev(`document.querySelector('#settings-transfer').scrollIntoView({ block: 'center' })`);
      await sleep(200);
      check(`${tag} no horizontal overflow`, (await s.ev(overflow(width))) === false);
      const cut = await s.ev(clipped);
      check(`${tag} no cut-off labels`, cut.length === 0, cut.join(" | "));
      await s.shot("settings");

      if (width !== 1280) continue;

      // ---- export: a real download --------------------------------------
      const downloads = join(outDir, `downloads-${locale}`);
      rmSync(downloads, { recursive: true, force: true });
      mkdirSync(downloads, { recursive: true });
      await s.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
      await s.click("#settings-export");
      const files = await until(() => readdirSync(downloads).filter((f) => f.endsWith(".json")), (f) => f.length > 0);
      check(`${tag} export downloaded a file`, files.length === 1, files.join(","));
      const path = join(downloads, files[0] ?? "missing");
      const raw = existsSync(path) ? readFileSync(path, "utf8") : "{}";
      const file = JSON.parse(raw);
      check(`${tag} file name`, /^fedi-news-settings-\d{4}-\d{2}-\d{2}\.json$/.test(files[0] ?? ""), files[0]);
      check(`${tag} file envelope`, file.app === "fedi-news-dashboard" && file.format === 1 && typeof file.exportedAt === "string" && typeof file.appVersion === "string");
      const exportedTree = file.entries?.["topics:tree"]?.value;
      check(`${tag} file has the profile`, prefs(exportedTree) === prefs(TREE) && JSON.stringify(file.entries?.blockedOutlets?.value) === JSON.stringify(BLOCKED), prefs(exportedTree));
      check(`${tag} file has no secrets or account-bound keys`, !raw.includes("tok-SECRET-123") && !raw.includes("accessToken") && !raw.includes("feedSource"));
      const msg = await s.text("#settings-transfer-message");
      check(`${tag} saved message`, msg === t.exportDone.replace("{fileName}", files[0]), msg);
      await s.shot("exported");

      // ---- a wrong file is refused, nothing changes -----------------------
      const bad = join(outDir, "not-ours.json");
      writeFileSync(bad, JSON.stringify({ ...file, app: "something-else" }));
      let chosen = answerFileChooser(s, bad);
      await s.click("#settings-import");
      check(`${tag} file picker answered`, await chosen);
      const refusal = await until(() => s.text("#settings-transfer-message"), (m) => m === t.errorNotProfile);
      check(`${tag} wrong file refused in plain words`, refusal === t.errorNotProfile, refusal);
      check(`${tag} …no confirmation shown`, (await s.ev("document.querySelector('#transfer-confirm')?.open ?? false")) === false);
      await s.shot("refused");

      // ---- change the profile, then load the file back ---------------------
      await s.ev(`(async () => {
        const st = window.__fedi.storage;
        await st.set("PROFILE", "blockedOutlets", ["other.example"], 1);
        const other = ${JSON.stringify(TREE)};
        other.technology.interest = -1;
        other.technology.locked = false;
        delete other.sports;
        await st.set("PROFILE", "topics:tree", other, 3);
        await st.delete("PROFILE", "feedKnobs");
      })()`);

      // A disk that fills up while importing: the third write throws, or — how a
      // full disk really shows — every write "succeeds" and the commit fails.
      // (Compared without the tree's seed roots: a refresh may add those any time.)
      const profile = async () => {
        const { tree, ...rest } = await s.ev(readProfile);
        return JSON.stringify({ ...rest, prefs: prefs(tree) });
      };
      const changed = await profile();
      for (const [name, patch] of [
        ["a failing write", "if (++n === 3) throw new DOMException('disk full (simulated)', 'QuotaExceededError'); return put.apply(this, a);"],
        ["a failing commit", "const r = put.apply(this, a); const tx = this.transaction; if (++n === 1) r.addEventListener('success', () => tx.abort()); return r;"],
      ]) {
        await s.ev(`(() => {
          const put = (window.__put ??= IDBObjectStore.prototype.put);
          let n = 0;
          IDBObjectStore.prototype.put = function (...a) { if (!String(a[1]).startsWith("PROFILE:")) return put.apply(this, a); ${patch} };
        })()`);
        chosen = answerFileChooser(s, path);
        await s.click("#settings-import");
        await chosen;
        await until(() => s.ev("document.querySelector('#transfer-confirm')?.open ?? false"), (v) => v === true);
        await s.click("#transfer-confirm-replace");
        const said = await until(() => s.text("#settings-transfer-message"), (m) => m === t.errorWrite || m === t.importDone);
        await s.ev("IDBObjectStore.prototype.put = window.__put");
        check(`${tag} ${name}: the user is told`, said === t.errorWrite, said);
        check(`${tag} ${name}: the profile is untouched`, (await profile()) === changed, await profile());
      }

      chosen = answerFileChooser(s, path);
      await s.click("#settings-import");
      check(`${tag} file picker answered`, await chosen);
      const open = await until(() => s.ev("document.querySelector('#transfer-confirm')?.open ?? false"), (v) => v === true);
      check(`${tag} confirmation opens`, open === true);
      check(`${tag} confirmation title`, (await s.text("#transfer-confirm h2")) === t.confirmTitle);
      const items = await s.ev("[...document.querySelectorAll('#transfer-confirm li')].map((li) => li.textContent)");
      check(`${tag} confirmation names what is replaced`, items.includes(t.partInterests) && items.includes(t.partSettings) && items.some((i) => i.includes("2")), JSON.stringify(items));
      const cutConfirm = await s.ev(clipped);
      check(`${tag} confirmation: no cut-off labels`, cutConfirm.length === 0, cutConfirm.join(" | "));
      await s.shot("confirm");
      await leaving(s.send);
      await s.click("#transfer-confirm-replace");
      const done = await until(() => s.text("#settings-transfer-message"), (m) => m === t.importDone, 4000);
      check(`${tag} loaded message`, done === t.importDone, done);
      await started(s.send); // the page reloads itself after a moment
      await sleep(1000);
      const after = await s.ev(readProfile);
      check(`${tag} topic tree restored (affinities + lock)`, prefs(after.tree) === prefs(TREE), prefs(after.tree));
      check(`${tag} topic tree restored (every node of the file)`, Object.keys(exportedTree ?? {}).every((id) => after.tree?.[id]), Object.keys(after.tree ?? {}).length);
      check(`${tag} hidden websites restored`, JSON.stringify(after.blocked) === JSON.stringify(BLOCKED));
      check(`${tag} knobs restored`, JSON.stringify(after.feed) === JSON.stringify(FEED) && JSON.stringify(after.progressive) === JSON.stringify(PROGRESSIVE));
      check(`${tag} feed source (account-bound) kept`, JSON.stringify(after.source) === JSON.stringify({ kind: "list", listId: "7" }));
      check(`${tag} still signed in`, after.token === "tok-SECRET-123");
      check(`${tag} page reloaded in the same language`, (await s.ev("document.documentElement.lang")) === locale);
      await s.shot("after-import");

      const real = s.errors.filter((e) => !/social\.invalid|ERR_|Failed to load resource|net::|profile file refused/.test(e));
      check(`${tag} no page exceptions`, real.length === 0, real.slice(0, 2).join(" | "));
    } finally {
      s.close();
    }
  }
}

console.log(failed ? `\n${failed} check(s) FAILED` : "\nall checks passed");
console.log(`screenshots: ${outDir}`);
process.exit(failed ? 1 : 0);

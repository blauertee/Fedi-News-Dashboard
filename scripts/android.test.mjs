/**
 * What the Android app does differently, over a stand-in for Capacitor's bridge: native HTTP
 * (charsets, base64, JSON), the sign-in tab, the opener with the reading view behind it, the Back
 * key's order, players, files — and the bar of a phone held sideways. Runs against `public/dist`
 * (`npm test` builds first). The app's whole bundle on such a bridge: scripts/dev/verify-phone.mjs.
 */
import { readFileSync } from "node:fs";

const B = "../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
const { getConfig } = await import(`${B}/config/Config.js`);
const { CapacitorNetBackend } = await import(`${B}/platform/net/CapacitorNetBackend.js`);
const { CapacitorAuthFlow } = await import(`${B}/auth/AuthFlow.js`);
const { CapacitorBrowserOpener } = await import(`${B}/platform/open/Opener.js`);
const { InAppReaderOpener } = await import(`${B}/platform/open/InAppReaderOpener.js`);
const { NativeBackKey, firstThatApplies } = await import(`${B}/platform/back/BackKey.js`);
const { NativeEmbedSupport } = await import(`${B}/platform/video/EmbedSupport.js`);
const { NativeFileTransfer } = await import(`${B}/platform/files/FileTransfer.js`);
const { pageUserAgent } = await import(`${B}/platform/native/pageUserAgent.js`);
const { BAR_AT_TOP, moveBar } = await import(`${B}/ui/phone.js`);

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
}
const settle = (ms = 5) => new Promise((r) => setTimeout(r, ms));

/** The bridge: `http` answers requests, events are fired with `fire`. As on a phone `addListener` returns no promise. */
function bridge({ http, open } = {}) {
  const calls = [];
  const listeners = [];
  const on = (plugin) => (event, cb) => {
    const entry = { event: `${plugin}:${event}`, cb };
    listeners.push(entry);
    return { remove: () => void listeners.splice(listeners.indexOf(entry), 1) };
  };
  const note = (name, answer) => async (options) => {
    calls.push([name, options]);
    return answer;
  };
  globalThis.Capacitor = {
    isNativePlatform: () => true,
    Plugins: {
      CapacitorHttp: { request: async (o) => (calls.push(["http", o]), http(o)) },
      Browser: { open: open ?? note("open"), close: note("close"), addListener: on("Browser") },
      App: { addListener: on("App"), minimizeApp: note("minimize"), getLaunchUrl: async () => null },
      FileSaver: { save: note("save", { saved: true }) },
    },
  };
  return { calls, listeners, fire: (event, data) => listeners.filter((l) => l.event === event).forEach((l) => l.cb(data)) };
}

// ---- native HTTP ---------------------------------------------------------------------
{
  const lines = (b64) => b64.replace(/.{76}/g, "$&\n"); // android.util.Base64.DEFAULT
  const answer = (bytes, type, more = {}) => ({ status: 200, url: "https://n.example/a", headers: { "Content-Type": type }, data: lines(Buffer.from(bytes).toString("base64")), ...more });
  const ask = async (res, req = { maxBytes: 1000 }) => {
    const b = bridge({ http: () => res });
    const out = await new CapacitorNetBackend().request({ url: "https://n.example/a", ...req });
    return { ...out, body: await out.text(), sent: b.calls[0][1] };
  };
  const umlauts = "<p>Größe, Öl, Übermut – „ja“</p>";
  let r = await ask(answer(Buffer.from(umlauts, "utf8"), "text/html; charset=utf-8"));
  check("a UTF-8 page", r.body === umlauts, r.body);
  check("a page is asked for as bytes, with a range", r.sent.responseType === "arraybuffer" && r.sent.headers.Range === "bytes=0-999", r.sent);
  check("header names in lower case, whatever the server wrote", r.headers["content-type"] === "text/html; charset=utf-8" && r.ok);
  r = await ask(answer(Buffer.from("<p>Größe, Öl</p>", "latin1"), "text/html; charset=ISO-8859-1"));
  check("a page in ISO-8859-1, by its header", r.body === "<p>Größe, Öl</p>", r.body);
  r = await ask(answer(Buffer.from('<meta charset="iso-8859-1"><p>Größe</p>', "latin1"), "text/html"));
  check("…or by what it says itself", r.body.includes("Größe"), r.body);
  r = await ask(answer(Buffer.from("x".repeat(5000)), "text/html"));
  check("a server that ignores the range: cut to the limit", r.body.length === 1000);
  r = await ask({ status: 404, url: "https://n.example/a", headers: { "Content-Type": "text/html" }, data: "<p>Nicht gefunden: Größe</p>" });
  check("an error page comes as text, not as base64", !r.ok && r.body === "<p>Nicht gefunden: Größe</p>", r.body);
  r = await ask({ status: 200, url: "https://n.example/a", headers: { "content-type": "application/json" }, data: { a: [1, "ü"] } });
  check("JSON was parsed on the way: text again", r.body === '{"a":[1,"ü"]}' && (await r.json()).a[1] === "ü");
  r = await ask({ status: 200, url: "https://n.example/a", headers: { "content-type": "application/json" }, data: "{broken" });
  check("…and JSON it couldn't parse is what it is", r.body === "{broken", r.body);
  r = await ask({ status: 200, url: "", headers: {}, data: "a\tb" }, { method: "POST", body: "q=1", timeoutMs: 700 });
  check("other requests are asked for as text, with their timeout", r.sent.responseType === "text" && r.sent.data === "q=1" && r.sent.connectTimeout === 700 && r.sent.readTimeout === 700 && r.finalUrl === "https://n.example/a" && !("Range" in r.sent.headers));
}
{
  // What Java throws when there is no answer, as the bridge hands it over.
  const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);
  const facade = new NetFacade(new CapacitorNetBackend(), { get: async () => "x" }, { apiConcurrency: 2, scrapeConcurrency: 2, scrapePerHost: 2, userAgent: "a", apiTimeoutMs: 1000, deadlineGraceMs: 100 });
  const kind = async (code, message) => {
    bridge({ http: () => Promise.reject(Object.assign(new Error(message), { code })) });
    return facade.api({ url: "https://social.example/api" }).then(() => "answered", (err) => err.kind);
  };
  const kinds = [];
  for (const [code, message] of [["UnknownHostException", 'Unable to resolve host "social.example"'], ["ConnectException", "Failed to connect"], ["SSLHandshakeException", "handshake"], ["SocketTimeoutException", "timeout"], ["SocketException", "Connection reset"], ["JSONException", "x"]]) kinds.push(await kind(code, message));
  check("no answer: no connection, too slow, or neither", kinds.join() === "network,network,network,timeout,network,unknown", kinds);
}
{
  const platform = getConfig().net.appUserAgentPlatform;
  const ua = pageUserAgent("Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP3A.240905.015 (user); wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.7499.52 Mobile Safari/537.36", platform);
  check("pages hear what Chrome on any phone says: no model, no build, no app", ua === "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36", ua);
}
{
  const activity = readFileSync(new URL("../android/app/src/main/java/de/jakobheinrich/fedinews/MainActivity.java", import.meta.url), "utf8");
  check("the cookie jar Capacitor puts under all of it is taken away again", /super\.onCreate\(savedInstanceState\);[\s\S]*CookieHandler\.setDefault\(null\);/.test(activity));
}

// ---- the sign-in -----------------------------------------------------------------------
{
  const authorize = "https://social.example/oauth/authorize?client_id=1&scope=read+write&state=s1";
  const back = (query) => `${getConfig().auth.androidRedirectUri}?${query}`;
  getConfig().auth.closedTabGraceMs = 20;
  let b = bridge();
  let answer = new CapacitorAuthFlow().authorize(authorize);
  await settle();
  b.fire("App:appUrlOpen", { url: back("code=old&state=s0") });
  await settle();
  b.fire("App:appUrlOpen", { url: back("code=c1&state=s1") });
  b.fire("Browser:browserFinished"); // the tab goes with the redirect, too
  const got = await answer;
  check("the answer comes back by its link; a late one from an earlier try doesn't count", got.code === "c1" && got.state === "s1", got);
  check("nobody listens on afterwards", b.listeners.length === 0 && b.calls.at(-1)[0] === "close");
  await settle(40);

  b = bridge();
  answer = new CapacitorAuthFlow().authorize(authorize).then(() => "answered", (err) => err.kind);
  await settle();
  b.fire("Browser:browserFinished");
  const outcome = await Promise.race([answer, settle(500).then(() => "still waiting")]);
  check("closing the tab ends the attempt, with a word", outcome === "signIn", outcome);
  check("…and nobody listens on", b.listeners.length === 0);

  b = bridge();
  answer = new CapacitorAuthFlow().authorize(authorize).then(() => "answered", (err) => err.kind);
  await settle();
  b.fire("App:appUrlOpen", { url: back("error=access_denied&state=s1") });
  check("so does saying no there", (await answer) === "signIn");

  b = bridge();
  answer = new CapacitorAuthFlow().authorize(authorize);
  await settle();
  b.fire("App:appUrlOpen", { url: back("error=invalid_scope&state=s1") });
  await settle();
  check("scopes the server doesn't know: once more, for reading", b.calls.filter(([n]) => n === "open").length === 2 && b.calls.at(-1)[1].url.includes("scope=read&"), b.calls.at(-1));
  b.fire("App:appUrlOpen", { url: back("code=c2&state=s1") });
  check("…and that answer counts", (await answer).scopes === "read");
}

// ---- opening ----------------------------------------------------------------------------
{
  const b = bridge();
  let wanted = true;
  const shown = [];
  const opener = new InAppReaderOpener({ outside: new CapacitorBrowserOpener(), enabled: async () => { if (wanted === null) throw new Error("storage"); return wanted; } });
  const opened = () => b.calls.filter(([n]) => n === "open").map(([, o]) => o.url);
  opener.openArticle("https://n.example/0");
  await settle();
  check("no reading view yet: the browser", opened().join() === "https://n.example/0" && shown.length === 0);
  opener.attach((url) => shown.push(url));
  opener.openArticle("https://n.example/1");
  await settle();
  check("an article opens in the app", shown.join() === "https://n.example/1" && opened().length === 1);
  opener.openArticle("https://n.example/2", { paywalled: true });
  await settle();
  check("one for subscribers only goes to the browser at once", shown.length === 1 && opened().at(-1) === "https://n.example/2");
  opener.open("https://v.example/");
  check("videos, posts and links go to the browser", opened().at(-1) === "https://v.example/");
  wanted = false;
  opener.openArticle("https://n.example/3");
  await settle();
  check("switched off: the browser", shown.length === 1 && opened().at(-1) === "https://n.example/3");
  wanted = null;
  opener.openArticle("https://n.example/4");
  await settle();
  check("a setting that can't be read stops nobody", shown.length === 2);
  const before = opened().length;
  for (const url of ["javascript:alert(1)", "data:text/html,x", "intent://x", "nonsense"]) {
    opener.open(url);
    opener.openArticle(url, { paywalled: true });
    opener.openArticle(url);
  }
  await settle();
  check("hostile addresses open nowhere", opened().length === before && shown.length === 2);
  bridge({ open: async () => { throw new Error("no browser"); } });
  let unhandled = null;
  const catcher = (err) => (unhandled = err);
  process.on("unhandledRejection", catcher);
  new CapacitorBrowserOpener().open("https://n.example/5");
  await settle(20);
  process.off("unhandledRejection", catcher);
  check("a phone without a browser: no unhandled error", unhandled === null);
}

// ---- Back ---------------------------------------------------------------------------------
{
  const b = bridge();
  const open = [];
  const order = [];
  const step = (name) => () => {
    const at = open.indexOf(name);
    if (at < 0) return false;
    open.splice(at, 1);
    order.push(name);
    return true;
  };
  const steps = ["player", "reading view", "dialog", "setup", "menu", "view"].map(step);
  new NativeBackKey().onPress(() => firstThatApplies(steps));
  open.push("view", "dialog", "menu", "reading view", "player", "setup");
  for (let i = 0; i < 6; i++) b.fire("App:backButton");
  check("each press closes one thing, the topmost first", order.join() === "player,reading view,dialog,setup,menu,view", order);
  check("…and the app stays until nothing is left", !b.calls.some(([n]) => n === "minimize"));
  b.fire("App:backButton");
  check("then it is left, to the background", b.calls.filter(([n]) => n === "minimize").length === 1);
}

// ---- players -------------------------------------------------------------------------------
{
  const embeds = new NativeEmbedSupport();
  delete globalThis.androidBridge;
  check("no channel known: no strangers' players", embeds.canEmbed() === false && (await embeds.prepare()) === false);
  globalThis.androidBridge = { postMessage() {} };
  check("an old WebView, whose bridge every frame can reach: none either", embeds.canEmbed() === false);
  globalThis.androidBridge = new EventTarget();
  check("a bridge for the app's page only: they play", embeds.canEmbed() === true && (await embeds.prepare()) === true && embeds.isApp);
  const { appIframeSandbox, appIframeAllow } = getConfig().ui.videoPlayer;
  check("…in a frame that opens no window and can't leave the page", !/popups|top-navigation|downloads|modals/.test(appIframeSandbox) && !appIframeAllow.includes("fullscreen"));
}

// ---- files -----------------------------------------------------------------------------------
{
  const b = bridge();
  check("a file goes where the user says", (await new NativeFileTransfer().save("a.json", "{}", "application/json")) === "chosen" && b.calls[0][1].name === "a.json" && b.calls[0][1].text === "{}");
  globalThis.Capacitor.Plugins.FileSaver.save = async () => ({ saved: false });
  check("…or nowhere, if they close the window", (await new NativeFileTransfer().save("a.json", "{}", "application/json")) === null);
  globalThis.Capacitor.Plugins.FileSaver.save = async () => { throw new Error("full"); };
  check("a file that can't be written is an error, not a success", (await new NativeFileTransfer().save("a.json", "{}", "application/json").catch(() => "error")) === "error");
}

// ---- the bar of a phone held sideways ----------------------------------------------------------
{
  const limits = getConfig().ui.phone;
  const go = (from, ...ys) => ys.reduce((s, y) => moveBar(s, y, 360, limits), from);
  const reading = go(BAR_AT_TOP, 10, 25, 40);
  check("reading on, the bar goes", !go(BAR_AT_TOP, 10, 25).isAway && reading.isAway);
  check("a finger that trembles doesn't bring it", go(reading, 60, 55, 70).isAway);
  check("a move up does", !go(reading, 200, 195, 185).isAway);
  check("…counted from where it turned", go(reading, 300, 294).isAway && !go(reading, 300, 294, 287).isAway);
  check("and the next move down takes it away again", go(reading, 200, 180, 190, 215).isAway);
  check("at the top it is always there", !go(reading, 200, 0).isAway && !go(reading, -5).isAway);
  check("a jump of more than a screen is no reading", !go(BAR_AT_TOP, 900).isAway && go(reading, 900).isAway);
  check("…and what follows it counts from there", !go(BAR_AT_TOP, 900, 910).isAway && go(BAR_AT_TOP, 900, 910, 940).isAway);
}

if (failures.length) {
  console.error(`android: ${failures.length} failed, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`android tests: ${passed} checks passed`);
process.exit(0);

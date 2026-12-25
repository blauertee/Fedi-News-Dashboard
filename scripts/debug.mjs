// Minimal, dependency-free CLI to inspect a running, logged-in dashboard from
// the terminal — for tuning topics/ranking against real Fediverse data.
//
// It builds the app, serves public/, launches your Chrome/Chromium with remote
// debugging, and talks the Chrome DevTools Protocol over Node's built-in
// WebSocket to read the page's dev hook (window.__fedi, installed by
// src/util/debug.ts). No npm dependencies.
//
// Usage:
//   node scripts/debug.mjs <command> [options]
//   npm run debug -- <command> [options]
//
// Commands:
//   open                         Launch (headed) + stream logs until Ctrl-C
//   login --instance <d> --token <t>   Seed a session so the app is logged in
//   logout                       Wipe the SECRET/CACHE session
//   logs [--follow]              Print buffered log records
//   items [n]                    Print the current NewsItems (default 10)
//   samples <channel> [n]        status | card | meta | pruned | item | refresh
//   tree                         Print the learned topic tree
//   storage [tier] [--secrets]   Dump storage (SECRET/PROFILE/CACHE)
//   eval "<expr>"                Evaluate JS in the page, print the result
//
// Session can also come from env (FEDI_INSTANCE / FEDI_TOKEN) or a gitignored
// .debug-session.json ({ "instance": "...", "token": "..." }).
//
// Env knobs: CHROME_BIN, FEDI_PORT (8080), FEDI_CDP_PORT (9222),
//            FEDI_HEADLESS=1 (force headless).

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.FEDI_PORT || 8080);
const CDP_PORT = Number(process.env.FEDI_CDP_PORT || 9222);
const PROFILE = join(ROOT, ".debug-profile");
const SESSION_FILE = join(ROOT, ".debug-session.json");

const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".json": "application/json",
  ".css": "text/css",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const info = (...a) => process.stderr.write(`[debug] ${a.join(" ")}\n`);

// ---- arg parsing -----------------------------------------------------------

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) flags[key] = true;
      else {
        flags[key] = next;
        i++;
      }
    } else positionals.push(a);
  }
  return { positionals, flags };
}

// ---- build + static server -------------------------------------------------

function runNode(scriptArgs, label) {
  return new Promise((resolve, reject) => {
    info(`${label}…`);
    const p = spawn(process.execPath, scriptArgs, { cwd: ROOT, stdio: "inherit" });
    p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${label} failed (exit ${code})`))));
    p.on("error", reject);
  });
}

async function ensureBuild(force) {
  if (!force && existsSync(join(ROOT, "public/dist/main.js"))) return;
  await runNode([join(ROOT, "node_modules/typescript/bin/tsc")], "building (tsc)");
}

function portInUse(port) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: "127.0.0.1" });
    s.on("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.on("error", () => resolve(false));
  });
}

async function serveStatic(dir, port) {
  const server = createServer(async (req, res) => {
    try {
      let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
      if (p === "/") p = "/index.html";
      const file = join(dir, p);
      if (!file.startsWith(dir)) {
        res.writeHead(403);
        return res.end("forbidden");
      }
      const body = await readFile(file);
      res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end("not found");
    }
  });
  await new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return server;
}

// ---- chrome ----------------------------------------------------------------

function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    process.env.CHROMIUM_BIN,
    "/opt/pw-browsers/chromium",
    process.platform === "darwin" && "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    process.platform === "darwin" && "/Applications/Chromium.app/Contents/MacOS/Chromium",
    process.platform === "linux" && "/usr/bin/google-chrome",
    process.platform === "linux" && "/usr/bin/chromium",
    process.platform === "linux" && "/usr/bin/chromium-browser",
    process.platform === "win32" && "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  ].filter(Boolean);
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error("Chrome/Chromium not found — set CHROME_BIN to the executable path.");
}

function launchChrome(bin, url, headless) {
  // Chrome refuses to run its sandbox as root (common in containers/CI).
  const asRoot = typeof process.getuid === "function" && process.getuid() === 0;
  const noSandbox = asRoot || process.env.FEDI_NO_SANDBOX;
  const args = [
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${PROFILE}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-web-security", // Phase-1 dev page needs cross-origin reads
    "--remote-allow-origins=*",
    "--disable-dev-shm-usage",
    noSandbox ? "--no-sandbox" : "",
    ...(headless ? ["--headless=new", "--mute-audio"] : []), // unseen, so unheard too
    url,
  ].filter(Boolean);
  info(`launching ${headless ? "headless " : ""}chromium`);
  const p = spawn(bin, args, { stdio: "ignore" });
  p.on("error", (e) => {
    info(`chrome error: ${e.message}`);
  });
  return p;
}

// ---- CDP client (built-in WebSocket) ---------------------------------------

async function connectCdp() {
  let targets = [];
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
      targets = await res.json();
      if (targets.some((t) => t.type === "page")) break;
    } catch {
      // not up yet
    }
    await sleep(200);
  }
  const page = targets.find((t) => t.type === "page");
  if (!page) throw new Error("no CDP page target on port " + CDP_PORT);

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", () => reject(new Error("CDP websocket error")), { once: true });
  });

  let id = 0;
  const pending = new Map();
  const bindingHandlers = [];
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    } else if (msg.method === "Runtime.bindingCalled") {
      bindingHandlers.forEach((h) => h(msg.params));
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const i = ++id;
      pending.set(i, { resolve, reject });
      ws.send(JSON.stringify({ id: i, method, params }));
    });

  return { ws, send, onBinding: (h) => bindingHandlers.push(h) };
}

async function evalExpr(send, expression, { awaitPromise = true } = {}) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "eval error");
  }
  return r.result.value;
}

async function waitForHook(send, ms = 20000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      if ((await evalExpr(send, "typeof window.__fedi")) === "object") return true;
    } catch {
      // page may still be navigating
    }
    await sleep(200);
  }
  throw new Error("window.__fedi never appeared — is this the dev page (localhost)?");
}

async function isLoggedIn(send) {
  try {
    return Boolean(await evalExpr(send, "window.__fedi.auth.currentSession()"));
  } catch {
    return false;
  }
}

// Wait until a logged-in run has produced data (or time out gracefully). Returns
// fast when not logged in, so commands don't hang on the login screen.
async function waitForRun(send, ms = 30000) {
  if (!(await isLoggedIn(send))) {
    info("not logged in — run `debug login --instance <d> --token <t>` first");
    return false;
  }
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const n = await evalExpr(
      send,
      "(window.__fedi.items()||[]).length + ((window.__fedi.samples.item||[]).length) + ((window.__fedi.samples.pruned||[]).length)",
    );
    if (n > 0) return true;
    await sleep(500);
  }
  return false;
}

// ---- session ---------------------------------------------------------------

function resolveSession(flags) {
  let instance = flags.instance || process.env.FEDI_INSTANCE;
  let token = flags.token || process.env.FEDI_TOKEN;
  if ((!instance || !token) && existsSync(SESSION_FILE)) {
    try {
      const s = JSON.parse(readFileSync(SESSION_FILE, "utf8"));
      instance = instance || s.instance;
      token = token || s.token;
    } catch {
      // ignore malformed file
    }
  }
  return { instance, token };
}

// ---- output ----------------------------------------------------------------

function out(value) {
  process.stdout.write(typeof value === "string" ? value + "\n" : JSON.stringify(value, null, 2) + "\n");
}

function compactArg(a) {
  if (typeof a === "string") return a;
  // tslog wraps Errors as { name, message, stack: [{ fileNameWithLine }, ...] }.
  if (a && typeof a === "object" && a.message && Array.isArray(a.stack)) {
    const at = a.stack[0]?.fileNameWithLine ? ` @ ${a.stack[0].fileNameWithLine}` : "";
    return `${a.name || "Error"}: ${a.message}${at}`;
  }
  return JSON.stringify(a);
}

function printLog(e) {
  const args = (e.args || []).map(compactArg).join(" ");
  out(`${e.time} ${String(e.level).padEnd(5)} [${e.logger}] ${args}`);
}

// ---- commands --------------------------------------------------------------

async function cmdLogin(send, flags) {
  const { instance, token } = resolveSession(flags);
  if (!instance || !token) {
    throw new Error("login needs --instance and --token (or FEDI_INSTANCE/FEDI_TOKEN or .debug-session.json)");
  }
  const seed = `(async () => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open("fedi-news-dashboard", 1);
      r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains("kv")) r.result.createObjectStore("kv"); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const put = (k, v) => new Promise((res, rej) => {
      const tx = db.transaction("kv", "readwrite");
      const rq = tx.objectStore("kv").put(v, k);
      rq.onsuccess = () => res();
      rq.onerror = () => rej(rq.error);
    });
    await put("SECRET:instance", ${JSON.stringify(instance)});
    await put("SECRET:accessToken", ${JSON.stringify(token)});
    return true;
  })()`;
  await evalExpr(send, seed);
  info(`seeded session for ${instance}; reloading`);
  await send("Page.enable");
  await send("Page.reload");
  await waitForHook(send);
  const session = await evalExpr(send, "window.__fedi.auth.currentSession()");
  out({ loggedIn: Boolean(session), instance: session?.instance ?? null });
}

async function cmdLogout(send) {
  await evalExpr(send, "window.__fedi.storage.wipeSession()");
  await send("Page.enable");
  await send("Page.reload");
  out("session wiped");
}

async function cmdLogs(send, flags) {
  if (flags.follow) {
    info("streaming logs (Ctrl-C to stop)");
    let seen = (await evalExpr(send, "window.__fedi.logs().length")) || 0;
    // print backlog
    const backlog = await evalExpr(send, "window.__fedi.logs()");
    backlog.forEach(printLog);
    for (;;) {
      await sleep(500);
      const all = await evalExpr(send, "window.__fedi.logs()");
      if (all.length < seen) seen = 0; // buffer rotated
      all.slice(seen).forEach(printLog);
      seen = all.length;
    }
  }
  // Give a logged-in run a moment to emit before dumping the buffer.
  await waitForRun(send, 8000);
  (await evalExpr(send, "window.__fedi.logs()")).forEach(printLog);
}

async function cmdItems(send, positionals) {
  const n = Number(positionals[0] || 10);
  await waitForRun(send);
  const items = await evalExpr(send, "window.__fedi.items()");
  out(items.slice(0, n));
}

async function cmdSamples(send, positionals) {
  const channel = positionals[0];
  const n = Number(positionals[1] || 10);
  if (!channel) throw new Error("samples needs a channel: status | card | meta | pruned | item | refresh");
  await waitForRun(send);
  const arr = (await evalExpr(send, `window.__fedi.samples[${JSON.stringify(channel)}] || []`)) || [];
  out(arr.slice(-n));
}

async function cmdTree(send) {
  await waitForRun(send);
  out(await evalExpr(send, "window.__fedi.tree()"));
}

async function cmdStorage(send, positionals, flags) {
  const tier = positionals[0];
  const expr = `window.__fedi.storageDump(${tier ? JSON.stringify(tier) : "undefined"}, ${JSON.stringify({ secrets: Boolean(flags.secrets) })})`;
  out(await evalExpr(send, expr));
}

async function cmdEval(send, positionals) {
  const expr = positionals.join(" ");
  if (!expr) throw new Error('eval needs an expression, e.g. eval "window.__fedi.items().length"');
  out(await evalExpr(send, `(async () => (${expr}))()`));
}

async function cmdOpen(send, conn) {
  info("page open; streaming logs (Ctrl-C to stop)");
  conn.onBinding((p) => {
    if (p.name === "__fediEmit") {
      try {
        printLog(JSON.parse(p.payload));
      } catch {
        out(p.payload);
      }
    }
  });
  await send("Runtime.addBinding", { name: "__fediEmit" });
  (await evalExpr(send, "window.__fedi.logs()")).forEach(printLog);
  await new Promise(() => {}); // run until killed
}

// ---- main ------------------------------------------------------------------

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const cmd = positionals.shift() || "open";

  const bin = findChrome();
  await ensureBuild(flags.build);

  let server;
  if (!(await portInUse(PORT))) server = await serveStatic(join(ROOT, "public"), PORT);
  else info(`reusing server already on :${PORT}`);

  const url = `http://127.0.0.1:${PORT}/?debug=1`;
  const headless = cmd === "open" && !flags.headless && !process.env.FEDI_HEADLESS ? false : true;

  let chrome;
  if (!(await portInUse(CDP_PORT))) chrome = launchChrome(bin, url, headless);
  else info(`attaching to chrome already on :${CDP_PORT}`);

  const conn = await connectCdp();
  await conn.send("Runtime.enable");
  await waitForHook(conn.send);

  const send = conn.send;
  try {
    switch (cmd) {
      case "open": await cmdOpen(send, conn); break;
      case "login": await cmdLogin(send, flags); break;
      case "logout": await cmdLogout(send); break;
      case "logs": await cmdLogs(send, flags); break;
      case "items": await cmdItems(send, positionals); break;
      case "samples": await cmdSamples(send, positionals); break;
      case "tree": await cmdTree(send); break;
      case "storage": await cmdStorage(send, positionals, flags); break;
      case "eval": await cmdEval(send, positionals); break;
      default:
        throw new Error(`unknown command: ${cmd}`);
    }
  } finally {
    try {
      conn.ws.close();
    } catch {
      /* ignore */
    }
    if (chrome) chrome.kill();
    if (server) server.close();
  }
}

main().catch((err) => {
  process.stderr.write(`[debug] error: ${err.message}\n`);
  process.exit(1);
});

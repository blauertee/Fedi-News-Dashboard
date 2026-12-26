/**
 * Minimal Chrome DevTools Protocol helpers shared by the scripts in scripts/dev/.
 * Dev-only tooling, no npm dependencies: it uses Node's built-in `fetch` and
 * `WebSocket` (Node 21 needs `--experimental-websocket`; Node 22+ has it on by
 * default). Chrome/Chromium is taken from $CHROME, else `google-chrome`.
 *
 * `launch()` also returns `on(method, handler)` for CDP events, and
 * `stubNetwork()` answers matching requests from a route function (the Fetch
 * domain) — how the verify script fakes a Mastodon instance and news pages.
 * Commands and events can be scoped to an attached target (an out-of-process
 * iframe, via `Target.setAutoAttach` with `flatten`): `send(method, params,
 * sessionId)`, and handlers receive the event's `sessionId` as second argument.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Launch headless Chrome with remote debugging and attach to its first page.
 * Returns `{ send, on, targets, close }`; `send(method, params)` resolves to the
 * raw CDP response, `on(method, handler)` subscribes to an event. Exceptions and
 * console errors/warnings from the page are printed as they arrive (set
 * `quiet: true` to collect them in `errors` instead).
 */
export async function launch({ width = 1280, height = 800, args = [], waitFor, quiet = false } = {}) {
  const profile = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "fedi-cdp-"));
  const port = 9333 + Math.floor(Math.random() * 600);
  const chrome = spawn(
    process.env.CHROME || "google-chrome",
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--mute-audio", // headless Chrome plays sound on the machine's speakers otherwise
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      `--window-size=${width},${height}`,
      ...args,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  // Never leave a test browser behind, whatever happens to this script.
  process.once("exit", () => chrome.exitCode === null && chrome.kill("SIGKILL"));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));

  let targets = [];
  for (let i = 0; i < 60; i++) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      if (targets.some((t) => t.type === "page") && (!waitFor || targets.some(waitFor))) break;
    } catch {
      // Chrome not listening yet.
    }
    await sleep(250);
  }
  const page = targets.find((t) => t.type === "page");
  if (!page) throw new Error("no page target — is Chrome installed? (set $CHROME)");

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  let id = 0;
  const pending = new Map();
  const listeners = new Map();
  const errors = [];
  const report = (line) => (quiet ? errors.push(line) : console.log(line));
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
      return;
    }
    if (m.sessionId) {
      // An attached iframe's events: only to explicit listeners, never reported.
    } else if (m.method === "Runtime.exceptionThrown") {
      report("EXC " + JSON.stringify(m.params.exceptionDetails).slice(0, 400));
    } else if (
      m.method === "Runtime.consoleAPICalled" &&
      ["error", "warning"].includes(m.params.type)
    ) {
      const args = m.params.args.map((a) => a.value ?? a.description);
      report("CONSOLE " + m.params.type + " " + JSON.stringify(args).slice(0, 300));
    }
    for (const handler of listeners.get(m.method) ?? []) handler(m.params, m.sessionId);
  });
  const on = (method, handler) => {
    if (!listeners.has(method)) listeners.set(method, new Set());
    listeners.get(method).add(handler);
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((r) => {
      const i = ++id;
      pending.set(i, r);
      ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  await send("Runtime.enable");

  const close = () => {
    ws.close();
    chrome.kill();
    // Give Chrome a moment to release the profile before removing it.
    setTimeout(() => rmSync(profile, { recursive: true, force: true }), 500);
  };
  return { send, on, targets, close, errors };
}

/**
 * Answer requests from `route(request)` via the CDP Fetch domain. `route` gets
 * `{ url, method, headers }` and returns `{ status, body, headers }` to fulfil
 * the request (body: string or JSON-able), `{ fail: "NameNotResolved" }` (a CDP
 * `Network.ErrorReason`) for no answer at all, or null to let it through. Call
 * before navigating. Returns the log of routed requests (`{ url, status }`).
 * An attached iframe is covered once `Fetch.enable` was sent to its session.
 */
export async function stubNetwork({ send, on }, route) {
  const routed = [];
  on("Fetch.requestPaused", async ({ requestId, request }, sid) => {
    let answer = null;
    try {
      answer = await route(request);
    } catch (err) {
      answer = { status: 500, body: String(err) };
    }
    if (!answer) {
      await send("Fetch.continueRequest", { requestId }, sid);
      return;
    }
    if (answer.fail) {
      routed.push({ url: request.url, status: 0 });
      await send("Fetch.failRequest", { requestId, errorReason: answer.fail }, sid);
      return;
    }
    // `body64`: bytes (a picture), already encoded.
    const body = typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body ?? "");
    const headers = { "Content-Type": "application/json", ...answer.headers };
    routed.push({ url: request.url, status: answer.status });
    await send("Fetch.fulfillRequest", {
      requestId,
      responseCode: answer.status,
      responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value: String(value) })),
      body: answer.body64 ?? Buffer.from(body).toString("base64"),
    }, sid);
  });
  await send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
  return routed;
}

/**
 * Wait until the app has started and shows something (the sign-in, or anything in
 * the front page) — on a busy machine that takes far longer than any fixed pause. After
 * `leaving()` a page counts only once it has been replaced (a reload in flight).
 *
 * The dev page consists of some 180 module files, and now and then Chrome (133) drops one of
 * them on a reload: then none of the app's code runs and the page stays empty. That, and
 * only that — the browser itself says that a script couldn't be fetched — is loaded again,
 * once, and said. An error in the app or a file that is missing still fails.
 */
export async function started(send, ms = 20000) {
  const dropped = `(() => {
    const main = document.querySelector('script[type=module][src$="dist/main.js"]');
    if (window.__leaving || !main || document.readyState !== "complete" || document.querySelector("#front-page")?.childElementCount !== 0) return false;
    return import(main.src).then(() => false, (e) => String(e).includes("Failed to fetch dynamically imported module"));
  })()`;
  let again = false;
  const shows = "!window.__leaving && (!!document.querySelector('#login-title') || document.querySelector('#front-page')?.childElementCount > 0 && !document.querySelector('#front-page[aria-busy]'))";
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(150)) {
    if ((await evaluate(send, shows)) === true) return true;
    if (again || (await evaluate(send, dropped)) !== true) continue;
    again = true;
    console.log("  (the browser dropped a script of the dev page: loading it again)");
    await leaving(send);
    await send("Page.reload");
  }
  return false;
}

/** Mark the page as about to be replaced (see `started`). */
export const leaving = (send) => evaluate(send, "window.__leaving = true");

/** Reload the page and wait until the app shows again. */
export async function reload(send) {
  await leaving(send);
  await send("Page.reload");
  return started(send);
}

/** Evaluate an expression in the page (awaiting promises) and return its value. */
export async function evaluate(send, expression) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  const res = r.result?.result;
  if (!res) return r.result; // protocol error: hand back the raw response
  if ("value" in res) return res.value;
  if (res.subtype === "null") return null;
  if (res.type === "undefined") return undefined;
  return res;
}

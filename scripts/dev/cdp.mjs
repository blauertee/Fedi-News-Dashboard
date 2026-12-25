/**
 * Minimal Chrome DevTools Protocol helpers shared by the scripts in scripts/dev/.
 * Dev-only tooling, no npm dependencies: it uses Node's built-in `fetch` and
 * `WebSocket` (Node 21 needs `--experimental-websocket`; Node 22+ has it on by
 * default). Chrome/Chromium is taken from $CHROME, else `google-chrome`.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Launch headless Chrome with remote debugging and attach to its first page.
 * Returns `{ send, targets, close }`; `send(method, params)` resolves to the raw
 * CDP response. Exceptions and console errors/warnings from the page are
 * printed as they arrive.
 */
export async function launch({ width = 1280, height = 800, args = [], waitFor } = {}) {
  const profile = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "fedi-cdp-"));
  const port = 9333 + Math.floor(Math.random() * 600);
  const chrome = spawn(
    process.env.CHROME || "google-chrome",
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      `--window-size=${width},${height}`,
      ...args,
      "about:blank",
    ],
    { stdio: "ignore" },
  );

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
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    } else if (m.method === "Runtime.exceptionThrown") {
      console.log("EXC", JSON.stringify(m.params.exceptionDetails).slice(0, 400));
    } else if (
      m.method === "Runtime.consoleAPICalled" &&
      ["error", "warning"].includes(m.params.type)
    ) {
      const args = m.params.args.map((a) => a.value ?? a.description);
      console.log("CONSOLE", m.params.type, JSON.stringify(args).slice(0, 300));
    }
  });
  const send = (method, params = {}) =>
    new Promise((r) => {
      const i = ++id;
      pending.set(i, r);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  await send("Runtime.enable");

  const close = () => {
    ws.close();
    chrome.kill();
    // Give Chrome a moment to release the profile before removing it.
    setTimeout(() => rmSync(profile, { recursive: true, force: true }), 500);
  };
  return { send, targets, close };
}

/** Evaluate an expression in the page (awaiting promises) and return its value. */
export async function evaluate(send, expression) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  return r.result?.result?.value ?? r.result;
}

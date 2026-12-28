/**
 * Minimal Firefox remote-control helpers for scripts/dev/verify-firefox.mjs —
 * the Firefox counterpart of cdp.mjs. Dev-only, no npm dependencies.
 *
 * `launchFirefox()` starts the given Firefox binary headless with a throwaway
 * profile (never the user's own: `-no-remote -profile <tmp>`), with both
 * Marionette (WebDriver classic, which can also run script in the browser's own
 * chrome context — needed to open a tab the way Ctrl+T does, read the home-page
 * setting, accept a permission prompt) and WebDriver BiDi (console + network
 * events) enabled on free local ports. Node 21 needs `--experimental-websocket`
 * for the BiDi socket; Node 22+ has WebSocket built in. A command nobody answers fails after a
 * while, by name (replies.mjs).
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Replies, inTime } from "./replies.mjs";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A free TCP port on 127.0.0.1. */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** Marionette's wire protocol: `<len>:<json>` frames, `[0, id, cmd, params]` → `[1, id, err, result]`. */
class Marionette {
  constructor(socket) {
    this.socket = socket;
    this.buf = "";
    this.id = 0;
    this.replies = new Replies();
    socket.on("close", () => this.replies.end("Firefox is gone"));
    this.hello = new Promise((resolve) => (this.onHello = resolve));
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      this.buf += chunk;
      for (;;) {
        const colon = this.buf.indexOf(":");
        if (colon < 0) return;
        const len = Number(this.buf.slice(0, colon));
        // Lengths are in bytes; frames are ASCII-safe JSON in practice but be exact.
        const rest = Buffer.from(this.buf.slice(colon + 1), "utf8");
        if (rest.length < len) return;
        const frame = rest.subarray(0, len).toString("utf8");
        this.buf = rest.subarray(len).toString("utf8");
        const msg = JSON.parse(frame);
        if (!Array.isArray(msg)) {
          this.onHello(msg);
          continue;
        }
        const [, id, error, result] = msg;
        if (error) this.replies.reject(id, new Error(`${error.error}: ${error.message}`));
        else this.replies.resolve(id, result);
      }
    });
  }

  send(command, params = {}) {
    const id = ++this.id;
    const body = JSON.stringify([0, id, command, params]);
    const answer = this.replies.wait(id, params.script ? `${command} "${params.script.trim().slice(0, 80)}"` : command);
    this.socket.write(`${Buffer.byteLength(body, "utf8")}:${body}`);
    return answer;
  }

  async context(value) {
    await this.send("Marionette:SetContext", { value });
  }

  /** Run `script` (a function body; `arguments` holds `args`) in the current context. */
  async exec(script, args = []) {
    const res = await this.send("WebDriver:ExecuteScript", { script, args });
    return res.value;
  }
}

/** Tiny WebDriver BiDi client over the session's WebSocket. */
class Bidi {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.replies = new Replies();
    ws.addEventListener("close", () => this.replies.end("Firefox is gone"));
    this.listeners = new Map();
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.replies.has(m.id)) {
        if (m.type === "error") this.replies.reject(m.id, new Error(`${m.error}: ${m.message}`));
        else this.replies.resolve(m.id, m.result);
        return;
      }
      for (const cb of this.listeners.get(m.method) ?? []) cb(m.params);
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    const answer = this.replies.wait(id, method);
    this.ws.send(JSON.stringify({ id, method, params }));
    return answer;
  }
  on(method, cb) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(cb);
  }
}

/**
 * Start Firefox and open a session. `prefs` are written to the throwaway
 * profile's user.js. Returns `{ marionette, bidi, profile, close }`.
 *
 * To start the browser again as a user does, with everything still in place:
 * `close({ keep: true })` quits it properly and leaves the profile, and
 * `launchFirefox({ profile })` takes that one up.
 */
export async function launchFirefox({ binary, prefs = {}, width = 1280, height = 800, profile = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "fedi-ff-")) }) {
  const mnPort = await freePort();
  const bidiPort = await freePort();
  // Silent: a headless Firefox plays sound on the machine's speakers otherwise.
  const all = { ...prefs, "marionette.port": mnPort, "media.volume_scale": "0.0" };
  writeFileSync(
    join(profile, "user.js"),
    Object.entries(all)
      .map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`)
      .join("\n") + "\n",
  );
  const ff = spawn(
    binary,
    [
      "--headless",
      "--marionette",
      `--remote-debugging-port=${bidiPort}`,
      "-no-remote",
      "-new-instance",
      "-profile",
      profile,
      `--width=${width}`,
      `--height=${height}`,
    ],
    {
      stdio: ["ignore", "ignore", "pipe"],
      env: {
        ...process.env,
        MOZ_NO_REMOTE: "1",
        MOZ_HEADLESS: "1",
        // Lets Marionette run script in the browser's own (chrome) context.
        MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1",
      },
    },
  );
  // Never leave a test browser behind, whatever happens to this script.
  process.once("exit", () => ff.exitCode === null && ff.kill("SIGKILL"));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));
  let stderr = "";
  ff.stderr.on("data", (d) => (stderr += d));
  const exited = new Promise((r) => ff.once("exit", r));

  let socket;
  for (let i = 0; i < 120 && !socket; i++) {
    socket = await new Promise((resolve) => {
      const s = connect(mnPort, "127.0.0.1");
      s.once("connect", () => resolve(s));
      s.once("error", () => resolve(null));
    });
    if (!socket) await sleep(250);
  }
  if (!socket) {
    ff.kill();
    throw new Error(`Marionette did not come up on ${mnPort}\n${stderr.slice(-2000)}`);
  }
  const marionette = new Marionette(socket);
  await inTime("the Marionette connection", marionette.hello);
  const session = await marionette.send("WebDriver:NewSession", {
    webSocketUrl: true,
    acceptInsecureCerts: true,
  });
  if (typeof session.capabilities.webSocketUrl !== "string") {
    ff.kill("SIGKILL");
    throw new Error(`no BiDi socket in the session: ${JSON.stringify(session.capabilities).slice(0, 600)}`);
  }
  const ws = new WebSocket(session.capabilities.webSocketUrl);
  await inTime("the BiDi socket", new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", reject);
  }));
  const bidi = new Bidi(ws);

  const close = async ({ keep = false } = {}) => {
    try {
      ws.close();
      await marionette.send("Marionette:Quit", { flags: [keep ? "eAttemptQuit" : "eForceQuit"] }).catch(() => {});
    } catch {
      // already gone
    }
    socket.destroy();
    await Promise.race([exited, sleep(keep ? 15000 : 5000)]);
    if (ff.exitCode === null) ff.kill("SIGKILL");
    if (!keep) rmSync(profile, { recursive: true, force: true });
  };
  return { marionette, bidi, profile, version: session.capabilities.browserVersion, stderr: () => stderr, close };
}

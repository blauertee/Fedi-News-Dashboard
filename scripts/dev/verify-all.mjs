/**
 * Every browser check, one after the other, on what is built now — before a release.
 *
 *   npm run build && make extension app android
 *   node scripts/dev/verify-all.mjs --firefox /path/to/firefox [--out dir] [name …]
 *
 * Serves the dev page itself, on a port of its own. Each check has a time limit of its
 * own: one that hangs is ended, counts as failed, and the next one runs. A log per check
 * and `summary.txt`, with the commit each ran on, land in --out (default: the OS temp dir).
 *
 * On Linux all of it runs in a network of its own that leads nowhere (`unshare`): Chrome drops
 * every request under way, those to localhost too, when a network of the computer comes or
 * goes — a VPN that reconnects was enough for a page that never started. And so it is certain
 * that no check asks anybody. Exits non-zero if any check failed.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createWriteStream, appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MINUTE = 60_000;
/** Several times what each takes; the front page, the longest, takes twelve minutes. */
const LIMIT = { "front-page": 30 * MINUTE };
const USUAL_LIMIT = 10 * MINUTE;

const args = process.argv.slice(2);
const option = (name) => (args.includes(`--${name}`) ? args.splice(args.indexOf(`--${name}`), 2)[1] : null);
const firefox = option("firefox");
const out = resolve(option("out") ?? join(tmpdir(), "fedi-verify-all")); // a browser's file picker takes whole paths only
const root = fileURLToPath(new URL("../..", import.meta.url));
const inFirefox = (name, ...more) => (dir) => [name, "--firefox", firefox, ...(name === "profile-firefox" ? [] : ["--out", dir]), ...more];
const checks = {
  "front-page": (dir) => ["front-page", dir],
  explain: (dir) => ["explain", dir],
  weather: (dir) => ["weather", dir],
  i18n: (dir) => ["i18n", dir],
  discover: (dir) => ["discover", dir],
  profile: (dir) => ["profile", dir],
  "profile-firefox": inFirefox("profile-firefox"),
  video: (dir) => ["video", "--offline", dir],
  phone: (dir) => ["phone", dir],
  reader: (dir) => ["reader", dir],
  firefox: inFirefox("firefox"),
  "firefox-video": inFirefox("firefox", "--video", "--offline"),
  "browser-pages": inFirefox("browser-pages"),
  "new-tab": inFirefox("new-tab"),
  "top-sites": inFirefox("top-sites"),
  "start-page": inFirefox("start-page", "--offline"),
  "region-firefox": inFirefox("region-firefox"),
  "bg-firefox": inFirefox("bg-firefox"),
};
const wanted = args.length ? args : Object.keys(checks);
const unknown = wanted.filter((n) => !checks[n]);
if (unknown.length || !firefox) {
  console.error(unknown.length ? `no such check: ${unknown.join(", ")} (there are ${Object.keys(checks).join(", ")})` : "--firefox is missing: some checks need one");
  process.exit(1);
}

// An interface that leads nowhere, or the browsers would say that they are offline.
const OWN_NETWORK = "ip link set lo up && ip link add d0 type dummy && ip addr add 10.9.0.2/24 dev d0 && ip link set d0 up && ip route add default dev d0";
if (!process.env.FEDI_OWN_NETWORK) {
  if (spawnSync("unshare", ["-rn", "sh", "-c", OWN_NETWORK], { stdio: "ignore" }).status === 0) {
    const again = spawn("unshare", ["-rn", "sh", "-c", `${OWN_NETWORK} && exec "$0" "$@"`, process.execPath, ...process.argv.slice(1)], { stdio: "inherit", env: { ...process.env, FEDI_OWN_NETWORK: "1" } });
    for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => again.kill(signal));
    process.exit(await new Promise((resolve) => again.once("close", (code) => resolve(code ?? 1))));
  }
  console.log("no network of its own here: a change of this computer's network can make a check fail");
}

const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();
const commit = () => git("rev-parse", "--short", "HEAD") + (git("status", "--porcelain") ? " with changes" : "");
const port = await new Promise((resolve) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});
const site = spawn("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1", "--directory", join(root, "public")], { stdio: "ignore" });
process.once("exit", () => site.kill());
let running = null;
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => (running?.kill(), process.exit(1)));
const url = `http://localhost:${port}/`;
mkdirSync(out, { recursive: true });
const summary = join(out, "summary.txt");
writeFileSync(summary, "");

let failed = 0;
for (const name of wanted) {
  const [script, ...rest] = checks[name](join(out, name));
  const log = join(out, `${name}.log`);
  const from = Date.now();
  const on = commit();
  const limit = LIMIT[name] ?? USUAL_LIMIT;
  mkdirSync(join(out, name), { recursive: true });
  const file = createWriteStream(log);
  // `BASE_URL`: with the ranking explained the page must be laid out as the same page without.
  const run = spawn(process.execPath, ["--experimental-websocket", join(root, `scripts/dev/verify-${script}.mjs`), ...rest], { cwd: root, env: { ...process.env, URL: url, BASE_URL: url } });
  running = run;
  run.stdout.pipe(file, { end: false });
  run.stderr.pipe(file, { end: false });
  let hung = false;
  // SIGTERM lets it take its browser along; whatever ignores that is ended all the same.
  const timers = [setTimeout(() => ((hung = true), run.kill()), limit), setTimeout(() => run.kill("SIGKILL"), limit + 15_000)];
  const code = await new Promise((resolve) => run.once("close", resolve));
  timers.forEach(clearTimeout);
  await new Promise((resolve) => file.end(resolve));
  const text = readFileSync(log, "utf8");
  const count = (re) => (text.match(re) ?? []).length;
  if (code !== 0) failed++;
  const line = `${code === 0 ? "passed" : hung ? `ENDED after ${limit / MINUTE} min` : "FAILED"}  ${name.padEnd(16)} ${on}  ${count(/^ *ok /gm)} ok, ${count(/^ *FAIL /gm)} failed  ${Math.round((Date.now() - from) / 1000)} s`;
  console.log(line);
  appendFileSync(summary, `${line}\n`);
}
console.log(`${failed ? `${failed} of ${wanted.length} checks failed` : `all ${wanted.length} checks passed`} — ${out}`);
process.exit(failed ? 1 : 0);

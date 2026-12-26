/**
 * Do the test suites depend on the day they are run on? Runs them with the wall clock
 * moved: a suite that fixes "now" but lets something read the real clock passes today and
 * fails some day.
 *
 *   npm run build && node scripts/dev/shifted-clock.mjs [hours …] [--only name]
 *
 * Default: nine hours, two days, seven weeks and 400 days ahead, two days back. Prints
 * what fails, and exits non-zero then. (Preloaded into each suite, this file is the clock.)
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

if (process.env.SHIFT_HOURS) {
  const Real = Date;
  const shift = Number(process.env.SHIFT_HOURS) * 3_600_000;
  globalThis.Date = class extends Real {
    constructor(...a) {
      a.length ? super(...a) : super(Real.now() + shift);
    }
    static now() {
      return Real.now() + shift;
    }
  };
} else {
  const args = process.argv.slice(2);
  const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : "";
  const given = args.filter((a) => /^-?\d+$/.test(a));
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const suites = [...readFileSync(`${root}/package.json`, "utf8").matchAll(/node (scripts\/[\w.-]+\.test\.mjs)/g)].map((m) => m[1]).filter((s) => s.includes(only));
  let failed = 0;
  for (const hours of given.length ? given : ["9", "48", "1176", "9600", "-48"]) {
    for (const suite of suites) {
      const r = spawnSync(process.execPath, ["--import", import.meta.url, suite], { cwd: root, encoding: "utf8", env: { ...process.env, SHIFT_HOURS: hours } });
      if (r.status === 0) continue;
      failed++;
      const said = `${r.stdout}\n${r.stderr}`.split("\n").filter((l) => /FAIL|✗|Error/.test(l));
      console.log(`${hours} h: ${suite}\n  ${said.slice(0, 6).map((l) => l.slice(0, 260)).join("\n  ")}`);
    }
    console.log(`${hours} h: ${suites.length} suites run`);
  }
  process.exit(failed ? 1 : 0);
}

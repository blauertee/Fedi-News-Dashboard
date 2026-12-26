/**
 * Operating characteristics of the hashtag mechanism on synthetic users
 * (docs/HASHTAG-FOLLOW.md §7). No network.
 *
 *   npm run build && node scripts/dev/hashtag-sim.mjs [runs] [days] [world …] [--log=file]
 *
 * Prints one line per kind of user, in the usual world and in the ones that take a
 * safeguard away or make a wrong assumption of the model matter: a small server, where
 * even broad tags have few posts; rubrics unknown; a page read quite differently from
 * what the model starts from; one where nothing on the page is personal (`impersonal`),
 * and that with half the visits and half the stories seen on each (`sparse`). `supply` is
 * the usual world with as many recognised stories as a built-in list of newsrooms once let
 * in. A world with 60 users takes about ten minutes: run several at a time, each with a
 * `--log` of its own.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { USERS, characterise, goodbyes } from "../hashtags.sim.mjs";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const [runs = 60, days = 180] = args.slice(0, 2).map(Number);
const only = args.slice(2);
const file = process.argv.find((a) => a.startsWith("--log="))?.slice("--log=".length);
if (file) writeFileSync(file, "");
const print = (line) => (file ? appendFileSync(file, `${line}\n`) : console.log(line));
// Which code the figures belong to.
const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const changed = git("status", "--porcelain", "--", "src", "public/config.json", "scripts/hashtags.sim.mjs");
print(`commit ${git("rev-parse", "--short", "HEAD")}${changed ? ` with changes:\n${changed}` : ""}`);
const worlds = {
  usual: {},
  small: { world: { smallServer: true } },
  norubrics: { world: { rubricsKnown: false } },
  steep: { places: "steep" },
  flat: { places: "flat" },
  impersonal: { personal: false },
  sparse: { personal: false, visits: 0.5, seen: 0.5 },
  supply: { world: { supplyLeft: 1 } },
};
const head = ["user", "opens/wk", "false/month", "broad", "double", "follows/run", "reached", "median first", "page share", "max", "unfollows/mo", "requests/day", "max"];
for (const [name, opts] of Object.entries(worlds)) {
  if (only.length > 0 && !only.includes(name)) continue;
  print(`\n${name}, ${runs} users × ${days} days`);
  print(`| ${head.join(" | ")} |`);
  print(`|${head.map(() => "---").join("|")}|`);
  for (const [who, user] of Object.entries(USERS)) {
    // An interest that ends takes a longer look: how long is it still followed?
    const c = characterise(user, runs, { days: user.until ? user.until + 210 : days, ...opts });
    const pct = (x) => `${(100 * x).toFixed(1)} %`;
    const first = Number.isFinite(c.medianFirstDay) ? `${(c.medianFirstDay / 7).toFixed(1)} wk` : "—";
    print(`| ${[who, c.opensPerWeek.toFixed(1), c.falsePerMonth.toFixed(3), c.broad, c.doubles, c.followsPerRun.toFixed(2), pct(c.reached), first, pct(c.pageShare), pct(c.maxPageShare), c.unfollowsPerMonth.toFixed(2), c.requestsPerDay.toFixed(2), c.maxRequestsPerDay.toFixed(2)].join(" | ")} |`);
    if (user.until) {
      // How long an interest that has ended is still followed.
      const ends = goodbyes(c.runs, user.until);
      if (ends.length > 0) print(`  (given up ${ends[Math.floor(ends.length / 2)]} days after the end, median; ${ends.filter(Number.isFinite).length} of ${ends.length} within the run)`);
    }
  }
}

/**
 * What the story clusterer (src/pipeline/StoryClusterer.ts) makes of a pool of
 * real items: the stories by several outlets with the score and the words that
 * hold each together, and the pairs that only just missed. For tuning
 * `pipeline.storyClusterer` in public/config.json, which it reads.
 *
 *   npm run -s debug -- eval "window.__fedi.items()" > pool.json
 *   npm run build && node scripts/dev/cluster-stats.mjs pool.json [threshold] [hours]
 *
 * `threshold` tries another one than the config's; `hours` keeps only the newest
 * part of the pool. Without a file it takes the labelled test headlines.
 */
import { readFileSync } from "node:fs";

const B = "../../public/dist";
globalThis.__APP_CONFIG__ = JSON.parse(readFileSync(new URL("../../public/config.json", import.meta.url), "utf8"));
const { loadConfig, getConfig } = await import(`${B}/config/Config.js`);
await loadConfig();
const { storyMatcher } = await import(`${B}/pipeline/StoryClusterer.js`);

const [file, threshold, hours] = process.argv.slice(2);
const cfg = { ...getConfig().pipeline.storyClusterer, ...(threshold ? { threshold: Number(threshold) } : {}) };
const all = file
  ? JSON.parse(readFileSync(file, "utf8"))
  : JSON.parse(readFileSync(new URL("../fixtures/cluster/headlines.json", import.meta.url), "utf8")).items.map((i) => ({
      canonicalUrl: i.url,
      outletDomain: i.outlet,
      sourcePostCreatedAt: i.at,
      title: i.title,
      description: i.teaser ?? "",
      tags: i.tags ?? [],
      popularity: 0,
    }));
const time = (i) => Date.parse(i.sourcePostCreatedAt) || 0;
const newest = Math.max(...all.map(time));
const pool = all.filter((i) => !hours || newest - time(i) <= Number(hours) * 3_600_000);

const started = performance.now();
const matcher = storyMatcher(pool, {}, cfg);
const ms = performance.now() - started;

const byUrl = new Map(pool.map((i) => [i.canonicalUrl, i]));
const stories = matcher
  .cluster(pool)
  .map((s) => [s.leadUrl, ...s.memberUrls].map((u) => byUrl.get(u)))
  .filter((members) => members.length > 1);
const outlets = (members) => new Set(members.map((i) => i.outletDomain)).size;
const several = stories.filter((m) => outlets(m) > 1);
const line = (i) => `${i.outletDomain.padEnd(20)} ${i.sourcePostCreatedAt.slice(5, 16)}  ${i.title.slice(0, 100)}`;

/** The pair that ties an item to its story most strongly. */
const tie = (item, members) =>
  members.filter((m) => m !== item).map((m) => matcher.why(item, m)).sort((a, b) => b.score - a.score)[0];

console.log(`${pool.length} items in ${ms.toFixed(1)} ms, threshold ${cfg.threshold}\n`);
const weakest = (members) => Math.min(...members.map((i) => tie(i, members).score));
for (const members of several.sort((a, b) => weakest(a) - weakest(b))) {
  console.log(`— ${outlets(members)} outlets, weakest tie ${weakest(members).toFixed(2)}`);
  for (const i of members) {
    const w = tie(i, members);
    console.log(`  ${w.score.toFixed(2)}  ${line(i)}   [${w.shared.slice(0, 6).join(" ")}]`);
  }
}

console.log("\nJust missed (score at least three quarters of the threshold):");
const near = [];
const storyOf = new Map(stories.flatMap((m, n) => m.map((i) => [i, n])));
pool.forEach((a, n) => {
  for (const b of pool.slice(n + 1)) {
    if (a.outletDomain === b.outletDomain || matcher.sameStory(a, b)) continue;
    const w = matcher.why(a, b);
    if ((w.mismatch === "score" || w.mismatch === "title") && w.score >= 0.75 * cfg.threshold) near.push({ a, b, w });
  }
});
const seen = new Set();
for (const { a, b, w } of near.sort((x, y) => y.w.score - x.w.score)) {
  // Once per pair of stories.
  const key = [a, b].map((i) => storyOf.get(i) ?? i.canonicalUrl).sort().join(" ");
  if (seen.has(key) || seen.size >= 40) continue;
  seen.add(key);
  console.log(`  ${w.score.toFixed(2)} (${w.mismatch})  ${line(a)}\n${" ".repeat(16)}${line(b)}   [${w.shared.slice(0, 6).join(" ")}]`);
}

const merged = several.reduce((n, m) => n + m.length, 0);
console.log(
  `\n${several.length} stories by several outlets (${merged} items; ${several.filter((m) => outlets(m) > 2).length} by three or more), ` +
    `${stories.length - several.length} near-copies within one outlet`,
);

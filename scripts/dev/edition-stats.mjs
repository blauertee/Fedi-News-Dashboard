/**
 * What the edition composer (src/ui/editionLogic.ts) makes of a pool of real
 * items: where they land, which sections qualify, how the caps bite, how long
 * it takes. For tuning `ui.edition` in public/config.json, which it reads.
 *
 *   npm run -s debug -- eval "window.__fedi.items()" > pool.json
 *   npm run build && node scripts/dev/edition-stats.mjs pool.json [now] [primarySource,…]
 *
 * `now` (ISO time) defaults to the newest item's time, so a saved pool keeps
 * giving the same edition.
 */
import { readFileSync } from "node:fs";

const B = "../../public/dist";
globalThis.__APP_CONFIG__ = JSON.parse(readFileSync(new URL("../../public/config.json", import.meta.url), "utf8"));
const { loadConfig } = await import(`${B}/config/Config.js`);
await loadConfig();
const { composeWithReport } = await import(`${B}/ui/editionLogic.js`);

const [file, at, sources] = process.argv.slice(2);
if (!file) {
  console.error("usage: node scripts/dev/edition-stats.mjs <items.json> [now] [primarySource,…]");
  process.exit(1);
}
const pool = JSON.parse(readFileSync(file, "utf8"));
const now = at ? Date.parse(at) : Math.max(...pool.map((i) => Date.parse(i.sourcePostCreatedAt) || 0));
const ctx = { now, primarySources: new Set((sources ?? "").split(",").filter(Boolean)) };

const started = performance.now();
const { edition, report } = composeWithReport(pool, null, ctx);
const ms = performance.now() - started;

const items = new Map(pool.map((i) => [i.canonicalUrl, i]));
const outlets = {};
let visible = 0;
console.log(`${edition.daypart} edition at ${new Date(now).toLocaleString()} — composed in ${ms.toFixed(1)} ms`);
for (const block of edition.blocks) {
  console.log(`\n${block.key} (${block.stories.length} + ${block.overflow.length} below, ${block.rest.length} behind its line)`);
  for (const s of block.stories) {
    const i = items.get(s.leadUrl);
    const hours = ((now - Date.parse(i.sourcePostCreatedAt)) / 3_600_000).toFixed(1);
    console.log(`  ${s.leadUrl === edition.lead ? "*" : " "} ${i.outletDomain.padEnd(24)} ${(i.section ?? "-").padEnd(8)} ${hours.padStart(5)} h  ${i.title.slice(0, 80)}`);
    outlets[i.outletDomain] = (outlets[i.outletDomain] ?? 0) + 1;
    visible += 1;
  }
}
console.log("\nreport", report);
console.log("relaxed", edition.relaxed);
console.log(`visible ${visible}, by outlet`, Object.fromEntries(Object.entries(outlets).sort((a, b) => b[1] - a[1])));

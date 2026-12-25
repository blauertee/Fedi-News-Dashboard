#!/usr/bin/env node
/**
 * Live, read-only sanity check of Discover's sources (not part of `npm test`):
 * runs the real Wikidata query, the publisher directories and the public
 * profile lookups through the compiled app code (`public/dist`, so build
 * first) for each outlet language given, and prints counts, how alive the
 * accounts are, and the top rows. No Mastodon account involved — nothing is
 * followed. Mind Wikidata's query budget: don't loop it.
 *
 *   npm run build && node scripts/dev/discover-live.mjs [de en …] [--top=25]
 */
import { readFileSync } from "node:fs";

const B = "../../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
globalThis.__APP_CONFIG__ = JSON.parse(readFileSync(new URL("../../public/config.json", import.meta.url), "utf8"));
const { getConfig, loadConfig } = await import(`${B}/config/Config.js`);
await loadConfig();
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);
const { FetchNetBackend } = await import(`${B}/platform/net/FetchNetBackend.js`);
const { WikidataClient } = await import(`${B}/discovery/WikidataClient.js`);
const { DirectoryProvider } = await import(`${B}/discovery/DirectoryProvider.js`);
const { ProfileLookup } = await import(`${B}/discovery/ProfileLookup.js`);
const { SourceDiscovery } = await import(`${B}/discovery/SourceDiscovery.js`);

const args = process.argv.slice(2);
const top = Number(args.find((a) => a.startsWith("--top="))?.slice(6) ?? 25);
const languages = args.filter((a) => !a.startsWith("--"));
if (languages.length === 0) languages.push("de", "en");

const mem = new Map();
const storage = new StorageFacade({
  async get(t, k) { return mem.get(t + k) ?? null; },
  async set(t, k, v) { mem.set(t + k, v); },
  async delete(t, k) { mem.delete(t + k); },
  async list() { return []; },
});
const cfg = getConfig();
const net = new NetFacade(new FetchNetBackend(), storage, {
  apiConcurrency: cfg.net.apiConcurrency,
  scrapeConcurrency: cfg.net.scrapeConcurrency,
  scrapePerHost: cfg.net.scrapePerHost,
  userAgent: cfg.app.userAgent,
  apiTimeoutMs: cfg.net.apiTimeoutMs,
  deadlineGraceMs: cfg.net.deadlineGraceMs,
});
const profiles = new ProfileLookup(net, storage);
const wikidata = new WikidataClient(net, storage);
const discovery = new SourceDiscovery(
  [wikidata, new DirectoryProvider(net, storage, (hosts) => wikidata.accountKinds(hosts))],
  profiles,
);

for (const language of languages) {
  const t0 = Date.now();
  let candidates = 0;
  let firstOutletMs = 0;
  const outlets = [];
  let failed = [];
  try {
    for await (const e of discovery.discover(language, language)) {
      if (e.type === "candidates") {
        candidates = e.count;
        failed = e.failed;
        console.log(`\n[${language}] ${e.count} candidates after ${Date.now() - t0} ms${failed.length ? ` (failed: ${failed})` : ""}`);
      } else if (e.type === "outlet") {
        firstOutletMs ||= Date.now() - t0;
        outlets.push(e.outlet);
      } else {
        console.log(`[${language}] ${e.checked} checked, ${e.dropped} dropped (suspended, or listed under another address) in ${Date.now() - t0} ms (first row after ${firstOutletMs} ms)`);
      }
    }
  } catch (err) {
    console.log(`[${language}] FAILED: ${err?.name} ${err?.message}`);
    continue;
  }
  const by = (k) => outlets.filter((o) => o.activity === k).length;
  const confirmed = (by) => outlets.filter((o) => o.confirmation?.by === by).length;
  const sources = (s) => outlets.filter((o) => o.sources.includes(s)).length;
  console.log(
    `[${language}] active ${by("active")}, inactive ${by("inactive")}, moved ${by("moved")}, unknown ${by("unknown")}; ` +
      `own server ${confirmed("ownServer")}, verified link ${confirmed("link")}, new and unconfirmed ${outlets.filter((o) => o.suspiciouslyNew).length}; from Wikidata ${sources("wikidata")}, from publisher servers ${sources("publisher")}`,
  );
  const cats = {};
  for (const o of outlets) cats[o.category ?? "-"] = (cats[o.category ?? "-"] ?? 0) + 1;
  console.log(`[${language}] categories ${JSON.stringify(cats)}`);
  outlets.sort((a, b) => a.satire - b.satire || (b.profile?.followersCount ?? -1) - (a.profile?.followersCount ?? -1) || b.sitelinks - a.sitelinks);
  const line = (o) => {
    const f = o.profile ? String(o.profile.followersCount).padStart(7) : "      ?";
    const last = o.profile?.lastStatusAt ?? "?";
    console.log(`  ${f}  ${o.activity.padEnd(8)} ${last.padEnd(10)} ${o.name.slice(0, 32).padEnd(32)} @${o.acct}${o.movedTo ? ` -> @${o.movedTo}` : ""}${o.confirmation ? ` ✓ ${o.confirmation.by}` : ""}${o.satire ? " [satire]" : ""}${o.kind === "outlet" ? "" : ` [${o.kind}]`}${o.suspiciouslyNew ? " [new]" : ""}`);
  };
  outlets.filter((o) => o.kind === "outlet").slice(0, top).forEach(line);
  const people = outlets.filter((o) => o.kind !== "outlet");
  const satire = outlets.filter((o) => o.satire);
  if (satire.length) console.log(`[${language}] satire (listed last)`);
  satire.forEach(line);
  if (people.length) console.log(`[${language}] journalists' group`);
  people.forEach(line);
  // Well-known outlets, matched on the address's user part (exact, case-insensitive).
  const notable = {
    tagesschau: "tagesschau", ZDF: "zdf", "heise online": "heiseonline", taz: "tazgetroete", "Der Standard": "derstandard",
    FAZ: "faz", BR24: "br24", NDR: "ndr", "Deutsche Welle": "dw_innovation", "Der Spiegel": "derspiegel", "Die Zeit": "zeitonline",
    "Süddeutsche": "sz", BBC: "bbc", "The Guardian": "guardian", NPR: "npr", ProPublica: "propublica", "The Verge": "verge",
    "Ars Technica": "arstechnica", Correctiv: "correctiv_org",
  };
  const users = new Set(outlets.map((o) => o.acct.split("@")[0].toLowerCase()));
  const found = Object.keys(notable).filter((name) => users.has(notable[name]));
  const missing = Object.keys(notable).filter((name) => !found.includes(name));
  console.log(`[${language}] spot check found: ${found.join(", ") || "-"}; not found: ${missing.join(", ")}`);
}

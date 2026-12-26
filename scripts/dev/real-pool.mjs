/**
 * A news pool made of real posts, without a request: cached answers of outlets'
 * servers and cached article pages go through the real pipeline, as if one
 * account followed them all — for looking at editions of real content
 * (edition-stats.mjs prints one, front-page-shots.mjs shows it in the page).
 *
 *   npm run build && node scripts/dev/real-pool.mjs [--gate] [--listed=<list.json>] [--book=<book.json>] <cacheDir> <pool.json> [now] [account,…]
 *
 * <cacheDir> holds `api/*.json` ({ acct, statuses }: raw
 * `/api/v1/accounts/:id/statuses` answers) and `pages/*.json` ({ url, finalUrl,
 * status, html }) — what scripts/dev/topics/collect.mjs fetches. `now` (ISO time, default: the newest post) is when the pool is
 * looked at: later posts don't exist yet. The accounts default to the German
 * outlets in the cache ("all": every account in it).
 *
 * `--gate` says for each account what of its own posts the page would leave out, and why
 * (src/sources/gate.ts): an account set up to follow only outlets, on its first day. No
 * outlet should lose more than a few. `--listed`: the same with "Find news sources" opened
 * once; the file holds the accounts it lists ([[acct, …], …]). `--book`: what the run learned
 * about the sources is written there, for front-page-shots.mjs.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MiniDOMParser } from "../minidom.mjs";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const option = (name) => process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
const [dir, out, at, accounts] = args;
if (!dir || !out) {
  console.error("usage: node scripts/dev/real-pool.mjs <cacheDir> <pool.json> [now] [account,…]");
  process.exit(1);
}
const GERMAN = [
  "tagesschau", "zdfheute", "ZDF", "deutschlandfunk", "deutschewelle", "BR24", "NDR", "swr3", "DasWissen", "DIEZEIT", "DerSpiegel",
  "tazgetroete", "tonline", "heiseonline", "netzpolitik_feed", "KSTA", "FR", "RNZonline", "lz", "derpostillon", "3sat",
];
const wanted = new Set((accounts ? accounts.split(",") : GERMAN).map((a) => a.toLowerCase()));
const files = readdirSync(join(dir, "api")).filter((f) => f.endsWith(".json") && !f.endsWith(".acct.json") && (accounts === "all" || wanted.has(f.split("@")[0].toLowerCase())));
const all = files.flatMap((f) => {
  const { acct, host = acct.split("@")[1], statuses } = JSON.parse(readFileSync(join(dir, "api", f), "utf8"));
  const full = (a) => ({ ...a, acct: a.acct.includes("@") ? a.acct : `${a.acct}@${host}` });
  return statuses.filter((s) => !s.reblog).map((s) => ({ ...s, account: full(s.account) }));
});
const NOW = at ? Date.parse(at) : Math.max(...all.map((s) => Date.parse(s.created_at)));
// The home server gives posts its own ids, ascending with time.
const timeline = all
  .filter((s) => Date.parse(s.created_at) <= NOW)
  .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  .map((s, i) => ({ ...s, id: String(1000 + i) }))
  .reverse();
const pages = new Map(readdirSync(join(dir, "pages")).map((f) => JSON.parse(readFileSync(join(dir, "pages", f), "utf8"))).map((p) => [p.url, p]));

// The clock stands at NOW: every age and window is worked out from it.
Date.now = () => NOW;
globalThis.DOMParser = MiniDOMParser;
globalThis.__APP_CONFIG__ = JSON.parse(readFileSync(new URL("../../public/config.json", import.meta.url), "utf8"));
globalThis.__APP_TOPICS__ = readFileSync(new URL("../../public/topics/topics.txt", import.meta.url), "utf8");
globalThis.__APP_SATIRE__ = readFileSync(new URL("../../public/topics/satire.txt", import.meta.url), "utf8");
const B = "../../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
const { loadConfig } = await import(`${B}/config/Config.js`);
await loadConfig();
const { canonicalUrl } = await import(`${B}/util/url.js`);
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);
const { SettingsStore } = await import(`${B}/app/SettingsStore.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { FeedRefresher } = await import(`${B}/app/FeedRefresher.js`);
const { WallCacheStore } = await import(`${B}/app/WallCacheStore.js`);
const { NewsPool } = await import(`${B}/app/NewsPool.js`);
const { fillPool } = await import(`${B}/app/RefreshCycle.js`);

const byCanonical = new Map([...pages.values()].map((p) => [canonicalUrl(p.url), p]));
const answer = (status, body, finalUrl) => {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return { finalUrl, status, ok: status < 300, headers: {}, text: async () => text, json: async () => JSON.parse(text) };
};
const backend = {
  async request({ url }) {
    const u = new URL(url);
    if (u.host !== "home.example") {
      const page = pages.get(url) ?? byCanonical.get(url);
      return page ? answer(page.status, page.html, page.finalUrl) : answer(503, "", url);
    }
    const since = u.searchParams.get("since_id");
    const max = u.searchParams.get("max_id");
    const limit = Number(u.searchParams.get("limit") ?? 40);
    return answer(200, timeline.filter((s) => (!since || +s.id > +since) && (!max || +s.id < +max)).slice(0, limit), url);
  },
};
const memory = new Map();
const storage = new StorageFacade({
  get: async (t, k) => structuredClone(memory.get(`${t}|${k}`) ?? null),
  set: async (t, k, v) => void memory.set(`${t}|${k}`, structuredClone(v)),
  delete: async (t, k) => void memory.delete(`${t}|${k}`),
  list: async (t) => [...memory.keys()].filter((k) => k.startsWith(`${t}|`)).map((k) => k.slice(t.length + 1)),
});
await storage.set("SECRET", "accessToken", "x", 1);
const net = new NetFacade(backend, storage, { apiConcurrency: 6, scrapeConcurrency: 12, scrapePerHost: 6, userAgent: "test", apiTimeoutMs: 60_000, deadlineGraceMs: 1000 });
const settings = new SettingsStore(storage);
await settings.load();
if (option("listed")) {
  // The catalogue names an outlet's website; here that is where its account's links lead.
  const { siteOf, isCarrier } = await import(`${B}/sources/sourceKind.js`);
  const listed = new Set(JSON.parse(readFileSync(option("listed").split("=")[1], "utf8")).map(([acct]) => acct.toLowerCase()));
  const website = (acct) => {
    const n = new Map();
    for (const s of all) if (s.account.acct === acct && s.card) { const site = siteOf(new URL(s.card.url).hostname); if (!isCarrier(site)) n.set(site, (n.get(site) ?? 0) + 1); }
    return [...n].sort((a, b) => b[1] - a[1])[0]?.[0];
  };
  const value = [...new Set(all.map((s) => s.account.acct))].filter((a) => listed.has(a.toLowerCase())).map((acct) => ({ acct, name: acct, kind: "outlet", satire: false, website: website(acct) ? `https://${website(acct)}/` : null }));
  await storage.set("CACHE", "discover:wikidata:de:de", { at: NOW, value }, 2);
  console.log(`${value.length} accounts in the catalogue`);
}
const refresher = new FeedRefresher({ net, storage }, settings, new TopicStore(storage), "home.example");
const wallCache = new WallCacheStore(storage);
const pool = new NewsPool();
for await (const event of refresher.stream({ delta: false })) if (event.type === "settled" && event.item) pool.appendItems([event.item]);
await wallCache.save(pool.currentItems);
await refresher.commitCursor();
await fillPool({ refresher, wallCache, channel: { post() {}, subscribe: () => () => {} } }, pool);

writeFileSync(out, JSON.stringify(pool.currentItems));
if (option("book")) writeFileSync(option("book").split("=")[1], JSON.stringify(await storage.peek("CACHE", "sourceBook")));
const finals = new Set([...pages.values()].filter((p) => p.status < 300).flatMap((p) => [canonicalUrl(p.url), canonicalUrl(p.finalUrl)]));
const read = pool.currentItems.filter((i) => finals.has(i.canonicalUrl)).length;
console.log(`${pool.currentItems.length} stories at ${new Date(NOW).toLocaleString()} from ${files.length} accounts, ${read} with their page read -> ${out}`);

if (option("gate")) {
  const { loadStoryGate, loadSources } = await import(`${B}/app/loadStoryGate.js`);
  const { siteOf } = await import(`${B}/sources/sourceKind.js`);
  const [gate, sources] = [await loadStoryGate(storage), await loadSources(storage)];
  const rows = new Map();
  // Posts with a link in the same time span: what didn't even get into the pool.
  const oldest = Math.min(...pool.currentItems.map((i) => Date.parse(i.sourcePostCreatedAt)));
  const linking = (acct) => timeline.filter((s) => s.account.acct.toLowerCase() === acct && Date.parse(s.created_at) >= oldest && (s.card || />https?:\/\/|class="invisible"/.test(s.content))).length;
  for (const i of pool.currentItems) {
    for (const acct of new Set(Object.values(i.sharers).filter((s) => s.followed).map((s) => s.acct))) {
      const row = rows.get(acct) ?? rows.set(acct, { shown: 0, why: new Map(), sites: new Map() }).get(acct);
      const why = gate.problem(i);
      if (why) row.why.set(why, [...(row.why.get(why) ?? []), i]);
      else row.shown++;
      row.sites.set(siteOf(i.outletDomain), (row.sites.get(siteOf(i.outletDomain)) ?? 0) + 1);
    }
  }
  const hidden = (r) => [...r.why.values()].reduce((n, l) => n + l.length, 0);
  console.log(`left out: ${pool.currentItems.filter((i) => gate.problem(i)).length} of ${pool.currentItems.length}`);
  for (const [acct, r] of [...rows].sort((a, b) => hidden(b[1]) - hidden(a[1]))) {
    const [site] = [...r.sites].sort((a, b) => b[1] - a[1])[0];
    console.log(`${acct.padEnd(38)} posts with a link ${String(linking(acct)).padStart(3)}  shown ${String(r.shown).padStart(3)}  left out ${String(hidden(r)).padStart(3)}  ${site} is ${sources.site(site)}${sources.voiceOf(acct) ? ", its account" : ""}`);
    for (const [why, list] of r.why) console.log(`    ${why} ${list.length}: ${list.slice(0, 4).map((i) => `${i.outletDomain} "${i.title.slice(0, 60)}"`).join(" · ")}`);
  }
}

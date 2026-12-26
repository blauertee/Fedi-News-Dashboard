/**
 * The admission rule applied to real hashtags (docs/HASHTAG-FOLLOW.md §2): the
 * committed answers of mastodon.social, and as the user's own pool the tags of 2024
 * real stories of 24 German outlets, run through the app's own tagger, dictionary
 * included (scripts/fixtures/hashtags/). Used by the test; run it to print the table:
 *
 *   npm run build && node scripts/hashtags.table.mjs
 */
import { readFileSync } from "node:fs";

const B = new URL("../public/dist/", import.meta.url);
const file = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
globalThis.__APP_TOPICS__ ??= file("../public/topics/topics.txt");
const { getConfig } = await import(new URL("config/Config.js", B));
const { EntityIndex } = await import(new URL("topics/EntityIndex.js", B));
const { TopicLinker } = await import(new URL("topics/TopicLinker.js", B));
const { TagNormalizer } = await import(new URL("topics/TagNormalizer.js", B));
const { CooccurrenceStore } = await import(new URL("topics/CooccurrenceStore.js", B));
const { TopicTagger } = await import(new URL("pipeline/stages/TopicTagger.js", B));
const { StorageFacade } = await import(new URL("platform/storage/StorageFacade.js", B));
const { INITIAL_HASHTAG_STATE } = await import(new URL("hashtags/state.js", B));
const { topicsNow, conceptNames } = await import(new URL("hashtags/topicSource.js", B));
const { broadReasons, poolView, tagKey } = await import(new URL("hashtags/specificity.js", B));
const { assessSupply, strangerProblem } = await import(new URL("hashtags/supply.js", B));

const data = JSON.parse(file("fixtures/hashtags/mastodon-social.json"));
const pool = JSON.parse(file("fixtures/hashtags/pool.json"));
export const ownOutlets = pool.outlets;
export const catalogue = pool.catalogue;

const memory = () => {
  const m = new Map();
  return {
    get: async (t, k) => structuredClone(m.get(t + k)) ?? null,
    set: async (t, k, v) => void m.set(t + k, structuredClone(v)),
    delete: async (t, k) => void m.delete(t + k),
    list: async (t, p = "") => [...m.keys()].filter((k) => k.startsWith(t + p)).map((k) => k.slice(t.length)),
  };
};
const linker = new TopicLinker(EntityIndex.parse(globalThis.__APP_TOPICS__));

/** The pool as the app would have counted it, all of the week on one day. `outlets`: only theirs. */
async function countPool(outlets = pool.outlets) {
  const storage = new StorageFacade(memory());
  const counts = new CooccurrenceStore(storage, Date.now, { forOneRun: true });
  const tagger = new TopicTagger(new TagNormalizer(storage), counts);
  await tagger.prepare();
  for (const [o, hashtags, tags] of pool.stories) {
    if (outlets.includes(pool.outlets[o])) await tagger.tag([...hashtags, ...tags], { outlet: pool.outlets[o], language: "de" }, hashtags);
  }
  return topicsNow({}, await counts.snapshot(), (id) => linker.relink(id), INITIAL_HASHTAG_STATE, conceptNames(linker));
}
/** Somebody who follows only eight of them. */
export const fewOutlets = pool.outlets.filter((o) => ["tagesschau.de", "zdfheute.de", "ndr.de", "taz.de", "spiegel.de", "ksta.de", "heise.de", "deutschlandfunk.de"].includes(o));
const pools = { all: await countPool(), few: await countPool(fewOutlets) };

const status = (tag, p, i) => ({
  id: String(i), reblog: null, content: "", mediaAttachments: [],
  hashtags: Array.from({ length: p.n ?? 3 }, () => tag),
  language: p.l, isReply: Boolean(p.r), sensitive: Boolean(p.s), spoilerText: "",
  card: p.u ? { type: "link", url: `https://${p.u}`, title: "", description: "" } : null,
  account: { id: String(p.a), acct: `${p.a}@x.example`, createdAt: `${p.y}-01-01T00:00:00Z` },
});

/**
 * Every tag of the fixture: what the pool says, what the server says, the verdict.
 * `few`: for the user of eight outlets. `outlets`: whose stories may come in; default:
 * the ones in the pool.
 */
export function table({ stoplist = true, few = false, outlets = few ? fewOutlets : pool.outlets } = {}) {
  const counted = few ? pools.few : pools.all;
  const config = structuredClone(getConfig().hashtagFollow);
  if (!stoplist) config.specificity.stoplist = [];
  const now = Object.values(data.tags)[0].history[0][0] * 1000;
  const own = few ? fewOutlets : pool.outlets;
  const rubrics = Object.fromEntries(Object.entries(data.pool.rubrics).map(([name, of]) => [name, of.filter((o) => own.includes(o))]));
  const view = poolView(counted.counts, rubrics, own, counted.roots);
  const rules = { now, languages: new Set(["de"]), outlets: new Set(outlets), knobs: config.gate, known: new Set() };
  return Object.entries(data.tags).map(([tag, { broad, history, posts }]) => {
    // The topic behind the tag goes by the hashtag its outlets use most.
    const key = counted.keyOf(linker.link(tag, { language: "de" })?.id ?? tag);
    const inPool = broadReasons(key, view, config.specificity);
    const info = { name: tag, history: history.map(([day, uses, accounts]) => ({ day, uses, accounts })) };
    const sample = posts.map((p, i) => status(tag, p, i));
    const supply = assessSupply(info, sample, rules, config.supply);
    const problems = {};
    for (const s of sample) {
      const why = strangerProblem(s, rules) ?? "ok";
      problems[why] = (problems[why] ?? 0) + 1;
    }
    const topic = view.topics.get(key);
    // Too few stories in this one week says something about the week, not about the tag.
    const against = inPool.filter((r) => !WAITING.includes(r));
    return {
      tag, broad, inPool, supply, problems, links: sample.filter((s) => s.card).length,
      asked: topic?.hashtag ?? null, df: topic?.df ?? 0, same: tagKey(tag) === key,
      admitted: against.length === 0 && supply.reasons.length === 0,
      now: inPool.length === 0 && supply.reasons.length === 0,
    };
  });
}
const WAITING = ["rareInPool", "noHashtag"];

if (process.argv[1]?.endsWith("hashtags.table.mjs")) {
  const rows = table();
  const bare = new Map(table({ stoplist: false }).map((r) => [r.tag, r]));
  console.log("| # | posts/day | with a link | pass the gate | stories/day | verdict | because |");
  console.log("|---|---|---|---|---|---|---|");
  for (const broad of [true, false]) {
    console.log(`| **${broad ? "broad" : "narrow"}** | | | | | | |`);
    for (const r of rows.filter((x) => x.broad === broad).sort((a, b) => b.supply.rawPerDay - a.supply.rawPerDay)) {
      const s = r.supply;
      const pct = (n) => `${Math.round((100 * n) / s.sampled)} %`;
      const why = [...r.inPool, ...s.reasons].join(", ");
      const only = !r.admitted && bare.get(r.tag).admitted ? " **(stoplist only)**" : "";
      const name = r.same ? r.tag : `${r.tag} (as ${r.asked ?? "no hashtag"})`;
      console.log(`| ${name} | ${s.rawPerDay.toFixed(1)} | ${pct(r.links)} | ${pct(s.qualified)} | ${s.storiesPerDay.toFixed(2)} | ${r.now ? "**follow**" : r.admitted ? "**could**" : "no"} | ${why}${only} |`);
    }
  }
  const all = rows.reduce((a, r) => a + r.supply.sampled, 0);
  const why = {};
  for (const r of rows) for (const [k, v] of Object.entries(r.problems)) why[k] = (why[k] ?? 0) + v;
  console.log(`\n${all} posts: ${Math.round((100 * rows.reduce((a, r) => a + r.links, 0)) / all)} % link anywhere;`);
  console.log(Object.entries(why).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${((100 * v) / all).toFixed(1)} %`).join(", "));

  // How much each way of recognising an outlet lets in.
  console.log("\n| outlets a story may come from | posts passing | sensible tags with enough | stories/day of those |");
  console.log("|---|---|---|---|");
  const sets = { "8 followed": fewOutlets, "24 followed": pool.outlets, "8 followed + catalogue (42)": [...fewOutlets, ...pool.catalogue], "24 followed + catalogue": [...pool.outlets, ...pool.catalogue] };
  for (const [name, outlets] of Object.entries(sets)) {
    const t = table({ outlets });
    const good = t.filter((r) => r.admitted);
    const passing = t.reduce((a, r) => a + r.supply.qualified, 0);
    console.log(`| ${name} | ${((100 * passing) / all).toFixed(1)} % | ${good.length} of ${t.filter((r) => !r.broad).length}: ${good.map((r) => r.tag).join(", ")} | ${good.map((r) => r.supply.storiesPerDay.toFixed(1)).join(", ")} |`);
  }
}

/**
 * Close-to-use-case scoring invariants — behavioural guarantees a user would
 * state in plain language, exercised through the REAL learning + scoring path
 * (InterestLearner writes affinities; Ranker + TopicScorer read them). These are
 * contracts that must hold in every future version; if one fails, the fix is to
 * rediscuss the algorithm/knobs, NOT to weaken the invariant.
 *
 * Run: `npm test` (built first).
 */

const B = "../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6; // silence app logs before importing sub-logger modules

const { Deduplicator } = await import(`${B}/pipeline/stages/Deduplicator.js`);
const { OutletBaselineStore } = await import(`${B}/pipeline/OutletBaselineStore.js`);
const { Ranker, isHidden } = await import(`${B}/pipeline/stages/Ranker.js`);
const { CooccurrenceStore } = await import(`${B}/topics/CooccurrenceStore.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { TopicHierarchy } = await import(`${B}/topics/TopicHierarchy.js`);
const { TopicScorer } = await import(`${B}/topics/TopicScorer.js`);
const { InterestLearner } = await import(`${B}/topics/InterestLearner.js`);
const { getConfig } = await import(`${B}/config/Config.js`);
const { domainOf } = await import(`${B}/util/url.js`);

let passed = 0;
const failures = [];
function check(name, cond) {
  if (cond) passed++;
  else failures.push(name);
}

const cfg = getConfig();

function memFacade() {
  const s = new Map();
  return {
    async get(t, k, r) { const e = s.get(t + ":" + k); return e && e.rev === r ? structuredClone(e.value) : null; },
    async set(t, k, v, r) { s.set(t + ":" + k, { value: structuredClone(v), rev: r }); },
  };
}
let idc = 0;
const status = (url, fav, reblogs) => ({ id: "s" + ++idc, uri: url, url, createdAt: "2026-07-01T00:00:00Z", favouritesCount: fav, reblogsCount: reblogs, card: { type: "link", url, title: "", description: "", image: null, providerName: "" }, content: "", hashtags: [], reblog: null, mediaAttachments: [], account: { id: "a", acct: "x", displayName: "", url: "", followersCount: 0 } });

/** Ingest a timeline and expose the live learning + scoring surface. */
async function buildWorld(timeline) {
  const facade = memFacade();
  const baselines = new OutletBaselineStore(facade);
  const cooc = new CooccurrenceStore(facade);
  const topicStore = new TopicStore(facade);
  const ranker = new Ranker(cfg.ranking);
  const learner = new InterestLearner(topicStore, cooc);

  const dedup = new Deduplicator();
  const items = [];
  let i = 0;
  for (const t of timeline) {
    const url = `https://${t.outlet}/a${i++}`;
    dedup.add(status(url, t.fav, t.reblogs));
    if (t.topics?.length) await cooc.observe(t.topics);
    items.push({ url, domain: domainOf(url), engagement: dedup.engagementFor(url), topics: t.topics ?? [] });
  }
  const snapshot = await baselines.record(items.map((it) => ({ domain: it.domain, url: it.url, value: ranker.logEngagement(it.engagement) })), { insertNew: true });

  const hierarchy = new TopicHierarchy(topicStore, cooc, cfg.topics);
  await hierarchy.recompute();
  const scorer = new TopicScorer(hierarchy, cooc);

  const popularityOf = (domain, engagement) => ranker.popularity(snapshot, domain, engagement);
  // Score a synthetic post at a given popularity + topic set under CURRENT
  // affinities (fresh snapshot, so learning done so far is reflected).
  const scoreOf = async (popularity, topics) => {
    const fn = await scorer.snapshot();
    const item = { popularity, topics, score: 0, interestSignal: 0, gatingTopic: null };
    ranker.applyScore(item, fn);
    return item;
  };
  const affinity = async (id) => (await topicStore.getInterest(id));
  const setInterest = (id, a) => topicStore.setInterest(id, a);

  return { items, ranker, snapshot, hierarchy, cooc, topicStore, learner, popularityOf, scoreOf, affinity, setInterest };
}

// A base feed: an outlet with a populated baseline, a broad root "politics"
// (~half the feed), a genuinely rare niche "formula1" (df/N ≈ 0.02), and filler.
function baseFeed() {
  const tl = [];
  for (let i = 0; i < 40; i++) tl.push({ outlet: "news.example", fav: 5 + (i % 8), reblogs: 3 + (i % 4), topics: i % 2 ? ["politics"] : ["weather"] });
  for (let i = 0; i < 152; i++) tl.push({ outlet: `o${i % 12}.example`, fav: i % 18, reblogs: i % 7, topics: i % 2 ? ["politics"] : ["tech"] });
  for (let i = 0; i < 4; i++) tl.push({ outlet: `sport${i}.example`, fav: 8, reblogs: 4, topics: ["sports", "formula1"] }); // rare niche
  return tl; // N = 196
}

// ===========================================================================
// UC1 — "20 boosts beat one click on a root."
// A post I upvoted once (root topic) must not outrank an unrelated post that has
// 20 more boosts on the same outlet baseline. Learning from one broad click is
// weaker than a real popularity signal — in every future version.
// ===========================================================================
{
  const w = await buildWorld(baseFeed());
  await w.learner.reinforce(["politics"]); // one click on a politics post
  let holds = true;
  for (const r of [0, 2, 5, 10, 20, 50]) {
    const clickedRoot = await w.scoreOf(w.popularityOf("news.example", { favourites: 10, reblogs: r }), ["politics"]);
    const neutralPlus20 = await w.scoreOf(w.popularityOf("news.example", { favourites: 10, reblogs: r + 20 }), ["weather"]);
    if (!(neutralPlus20.score > clickedRoot.score)) holds = false;
  }
  check("UC1 a +20-boost neutral post always beats a once-clicked root post", holds);
}

// ===========================================================================
// UC2 — "Dismiss a niche topic a handful of times and it disappears — even if
// it later goes viral." Sustained disinterest in a rare topic reaches a safe
// hide that survives any popularity.
// ===========================================================================
{
  const w = await buildWorld(baseFeed());
  for (let i = 0; i < 5; i++) await w.learner.devalueOne("formula1");
  const viral = await w.scoreOf(0.99, ["formula1"]);
  check("UC2 five dismissals hide a rare niche topic", isHidden(viral));
  check("UC2 a hidden niche's later viral post stays effectively gone", viral.score < 0.1);
}

// ===========================================================================
// UC3 — "Disliking a broad category a few times must NOT nuke it." A root topic
// resists the same handful of dismissals that hides a niche one.
// ===========================================================================
{
  const w = await buildWorld(baseFeed());
  for (let i = 0; i < 5; i++) await w.learner.devalueOne("politics");
  const stillThere = await w.scoreOf(0.6, ["politics"]);
  check("UC3 five dismissals do NOT hide a broad root", !isHidden(stillThere));
  check("UC3 a broad root still contributes real score after five dismissals", stillThere.score > 0.2);
}

// ===========================================================================
// UC4 — "One accidental 'not interested' should not delete a topic; but setting
// Hide in the dialog should hide it right away."
// ===========================================================================
{
  const w = await buildWorld(baseFeed());
  await w.learner.devalueOne("formula1"); // a single, possibly accidental, dismiss
  const afterOne = await w.scoreOf(0.9, ["formula1"]);
  check("UC4 one dismiss never hides a topic", !isHidden(afterOne));

  await w.setInterest("formula1", -1); // explicit Hide in the Interests dialog
  const afterManual = await w.scoreOf(0.99, ["formula1"]);
  check("UC4 manual Hide takes effect immediately", isHidden(afterManual) && afterManual.score === 0);
}

// ===========================================================================
// UC5 — "If I hid a topic, a post carrying it stays hidden even when it also
// carries something I love." Hide beats love (multiplicative gate).
// ===========================================================================
{
  const w = await buildWorld(baseFeed());
  await w.setInterest("formula1", 1); // love F1
  await w.setInterest("politics", -1); // hide politics
  const mixed = await w.scoreOf(0.95, ["formula1", "politics"]);
  check("UC5 a hidden topic hides the post despite a loved co-topic", isHidden(mixed) && mixed.score === 0);
}

// ===========================================================================
// UC6 — "The more I read about F1, the more F1 rises." After opening a few niche
// posts, a new niche post outranks an equally-popular generic post.
// ===========================================================================
{
  const w = await buildWorld(baseFeed());
  for (let i = 0; i < 3; i++) await w.learner.reinforce(["formula1"]);
  const p = 0.6; // equal popularity / equal baseline
  const f1 = await w.scoreOf(p, ["formula1"]);
  const generic = await w.scoreOf(p, ["weather"]);
  check("UC6 opening niche posts lifts a new niche post above an equal-pop generic", f1.score > generic.score);
}

// ===========================================================================
// UC7 — "Breadth-scaled learning: one dislike of a broad category dents it far
// less than one dislike of a narrow one." Guards the "one dismiss collapsed
// politics" regression at the behavioural level.
// ===========================================================================
{
  const w = await buildWorld(baseFeed());
  const wl = await buildWorld(baseFeed());
  await w.learner.devalueOne("politics"); // broad
  await wl.learner.devalueOne("formula1"); // niche
  const rootGate = 1 + Math.min(0, await w.affinity("politics"));
  const nicheGate = 1 + Math.min(0, await wl.affinity("formula1"));
  check("UC7 one dismiss damps a broad root far less than a niche topic", rootGate > nicheGate + 0.15);
}

if (failures.length) {
  console.error(`\nUSE-CASE SCORING TESTS FAILED (${failures.length}):`);
  for (const f of failures) console.error("  ✗ " + f);
  console.error(`\n${passed} passed, ${failures.length} failed`);
  console.error("\nPer the rule: do NOT weaken these — rediscuss the scoring algorithm/knobs.");
  process.exit(1);
}
console.log(`use-case scoring tests: ${passed} checks passed`);

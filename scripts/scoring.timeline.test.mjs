/**
 * End-to-end scoring invariants over artificial timelines.
 *
 * Unlike scoring.test.mjs (which unit-tests the math on hand-built inputs), this
 * suite feeds made-up timelines through the REAL ingestion path —
 * `Deduplicator → OutletBaselineStore → Ranker` for popularity, and
 * `CooccurrenceStore → TopicHierarchy → TopicScorer` for interest — then asserts
 * invariants that should hold for the combined score `(p + β·boost)·gate`.
 *
 * The invariants are the contract we reasoned about: popularity is per-outlet but
 * floored by an absolute term (W_ABS); neutral interest leaves ordering equal to
 * popularity; love only ever helps (bounded by β) and hide always wins; niche
 * beats broad; and hiding a learned root hides its subtree.
 *
 * Run: `npm test` (built first).
 */

const B = "../public/dist";
// Silence the app logger before importing modules that create sub-loggers.
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;

const { Deduplicator } = await import(`${B}/pipeline/stages/Deduplicator.js`);
const { OutletBaselineStore } = await import(`${B}/pipeline/OutletBaselineStore.js`);
const { Ranker, isHidden } = await import(`${B}/pipeline/stages/Ranker.js`);
const { CooccurrenceStore } = await import(`${B}/topics/CooccurrenceStore.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { TopicHierarchy } = await import(`${B}/topics/TopicHierarchy.js`);
const { TopicScorer } = await import(`${B}/topics/TopicScorer.js`);
const { getConfig } = await import(`${B}/config/Config.js`);
// The tree's levels come from the topic dictionary (scripts/topics.test.mjs checks the real one).
globalThis.__APP_TOPICS__ = ["politics\t7163\ts\t\tPolitics", "spd\t49768\to\tpolitics\tSPD", "sports\t349\ts\t\tSports", "world\t16502\ts\t\tWorld"].join("\n");
const { domainOf } = await import(`${B}/util/url.js`);

// ---- harness ---------------------------------------------------------------

let passed = 0;
const failures = [];
function check(name, cond) {
  if (cond) passed++;
  else failures.push(name);
}

const cfg = getConfig();
const BETA = cfg.ranking.BETA;

function memFacade() {
  const store = new Map();
  return {
    async get(t, k, r) {
      const e = store.get(t + ":" + k);
      return e && e.rev === r ? structuredClone(e.value) : null;
    },
    async set(t, k, v, r) {
      store.set(t + ":" + k, { value: structuredClone(v), rev: r });
    },
  };
}

let idc = 0;
function status(url, fav, reblogs) {
  return {
    id: "s" + ++idc,
    uri: url,
    url,
    createdAt: "2026-07-01T00:00:00Z",
    favouritesCount: fav,
    reblogsCount: reblogs,
    card: { type: "link", url, title: "", description: "", image: null, providerName: "" },
    content: "",
    hashtags: [],
    reblog: null,
    mediaAttachments: [],
    account: { id: "a", acct: "x", displayName: "", url: "", followersCount: 0 },
  };
}

/**
 * Ingest an artificial timeline (array of `{ outlet, fav, reblogs, topics }`)
 * through the real stages and return a scored "world".
 */
async function buildWorld(timeline) {
  const facade = memFacade();
  const baselines = new OutletBaselineStore(facade);
  const cooc = new CooccurrenceStore(facade);
  const topicStore = new TopicStore(facade);
  const ranker = new Ranker(cfg.ranking);

  const dedup = new Deduplicator();
  const items = [];
  let i = 0;
  for (const t of timeline) {
    const url = `https://${t.outlet}/a${i++}`;
    dedup.add(status(url, t.fav, t.reblogs));
    if (t.topics && t.topics.length) await cooc.observe(t.topics);
    items.push({ url, domain: domainOf(url), engagement: dedup.engagementFor(url), topics: t.topics ?? [] });
  }

  const snapshot = await baselines.record(
    items.map((it) => ({ domain: it.domain, url: it.url, value: ranker.logEngagement(it.engagement) })),
    { insertNew: true },
  );
  for (const it of items) it.popularity = ranker.popularity(snapshot, it.domain, it.engagement);

  const hierarchy = new TopicHierarchy(topicStore, cooc, cfg.topics);
  await hierarchy.recompute();
  const scorer = new TopicScorer(hierarchy, cooc);

  // Return an interest scorer fn under a specific affinity map (all other known
  // topics reset to neutral 0, so tests don't leak affinities into each other).
  async function interestFn(affinities = {}) {
    const tree = await hierarchy.current();
    for (const id of Object.keys(tree)) await topicStore.setInterest(id, affinities[id] ?? 0);
    for (const id of Object.keys(affinities)) await topicStore.setInterest(id, affinities[id]);
    return scorer.snapshot();
  }

  // Score every ingested item under an affinity map (fresh clones).
  async function scoreItems(affinities = {}) {
    const fn = await interestFn(affinities);
    return items.map((it) => {
      const clone = { ...it, score: 0, interestSignal: 0, gatingTopic: null };
      ranker.applyScore(clone, fn);
      return clone;
    });
  }

  return { items, ranker, snapshot, hierarchy, scorer, interestFn, scoreItems };
}

const rankAt = (w) => new Ranker({ ...cfg.ranking, W_ABS: w });

// ===========================================================================
// POPULARITY — over artificial timelines
// ===========================================================================

{
  // A wire outlet that always trends + a quiet blog + a spread, all in one feed.
  const tl = [];
  for (let i = 0; i < 40; i++) tl.push({ outlet: "quiet.example", fav: i % 2, reblogs: i % 2, topics: [] });
  for (let i = 0; i < 40; i++) tl.push({ outlet: "loud.example", fav: 60 + (i % 40), reblogs: 100 + (i % 80), topics: [] });
  for (let i = 0; i < 12; i++) tl.push({ outlet: `mid${i}.example`, fav: i, reblogs: (i % 4) + 1, topics: [] });
  // The two probe items.
  tl.push({ outlet: "quiet.example", fav: 2, reblogs: 6, topics: [] }); // modest, quiet outlet
  tl.push({ outlet: "loud.example", fav: 60, reblogs: 100, topics: [] }); // viral, loud outlet
  const world = await buildWorld(tl);

  // P1 — popularity always in (0,1).
  check("P1 popularity ∈ (0,1) for every item", world.items.every((it) => it.popularity > 0 && it.popularity < 1));

  const modest = world.items.at(-2);
  const viral = world.items.at(-1);

  // P3 — the absolute-popularity floor: at the default W_ABS the genuinely viral
  // post is NOT buried by the quiet outlet's modest post...
  check("P3a default W_ABS: viral(loud) popularity ≥ modest(quiet)", viral.popularity >= modest.popularity);
  // ...while pure per-outlet scoring (W_ABS=0) DOES invert it — documents the knob.
  {
    const r0 = rankAt(0);
    const pv = r0.popularity(world.snapshot, viral.domain, viral.engagement);
    const pm = r0.popularity(world.snapshot, modest.domain, modest.engagement);
    check("P3b W_ABS=0 reproduces the per-outlet inversion (modest > viral)", pm > pv);
  }
  // P4 — the viral post's popularity rises monotonically with W_ABS.
  {
    let prev = -1;
    let mono = true;
    for (const w of [0, 0.25, 0.5, 0.75, 1]) {
      const p = rankAt(w).popularity(world.snapshot, viral.domain, viral.engagement);
      if (p < prev - 1e-9) mono = false;
      prev = p;
    }
    check("P4 viral popularity non-decreasing in W_ABS", mono);
  }
}

{
  // P2 — within one outlet, popularity is strictly increasing in engagement,
  // for any W_ABS (both z-score terms are monotonic in log-engagement).
  const tl = [];
  const engs = [0, 1, 3, 8, 20, 60, 150];
  for (const e of engs) tl.push({ outlet: "mono.example", fav: e, reblogs: 0, topics: [] });
  for (let i = 0; i < 8; i++) tl.push({ outlet: `other${i}.example`, fav: i * 3, reblogs: 1, topics: [] });
  const world = await buildWorld(tl);
  const probes = world.items.slice(0, engs.length);
  let strict = true;
  for (let i = 1; i < probes.length; i++) if (!(probes[i].popularity > probes[i - 1].popularity)) strict = false;
  check("P2 within-outlet popularity strictly increases with engagement", strict);
}

// ===========================================================================
// BRIDGE — neutral interest ties score to popularity
// ===========================================================================

{
  const tl = [];
  for (let i = 0; i < 20; i++)
    tl.push({ outlet: `o${i % 6}.example`, fav: (i * 7) % 50, reblogs: i % 9, topics: i % 3 === 0 ? ["politics"] : ["tech", "gadgets"] });
  const world = await buildWorld(tl);
  const scored = await world.scoreItems({}); // all-neutral

  // B1 — neutral affinities ⇒ score === popularity exactly (boost 0, gate 1).
  check("B1 neutral interest ⇒ score === popularity", scored.every((it) => it.score === it.popularity));
  // B2 — so ordering by score equals ordering by popularity.
  const byScore = [...scored].sort((a, b) => b.score - a.score).map((i) => i.url);
  const byPop = [...scored].sort((a, b) => b.popularity - a.popularity).map((i) => i.url);
  check("B2 neutral world: score order === popularity order", byScore.join() === byPop.join());
}

// ===========================================================================
// INTEREST — scorer invariants over a topic-rich timeline
// ===========================================================================

/**
 * A timeline where `spd` (niche) always co-occurs with `politics` (broad), plus
 * unrelated topics. The dictionary files spd under politics, and idf separates
 * niche from broad.
 */
async function topicWorld() {
  const tl = [];
  // A realistically-sized corpus (N=400) so "niche" and "broad" are actually
  // expressible: spd is 6% of the feed (specific AND attested), politics 40%.
  // 24 items carry both politics + spd (niche always under the broad root).
  for (let i = 0; i < 24; i++) tl.push({ outlet: `p${i}.example`, fav: 10 + (i % 5), reblogs: 3, topics: ["politics", "spd"] });
  // 136 more items carry politics (broad).
  for (let i = 0; i < 136; i++) tl.push({ outlet: `q${i}.example`, fav: 8, reblogs: 2, topics: ["politics"] });
  // Unrelated items so N is realistic and idf(politics) < idf(spd).
  for (let i = 0; i < 100; i++) tl.push({ outlet: `r${i}.example`, fav: 5, reblogs: 1, topics: ["sports"] });
  for (let i = 0; i < 140; i++) tl.push({ outlet: `s${i}.example`, fav: 4, reblogs: 1, topics: ["world"] });
  return buildWorld(tl);
}

{
  const world = await topicWorld();

  // I1 — score stays in [0, 1+β] across random affinities on real topic sets.
  {
    const topicSets = [["politics"], ["spd"], ["politics", "spd"], ["sports"], []];
    let ok = true;
    for (let t = 0; t < 300; t++) {
      const affs = { politics: Math.random() * 2 - 1, spd: Math.random() * 2 - 1, sports: Math.random() * 2 - 1 };
      const fn = await world.interestFn(affs);
      for (const topics of topicSets) {
        const item = { popularity: Math.random(), topics, score: 0, interestSignal: 0, gatingTopic: null };
        world.ranker.applyScore(item, fn);
        if (item.score < -1e-9 || item.score > 1 + BETA + 1e-9) ok = false;
      }
    }
    check("I1 score ∈ [0, 1+β] across random affinities on real topics", ok);
  }

  // I2 — affinity monotonicity: sweeping spd's affinity −1→1 never lowers score.
  {
    let mono = true;
    let prev = -Infinity;
    for (const a of [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1]) {
      const fn = await world.interestFn({ spd: a });
      const item = { popularity: 0.6, topics: ["spd"], score: 0, interestSignal: 0, gatingTopic: null };
      world.ranker.applyScore(item, fn);
      if (item.score < prev - 1e-9) mono = false;
      prev = item.score;
    }
    check("I2 score non-decreasing as a topic's affinity rises", mono);
  }

  // I3 — hide wins over popularity: a=−1 ⇒ gate 0 ⇒ score 0 ⇒ hidden, even viral.
  {
    const fn = await world.interestFn({ spd: -1 });
    const item = { popularity: 0.99, topics: ["spd"], score: 0, interestSignal: 0, gatingTopic: null };
    world.ranker.applyScore(item, fn);
    check("I3 hidden topic forces score 0 regardless of popularity", item.score === 0);
    check("I3 hidden topic marks the item hidden", isHidden(item));
  }

  // I4 — love is bounded by β: loving a topic lifts score by at most β.
  {
    const neutral = await world.interestFn({});
    const loved = await world.interestFn({ spd: 1 });
    const base = { popularity: 0.5, topics: ["spd"], score: 0, interestSignal: 0, gatingTopic: null };
    const up = { ...base };
    world.ranker.applyScore(base, neutral);
    world.ranker.applyScore(up, loved);
    check("I4 love lifts score but by at most β", up.score - base.score > 0 && up.score - base.score <= BETA + 1e-9);
  }

  // I5 — idf specificity: loving a niche topic boosts more than a broad one.
  {
    const fn = await world.interestFn({ politics: 1, spd: 1 });
    const rNiche = fn(["spd"]);
    const rBroad = fn(["politics"]);
    check("I5 loved niche boosts more than loved broad", rNiche.boost01 > rBroad.boost01);
  }

  // I6 — no dilution: a loved niche topic's boost is unchanged by extra neutral
  // co-tags (the boost is a max, not a mean).
  {
    const fn = await world.interestFn({ spd: 1 });
    const alone = fn(["spd"]).boost01;
    const stuffed = fn(["spd", "sports", "x1", "x2", "x3", "x4", "x5"]).boost01;
    check("I6 loved-niche boost is not diluted by neutral co-tags", Math.abs(alone - stuffed) < 1e-9);
  }
}

// ===========================================================================
// TREE — hiding a learned root hides its subtree
// ===========================================================================

{
  const world = await topicWorld();
  const tree = await world.hierarchy.current();

  // T1 — precondition: the tree has spd under politics.
  const spdParent = tree["spd"]?.parents?.[0];
  check("T1 the tree has politics ⊃ spd", spdParent === "politics");

  // T2 — hiding the root politics gates an item tagged ONLY with the child spd,
  // while an unrelated topic is untouched.
  if (spdParent === "politics") {
    const fn = await world.interestFn({ politics: -1 });
    check("T2 hidden root gates a child-only item", fn(["spd"]).gate === 0);
    check("T2 hidden root names itself as the gating topic", fn(["spd"]).gatingTopic === "politics");
    check("T2 unrelated topic is unaffected by the hidden root", fn(["sports"]).gate === 1);
  } else {
    failures.push("T2 skipped — precondition (politics ⊃ spd) failed");
  }
}

// ===========================================================================
// COMBINED — popularity × interest ordering
// ===========================================================================

{
  const world = await topicWorld();

  // C1 — a hidden viral item ranks below a neutral low-popularity item.
  {
    const fn = await world.interestFn({ spd: -1 });
    const hiddenViral = { popularity: 0.99, topics: ["spd"], score: 0, interestSignal: 0, gatingTopic: null };
    const plainDim = { popularity: 0.2, topics: ["sports"], score: 0, interestSignal: 0, gatingTopic: null };
    world.ranker.applyScore(hiddenViral, fn);
    world.ranker.applyScore(plainDim, fn);
    check("C1 hidden viral item ranks below a neutral dim item", plainDim.score > hiddenViral.score);
  }

  // C2a — loving a NICHE topic (high idf) is strong: it lifts a low-popularity
  // item above a higher-popularity neutral one.
  {
    const loved = await world.interestFn({ spd: 1 });
    const lowLoved = { popularity: 0.45, topics: ["spd"], score: 0, interestSignal: 0, gatingTopic: null };
    const midNeutral = { popularity: 0.6, topics: ["sports"], score: 0, interestSignal: 0, gatingTopic: null };
    world.ranker.applyScore(lowLoved, loved);
    world.ranker.applyScore(midNeutral, loved);
    check("C2a loved niche lifts a low-pop item above a higher-pop neutral one", lowLoved.score > midNeutral.score);
  }

  // C2b — anti-takeover: loving a BROAD root (low idf) barely boosts, so it
  // cannot overturn a clear popularity lead.
  {
    const loved = await world.interestFn({ politics: 1 });
    const lowLovedBroad = { popularity: 0.5, topics: ["politics"], score: 0, interestSignal: 0, gatingTopic: null };
    const highNeutral = { popularity: 0.7, topics: ["sports"], score: 0, interestSignal: 0, gatingTopic: null };
    world.ranker.applyScore(lowLovedBroad, loved);
    world.ranker.applyScore(highNeutral, loved);
    check("C2b loving a broad root can't overturn a clear popularity lead", highNeutral.score > lowLovedBroad.score);
  }
}

// ---- report ----------------------------------------------------------------

if (failures.length) {
  console.error(`\nTIMELINE SCORING TESTS FAILED (${failures.length}):`);
  for (const f of failures) console.error("  ✗ " + f);
  console.error(`\n${passed} passed, ${failures.length} failed`);
  process.exit(1);
}
console.log(`timeline scoring tests: ${passed} checks passed`);

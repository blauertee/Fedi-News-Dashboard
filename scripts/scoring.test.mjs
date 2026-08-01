/**
 * Dependency-free property + golden tests for the scoring model (docs/SCORING.md
 * §6). Runs against the compiled output in `public/dist`, so `npm test` builds
 * first. These lock the hard guarantees — bounds, the hide invariant, gate
 * idf-invariance, monotonicity, popularity continuity — and the calibrated
 * "feel" (one open ≈ one rank on a nominal feed), so retuning α/ρ/β/R0 is an
 * explicit, reviewed change rather than silent drift.
 */
import { OutletBaseline } from "../public/dist/pipeline/OutletBaseline.js";
import { BaselineSnapshot } from "../public/dist/pipeline/OutletBaselineStore.js";
import {
  Ranker,
  byRank,
  isHiddenSignal,
} from "../public/dist/pipeline/stages/Ranker.js";
import { TopicScorer } from "../public/dist/topics/TopicScorer.js";
import { InterestLearner } from "../public/dist/topics/InterestLearner.js";
import { getConfig } from "../public/dist/config/Config.js";

let passed = 0;
const failures = [];
function check(name, cond) {
  if (cond) passed++;
  else failures.push(name);
}
const approx = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

const cfg = getConfig();
const ranking = cfg.ranking;
const ranker = new Ranker(ranking);
const BETA = ranking.BETA;
const EPS = ranking.GATE_HIDE_EPS;

// ---- helpers ---------------------------------------------------------------

/** Build a synchronous interest scorer over a hand-made tree + df counts. */
async function scorerFor(tree, df, n) {
  const hierarchy = { current: async () => tree };
  const cooccurrence = { snapshot: async () => ({ n, df, co: {} }) };
  return new TopicScorer(hierarchy, cooccurrence).snapshot();
}

function node(id, interest, dfv, parent = null) {
  return {
    id,
    label: id,
    parents: parent ? [parent] : [],
    children: [],
    df: dfv,
    interest,
    locked: false,
  };
}

function item(popularity, topics, createdAt = "2026-07-01T00:00:00Z") {
  return {
    popularity,
    topics,
    score: 0,
    interestSignal: 0,
    gatingTopic: null,
    sourcePostCreatedAt: createdAt,
  };
}

// ---- 1. popularity: bounds, neutral fallback, continuity -------------------

{
  // Empty everything → neutral 0.5 (ordering defers to interest).
  const snap = new BaselineSnapshot({});
  check("popularity neutral with no data", ranker.popularity(snap, "x", { favourites: 0, reblogs: 0 }) === 0.5);

  // Grow an outlet buffer one sample at a time; a fixed item's popularity must
  // stay in (0,1) and never jump (no MIN_SAMPLE cliff).
  const u = [];
  const x = [];
  let prev = null;
  let maxStep = 0;
  for (let i = 0; i < 60; i++) {
    u.push("u" + i);
    x.push(Math.log1p((i % 7) * 3)); // spread of engagements
    const s = new BaselineSnapshot({ acme: { u: [...u], x: [...x] } });
    const p = ranker.popularity(s, "acme", { favourites: 10, reblogs: 2 });
    check("popularity in (0,1) @" + i, p > 0 && p < 1);
    if (prev !== null) maxStep = Math.max(maxStep, Math.abs(p - prev));
    prev = p;
  }
  check("popularity has no discontinuity (max per-sample step < 0.25)", maxStep < 0.25);
}

// ---- 1b. W_ABS: absolute-popularity blend (relativity ↔ virality) ----------

{
  // Populated baselines: a quiet outlet (~0-1 shares) and an always-loud outlet
  // (~viral). Reproduces the "6 shares beats 100 shares" report.
  const quiet = { u: [], x: [] };
  const loud = { u: [], x: [] };
  for (let i = 0; i < 46; i++) {
    quiet.u.push("q" + i);
    quiet.x.push(Math.log1p(i % 2)); // E ~0-1
    loud.u.push("l" + i);
    loud.x.push(Math.log1p(150 + (i % 60))); // E ~150-210
  }
  const snap = new BaselineSnapshot({ "quiet.example": quiet, "loud.example": loud });
  const modest = { favourites: 2, reblogs: 6 }; // 6 shares from the quiet outlet
  const viral = { favourites: 60, reblogs: 100 }; // 100 shares from the loud outlet

  const at = (w) => new Ranker({ ...ranking, W_ABS: w });
  const q0 = at(0).popularity(snap, "quiet.example", modest);
  const l0 = at(0).popularity(snap, "loud.example", viral);
  check("W_ABS=0 reproduces per-outlet inversion (modest quiet > viral loud)", q0 > l0);

  const q1 = at(1).popularity(snap, "quiet.example", modest);
  const l1 = at(1).popularity(snap, "loud.example", viral);
  check("W_ABS=1 gives absolute ordering (viral loud > modest quiet)", l1 > q1);

  // The loud/viral post's popularity rises monotonically as W_ABS increases,
  // so there is a single crossover — the blend is a smooth dial, not a jump.
  let prev = -1;
  let mono = true;
  for (const w of [0, 0.25, 0.5, 0.75, 1]) {
    const p = at(w).popularity(snap, "loud.example", viral);
    if (p < prev - 1e-9) mono = false;
    prev = p;
  }
  check("viral popularity is non-decreasing in W_ABS", mono);
  check("default W_ABS in [0,1]", ranking.W_ABS >= 0 && ranking.W_ABS <= 1);
}

// ---- 2. OutletBaseline math ------------------------------------------------

{
  const s = OutletBaseline.stats([1, 1, 1, 1]);
  check("zero-variance stats", s.count === 4 && approx(s.mean, 1) && approx(s.variance, 0));
  const blend = OutletBaseline.blend({ count: 0, mean: 0, variance: 0 }, { count: 10, mean: 2, variance: 1 }, 8, 0.3);
  check("fresh outlet blends to pooled mean", approx(blend.mean, 2));
  const floored = OutletBaseline.blend({ count: 50, mean: 5, variance: 0 }, { count: 0, mean: 0, variance: 0 }, 8, 0.3);
  check("variance floor applied", floored.sd >= 0.3 - 1e-9);
}

// ---- 3. score bounds over random inputs ------------------------------------

{
  let ok = true;
  for (let i = 0; i < 2000; i++) {
    const p = Math.random();
    const gate = Math.random();
    const boost01 = Math.random();
    const signal = gate < 1 ? gate - 1 : boost01;
    const it = item(p, ["t"]);
    ranker.applyScore(it, () => ({ boost01, gate, signal, gatingTopic: null }));
    if (it.score < -1e-9 || it.score > 1 + BETA + 1e-9) ok = false;
  }
  check("score ∈ [0, 1+β] over random inputs", ok);
}

// ---- 4. hide invariant: a_eff = −1 ⇒ gate 0 ⇒ score 0 ⇒ hidden -------------

{
  const tree = { politics: node("politics", -1, 500), tech: node("tech", 0, 50) };
  const fn = await scorerFor(tree, { politics: 500, tech: 50 }, 1000);
  const it = item(0.99, ["politics", "tech"]);
  ranker.applyScore(it, fn);
  check("hidden topic forces gate 0", approx(it.score, 0));
  check("hidden topic signal = −1", approx(it.interestSignal, -1));
  check("hidden item is filtered", isHiddenSignal(it.interestSignal, EPS));
  check("gating topic named", it.gatingTopic === "politics");
}

// ---- 5. gate ignores idf (broad root can be hidden, same as a niche tag) ----

{
  const broad = { p: node("p", -1, 900) };
  const niche = { q: node("q", -1, 4) };
  const fnB = await scorerFor(broad, { p: 900 }, 1000);
  const fnN = await scorerFor(niche, { q: 4 }, 1000);
  const rB = fnB(["p"]);
  const rN = fnN(["q"]);
  check("gate un-damped by idf (broad hidden == niche hidden)", rB.gate === 0 && rN.gate === 0);
}

// ---- 6. tree-aware gate: hiding a root suppresses a child-only item --------

{
  const tree = {
    politics: node("politics", -1, 500),
    socialDemocrats: node("socialDemocrats", 0, 20, "politics"),
  };
  const fn = await scorerFor(tree, { politics: 500, socialDemocrats: 20 }, 1000);
  const r = fn(["socialDemocrats"]); // item carries only the child
  check("hidden root gates child-only item", r.gate === 0 && r.gatingTopic === "politics");
}

// ---- 7. boost: specificity-weighted max is immune to keyword stuffing -------

{
  const N = 1000;
  // A genuinely *attested* niche: rare enough to be specific (3% of the corpus)
  // but seen often enough to be evidence, not noise. A tag seen 3-5 times is
  // deliberately damped by the support term, so it can't stand in for a subject.
  const loved = node("niche", 1, 30);
  const stuffed = {};
  const df = { niche: 30 };
  stuffed.niche = loved;
  const topicsClean = ["niche"];
  const topicsStuffed = ["niche"];
  for (let i = 0; i < 12; i++) {
    const id = "kw" + i;
    stuffed[id] = node(id, 0, 5); // neutral rare co-tags
    df[id] = 5;
    topicsStuffed.push(id);
  }
  const fn = await scorerFor(stuffed, df, N);
  const clean = fn(topicsClean).boost01;
  const withStuffing = fn(topicsStuffed).boost01;
  check("boost survives keyword stuffing (max, not mean)", approx(clean, withStuffing));
  check("loved niche produces a strong boost", withStuffing > 0.5);
}

// ---- 8. boost anti-takeover: a loved broad root barely boosts ---------------

{
  const N = 1000;
  const treeBroad = { world: node("world", 1, 800) };
  const fnBroad = await scorerFor(treeBroad, { world: 800 }, N);
  const treeNiche = { team: node("team", 1, 5) };
  const fnNiche = await scorerFor(treeNiche, { team: 5 }, N);
  check("loved root boosts far less than a loved niche", fnBroad(["world"]).boost01 < fnNiche(["team"]).boost01);
}

// ---- 9. monotonicity: raising an affinity never lowers the score -----------

{
  const N = 1000;
  let ok = true;
  for (let i = 0; i < 200; i++) {
    const a0 = Math.random() * 2 - 1;
    const a1 = Math.min(1, a0 + Math.random() * (1 - a0));
    const dfv = 3 + Math.floor(Math.random() * 300);
    const p = Math.random();
    const lo = item(p, ["t"]);
    const hi = item(p, ["t"]);
    ranker.applyScore(lo, await scorerFor({ t: node("t", a0, dfv) }, { t: dfv }, N));
    ranker.applyScore(hi, await scorerFor({ t: node("t", a1, dfv) }, { t: dfv }, N));
    if (hi.score < lo.score - 1e-9) ok = false;
  }
  check("score is monotonic non-decreasing in affinity", ok);
}

// ---- 10. learner: bounded, niche hides in ~3 dismisses, root takes longer ---

{
  // In-memory fakes for TopicStore + CooccurrenceStore.
  function fakeLearner(dfMap, N) {
    const aff = {};
    const topicStore = {
      async updateInterests(ids, step) {
        for (const id of ids) aff[id] = Math.min(1, Math.max(-1, step(aff[id] ?? 0, id)));
      },
    };
    const cooccurrence = { async snapshot() { return { n: N, df: dfMap, co: {} }; } };
    return { learner: new InterestLearner(topicStore, cooccurrence), aff };
  }

  // Niche tag: 3 dismisses should push the gate under GATE_HIDE_EPS.
  {
    const { learner, aff } = fakeLearner({ niche: 4 }, 1000);
    for (let i = 0; i < 3; i++) await learner.devalueOne("niche");
    const gate = 1 + Math.min(0, aff.niche);
    check("niche tag hides in ~3 dismisses", gate < EPS && aff.niche >= -1);
  }

  // Broad root: after 3 dismisses it must NOT yet be hidden (slow to hide).
  {
    const { learner, aff } = fakeLearner({ world: 400 }, 1000);
    for (let i = 0; i < 3; i++) await learner.devalueOne("world");
    const gate = 1 + Math.min(0, aff.world);
    check("broad root resists a few dismisses", gate > EPS && aff.world > -1);
  }

  // Approach stays in range and one open moves a fraction toward +1.
  {
    const { learner, aff } = fakeLearner({ t: 50 }, 1000);
    await learner.reinforce(["t"]);
    check("one open nudges up, stays ≤ 1", aff.t > 0 && aff.t < 1);
    for (let i = 0; i < 100; i++) await learner.reinforce(["t"]);
    check("sustained opens stay bounded ≤ 1", aff.t <= 1 + 1e-9);
  }
}

// ---- 11. golden: one open ≈ one rank up on a nominal feed -------------------

{
  const N = 40; // nominal feed size
  const df = {};
  const tree = {};
  // Give each item a distinct rare topic and a neutral broad co-tag.
  for (let i = 0; i < N; i++) {
    df["t" + i] = 5;
    tree["t" + i] = node("t" + i, 0, 5);
  }
  df["world"] = 1000;
  tree["world"] = node("world", 0, 1000);
  const total = 2000;

  const build = async () => {
    const fn = await scorerFor(tree, df, total);
    const items = [];
    for (let i = 0; i < N; i++) {
      // Deterministic spread of popularity so ranks are well-defined.
      const it = item(0.3 + (0.4 * i) / N, ["t" + i, "world"], `2026-07-01T00:00:${String(i).padStart(2, "0")}Z`);
      ranker.applyScore(it, fn);
      items.push(it);
    }
    return items;
  };

  const before = await build();
  before.sort(byRank);
  const target = before[Math.floor(N / 2)]; // a mid-ranked item
  const targetTopic = target.topics[0];
  const rankBefore = before.findIndex((x) => x.topics[0] === targetTopic);

  // One open on its niche topic.
  tree[targetTopic].interest = getConfig().learning.CLICK_STEP * 1; // ≈ a ← 0 + α·g·(1-0), g≈1 for a rare tag
  const after = await build();
  after.sort(byRank);
  const rankAfter = after.findIndex((x) => x.topics[0] === targetTopic);
  const moved = rankBefore - rankAfter; // positive = moved up
  check("one open moves the item up by ≈1 rank (0<moved≤4)", moved >= 0 && moved <= 4);
}

// ---- report ----------------------------------------------------------------

if (failures.length) {
  console.error(`\nSCORING TESTS FAILED (${failures.length}):`);
  for (const f of failures) console.error("  ✗ " + f);
  console.error(`\n${passed} passed, ${failures.length} failed`);
  process.exit(1);
}
console.log(`scoring tests: ${passed} checks passed`);

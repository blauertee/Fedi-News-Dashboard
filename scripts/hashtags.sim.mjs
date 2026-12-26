/**
 * Synthetic users with known interests, run day by day through the real
 * decision modules (`public/dist/hashtags/*`) — how often would the app follow the
 * right hashtag, a wrong one, a broad one? (docs/HASHTAG-FOLLOW.md §7.)
 *
 * Shared by the test suite (scripts/hashtags.test.mjs: a small run, asserted) and
 * the report (scripts/dev/hashtag-sim.mjs: a large run, printed). Deterministic:
 * all randomness comes from a seeded generator.
 *
 * The world: 300 topics — 10 broad ones on 4–20 % of the stories and 290 narrow
 * ones below them, unevenly frequent — 12 outlets, 150 stories a day. A topic has an
 * id, one hashtag or two in different spellings, or none; a third of the stories carry
 * hashtags, and the counts fade as the app's do.
 *
 * The user reads the front page as it is: an edition a day, its overview (a larger
 * story, six more, now and then a follow-up, what hashtags brought), then a few
 * sections, some to their end and some not, the ones they like more often. Stories on
 * loved topics move up within their section, as the app's ranking makes them. Whether a
 * story is opened depends on its place, on the day, and on the user's true interest;
 * none of that is known to the code under test.
 */
const B = new URL("../public/dist/", import.meta.url);
const { getConfig } = await import(new URL("config/Config.js", B));
const { EvidenceModel } = await import(new URL("hashtags/evidence.js", B));
const { topicsNow, byTag } = await import(new URL("hashtags/topicSource.js", B));
const { poolView } = await import(new URL("hashtags/specificity.js", B));
const { assessSupply } = await import(new URL("hashtags/supply.js", B));
const { INITIAL_HASHTAG_STATE } = await import(new URL("hashtags/state.js", B));
const { screen, admit, review, plan, reasonOf } = await import(new URL("hashtags/decide.js", B));
const { emptyData, fade } = await import(new URL("topics/tagStatistics.js", B));

const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 1, 9);

export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  const poisson = (mean) => {
    if (mean > 60) return Math.max(0, Math.round(mean + Math.sqrt(mean) * normal()));
    let k = 0;
    for (let p = next(), limit = Math.exp(-mean); p > limit; p *= next()) k++;
    return k;
  };
  const pick = (weights) => {
    let x = next() * weights.reduce((a, b) => a + b, 0);
    for (let i = 0; i < weights.length; i++) if ((x -= weights[i]) < 0) return i;
    return weights.length - 1;
  };
  return { next, normal, poisson, pick };
}

const letters = (n) => String.fromCharCode(97 + (n % 26)) + (n >= 26 ? letters(Math.floor(n / 26) - 1) : "");
const ROOT_SHARE = [0.2, 0.15, 0.12, 0.11, 0.1, 0.09, 0.08, 0.06, 0.05, 0.04];
/** Keeps the opens per week of users without an interest at what they were on the page's first layout, so that the figures can be compared. */
const OPENS = 0.62;
/** What the gate without a list of newsrooms leaves of the posts that passed with one, by the real tags of §2. */
const SUPPLY_LEFT = 0.65;

/** Topics, outlets and what the server knows about each hashtag. */
export function makeWorld(r, { smallServer = false, rubricsKnown = true, supplyLeft = SUPPLY_LEFT, hashtags = true } = {}) {
  const roots = ROOT_SHARE.map((share, i) => ({
    id: `Broad ${letters(i)}`, tags: [`broad${letters(i)}`], broad: true, share,
    // Real broad tags: 60–250 posts a day on a large server.
    raw: Math.exp(4.6 + 0.6 * r.normal()) / (smallServer ? 20 : 1), good: 0.06 * supplyLeft,
  }));
  const narrow = Array.from({ length: 290 }, (_, i) => {
    const name = letters(i);
    const spellings = r.next();
    return {
      id: `Narrow ${name}`, root: r.pick(ROOT_SHARE), weight: Math.exp(0.8 * r.normal()),
      // One in ten is only ever a page's keyword; three in ten are written in two ways.
      tags: hashtags && spellings < 0.1 ? [] : hashtags && spellings < 0.4 ? [`narrow${name}`, `kurz${name}`] : [`narrow${name}`],
      // Real narrow tags: median 7 a day, from under 1 to 40; 0–30 % with a recognised story.
      raw: Math.exp(1.9 + 1.0 * r.normal()) / (smallServer ? 20 : 1),
      wouldBe: Math.min(0.5, 0.12 * Math.exp(0.7 * r.normal())),
    };
  }).map((t) => ({ ...t, good: t.wouldBe * supplyLeft }));
  const outlets = Array.from({ length: 12 }, (_, i) => ({ id: `outlet${letters(i)}.de`, weight: Math.exp(0.6 * r.normal()) }));
  const rubrics = rubricsKnown ? Object.fromEntries(roots.map((t) => [t.tags[0], ["outleta.de", "outletb.de"]])) : {};
  const tree = {};
  const node = (id, parents, children) => (tree[id] = { id, label: id, parents, children, df: 9, interest: 0, locked: false });
  roots.forEach((t, i) => node(t.id, [], narrow.filter((n) => n.root === i).map((n) => n.id)));
  narrow.forEach((t) => node(t.id, [roots[t.root].id], []));
  const below = roots.map((_, i) => narrow.filter((n) => n.root === i));
  const all = [...roots, ...narrow];
  return {
    roots, narrow, below, weights: below.map((b) => b.map((n) => n.weight)), outlets, rubrics, tree,
    byId: new Map(all.map((t) => [t.id, t])),
    byTag: new Map(all.flatMap((t) => t.tags.map((tag) => [tag, t]))),
  };
}

function makeStory(world, r, id) {
  const root = r.pick(ROOT_SHARE);
  const topics = new Set([world.roots[root].id]);
  const count = 1 + r.poisson(0.8);
  for (let i = 0; i < count; i++) topics.add(world.below[root][r.pick(world.weights[root])].id);
  if (r.next() < 0.1) topics.add(world.narrow[Math.floor(r.next() * world.narrow.length)].id);
  return { id, root, topics: [...topics], tagged: r.next() < 0.35, outlet: world.outlets[r.pick(world.outlets.map((o) => o.weight))].id };
}

/** Count a story as `CooccurrenceStore` does (the pairs are of no use here). */
function count(data, world, r, s) {
  const add = (into, k) => (into[k] = (into[k] ?? 0) + 1);
  data.n++;
  add(data.outlets, s.outlet);
  for (const t of s.topics) {
    add(data.df, t);
    add((data.by[t] ??= {}), s.outlet);
    add((data.spelled[t] ??= {}), t);
    const { tags } = world.byId.get(t);
    if (s.tagged && tags.length > 0) add((data.hashtags[t] ??= {}), tags[tags.length > 1 && r.next() < 0.35 ? 1 : 0]);
  }
}

/** A made-up answer of the server for a tag, in the API's own shapes. */
function serverAnswer(topic, tag, r, now) {
  const uses = Array.from({ length: 7 }, () => r.poisson(topic.raw));
  const info = { name: tag, history: uses.map((u, i) => ({ day: now - i * DAY, uses: u, accounts: Math.ceil(u * 0.6) })) };
  const sample = Array.from({ length: Math.min(40, Math.ceil(topic.raw * 30)) }, (_, i) => ({
    id: String(i), reblog: null, hashtags: [tag], mediaAttachments: [], language: r.next() < 0.85 ? "de" : "en",
    isReply: false, sensitive: false, spoilerText: "",
    card: { type: "link", url: r.next() < topic.good ? `https://www.outleta.de/${tag}-${i}` : `https://somewhere.example/${i}` },
    account: { id: String(i), acct: `a${Math.floor(r.next() * 25)}@x.example`, createdAt: "2020-01-01T00:00:00Z" },
  }));
  return { info, sample };
}

/** Relative chance to open by zone of the page (true, unknown to the model, and not what it starts from). */
const PLACES = {
  usual: { lead: 2.6, top: 1.4, sectionLead: 1.7, row: 1, lowRow: 0.7, followUp: 1.3, topics: 0.9 },
  /** The larger story gets nearly everything. */
  steep: { lead: 5, top: 1, sectionLead: 3.5, row: 0.6, lowRow: 0.3, followUp: 0.8, topics: 0.4 },
  /** Somebody who reads headlines wherever they stand. */
  flat: { lead: 1, top: 1, sectionLead: 1, row: 1, lowRow: 1, followUp: 1, topics: 1 },
};
const logit = (p) => Math.log(p / (1 - p));
const logistic = (x) => 1 / (1 + Math.exp(-x));

/** What the user gets to see of the day's edition, zone by zone, until about `size` stories. */
function readPage(world, r, { pool, via, followUp, likes, isLoved, size, lowRowFrom }) {
  const seen = [];
  const show = (s, zone) => void seen.push({ s, zone });
  const [first, ...rest] = pool.filter((s) => s.binge).concat(pool.filter((s) => !s.binge));
  show(first, "lead");
  rest.slice(0, 6).forEach((s) => show(s, "top"));
  if (followUp) show(followUp, "followUp");
  via.forEach((s) => show(s, "topics"));
  const sections = world.roots.map((_, i) => rest.slice(6).filter((s) => s.root === i && s !== followUp));
  const left = new Set(world.roots.keys());
  while (seen.length < size && left.size > 0) {
    const ids = [...left];
    const id = ids[r.pick(ids.map((i) => (likes.has(i) ? 3 : 1)))];
    left.delete(id);
    const ranked = sections[id].map((s) => ({ s, k: r.next() + (isLoved(s) ? 0.35 : 0) })).sort((a, b) => b.k - a.k).map((x) => x.s).slice(0, 9);
    const depth = r.next() < 0.5 ? 9 : 4;
    ranked.slice(0, depth).forEach((s, i) => show(s, i === 0 ? "sectionLead" : i - 1 < lowRowFrom ? "row" : "lowRow"));
  }
  return seen;
}

/**
 * One user for `days` days. `user`:
 *   shownPerDay, opensPerWeek (outside their interests), readingDays (share of days),
 *   interests(world, r) -> Map(topic id -> odds multiplier), broad: index of a broad interest,
 *   outletLove: odds multiplier for one outlet, binge: {day, stories}, until: day the interests end.
 * `personal: false`: neither the user nor the ranking prefers a section or story — as it was simulated
 * for the page's first layout. `visits`, `seen`: only this share of the reading days, and of the
 * stories shown on each — while the user opens as often as ever what they do see.
 * `observe(input, day)` is told what each evaluation decides on.
 */
export function simulate(user, seed, opts = {}) {
  const { days = 180, every = 1, world: worldOpts = {}, places = "usual", personal = true, visits = 1, seen = 1, observe, config = getConfig().hashtagFollow } = opts;
  const place = PLACES[places];
  const r = rng(seed);
  const world = makeWorld(r, worldOpts);
  const interests = user.interests?.(world, r) ?? new Map();
  const base = Math.min(0.8, OPENS * user.opensPerWeek / 7 / user.readingDays / user.shownPerDay);
  const loved = world.outlets[0].id;
  const bingeTopic = user.binge ? world.narrow[Math.floor(r.next() * 100)].id : null;
  const likes = new Set([...[...interests.keys()].map((id) => world.byId.get(id).root), ...(user.broad === undefined ? [] : [user.broad])]);
  const topicOf = (tag) => world.byTag.get(tag);
  const wanted = (tag) => (interests.get(topicOf(tag).id) ?? 1) > 1 || (user.broad !== undefined && topicOf(tag).root === user.broad);

  const data = emptyData();
  const log = [];
  const state = structuredClone(INITIAL_HASHTAG_STATE);
  state.enabled = true;
  const probes = new Map();
  const events = [];
  let shownTotal = 0;
  let shownVia = 0;
  let raw = 0;
  let requests = 0;
  let nextId = 0;
  let openedLately = [];

  for (let day = 0; day < days; day++) {
    const now = START + day * DAY;
    if (day % 3 === 0) fade(data, Math.floor(now / DAY), getConfig().topics.statistics); // as good as daily, and much quicker
    const pool = Array.from({ length: 150 }, () => makeStory(world, r, `s${nextId++}`));
    if (user.binge && day === user.binge.day) {
      const { root } = world.byId.get(bingeTopic);
      for (let i = 0; i < user.binge.stories; i++) {
        pool.unshift({ ...makeStory(world, r, `s${nextId++}`), root, topics: [bingeTopic, world.roots[root].id], binge: true });
      }
    }
    for (const s of pool) count(data, world, r, s);
    const via = [];
    for (const t of state.tags) {
      const topic = topicOf(t.tag);
      raw += topic.raw;
      const n = Math.min(config.gate.maxPerTagInPool, r.poisson(topic.raw * topic.good));
      for (let i = 0; i < Math.min(n, 2) && via.length < 4; i++) {
        const parent = topic.root === undefined ? [] : [world.roots[topic.root].id];
        via.push({ id: `v${nextId++}`, topics: [topic.id, ...parent], outlet: world.outlets[i % 5].id, via: t.tag });
      }
      t.delivered = (t.delivered ?? []).concat({ day, kept: n, raw: topic.raw });
    }

    if (r.next() < user.readingDays * visits) {
      const active = user.until === undefined || day < user.until;
      const loveOf = (s) => {
        let love = Math.max(1, ...s.topics.map((t) => (active ? (interests.get(t) ?? 1) : 1)));
        if (user.broad !== undefined && s.topics.includes(world.roots[user.broad].id)) love = Math.max(love, user.broadLove);
        return user.outletLove && s.outlet === loved ? love * user.outletLove : love;
      };
      const subject = openedLately.flatMap((s) => s.topics.filter((t) => !world.byId.get(t).broad))[0];
      const followUp = subject && r.next() < 0.5 ? pool.slice(20).find((s) => s.topics.includes(subject)) : undefined;
      const mood = 0.4 * r.normal();
      const page = readPage(world, r, {
        pool, via, followUp, likes: personal ? likes : new Set(), size: user.shownPerDay * seen, lowRowFrom: config.evidence.lowRowFrom,
        isLoved: (s) => personal && day > 30 && loveOf(s) > 1, // by then the ranking knows
      });
      openedLately = [];
      page.forEach(({ s, zone }, i) => {
        const p = s.binge ? 0.8 : logistic(logit(Math.min(0.9, base * place[zone])) + Math.log(loveOf(s)) + mood);
        const at = now + i * 1000;
        const open = r.next() < p;
        log.push({ id: s.id, at, zone, outlet: s.outlet, topics: s.topics, ...(s.via ? { via: s.via } : {}), ...(open ? { opened: at + 500 } : {}) });
        if (open) openedLately.push(s);
        shownTotal++;
        if (s.via) shownVia++;
      });
    }

    // The evaluation, as HashtagController does it.
    if (day % every !== 0) continue;
    const at = now + DAY / 2;
    const topics = topicsNow(world.tree, data, (id) => id, state);
    const input = {
      now: at, topics: topics.topics, state, config,
      model: new EvidenceModel(byTag(log.slice(-config.evidence.maxEntries), topics.keyOf), at, config.evidence),
      pool: poolView(topics.counts, world.rubrics, world.outlets.map((o) => o.id), topics.roots),
    };
    observe?.(input, day);
    const reviews = state.tags.map((t) => {
      const kept = t.delivered.filter((d) => d.kept > 0).at(-1)?.day ?? Math.floor((t.since - START) / DAY);
      return review(t, { days: t.delivered.length, rawPerDay: t.delivered.reduce((a, d) => a + d.raw, 0) / Math.max(1, t.delivered.length), silentDays: day - kept }, input);
    });
    for (const v of reviews) v.tag.weak = v.weak;
    const admissions = [];
    const candidates = screen(input).filter((x) => x.verdict === "probe");
    if (state.tags.length > 0 || candidates.length > 0) requests += 2; // whose account, which tags
    let asked = 0;
    for (const c of candidates) {
      let p = probes.get(c.tag);
      if (!p || at - p.at >= config.evaluation.probeCacheMs) {
        if (asked++ >= config.evaluation.maxProbes) break;
        requests += 2;
        const { info, sample } = serverAnswer(topicOf(c.tag), c.tag, r, at);
        const rules = { now: at, languages: new Set(["de"]), outlets: new Set(["outleta.de"]), knobs: config.gate, known: new Set() };
        p = { at, supply: assessSupply(info, sample, rules, config.supply) };
        probes.set(c.tag, p);
      }
      if (p.supply.reasons.length === 0) admissions.push(admit(c, p.supply, { ...input, poolPerDay: 150 }));
    }
    const change = plan(reviews, admissions, input);
    if (change) requests++;
    if (change?.type === "follow") {
      const { candidate, supply } = change.admission;
      const { tag } = candidate;
      state.tags.push({ tag, name: tag, since: at, reason: reasonOf(candidate), status: "following", storiesPerDay: supply.storiesPerDay, weak: 0 });
      state.topics[tag] = topicOf(tag).id;
      state.lastFollowAt = at;
      events.push({ day, type: "follow", tag, topic: topicOf(tag).id, wanted: wanted(tag), broad: Boolean(topicOf(tag).broad), evidence: candidate.evidence, tested: input.model.tested });
    } else if (change?.type === "unfollow") {
      state.tags = state.tags.filter((t) => t !== change.tag);
      state.cooldown[change.tag.tag] = at + config.control.cooldownMs;
      events.push({ day, type: "unfollow", tag: change.tag.tag, topic: topicOf(change.tag.tag).id, why: change.why, wanted: wanted(change.tag.tag) });
    }
  }
  const follows = events.filter((e) => e.type === "follow");
  return {
    events, followed: state.tags.map((t) => t.tag), interests: [...interests.keys()],
    opened: log.filter((s) => s.opened).length,
    falseFollows: follows.filter((e) => !e.wanted).length,
    broadFollows: follows.filter((e) => e.broad).length,
    // Two hashtags of one topic at the same time.
    doubles: follows.filter((e, i) => follows.slice(0, i).some((f) => f.topic === e.topic && !events.some((u) => u.type === "unfollow" && u.tag === f.tag && u.day <= e.day))).length,
    firstCorrect: follows.find((e) => e.wanted)?.day ?? null,
    pageShare: shownTotal === 0 ? 0 : shownVia / shownTotal,
    unfollows: events.length - follows.length,
    rawPerDay: raw / days, requestsPerDay: requests / days, days,
  };
}

/** Two narrow interests held `odds` times more strongly than the rest — in topics that had enough supply with a list of newsrooms. */
const twoInterests = (odds) => (world, r) => {
  const good = world.narrow.filter((n) => n.raw * n.wouldBe > 0.5 && n.raw * n.wouldBe < 3 && n.raw < 40 && n.weight > 0.8);
  const first = good[Math.floor(r.next() * good.length)] ?? world.narrow[0];
  const rest = good.filter((n) => n.root !== first.root);
  const second = rest[Math.floor(r.next() * rest.length)] ?? world.narrow[1];
  return new Map([[first.id, odds], [second.id, odds]]);
};

export const USERS = {
  "two narrow interests": { shownPerDay: 40, opensPerWeek: 20, readingDays: 0.9, interests: twoInterests(12) },
  "heavy clicker, none": { shownPerDay: 60, opensPerWeek: 120, readingDays: 0.95 },
  "average user, none": { shownPerDay: 40, opensPerWeek: 20, readingDays: 0.9 },
  "one-day binge": { shownPerDay: 40, opensPerWeek: 20, readingDays: 0.9, binge: { day: 40, stories: 12 } },
  "broad: politics": { shownPerDay: 40, opensPerWeek: 14, readingDays: 0.9, broad: 0, broadLove: 6 },
  "loves one outlet": { shownPerDay: 40, opensPerWeek: 14, readingDays: 0.9, outletLove: 8 },
  "5 opens a week, two interests": { shownPerDay: 25, opensPerWeek: 3, readingDays: 0.6, interests: twoInterests(25) },
  "5 opens a week, none": { shownPerDay: 25, opensPerWeek: 5, readingDays: 0.6 },
  "interest ends after 90 days": { shownPerDay: 40, opensPerWeek: 20, readingDays: 0.9, interests: twoInterests(12), until: 90 },
};

/** How many days after its interest ended each followed tag was given up (Infinity: not within the run), in order. */
export function goodbyes(runs, until) {
  return runs
    .flatMap((x) => x.events.filter((e) => e.type === "follow" && e.wanted && e.day <= until).map((e) => x.events.find((u) => u.type === "unfollow" && u.tag === e.tag && u.day > e.day)?.day ?? Infinity))
    .map((day) => day - until)
    .sort((a, b) => a - b);
}

/** Run one kind of user `n` times and sum up. */
export function characterise(user, n, opts = {}, seed0 = 1) {
  const runs = Array.from({ length: n }, (_, i) => simulate(user, seed0 + i * 7919, opts));
  const months = runs.reduce((a, x) => a + x.days, 0) / 30;
  const firsts = runs.map((x) => x.firstCorrect ?? Infinity).sort((a, b) => a - b);
  const mean = (f) => runs.reduce((a, x) => a + f(x), 0) / n;
  return {
    runs,
    falsePerMonth: runs.reduce((a, x) => a + x.falseFollows, 0) / months,
    broad: runs.reduce((a, x) => a + x.broadFollows, 0),
    doubles: runs.reduce((a, x) => a + x.doubles, 0),
    followsPerRun: mean((x) => x.events.filter((e) => e.type === "follow").length),
    reached: mean((x) => (x.firstCorrect === null ? 0 : 1)),
    medianFirstDay: firsts[Math.floor(n / 2)],
    pageShare: mean((x) => x.pageShare),
    maxPageShare: Math.max(...runs.map((x) => x.pageShare)),
    unfollowsPerMonth: runs.reduce((a, x) => a + x.unfollows, 0) / months,
    opensPerWeek: mean((x) => (x.opened / x.days) * 7),
    requestsPerDay: mean((x) => x.requestsPerDay),
    maxRequestsPerDay: Math.max(...runs.map((x) => x.requestsPerDay)),
  };
}

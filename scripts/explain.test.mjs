/**
 * "Explain the ranking" (src/explain, docs/SCORING.md §8): asked to explain itself, the
 * ranking does exactly what it does otherwise; the numbers it gives are the ones it used
 * and add up to them; the read-outs on the pictures are chosen from them by the configuration;
 * every reason why a story isn't shown can come about; and with the switch off nothing is computed or stored. Runs in Node against public/dist (`npm test`
 * builds first): made-up pools, and real headlines (scripts/fixtures/cluster).
 */
import { readFileSync } from "node:fs";
import { isDeepStrictEqual as same } from "node:util";

process.env.TZ = "Europe/Berlin";
const B = "../public/dist";
const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
globalThis.__APP_CONFIG__ = read("public/config.json");
globalThis.__APP_STRINGS__ = { "en-US": read("public/lang/en-US.json"), "de-DE": read("public/lang/de-DE.json") };
globalThis.__APP_TOPICS__ = readFileSync(new URL("../public/topics/topics.txt", import.meta.url), "utf8");
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
const { loadConfig, getConfig, DEFAULT_CONFIG } = await import(`${B}/config/Config.js`);
await loadConfig();
const { loadStrings, formatDecimal, formatSpan } = await import(`${B}/lang/Strings.js`);
await loadStrings("de-DE");
const E = await import(`${B}/ui/editionLogic.js`);
const { pageOf } = await import(`${B}/ui/editionPage.js`);
const { frontViews, storiesIn } = await import(`${B}/ui/frontPageModel.js`);
const { explainEdition } = await import(`${B}/explain/record.js`);
const { measureAt, placesOf, rivals } = await import(`${B}/explain/story.js`);
const { readoutOf, whyLead } = await import(`${B}/explain/readout.js`);
const { legendEntries, partText, readoutFacts } = await import(`${B}/ui/StoryReadout.js`);
const { BoostLog } = await import(`${B}/explain/BoostLog.js`);
const { total } = await import(`${B}/domain/terms.js`);
const { originsOf } = await import(`${B}/explain/origins.js`);
const { SourceBook } = await import(`${B}/sources/SourceBook.js`);
const { reactionsOf } = await import(`${B}/pipeline/sharers.js`);
const { PageGate } = await import(`${B}/app/loadStoryGate.js`);
const { Ranker } = await import(`${B}/pipeline/stages/Ranker.js`);
const { BaselineSnapshot, OutletBaselineStore } = await import(`${B}/pipeline/OutletBaselineStore.js`);
const { storyMatcher, preference } = await import(`${B}/pipeline/StoryClusterer.js`);
const { outletRank } = await import(`${B}/pipeline/outletIdentity.js`);
const { outletNames } = await import(`${B}/pipeline/outletName.js`);
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { TopicScorer } = await import(`${B}/topics/TopicScorer.js`);
const { TopicHierarchy } = await import(`${B}/topics/TopicHierarchy.js`);
const { CooccurrenceStore } = await import(`${B}/topics/CooccurrenceStore.js`);
const { InterestLearner } = await import(`${B}/topics/InterestLearner.js`);
const { StatsUpdater } = await import(`${B}/app/StatsUpdater.js`);
const { EditionStore } = await import(`${B}/app/EditionStore.js`);
const { EditionDesk } = await import(`${B}/app/EditionDesk.js`);
const { ExplainSwitch } = await import(`${B}/app/ExplainSwitch.js`);
const { ReadHistoryStore } = await import(`${B}/app/ReadHistoryStore.js`);
const { StorySteering } = await import(`${B}/app/StorySteering.js`);
const { StoryLanguageStore } = await import(`${B}/app/StoryLanguageStore.js`);
const { BlockedOutletStore } = await import(`${B}/app/BlockedOutletStore.js`);
const { DismissedStore } = await import(`${B}/app/DismissedStore.js`);
const { NewsPool } = await import(`${B}/app/NewsPool.js`);
const { ProfileTransfer, ACCOUNT_BOUND_KEYS } = await import(`${B}/app/ProfileTransfer.js`);
const { primarySources } = await import(`${B}/app/OutletListStore.js`);
const { EXPLAIN_RANKING } = await import(`${B}/platform/storage/keys.js`);

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)?.slice(0, 400)}`);
}

const HOUR = 3_600_000;
const NOW = new Date(2026, 11, 22, 18, 0).getTime();
const K = getConfig().ui.edition;
const SECTIONS = ["national", "world", "region", "business", "health", "culture", "sports"];
const VIDEO = { kind: "file", src: "https://v.example/a.mp4", poster: null, width: 0, height: 0, durationSec: 60, provider: "", rule: "file" };

/** Deterministic PRNG so that everything is reproducible. */
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
function shuffled(list, rand) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function item(id, over = {}) {
  const { ageH = 1, fav = 1, boosts = 0, ...rest } = over;
  const outletDomain = rest.outletDomain ?? `o${id}.example`;
  return {
    canonicalUrl: `https://${outletDomain}/${id}`, postUrl: `https://home.example/@o/${id}`,
    sharers: { [`s${id}`]: { favourites: fav, reblogs: boosts, at: NOW - 600_000, acct: `o@${outletDomain}` } },
    sourcePostCreatedAt: new Date(NOW - ageH * HOUR).toISOString(), kind: "article", title: `Title ${id}`, description: "",
    imageUrl: "https://i.example/p.jpg", outletDomain, tags: [], topics: [], engagement: { favourites: fav, reblogs: boosts },
    popularity: 0.5, score: 0.5, interestSignal: 0, gatingTopic: null, read: false, ...rest,
  };
}

function memory() {
  const m = new Map();
  const reads = [];
  const writes = [];
  const k = (t, key) => `${t}|${key}`;
  const storage = new StorageFacade({
    get: async (t, key) => (reads.push(k(t, key)), structuredClone(m.get(k(t, key)) ?? null)),
    set: async (t, key, v) => (writes.push(k(t, key)), void m.set(k(t, key), structuredClone(v))),
    delete: async (t, key) => (writes.push(k(t, key)), void m.delete(k(t, key))),
    list: async (t) => [...m.keys()].filter((x) => x.startsWith(`${t}|`)).map((x) => x.slice(t.length + 1)),
  });
  return { m, reads, writes, storage };
}

// ---- pools: made up, and of real headlines ------------------------------------------------------

/** Every kind of story there is, in any mixture; topics from a small world with likes and dislikes. */
function madeUp(n, outlets, seed) {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const section = SECTIONS[Math.floor(r() * (SECTIONS.length + 2))];
    const flag = r() < 0.12 ? ["opinion", "satire", "paywalled", "live"][Math.floor(r() * 4)] : null;
    return item(i, {
      outletDomain: `o${Math.floor(r() * outlets)}.example`,
      ...(section ? { section } : {}),
      ...(flag ? { flags: { [flag]: true } } : {}),
      fav: Math.floor(r() ** 4 * 200), boosts: Math.floor(r() ** 4 * 80), ageH: r() * 40,
      imageUrl: r() < 0.85 ? "https://i.example/p.jpg" : null, read: r() < 0.06,
      ...(r() < 0.08 ? { title: "tagesschau in 100 Sekunden" } : {}),
      ...(r() < 0.1 ? { kind: "video", video: VIDEO } : {}),
      ...(i % 17 === 5 ? { sensitive: true } : {}),
      ...(r() < 0.06 ? { viaTag: ["Eins", "Zwei", "Drei"][Math.floor(r() * 3)] } : {}),
      topics: ["politics", "sport", "museum", "raumfahrt", "promis", "wetter"].filter(() => r() < 0.3),
    });
  });
}

/** 816 real headlines of 28 outlets, their teasers and tags: a day and a half of them before `now`. */
const headlines = read("scripts/fixtures/cluster/headlines.json").items;
function realNews(now, seed) {
  const r = rng(seed);
  return headlines
    .filter((h) => Date.parse(h.at) <= now && now - Date.parse(h.at) < 40 * HOUR)
    .map((h, i) => {
      const section = SECTIONS[Math.floor(r() * (SECTIONS.length + 1))];
      const [favourites, reblogs] = r() < 0.5 ? [0, 0] : [Math.floor(r() ** 3 * 90), Math.floor(r() ** 3 * 60)];
      return { ...item(`h${i}`), canonicalUrl: h.url, title: h.title, description: h.teaser ?? "", tags: h.tags ?? [], topics: (h.tags ?? []).map((t) => t.toLowerCase()), outletDomain: h.outlet, sourcePostCreatedAt: h.at, ...(section ? { section } : {}), engagement: { favourites, reblogs }, sharers: { [`h${i}`]: { favourites, reblogs, at: now, acct: `x@${h.outlet}` } } };
    });
}

/** Baselines, interests and counts, and the pool scored by them with the real scorer. */
async function scored(pool, seed = 1) {
  const { storage, ...rest } = memory();
  const baselines = await new OutletBaselineStore(storage).record(
    pool.filter((i) => !i.viaTag).map((i) => ({ domain: i.outletDomain, url: i.canonicalUrl, value: new Ranker(getConfig().ranking).logEngagement(reactionsOf(i)) })), { insertNew: true });
  const topics = new TopicStore(storage);
  const counts = new CooccurrenceStore(storage);
  for (const i of pool) await counts.observe(i.topics);
  for (let i = 0; i < 40; i++) await counts.observe(["filler"]);
  await counts.flush();
  await topics.setInterest("raumfahrt", 0.8);
  await topics.setInterest("museum", 0.4);
  await topics.setInterest("wetter", -0.35);
  await topics.setInterest("promis", -1);
  const ranker = new Ranker(getConfig().ranking);
  const interest = await new TopicScorer(new TopicHierarchy(topics, counts, getConfig().topics), counts).snapshot();
  for (const i of pool) {
    i.popularity = ranker.popularity(baselines, i.outletDomain, reactionsOf(i));
    ranker.applyScore(i, interest);
  }
  return { pool, baselines, interest, storage, seed, ...rest };
}

const cases = [];
for (const [n, outlets, seed] of [[0, 1, 1], [3, 2, 2], [25, 3, 3], [90, 7, 4], [220, 12, 5], [400, 20, 6], [120, 1, 7]]) cases.push({ name: `made up ${n}/${outlets}`, now: NOW, ...(await scored(madeUp(n, outlets, seed))) });
for (const at of ["2026-12-14T18:00:00Z", "2026-12-19T09:00:00Z", "2026-12-22T18:00:00Z", "2026-12-24T12:00:00Z"]) cases.push({ name: `real ${at.slice(5, 13)}`, now: Date.parse(at), ...(await scored(realNews(Date.parse(at), at.length))) });
check("the real pools are worth the name", cases.slice(-2).every((c) => c.pool.length > 60), cases.map((c) => c.pool.length));

/** What a desk hands the composer: matcher, main sources, exclusions, follow-ups. */
function contextOf({ pool, now }) {
  const main = [pool[0]?.outletDomain ?? "none.example"];
  const stories = storyMatcher(pool, { leadRank: outletRank(main) });
  return {
    main,
    ctx: {
      now, primarySources: new Set(main), standingOf: (i) => (["o1.example", "o4.example"].includes(i.outletDomain) ? "unknown" : "trusted"), cluster: stories.cluster, sameStory: stories.sameStory,
      excluded: (i) => (i.canonicalUrl.endsWith("7") ? "dismissed" : i.outletDomain === "o3.example" ? "blocked" : null),
      followUpOf: (i) => (i.canonicalUrl.length % 13 === 0 ? "Something read" : null),
    },
  };
}

// ---- explained or not: the same edition -------------------------------------------------------------

const explained = [];
for (const c of cases) {
  const { ctx, main } = contextOf(c);
  const frozen = JSON.stringify(c.pool);
  const before = E.compose(c.pool, null, { ...ctx, now: ctx.now - 2 * HOUR });
  const r = rng(11);
  let identical = true;
  let notes = null;
  for (let i = 0; i < 6; i++) {
    const pool = i === 0 ? c.pool : shuffled(c.pool, r);
    for (const previous of [null, before]) {
      const plain = E.composeWithReport(pool, previous, ctx);
      const trace = E.newTrace();
      const traced = E.composeWithReport(pool, previous, ctx, trace);
      identical &&= JSON.stringify(plain) === JSON.stringify(traced);
      const said = JSON.stringify([trace.stories.map((s) => [s.story, s.by, s.checks, s.whatIf]), [...trace.omitted].sort(), trace.steps, trace.order]);
      if (previous) identical &&= (notes ??= said) === said;
    }
  }
  check(`${c.name}: explained or not, in any order: the byte-identical edition (and the same notes)`, identical);
  check(`${c.name}: the pool is left as it was`, JSON.stringify(c.pool) === frozen);
  const answers = (withTerms) => JSON.stringify(c.pool.map((i) => c.interest(i.topics, withTerms ? [] : undefined)));
  check(`${c.name}: interests answer the same with and without terms`, answers(true) === answers(false));

  const trace = E.newTrace();
  const { edition, report } = E.composeWithReport(c.pool, before, ctx, trace);
  const leadRank = outletRank(main);
  const record = explainEdition({ edition, trace, items: c.pool, interest: c.interest, baselines: c.baselines, leadRank });
  check(`${c.name}: explaining changes neither edition nor pool`, JSON.stringify(E.composeWithReport(c.pool, before, ctx).edition) === JSON.stringify(edition) && JSON.stringify(c.pool) === frozen);
  explained.push({ ...c, ctx, main, leadRank, edition, report, trace, before, record: JSON.parse(JSON.stringify(record)), live: record });
}

// ---- the numbers are the ones used, and add up ----------------------------------------------------------

for (const { name, pool, ctx, edition, report, trace, record, live, leadRank } of explained) {
  const byUrl = new Map(pool.map((i) => [i.canonicalUrl, i]));
  check(`${name}: stored and read again it says the same`, same(record, JSON.parse(JSON.stringify(live))));
  check(`${name}: one entry per article of the pool`, record.articles.length === byUrl.size && new Set(record.articles.map((a) => a.url)).size === byUrl.size && record.dropped === 0);

  const bad = { popularity: 0, score: 0, boost: 0, gate: 0, points: 0, importance: 0, personal: 0, counts: 0, whatIf: 0 };
  const ranker = new Ranker(getConfig().ranking);
  const adds = (b) => total(b.terms) === b.value;
  const term = (b, ...keys) => b.terms.find((t) => keys.includes(t.key))?.value;
  for (const a of record.articles) {
    const it = byUrl.get(a.url);
    if (!adds(a.popularityBy) || a.popularityBy.value !== it.popularity || a.popularity !== it.popularity) bad.popularity++;
    if (!adds(a.scoreBy) || a.scoreBy.value !== it.score || a.score !== it.score || term(a.scoreBy, "popularity") !== it.popularity) bad.score++;
    if (!adds(a.points) || a.points.value !== ranker.engagementScore(reactionsOf(it))) bad.points++;
    const topics = a.topics.filter((t) => typeof t !== "string");
    const { CONVEXITY, BETA } = getConfig().ranking;
    if (term(a.scoreBy, "interest") !== BETA * Math.max(0, ...topics.map((t) => t.contribution))) bad.boost++;
    if (topics.some((t) => t.contribution > 0 && t.contribution !== t.specificity * t.support * t.affinity ** CONVEXITY)) bad.boost++;
    if (term(a.scoreBy, "dislike", "noDislike") !== 1 + Math.min(0, ...topics.map((t) => t.effective))) bad.gate++;
    if (a.favourites !== a.posts.reduce((n, p) => n + p.favourites, 0) || a.reblogs !== a.posts.reduce((n, p) => n + p.reblogs, 0)) bad.counts++;
    const { story } = a;
    if (!story) continue;
    const members = [a.url, ...story.others].map((u) => byUrl.get(u));
    const { importance, personal } = story.by;
    if (!adds(importance) || importance.value !== E.importance(members, ctx)) bad.importance++;
    if (!adds(personal) || term(personal, "score", "bestScore") !== Math.max(...members.map((m) => m.score))) bad.personal++;
    const [older, popular] = ["older", "mostPopular"].map((k) => story.whatIf.find((w) => w.key === k).value);
    if (older !== E.importance(members, { ...ctx, now: ctx.now + getConfig().explain.olderMs }) || older > importance.value || popular < importance.value) bad.whatIf++;
  }
  check(`${name}: every number is exactly the total of its terms, and the one that was used`, Object.values(bad).every((n) => n === 0), bad);

  // The selection as told against the edition as it is.
  const stands = new Map(record.articles.filter((a) => a.story).map((a) => [a.url, a]));
  const placed = edition.blocks.flatMap((b) => [...b.stories, ...b.overflow, ...b.rest].map((s) => [s.leadUrl, b.key]));
  check(`${name}: every story of the edition says its block`, placed.every(([u, key]) => stands.get(u)?.story.block === key && !stands.get(u).omitted));
  check(`${name}: everything else says why not`, record.articles.every((a) => (a.omitted !== undefined) !== (a.story?.block !== undefined)), record.articles.filter((a) => (a.omitted !== undefined) === (a.story?.block !== undefined)).map((a) => a.url));
  const top = edition.blocks.find((b) => b.kind === "briefing")?.stories.map((s) => s.leadUrl) ?? [];
  check(`${name}: the steps are the top block`, same(trace.steps.map((s) => s.url).sort(), [...top].sort()) && top.every((u) => stands.get(u).story.barred === undefined));
  check(`${name}: …and the others say what barred them`, [...stands.values()].every((a) => a.viaTag || a.omitted?.why === "read" || top.includes(a.url) || a.story.barred !== undefined));

  const meets = (...but) => [...stands.values()].filter((a) => !a.viaTag && a.story.checks.every((c) => c.ok || but.includes(c.key)));
  const all = meets(), could = all.length > 0 ? all : meets("section");
  check(`${name}: whoever meets every condition is who could have led, else every fresh one of another section`, could.length === report.leadEligible && record.lead.eligible === could.length, [could.length, report.leadEligible]);
  const value = (a) => a.story.by.importance.value;
  if (all.length === 0 && could.length > 0) check(`${name}: of those the most important leads`, value(stands.get(edition.lead)) === Math.max(...could.map(value)) && record.lead.why === "leadFresh", record.lead);
  else if (could.length > 0) {
    const newsrooms = (a) => a.story.by.importance.terms.find((t) => t.key === "coverage").with.count.count;
    const counted = (a) => (newsrooms(a) >= K.lead.clusterMinOutlets ? newsrooms(a) : 0);
    const best = could.reduce((a, b) => (counted(b) - counted(a) || value(b) - value(a)) > 0 ? b : a);
    const lead = stands.get(edition.lead);
    check(`${name}: the lead is what most newsrooms report, from two on, else the most important`,
      counted(lead) === counted(best) && value(lead) === value(best) && record.lead.why === (counted(lead) > 0 ? "leadCovered" : "lead"));
  } else check(`${name}: nobody could: no lead`, edition.lead === null);

  const own = [...stands.values()].filter((a) => a.story.rank && !a.viaTag);
  const inOrder = (measure) => [...own].sort((a, b) => a.story.rank[measure] - b.story.rank[measure]);
  check(`${name}: ranks count from 1, without gaps, by the value`, ["importance", "personal"].every((m) => inOrder(m).every((a, i, l) => a.story.rank[m] === i + 1 && (i === 0 || l[i - 1].story.by[m].value >= a.story.by[m].value))) && record.ranked === own.length);
  check(`${name}: the article that stands for an event says what for`, [...stands.values()].every((a) => a.story.others.length === 0 || a.story.preferredFor !== undefined));
  check(`${name}: …and it is what the matcher goes by`, [...stands.values()].every((a) => a.story.others.every((u) => a.viaTag || byUrl.get(u).viaTag || preference(byUrl.get(a.url), byUrl.get(u), leadRank).order < 0)));

  const { page, rest } = pageOf(edition, pool, outletNames(pool));
  const places = placesOf(page, record);
  const views = frontViews(page);
  check(`${name}: places are those of the views as drawn`, [...places].every(([url, { view, role, at, of, why }]) => {
    if ((role === "lead") !== (why !== undefined) && view !== "videos") return false;
    const v = views.find((x) => x.id === view);
    if (role === "rest") return rest[view][at - 1 - v.stories.length - Number(v.lead !== null)].url === url && of === v.stories.length + Number(v.lead !== null) + v.rest.count;
    return role === "lead" ? v.lead.url === url && at === 1 : role === "row" ? v.stories[at - 1 - Number(v.lead !== null)].url === url : (role === "followUp" ? v.followUps : v.topics)[at - 1].url === url;
  }) && places.size === new Set([...views.flatMap((v) => storiesIn(v)), ...Object.values(rest).flat()].map((s) => s.url)).size);
  check(`${name}: a story stands among its rivals, in order`, own.every((a) => {
    const { list } = rivals(record, a);
    return list.some((r) => r.isSelf) && list.length <= 2 * getConfig().explain.neighbours + 1 && list.every((r, i) => i === 0 || (r.rank > list[i - 1].rank && r.value <= list[i - 1].value));
  }));
}

// ---- who may lead: the checklist against the real decision ---------------------------------------------------

{
  const plain = item("plain", { section: "world", ageH: 6 });
  const star = { section: "national", popularity: 0.95 };
  const url = "https://ostar.example/star";
  const cases = {
    unread: { read: true },
    newsroom: { standing: "unknown" },
    unwarned: { sensitive: true },
    plain: { flags: { opinion: true } },
    single: { title: "tagesschau in 100 Sekunden" },
    steady: { flags: { live: true } },
    event: { flags: { form: "interview" } },
    section: { section: "culture" },
    notLocal: { filed: { section: "national", country: "DE", by: "local" } },
    picture: { imageUrl: null },
    fresh: { ageH: K.lead.maxAgeMs / HOUR + 0.1 },
  };
  const lead = (over) => {
    const trace = E.newTrace();
    // As important as it gets, so that only the condition can cost it the lead.
    const many = Object.fromEntries(Array.from({ length: 9e3 }, (_, i) => [i, { favourites: 0, reblogs: 0, at: 0, acct: "" }]));
    const pool = [item("star", { ...star, sharers: many, ...over }), plain, item("x", { ageH: 9 })];
    const edition = E.compose(pool, null, { now: NOW, standingOf: (i) => i.standing ?? "probable" }, trace);
    const record = explainEdition({ edition, trace, items: pool, interest: null, baselines: new BaselineSnapshot({}), leadRank: () => 0 });
    return { lead: edition.lead, checks: record.articles.find((a) => a.url === url).story.checks };
  };
  check("meets every condition: leads", lead({}).lead === url && lead({}).checks.every((c) => c.ok));
  check("the checklist has a case here for every condition", same(lead({}).checks.map((c) => c.key).sort(), [...Object.keys(cases), "barred"].sort()), lead({}).checks);
  check("what isn't asked is said, as long as it isn't", E.NOT_ASKED.every((key) => !lead({}).checks.some((c) => c.key === key)));
  for (const [rule, over] of Object.entries(cases)) {
    const got = lead(over);
    check(`fails only "${rule}": doesn't lead, and that line says so`, got.lead === plain.canonicalUrl && same(got.checks.filter((c) => !c.ok).map((c) => c.key), [rule]), got);
  }
  check("sport fails two: its section, and that it is barred however many report it", same(lead({ section: "sports" }).checks.filter((c) => !c.ok).map((c) => c.key), ["barred", "section"]));
  // An old article somebody shared again: old it is, and the explanation says since when.
  {
    const published = new Date(NOW - 20 * 24 * HOUR).toISOString();
    const pool = [item("star", { ...star, publishedAt: published }), plain];
    const trace = E.newTrace();
    const edition = E.compose(pool, null, { now: NOW, standingOf: () => "probable" }, trace);
    const [old, usual] = [url, plain.canonicalUrl].map((u) => explainEdition({ edition, trace, items: pool, interest: null, baselines: new BaselineSnapshot({}), leadRank: () => 0 }).articles.find((a) => a.url === u));
    const age = old.story.by.importance.terms.find((t) => t.key === "age").with.age.span;
    check("an old article shared again doesn't lead, for its age and since when", edition.lead === plain.canonicalUrl && same(old.story.checks.filter((c) => !c.ok).map((c) => c.key), ["fresh"]) && age === 20 * 24 * HOUR && old.publishedAt === NOW - age && usual.publishedAt === undefined, old);
  }
  // What waits behind the line from the start, and what counts less: both say why.
  {
    const old = item("old", { ...star, publishedAt: new Date(NOW - 300 * 24 * HOUR).toISOString() });
    const plea = item("plea", { ...star, flags: { form: "plea" } }), local = item("local", { ...star, filed: { section: "national", country: "DE", by: "local" } });
    const pool = [plain, old, plea, local, ...Array.from({ length: 12 }, (_, i) => item(`n${i}`, { section: "national", ageH: 3 + i / 10 }))], trace = E.newTrace();
    const edition = E.compose(pool, null, { now: NOW, standingOf: () => "probable" }, trace);
    const record = explainEdition({ edition, trace, items: pool, interest: null, baselines: new BaselineSnapshot({}), leadRank: () => 0 });
    const told = (i) => record.articles.find((a) => a.url === i.canonicalUrl), term = (i, key) => told(i).story.by.personal.terms.find((t) => t.key === key);
    check("an old article: behind the line, why not above, and how much of its age counts", told(old).story.rest > 0 && told(old).story.barred === "old" && term(old, "ageCounted").value === K.oldAfterMs && term(old, "age").value === Math.exp(-K.oldAfterMs / K.section.recencyTauMs) && term(old, "age").with.age.span === 300 * 24 * HOUR, told(old).story);
    check("a plea: the same, by its own reason", told(plea).story.rest > 0 && told(plea).story.barred === "plea", told(plea).story);
    check("a local story: what it counts less for", term(local, "local").value === K.section.localFactor && term(plain, "local") === undefined && told(local).sectionBy === "local", told(local));
    for (const tag of ["de-DE", "en-US"]) { const w = read(`public/lang/${tag}.json`).ranking; check(`${tag}: …and all of it has words`, w.selection.barred.old && w.selection.barred.plea && w.how.ageCounted && w.how.local && w.terms.ageCounted && w.terms.local && w.checks.notLocal && w.facts.sectionBy.local && w.facts.form.plea && w.facts.form.statement); }
  }
  const without = explainEdition({ edition: E.compose([plain], null, { now: NOW }), trace: E.newTrace(), items: [plain], interest: null, baselines: new BaselineSnapshot({}), leadRank: () => 0 });
  check("interests that couldn't be read are missing, not made up", without.articles[0].topics === undefined && without.articles[0].scoreBy === undefined);
}

// ---- every reason why not ------------------------------------------------------------------------------------------

{
  const seen = new Set(explained.flatMap(({ trace }) => [...trace.omitted.values()].map((o) => o.why)));
  const why = (pool, ctx = {}) => {
    const trace = E.newTrace();
    E.compose(pool, null, { now: NOW, ...ctx }, trace);
    return (id) => trace.omitted.get(pool.find((i) => i.canonicalUrl.endsWith(`/${id}`)).canonicalUrl);
  };
  const expect = (reason, got, by) => {
    seen.add(got?.why);
    check(`not shown: ${reason}`, got?.why === reason && (by === undefined || got.by === by), got);
  };
  const base = Array.from({ length: 12 }, (_, i) => item(`b${i}`, { section: SECTIONS[i % 4] }));
  const pair = [item("one", { section: "world" }), item("two", { section: "world" })];
  const cluster = () => [{ leadUrl: pair[0].canonicalUrl, memberUrls: [pair[1].canonicalUrl] }];
  expect("expired", why([...base, item("old", { ageH: 40 })])("old"));
  expect("hidden", why([...base, item("h", { interestSignal: -1 })])("h"));
  for (const reason of ["dismissed", "blocked", "language", "tagGone", "boosted", "unknownSource", "unknownVideo", "noStory"]) expect(reason, why([...base, item("e")], { excluded: (i) => (i.canonicalUrl.endsWith("/e") ? reason : null) })("e"));
  expect("excluded", why([...base, item("e")], { excluded: (i) => i.canonicalUrl.endsWith("/e") })("e"));
  expect("read", why([...base, item("r", { read: true })])("r"));
  expect("read", why([...base, pair[0], { ...pair[1], read: true }], { cluster })("one"), pair[1].canonicalUrl);
  expect("member", why([...base, ...pair], { cluster })("two"), pair[0].canonicalUrl);
  expect("member", why([...base, { ...pair[0], viaTag: "T" }, pair[1]], { cluster })("one"), pair[1].canonicalUrl);
  // Six full sections, forty stories without one, two of sport: too much for the views, but nothing is left out for that.
  const crowd = Array.from({ length: 342 }, (_, i) => item(`c${i}`, { outletDomain: `c${i % 30}.example`, ...(i < 300 ? { section: SECTIONS[i % 6] } : i < 340 ? {} : { section: "sports" }), score: 1 - i / 400 }));
  const full = why(crowd);
  check("a crowded day is no reason to leave a story out", crowd.every((i) => full(i.canonicalUrl.split("/").pop()) === undefined));
  const tags = (n, over = (i) => ({ viaTag: `T${i}` })) => Array.from({ length: n }, (_, i) => item(`t${i}`, { score: 0.8 - i / 100, popularity: 0.5, ...over(i) }));
  expect("tagLimit", why([...base, ...tags(6)])("t5"));
  expect("tagLimit", why([...base, ...tags(4, () => ({ viaTag: "Same" }))])("t3"));
  expect("tagFlagged", why([...base, item("tf", { viaTag: "T", flags: { satire: true } })])("tf"));
  expect("tagOld", why([...base, item("to", { viaTag: "T", publishedAt: new Date(NOW - K.oldAfterMs - HOUR).toISOString() })])("to"));
  expect("tagRepeat", why([...base, ...tags(2)], { sameStory: (a, b) => [a, b].every((i) => /\/t\d$/.test(i.canonicalUrl)) })("t1"));
  expect("tagAlone", why(tags(2))("t0"));
  const all = Object.keys(read("public/lang/de-DE.json").ranking.omitted);
  check("every reason that has words can come about, and none is without", same([...seen].sort(), all.sort()), [[...seen].sort(), all]);
}

// ---- the question it was made for ---------------------------------------------------------------------------------------

{
  // An outlet whose posts usually get nothing; the others' get a lot. Nothing at all on a story half an hour old.
  const quiet = Object.fromEntries([["quiet.example", { u: [], x: Array(30).fill(0) }], ["loud.example", { u: [], x: Array.from({ length: 50 }, (_, i) => Math.log1p(20 + i)) }]]);
  const baselines = new BaselineSnapshot(quiet);
  const ranker = new Ranker(getConfig().ranking);
  const zero = item("zero", { outletDomain: "quiet.example", section: "national", ageH: 0.5, fav: 0 });
  const viral = item("viral", { outletDomain: "loud.example", section: "national", ageH: 5, fav: 300, boosts: 200 });
  for (const i of [zero, viral]) i.popularity = i.score = ranker.popularity(baselines, i.outletDomain, reactionsOf(i));
  const trace = E.newTrace();
  const edition = E.compose([zero, viral], null, { now: NOW }, trace);
  const record = explainEdition({ edition, trace, items: [zero, viral], interest: null, baselines, leadRank: () => 0 });
  const [a, b] = [zero, viral].map((i) => record.articles.find((x) => x.url === i.canonicalUrl));
  const of = (b, key) => b.terms.find((t) => t.key === key);
  const age = (x) => of(x.story.by.importance, "age").value;
  const pop = (x) => of(x.story.by.importance, "popularity").value;
  check("a story everybody likes leads over one half an hour old that nobody has reacted to", edition.lead === viral.canonicalUrl);
  check("…within the first hours neither loses anything for its age", age(a) === 1 && age(b) === 1 && pop(a) < pop(b));
  check("…no reactions yet: the value every such story gets, whatever is usual for its outlet", of(a.popularityBy, "noReactions").value === a.popularity && a.popularity === ranker.popularity(baselines, "loud.example", { favourites: 0, reblogs: 0 }) && a.popularityBy.remarks.length === 0, a.popularityBy);
  check("…three hours older it would still be where it is", a.story.whatIf[0].key === "older" && a.story.whatIf[0].value === a.story.by.importance.value);
  // The whole range of popularity against hours: the balance the docs state.
  const alone = (popularity, ageH) => E.importance([item("p", { popularity, ageH })], { now: NOW });
  const free = K.briefing.freshMs / HOUR;
  check("from the least to the greatest popularity is worth about four hours past the first six", alone(1, free + 3.9) > alone(0, 0) && alone(1, free + 4.1) < alone(0, 0) && alone(0, free) === alone(0, 0), [alone(1, free + 4), alone(0, 0)]);
  // The boost that brought it.
  const brought = item("brought", { fav: 0, boosts: 1 });
  const own = item("own", { fav: 0, boosts: 1, sharers: { s: { favourites: 0, reblogs: 1, at: NOW, acct: "o@o.example", followed: true } } });
  const points = (i) => ranker.engagementTerms(reactionsOf(i));
  check("the boost that brought a story is told, and taken off; a followed account's own post keeps all", points(brought).value === 0 && points(brought).terms.at(-1).key === "delivering" && points(own).value === 2 && points(own).terms.length === 2);
}

{
  // The example docs/SCORING.md §8 walks through: real headlines of 21 December, 17:05, with
  // reactions as they come in with time, and none at all on most.
  const { classifySection } = await import(`${B}/pipeline/stages/SectionClassifier.js`);
  const now = Date.UTC(2026, 11, 21, 16, 5);
  const ranker = new Ranker(getConfig().ranking);
  const r = rng(7);
  const items = headlines.filter((h) => Date.parse(h.at) <= now && now - Date.parse(h.at) < 36 * HOUR).map((h, i) => {
    const full = r() < 0.6 ? 0 : 1 + r() ** 3 * 40;
    const n = Math.floor(full * Math.min(1, Math.log1p(((now - Date.parse(h.at)) / HOUR) * 4) / Math.log1p(48)));
    const engagement = { favourites: Math.ceil(n * 0.6), reblogs: Math.floor(n * 0.4) };
    const section = classifySection({ url: h.url, tags: h.tags ?? [], title: h.title })?.section;
    return { ...item(`d${i}`), canonicalUrl: h.url, title: h.title, description: h.teaser ?? "", tags: h.tags ?? [], outletDomain: h.outlet, sourcePostCreatedAt: h.at, engagement, sharers: { [i]: { ...engagement, at: now, acct: `x@${h.outlet}` } }, ...(section ? { section } : {}) };
  });
  const buffers = {};
  for (const i of items) (buffers[i.outletDomain] ??= { u: [], x: [] }).x.push(ranker.logEngagement(reactionsOf(i)));
  const baselines = new BaselineSnapshot(buffers);
  for (const i of items) i.popularity = i.score = ranker.popularity(baselines, i.outletDomain, reactionsOf(i));
  const matcher = storyMatcher(items);
  const trace = E.newTrace();
  const edition = E.compose(items, null, { now, cluster: matcher.cluster, sameStory: matcher.sameStory }, trace);
  const record = explainEdition({ edition, trace, items, interest: null, baselines, leadRank: () => 0 });
  const article = record.articles.find((a) => a.url === edition.lead);
  const of = (b, key) => b.terms.find((t) => t.key === key);
  const i = article.story.by.importance;
  const [, next] = rivals(record, article).list;
  const told = [
    article.title.slice(0, 9), article.favourites, article.reblogs,
    ...[of(article.popularityBy, "noReactions")?.value ?? -1, article.popularity, of(i, "bestPopularity").value, of(i, "coverage").value, of(i, "sharers").value, of(i, "age").value, i.value, article.story.whatIf[0].value, next.article.popularity, next.value].map((n) => n.toFixed(2)),
    of(i, "age").with.age.span / 60_000, record.ranked, record.lead.eligible,
  ];
  if (process.env.VERBOSE) console.log(JSON.stringify([article, next.article].map((a) => [a.title, a.favourites, a.reblogs, a.popularity, a.story.by.importance, a.story.others.length]), null, 1));
  check("the documented example is what comes out", same(told, ["VW-Tarifr", 0, 0, "0.36", "0.36", "0.11", "0.55", "0.14", "1.00", "1.79", "1.79", "0.90", "1.73", 30, 57, 13]), told);
}

// ---- the desk, with the switch off and on ------------------------------------------------------------------------------------

const KEY = "CACHE|editionExplanations";
async function desk(on, seed = 21) {
  const { m, reads, writes, storage } = memory();
  const items = madeUp(150, 9, seed).map((i) => ({ ...i, ...(i.section ? { filed: { section: i.section } } : {}), claim: "news", lang: i.canonicalUrl.length % 5 === 0 ? "en" : "de" }));
  await storage.set("CACHE", "x", 1, 1);
  const base = await scored(items);
  for (const [k, v] of base.m) if (!m.has(k)) m.set(k, structuredClone(v));
  const topics = new TopicStore(storage);
  const steering = new StorySteering({ learner: new InterestLearner(topics, new CooccurrenceStore(storage)), blockedOutlets: new BlockedOutletStore(storage), dismissedStories: new DismissedStore(storage), onDismissed() {} });
  const switcher = new ExplainSwitch(storage);
  if (on) await switcher.set(true);
  await primarySources(storage).replace(["o5.example"]);
  await new BlockedOutletStore(storage).block("o2.example");
  await new StoryLanguageStore(storage).save(["de"]);
  const stats = new StatsUpdater({ storage, net: null }, topics, "home.example");
  const editions = new EditionStore(storage);
  const pool = new NewsPool(items);
  const clock = { now: NOW };
  const made = new EditionDesk({ storage, pool, editions, history: new ReadHistoryStore(storage), steering, languages: new StoryLanguageStore(storage), sources: new PageGate(storage), rescore: (l) => stats.rescore(l), explain: switcher, now: () => clock.now });
  return { m, reads, writes, storage, pool, editions, switcher, clock, steering, desk: made };
}
{
  const [off, on] = [await desk(false), await desk(true)];
  for (const d of [off, on]) d.reads.length = d.writes.length = 0;
  const [a, b] = [await off.desk.compose(null), await on.desk.compose(null)];
  check("desk: the same edition and page, switch off or on", same(a, b));
  const stored = (m) => JSON.stringify([...m].filter(([k]) => k !== KEY && k !== "PROFILE|explainRanking").sort());
  check("desk: everything else in storage is the same", stored(off.m) === stored(on.m));
  check("desk: the pool as well", JSON.stringify(off.pool.currentItems) === JSON.stringify(on.pool.currentItems));
  const extra = on.reads.filter((k) => !off.reads.includes(k));
  check("off: nothing is stored, nothing more is read than the switch itself", !off.m.has(KEY) && !off.writes.includes(KEY) && !off.reads.includes("CACHE|outletBaselines") && !off.reads.includes(KEY) && off.reads.filter((k) => k === "PROFILE|explainRanking").length === 1, extra);
  check("on: one record, with the edition it is of", on.m.get(KEY).value.length === 1 && on.m.get(KEY).value[0].id === b.edition.id && (await on.editions.loadExplanation(b.edition.id)).composedAt === NOW);
  const record = await on.editions.loadExplanation(b.edition.id);
  const reason = (test) => new Set(record.articles.filter((x) => test(on.pool.currentItems.find((i) => i.canonicalUrl === x.url))).map((x) => x.omitted?.why));
  check("desk: a hidden website and another language are told apart", 
    reason((i) => i.outletDomain === "o2.example").has("blocked") && !reason((i) => i.outletDomain !== "o2.example").has("blocked") &&
    reason((i) => i.outletDomain !== "o2.example" && i.lang === "en").has("language") && !reason((i) => i.lang === "de").has("language"));
  check("desk: the main source is named", record.articles.some((x) => x.story?.by.importance.terms.some((t) => t.key === "primary" && t.with.entry === "o5.example")));
  check("desk: numbers explain the scores the edition was made by", record.articles.every((x) => x.scoreBy.value === x.score));

  // Now: hours later, more likes, one story read. Nothing but the answer comes of asking.
  const before = JSON.stringify([...on.m]);
  on.clock.now += 3 * HOUR;
  const some = on.pool.currentItems.find((i) => i.canonicalUrl === b.edition.lead);
  some.engagement = { favourites: 500, reblogs: 100 };
  const pool = JSON.stringify(on.pool.currentItems);
  on.writes.length = 0;
  const now = await on.desk.explainNow(b);
  check("now: worked out without storing or changing anything", on.writes.length === 0 && JSON.stringify([...on.m]) === before && JSON.stringify(on.pool.currentItems) === pool, on.writes);
  const ageOf = (a) => a.story.by.importance.terms.find((t) => t.key === "age").with.age.span;
  const [then, later] = [record, now.explanation].map((e) => e.articles.find((x) => x.url === b.edition.lead));
  check("now: three hours older, and no more important for it", later.story.by.importance.value <= then.story.by.importance.value && ageOf(later) === ageOf(then) + 3 * HOUR);
  const next = await on.desk.compose(b);
  check("now: what it said is what the next edition is", next.edition.lead === now.page.lead && same(next.page.blocks, now.page.blocks) && next.edition.id === now.explanation.id);
  check("the edition before keeps its explanation", (await on.editions.loadExplanation(b.edition.id)) !== null && (await on.editions.loadExplanation(next.edition.id)) !== null);
  await off.desk.compose(a);
  check("off: still nothing", !off.m.has(KEY));

  let last = next;
  for (let i = 0; i < 4; i++) {
    on.clock.now += HOUR;
    last = await on.desk.compose(last);
  }
  const kept = on.m.get(KEY).value.map((e) => e.id);
  check("only the last few are kept, newest first", kept.length === getConfig().explain.maxRecords && kept[0] === last.edition.id && (await on.editions.loadExplanation(b.edition.id)) === null, kept);
  on.m.set(KEY, { rev: 0, value: on.m.get(KEY).value });
  check("another revision reads as none, and goes", (await on.editions.loadExplanation(last.edition.id)) === null && !on.m.has(KEY));
  on.clock.now += HOUR;
  last = await on.desk.compose(last);
  check("…until the next edition", on.m.get(KEY).value.length === 1);
  await on.switcher.set(false);
  await on.editions.clearExplanations();
  check("switched off: nothing is left, not even the switch", !on.m.has(KEY) && !on.m.has("PROFILE|explainRanking") && !(await on.switcher.isOn()));
  on.clock.now += HOUR;
  await on.desk.compose(last);
  check("…nor comes back", !on.m.has(KEY));

  // A failing explanation never costs the edition.
  const broken = await desk(true);
  broken.m.set("CACHE|outletBaselines", { rev: 3, value: { "o1.example": null, "o5.example": { x: 7 } } });
  const fine = await broken.desk.compose(null);
  check("an explanation that fails costs the page nothing", same(fine.edition, b.edition) && !broken.m.has(KEY));
  await broken.editions.clear();
  check("editions forgotten: explanations too", !broken.m.has(KEY));
}

// ---- size, limits, registry ------------------------------------------------------------------------------------------------------

{
  const { maxArticles, maxPosts, maxTopics, titleMaxChars } = getConfig().explain;
  const big = (await scored(madeUp(maxArticles + 150, 30, 77))).pool.map((i, n) => ({
    ...i, title: "Ein langer Titel ".repeat(30), topics: Array.from({ length: 30 }, (_, t) => `thema ${n % 40} ${t}`),
    sharers: Object.fromEntries(Array.from({ length: 12 }, (_, s) => [`${n}-${s}`, { favourites: s, reblogs: 0, at: NOW, acct: `konto${s}@ein-langer-servername.example` }])),
  }));
  const trace = E.newTrace();
  const edition = E.compose(big, null, { now: NOW }, trace);
  const { interest, baselines } = cases[4];
  const record = explainEdition({ edition, trace, items: big, interest, baselines, leadRank: () => 0 });
  const bytes = JSON.stringify(record).length;
  check("a record is bounded: articles, posts, topics, titles", record.articles.length === maxArticles && record.dropped === 150 && record.articles.every((a) => a.posts.length <= maxPosts && a.topics.length <= maxTopics && a.title.length <= titleMaxChars && a.postCount === 12));
  check("…and stays under 2.5 MB at the very most", bytes < 2_500_000, bytes);
  const urls = new Set(record.articles.map((a) => a.url));
  check("…whatever is on the page is in it", edition.blocks.every((b) => [...b.stories, ...b.overflow, ...b.rest].every((s) => urls.has(s.leadUrl))));
  const usual = JSON.stringify(explained.find((x) => x.name === "made up 400/20").record).length;
  check("an ordinary one takes about 3 KB a story", usual < 400 * 3500, usual);
  if (process.env.VERBOSE) console.log(`record: 400 articles ${usual} chars, at most ${bytes}`);

  const { m, storage } = memory();
  await new ExplainSwitch(storage).set(true);
  check("the switch is of this device: known, and never in the settings file", ACCOUNT_BOUND_KEYS.includes(EXPLAIN_RANKING.key) && !(await new ProfileTransfer(storage).exportFile()).text.includes(EXPLAIN_RANKING.key) && m.size === 1);
  await storage.set("PROFILE", EXPLAIN_RANKING.key, "yes", EXPLAIN_RANKING.rev);
  check("the switch: off unless it says on", !(await new ExplainSwitch(storage).isOn()) && !(await new ExplainSwitch(memory().storage).isOn()));
  check("config.json and DEFAULT_CONFIG agree on explain", same(getConfig().explain, DEFAULT_CONFIG.explain));
  const strangers = explained.flatMap(({ record }) => record.articles.filter((a) => a.viaTag));
  check("a stranger's account is noted nowhere", strangers.length > 0 && strangers.every((a) => a.posts.every((p) => p.acct === "" && !p.boostedBy)));
}

// ---- which boost brought it ----------------------------------------------------------------------------------------------------------------

{
  const { m, reads, storage } = memory();
  const account = (acct) => ({ id: acct, acct, displayName: "", url: "", followersCount: 0 });
  const status = (id, acct, reblog = null) => ({ id, account: account(acct), reblog, createdAt: "", hashtags: [] });
  const passed = [];
  const gate = new BoostLog(storage).watch({ admit: async (entries) => (passed.push(...entries.map((e) => e.id)), entries.slice(1)) });
  const page = [status("90", "friend@a.example", status("1", "essay@b.example")), status("91", "paper@c.example"), status("92", "other@d.example", status("1", "essay@b.example")), status("93", "friend@a.example", status("91", "paper@c.example"))];
  const out = await gate.admit(page);
  check("boosts, off: nothing is noted, nothing but the switch is read, the gate works as ever", m.size === 0 && reads.every((k) => k === "PROFILE|profileEpoch" || k === "PROFILE|explainRanking") && passed.length === 4 && out.length === 3, reads);
  await new ExplainSwitch(storage).set(true);
  check("boosts, on: the same goes on", same((await gate.admit(page)).map((e) => e.id), out.map((e) => e.id)));
  const log = await new BoostLog(storage).load();
  check("boosts: who boosted a post, and what came by itself", same(log, { 1: { boostedBy: ["friend@a.example", "other@d.example"] }, 91: { direct: true, boostedBy: ["friend@a.example"] } }), log);
  const essay = item("essay", { section: "world", fav: 1, boosts: 1, ageH: 0.05, sharers: { 1: { favourites: 1, reblogs: 1, at: NOW, acct: "essay@b.example" } } });
  const plain = item("plain", { section: "world", boosts: 2 });
  const trace = E.newTrace();
  const edition = E.compose([essay, plain], null, { now: NOW }, trace);
  const record = explainEdition({ edition, trace, items: [essay, plain], interest: null, baselines: new BaselineSnapshot({ "a.example": { u: [], x: [0, 1, 2, 3, 2, 1, 2, 3, 2] } }), leadRank: () => 0, arrivals: log });
  const by = (i) => record.articles.find((a) => a.url === i.canonicalUrl);
  check("a story says which boost brought it — or that nobody knows", same(by(essay).posts[0].boostedBy, ["friend@a.example", "other@d.example"]) && by(plain).posts[0].boostedBy === undefined && by(plain).posts[0].direct === undefined);
  check("an outlet nobody knows: said, with what it is measured by instead", by(essay).popularityBy.remarks.some((r) => r.key === "fewPosts" && r.with.count.count === 0) && by(essay).popularityBy.terms.find((t) => t.key === "ownShare").value === 0, by(essay).popularityBy);
  const max = getConfig().explain.maxArrivals;
  await gate.admit(Array.from({ length: max + 5 }, (_, i) => status(`n${i}`, "x@y.example")));
  const kept = Object.keys(await new BoostLog(storage).load());
  check("boosts: bounded, the oldest go", kept.length === max && !kept.includes("1") && kept.includes(`n${max + 4}`), kept.length);
  await new BoostLog(storage).clear();
  check("boosts: gone when the switch is turned off", !m.has("CACHE|broughtBy"));
}

// ---- the key numbers on a story's picture ---------------------------------------------------------------------------------------------------

{
  const plain = (s) => s.replace(/[\u00a0\u202f]/g, " ").replace("\u2212", "-");
  const short = (r) => r.parts.map((p) => plain(partText(p, false))).join(" ");
  // On every real and made-up page: the numbers are those of the record, by the measure of the place.
  const bad = [];
  const measures = new Set();
  for (const { name, record, edition, pool } of explained) {
    for (const [url, place] of placesOf(pageOf(edition, pool, outletNames(pool)).page, record)) {
      const a = record.articles.find((x) => x.url === url);
      const { parts } = readoutOf(record, a, place, true);
      // The big picture of a section goes to its most important story, too.
      const measure = (place.view === "overview" && place.role !== "topics") || (place.role === "lead" && place.view !== "videos") ? "importance" : "personal";
      measures.add(`${measure} ${place.role}`);
      const value = (key) => parts.find((p) => p.key === key)?.with.value;
      const outlets = a.story.by.importance.terms.find((t) => t.key === "coverage")?.with.count.count ?? 1;
      const age = a.story.by[measure].terms.find((t) => t.key === "age");
      if (parts[0].key !== measure || parts[0].with.value !== a.story.by[measure].value || measureAt(record, place) !== measure
        || (a.story.rank && value("rank").count !== a.story.rank[measure]) || value("popularity") !== a.popularity
        || value("favourites").count !== a.favourites || value("boosts").count !== a.reblogs
        || value("interest") !== (a.scoreBy.terms.find((t) => t.key === "interest").value || "–")
        || value("age").span !== age.with.age.span || value("freshness") !== age.value
        || (outlets > 1 ? value("coverage").count !== outlets : value("coverage") !== undefined)
        || parts.some((p) => p.key === "primary") !== a.story.by.importance.terms.some((t) => t.key === "primary")) bad.push([name, place, parts.map((p) => partText(p, false))]);
    }
  }
  check("read-outs: every story's are the recorded numbers, its place's measure first", bad.length === 0, bad[0]);
  check("(in every kind of place)", ["importance lead", "importance row", "importance followUp", "personal lead", "personal row", "personal topics"].every((m) => measures.has(m)), [...measures]);

  // One story written out by hand.
  const term = (key, op, value, more = {}) => ({ key, op, value, ...more });
  const age = (value, ms) => term("age", "times", value, { with: { age: { span: ms } } });
  const article = {
    url: "u", popularity: 0.34, favourites: 10, reblogs: 0,
    points: { value: 10, terms: [term("favourites", "start", 10, { shown: { count: 10 } }), term("boosts", "add", 0, { shown: { count: 0 }, with: { boosts: { count: 0 } } })] },
    popularityBy: { value: 0.34, terms: [], remarks: [{ key: "fewPosts" }] },
    scoreBy: { value: 0.5, terms: [term("popularity", "start", 0.34), term("interest", "add", 0), term("noDislike", "times", 1)] },
    story: {
      by: {
        importance: { value: 1.512, terms: [term("base", "start", 1), term("popularity", "add", 0.1), term("coverage", "add", 0.17, { with: { count: { count: 2 } } }), term("primary", "add", 0.3), age(0.844, 2.7 * HOUR)] },
        personal: { value: 0.45, terms: [term("score", "start", 0.5), age(0.89, 2.7 * HOUR)] },
      },
      checks: [{ key: "picture", ok: false }, { key: "fresh", ok: true }], whatIf: [], others: [], rank: { importance: 1, personal: 12 },
    },
  };
  const record = { measures: { top: "importance", below: "personal" }, ranked: 68, rankedByTag: 3, lead: { eligible: 5, why: "leadCovered" } };
  const [row, inSection, lead] = [{ view: "overview", role: "row" }, { view: "world", role: "row" }, { view: "overview", role: "lead", why: "lead" }];
  const at = (place, over = {}, recorded = true) => readoutOf(record, { ...article, ...over }, place, recorded);
  const german = short(at(row));
  check("read-out, German: importance decides on the overview", german === "W 1,51 #1 ★10 ⟲0 B 0,34 I – 2,7 h 2 Medien Leitquelle ×0,84", german);
  check("…the personal score in a section", short(at(inSection)) === "P 0,45 #12 ★10 ⟲0 B 0,34 I – 2,7 h 2 Medien Leitquelle ×0,89", short(at(inSection)));
  const liked = at(inSection, { scoreBy: { value: 0.3, terms: [term("interest", "add", 0.3), term("dislike", "times", 0.6)] } });
  check("…an interest with its sign, a dislike as the factor it is", short(liked).includes("I +0,30 I ×0,60"), short(liked));
  check("…a story of a hashtag is counted among those", at({ view: "overview", role: "topics" }, { viaTag: "T" }).parts.find((p) => p.key === "rank").with.of.count === 3);
  check("…interests that couldn't be read are left out, not made up", !short(at(row, { scoreBy: undefined })).includes("I "));
  const facts = plain(readoutFacts(at(lead)));
  check("in words, as on the large picture and for a screen reader", facts === "Wichtigkeit 1,51, Rang 1 von 68, Favoriten 10, geteilt 0, Beliebtheit 0,34, Interessen –, 2,7 Std. alt, Alter ×0,84, 2 Redaktionen berichten, Leitquelle, die meisten Redaktionen berichten, Quelle kaum bekannt", facts);
  // Which of its steps chose the lead, on the picture and in the panel.
  const words = read("public/lang/de-DE.json").ranking;
  const lone = { view: "overview", role: "lead", why: "leadNone" };
  for (const [why, place] of [["lead", lead], ["leadCovered", lead], ["leadFresh", lead], ["leadNone", lone]]) {
    record.lead.why = why === "leadNone" ? null : why;
    const said = Object.keys(words.readout.long).filter((k) => k.startsWith("lead") && plain(readoutFacts(at(place))).includes(words.readout.long[k]));
    check(`the reason of the lead: ${why}, and no other`, same(said, [why]) && whyLead(record, place, true) === why && words.placeWhy[why].length > 0, said);
  }
  check("…worked out afterwards nobody knows the step: the panel tells the rule, the picture nothing", whyLead(record, lead, false) === "leadRule" && words.placeWhy.leadRule.length > 0 && !at(lead, {}, false).parts.some((p) => p.key.startsWith("lead")));
  record.lead.why = "leadCovered";
  const anew = at(row, {}, false);
  check("worked out afterwards: marked, and said", anew.isRecomputed && !at(row).isRecomputed && readoutFacts(anew).startsWith("neu berechnet, Wichtigkeit"));
  check("nothing known about a story: no numbers", readoutOf(record, undefined, row, false).parts.length === 0 && readoutFacts(readoutOf(record, undefined, row, false)) === read("public/lang/de-DE.json").ranking.gone);
  const legend = legendEntries(false);
  check("the legend: every sign of the small read-out, in its order", legend.join(" · ") === "W Wichtigkeit · P persönliche Wertung · # Rang · ★ Favoriten · ⟲ geteilt · B Beliebtheit · I Ihre Interessen · × Abzug für das Alter" && legendEntries(true).at(-1) === "≈ neu berechnet", legend);

  // What a read-out has is configuration, also of terms no one has thought of yet.
  const { readout } = getConfig().explain;
  const before = readout.small;
  readout.small = [{ term: "importance.standing" }, { term: "checks.picture" }, { term: "checks.fresh" }, { term: "remarks.fewPosts" }, { term: "rank" }, { term: "nothing.known" }, { term: "importance.gone" }, { term: "importance.standing", show: "since" }, { term: "score.interest", zero: "skip" }];
  const newer = structuredClone(article);
  newer.story.by.importance.terms.push(term("standing", "add", 0.25, { with: { since: "2020" } }));
  const told = short(at(row, newer));
  check("configured otherwise: those, in that order; without words a term goes by its key", told === "standing +0,25 picture fewPosts #1 standing 2020", told);
  check("…also in the legend, which says nothing of what it has no words for", legendEntries(false).join() === "# Rang,I Ihre Interessen", legendEntries(false));
  readout.small = before;

  await loadStrings("en-US");
  const english = short(at(row));
  check("read-out, English", english === "I 1.51 #1 ★10 ⟲0 P 0.34 T – 2.7 h 2 outlets Main source ×0.84", english);
  await loadStrings("de-DE");
  // Two signs that mean different things must not look the same.
  for (const tag of ["de-DE", "en-US"]) {
    const { short: s, legend: l } = read(`public/lang/${tag}.json`).ranking.readout;
    const signs = ["importance", "personal", "rank", "favourites", "boosts", "popularity", "interest"];
    check(`${tag}: every sign is its own, and the legend's`, new Set(signs.map((k) => s[k])).size === signs.length && signs.every((k) => l[k].startsWith(s[k].replace("{value}", "").trim())));
  }
}

// ---- a word for everything --------------------------------------------------------------------------------------------------------------------

{
  // Whatever key any function has put into any record above.
  const keys = { terms: new Set(), checks: new Set(), remarks: new Set(), whatIf: new Set(), placeWhy: new Set() };
  for (const { record, edition, pool } of explained) {
    for (const a of record.articles) {
      for (const b of [a.points, a.popularityBy, a.scoreBy, ...Object.values(a.story?.by ?? {})]) for (const t of b.terms) keys.terms.add(t.key);
      for (const r of a.popularityBy.remarks) keys.remarks.add(r.key);
      for (const c of a.story?.checks ?? []) keys.checks.add(c.key);
      for (const w of a.story?.whatIf ?? []) keys.whatIf.add(w.key);
    }
    if (record.lead.why) keys.placeWhy.add(record.lead.why);
    for (const p of placesOf(pageOf(edition, pool, outletNames(pool)).page, record).values()) if (p.why) keys.placeWhy.add(p.why);
  }
  for (const tag of ["de-DE", "en-US"]) {
    const words = read(`public/lang/${tag}.json`).ranking;
    const missing = Object.entries(keys).flatMap(([group, set]) => [...set].filter((k) => !words[group][k]).map((k) => `${group}.${k}`));
    check(`${tag}: every term, check and remark that came up has its words`, missing.length === 0, missing);
    check(`${tag}: …as has what isn't asked`, E.NOT_ASKED.every((k) => words.notAsked[k]));
  }
  check("(and plenty of them came up)", keys.terms.size > 20 && keys.checks.size === 12, [...keys.terms]);
}

// ---- where topics, section and language come from -----------------------------------------------------------------------------------------

{
  const { storage } = memory();
  const story = item("o", { canonicalUrl: "https://www.taz.de/sport/artikel-1/", outletDomain: "taz.de", title: "Papst Leo spricht in Rom über den Krieg in der Ukraine", description: "Er rief zum Frieden auf.", tags: ["Klimawandel"], section: "sports", lang: "de" });
  const o = await originsOf(storage, story);
  check("origins: a tag, and what the headline names", o.topics.get("Klimawandel")?.from === "tag" && [...o.topics.values()].some((t) => t.from === "title"), [...o.topics]);
  check("origins: section by address, language by its words", o.section === "url" && o.languageByWords === true, o);
  const other = await originsOf(storage, { ...story, section: "culture", lang: "fr" });
  check("origins: what the kept words don't say came from the page", other.section === null && other.languageByWords === false, other);
  const book = await SourceBook.open(storage);
  for (let i = 0; i < 9; i++) book.classified("https://rechner.example/a", "science");
  await book.close();
  check("origins: …or from what the outlet usually writes about", (await originsOf(storage, { ...story, canonicalUrl: "https://rechner.example/x-1", outletDomain: "rechner.example", title: "Hier steht nichts", tags: [], section: "science" })).section === "outlet");
  check("origins: …which is a rubric: the topics made it more precise", (await originsOf(storage, { ...story, canonicalUrl: "https://rechner.example/x-1", outletDomain: "rechner.example", title: "Hier steht nichts", tags: [], section: "technology" })).section === "outlet");
}

// What put a story where it stands: its publisher, its topics, or the other articles on the event.
{
  const pool = [
    ...Array.from({ length: 30 }, (_, i) => item(`f${i}`, { section: SECTIONS[i % 2], popularity: 0.9 })),
    item("said", { section: "culture", filed: { section: "culture" }, popularity: 0.2 }), item("about", { section: "culture", filed: { section: "culture", by: "topics" }, popularity: 0.2 }),
    item("odd", { section: "culture", filed: { section: "culture" }, popularity: 0.2 }), item("two", { section: "health", filed: { section: "health" } }), item("three", { section: "health", filed: { section: "health" } }),
    ...Array.from({ length: 5 }, (_, i) => item(`n${i}`, { popularity: 0.1, score: 0.1 })),
  ];
  const at = (id) => `https://o${id}.example/${id}`;
  const trace = E.newTrace();
  const edition = E.compose(pool, null, { now: NOW, cluster: () => [{ leadUrl: at("odd"), memberUrls: [at("two"), at("three")] }] }, trace);
  const record = explainEdition({ edition, trace, items: pool, interest: null, baselines: new BaselineSnapshot({}), leadRank: () => 0 });
  const of = (id) => record.articles.find((a) => a.url === at(id));
  check("a section by its publisher says so by saying nothing", of("said").section === "culture" && of("said").sectionBy === undefined);
  check("…by its topics", of("about").section === "culture" && of("about").sectionBy === "topics");
  check("…by the others who report the event: it is noted where the story stands", of("odd").section === "health" && of("odd").sectionBy === "others", of("odd"));
  check("a story without a section says what a big picture takes, as the rest has one", of("n1").section === undefined && of("n1").story.sectionChecks.some((c) => c.key === "strong"));
  const rest = rivals(record, of("n1")).list.map((r) => r.article.url), home = rivals(record, of("f2")).list.map((r) => r.article.section);
  check("…and stands among those of the rest, not those a full section had no room for", rest.every((u) => /\/(n\d|said|about|odd)$/.test(u)) && new Set(home).size === 1, rest);
}

// ---- numbers as they are written -------------------------------------------------------------------------------------------------------------------

{
  const plain = (s) => s.replace(/[  ]/g, " ").replace("−", "-");
  check("numbers: German notation, always two decimals, a sign where wanted", formatDecimal(0.4) === "0,40" && formatDecimal(1.005, 1) === "1,0" && plain(formatDecimal(0.7, 2, true)) === "+0,70" && plain(formatDecimal(-0.35, 2, true)) === "-0,35" && formatDecimal(0, 2, true) === "0,00");
  check("spans: in units of one's own", formatSpan(2.7 * HOUR, { minute: "{value} min", hour: "{value} h" }) === "2,7 h" && formatSpan(25 * 60_000, { minute: "{value} min", hour: "{value} h" }) === "25 min");
  check("spans: minutes, then hours", plain(formatSpan(25 * 60_000)) === "25 Min." && plain(formatSpan(3.5 * HOUR)) === "3,5 Std." && plain(formatSpan(-5)) === "0 Min.", [formatSpan(25 * 60_000), formatSpan(3.5 * HOUR)]);
}

if (failures.length) {
  console.error(`explain tests: ${failures.length} FAILED, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`explain tests: ${passed} checks passed`);

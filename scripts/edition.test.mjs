/**
 * Editions: composing the front page (`src/ui/editionLogic.ts`), deciding when a
 * new one is due, and remembering them (`src/app/EditionStore.ts`). Runs in Node
 * against the compiled output in public/dist (`npm test` builds first), with the
 * shipped public/config.json and an in-memory storage backend.
 *
 * Run: `npm test` (or `tsc && node scripts/edition.test.mjs`).
 */
import { readFileSync } from "node:fs";

// Day parts are local time; this zone has clock changes. Must precede any Date use.
process.env.TZ = "Europe/Berlin";

const B = "../public/dist";
const configFile = JSON.parse(readFileSync(new URL("../public/config.json", import.meta.url), "utf8"));
globalThis.__APP_CONFIG__ = structuredClone(configFile);
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
const { loadConfig, getConfig, DEFAULT_CONFIG } = await import(`${B}/config/Config.js`);
await loadConfig();
const E = await import(`${B}/ui/editionLogic.js`);
const { EditionStore } = await import(`${B}/app/EditionStore.js`);
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { SECTION_IDS } = await import(`${B}/domain/models.js`);
const { SUBJECT_ROOTS } = await import(`${B}/domain/taxonomy.js`);

let passed = 0;
const failures = [];
function check(name, cond, detail = "") {
  if (cond) passed++;
  else failures.push(detail === "" ? name : `${name} — ${detail}`);
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const K = getConfig().ui.edition;
const NOW = new Date(2026, 11, 22, 18, 0).getTime();
const ctx = (over = {}) => ({ now: NOW, ...over });

/** Deterministic PRNG so property tests are reproducible. */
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

const VIDEO = { kind: "file", src: "https://v.example/a.mp4", poster: null, width: 0, height: 0, durationSec: 0, provider: "", rule: "file" };
function item(id, over = {}) {
  const { ageH = 1, ...rest } = over;
  const outletDomain = rest.outletDomain ?? `o${id}.example`;
  return {
    canonicalUrl: `https://${outletDomain}/${id}`,
    postUrl: null,
    sharers: { [`s${id}`]: { favourites: 1, reblogs: 0, at: 0 } },
    sourcePostCreatedAt: new Date(NOW - ageH * HOUR).toISOString(),
    kind: "article",
    title: `Title ${id}`,
    description: "",
    imageUrl: "https://i.example/p.jpg",
    outletDomain,
    tags: [],
    topics: [],
    engagement: { favourites: 1, reblogs: 0 },
    popularity: 0.5,
    score: 0.5,
    interestSignal: 0,
    gatingTopic: null,
    read: false,
    ...rest,
  };
}
/** Some of them, in the order of the page. */
const SECTIONS = ["national", "world", "region", "business", "science", "culture", "sports"];
/** A pool like a real day's: every section, some without one, some videos, varied ages. */
function realPool(n, outlets, seed = 1, over = () => ({})) {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const pick = Math.floor(r() * (SECTIONS.length + 2));
    const p = 0.1 + 0.8 * r();
    return item(i, {
      outletDomain: `o${Math.floor(r() * outlets)}.example`,
      ...(SECTIONS[pick] ? { section: SECTIONS[pick] } : {}),
      popularity: p,
      score: p + (r() < 0.2 ? r() : 0),
      ageH: r() * 23,
      imageUrl: r() < 0.9 ? "https://i.example/p.jpg" : null,
      read: r() < 0.05,
      ...(r() < 0.1 ? { kind: "video", video: VIDEO } : {}),
      ...over(i),
    });
  });
}

const urlsOf = (stories) => stories.flatMap((s) => [s.leadUrl, ...s.memberUrls]);
const allOf = (b) => [...b.stories, ...b.overflow, ...b.rest];
const pageUrls = (e) => e.blocks.flatMap((b) => urlsOf(allOf(b)));
const block = (e, key) => e.blocks.find((b) => b.key === key);
const top = (e) => block(e, "briefing")?.stories.map((s) => s.leadUrl) ?? [];
const most = (values) => Math.max(0, ...Object.values(values.reduce((m, v) => ({ ...m, [v]: (m[v] ?? 0) + 1 }), {})));
const has = (e, cap) => e.relaxed.some((r) => r.cap === cap);
const compose = (pool, prev = null, c = ctx()) => E.compose(pool, prev, c);

// ---- config --------------------------------------------------------------------

check("config.json and DEFAULT_CONFIG agree on ui.edition",
  JSON.stringify(configFile.ui.edition) === JSON.stringify(DEFAULT_CONFIG.ui.edition));
check("every lead format pattern compiles", K.lead.formatPatterns.every((p) => new RegExp(p, "iu")));

// ---- determinism -----------------------------------------------------------------

{
  // Many ties on purpose: equal popularity, score and age.
  const pool = [...realPool(120, 8, 3), ...Array.from({ length: 40 }, (_, i) => item(`tie${i}`, { outletDomain: `t${i % 6}.example`, section: SECTIONS[i % 4] }))];
  const first = JSON.stringify(compose(pool));
  const r = rng(9);
  let same = true;
  for (let i = 0; i < 20; i++) same &&= JSON.stringify(compose(shuffled(pool, r))) === first;
  check("the same pool in any order gives the byte-identical edition", same);
  const prev = compose(pool, null, ctx({ now: NOW - HOUR }));
  const again = JSON.stringify(compose(pool, prev));
  check("…also with a previous edition", JSON.stringify(compose(shuffled(pool, r), prev)) === again);
  const frozen = JSON.stringify(pool);
  compose(pool, prev);
  check("composing leaves the pool untouched", JSON.stringify(pool) === frozen);
  const dup = { ...pool[0], sourcePostCreatedAt: new Date(NOW - 2 * HOUR).toISOString() };
  check("a duplicated address is one story, whichever copy comes first",
    JSON.stringify(compose([dup, ...pool])) === JSON.stringify(compose([...pool, dup])));
}

// ---- invariants over many pools ----------------------------------------------------

{
  let once = true, whole = true, atFirst = true, noEmpty = true, noRead = true, briefCaps = true, share = true, rows = true, order = true, headed = true, page = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const outlets = [1, 2, 3, 4, 6, 10, 20][seed % 7];
    const pool = realPool([4, 12, 40, 120, 300][seed % 5], outlets, seed);
    const by = new Map(pool.map((i) => [i.canonicalUrl, i]));
    const { edition: e, report } = E.composeWithReport(pool, null, ctx());
    const all = pageUrls(e);
    once &&= new Set(all).size === all.length;
    whole &&= report.unplaced === 0 && all.length === pool.filter((i) => !i.read).length;
    atFirst &&= e.blocks.every((b) => {
      const { shownSize } = b.kind === "more" ? K.more : b.kind === "videos" ? K.videos : K.section;
      const n = b.stories.length + b.overflow.length;
      return b.rest.length === 0 ? n < shownSize + K.restMin : n <= shownSize && b.rest.length >= K.restMin && ["section", "more"].includes(b.kind);
    });
    noEmpty &&= e.blocks.every((b) => b.stories.length > 0);
    noRead &&= all.every((u) => !by.get(u).read);
    const brief = top(e).map((u) => by.get(u));
    briefCaps &&= brief.length <= K.briefing.size;
    briefCaps &&= most(brief.map((i) => i.outletDomain)) <= K.briefing.perOutletMax || has(e, "briefing.perOutletMax");
    briefCaps &&= most(brief.filter((i) => i.section).map((i) => i.section)) <= K.briefing.perSectionMax || has(e, "briefing.perSectionMax");
    // Relaxed only to reach the minimum, never to fill the block.
    if (has(e, "briefing.perOutletMax")) briefCaps &&= brief.length <= K.briefing.minSize;
    const visible = E.visibleStories(e).map((s) => by.get(s.leadUrl).outletDomain);
    share &&= most(visible) <= K.outletShareMax * visible.length || has(e, "outletShareMax");
    const sections = e.blocks.filter((b) => b.kind === "section");
    headed &&= sections.length <= K.section.max && sections.every((b) => b.stories.length === K.section.rowSize);
    headed &&= sections.every((b) => allOf(b).every((s) => by.get(s.leadUrl).section === b.section && s.section === b.section));
    const ranks = sections.map((b) => SECTIONS.indexOf(b.section));
    order &&= ranks.every((v, i) => i === 0 || v > ranks[i - 1]);
    rows &&= sections.every((b) => most(b.stories.map((s) => by.get(s.leadUrl).outletDomain)) <= K.section.perOutletMax) || has(e, "section.perOutletMax");
    page = Math.max(page, visible.length);
  }
  check("no story is on the page twice", once);
  check("nothing falls off the page: every unread story of the pool can be reached", whole);
  check("each view shows so many at first; the others wait behind a line, never fewer than `restMin`, and never videos", atFirst);
  check("no block is empty", noEmpty);
  check("no read story enters", noRead);
  check("top block: size, outlet and section caps hold or are reported", briefCaps);
  check("one outlet stays within its share of the page, or it is reported", share);
  check("sections: at most `max`, a full row each, only their own stories", headed);
  check("sections keep the order of the page", order);
  check("section rows hold the per-outlet cap or report it", rows);
  check("a full page is about 40 stories", page >= 36 && page <= 42, String(page));

  // With enough outlets nothing needs relaxing.
  let strict = true;
  for (let seed = 1; seed <= 20; seed++) {
    const pool = realPool(300, 12, seed);
    const e = compose(pool);
    const by = new Map(pool.map((i) => [i.canonicalUrl, i]));
    const visible = E.visibleStories(e).map((s) => by.get(s.leadUrl).outletDomain);
    strict &&= !has(e, "outletShareMax") && most(visible) <= K.outletShareMax * visible.length;
    strict &&= !e.relaxed.some((r) => r.cap.startsWith("briefing."));
    strict &&= new Set(top(e).map((u) => by.get(u).section).filter(Boolean)).size >= K.briefing.minDistinctSections;
    strict &&= top(e).length === K.briefing.size;
  }
  check("a normal day (12 outlets, 300 stories) keeps every cap", strict);
}

// One loud outlet among several: it is held back while others can fill the page.
{
  const pool = [
    ...Array.from({ length: 150 }, (_, i) => item(`loud${i}`, { outletDomain: "loud.example", section: SECTIONS[i % 7], popularity: 0.99, score: 1.9 })),
    ...Array.from({ length: 60 }, (_, i) => item(`q${i}`, { outletDomain: `q${i % 6}.example`, section: SECTIONS[i % 7], popularity: 0.2, score: 0.2 })),
  ];
  const visible = E.visibleStories(compose(pool));
  const loud = visible.filter((s) => s.leadUrl.includes("loud.example")).length;
  check("a loud outlet gets at most a quarter of the page", loud <= visible.length / 4, `${loud} of ${visible.length}`);
}

// Few outlets: 25% is impossible for three, so an equal share applies.
{
  const e = compose(realPool(90, 3, 5));
  const relaxed = e.relaxed.find((r) => r.cap === "outletShareMax");
  check("three outlets: the share cap is relaxed to a third and reported",
    relaxed && relaxed.limit === K.outletShareMax && relaxed.actual < 0.45, JSON.stringify(e.relaxed));
  check("three outlets: still a page with sections", e.blocks.filter((b) => b.kind === "section").length >= 4);
}

// ---- importance and the lead ---------------------------------------------------------

{
  const imp = (members, c = ctx()) => E.importance(members, c);
  const base = item(1);
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  check("importance: older counts less", imp([item(1, { ageH: 8 })]) < imp([base]));
  check("importance: nothing is lost in the first hours, then it decays with the configured tau",
    near(imp([item(1, { ageH: K.briefing.freshMs / HOUR })]), imp([base])) &&
    near(imp([item(1, { ageH: 17 })]) / imp([base]), Math.exp((-17 * HOUR + K.briefing.freshMs) / K.briefing.recencyTauMs)));
  check("importance: more outlets count more", imp([base, item(2)]) > imp([base]));
  check("importance: the personal score doesn't matter", imp([{ ...base, score: 9 }]) === imp([base]));
  check("importance: popularity is a minority term — all of it is worth less than half a day",
    imp([{ ...base, popularity: 1 }]) - imp([{ ...base, popularity: 0 }]) < imp([base]) / 3 &&
    imp([item(1, { popularity: 1, ageH: 13 })]) < imp([item(1, { popularity: 0, ageH: 1 })]));
  const post = { ...base, sharers: { 1155: { favourites: 1, reblogs: 0, at: 0, acct: "tagesschau@ard.social" } } };
  check("importance: a primary source by domain or by account",
    imp([base], ctx({ primarySources: new Set(["o1.example"]) })) > imp([base]) &&
    imp([post], ctx({ primarySources: new Set(["tagesschau@ard.social"]) })) > imp([post]) &&
    imp([{ ...base, outletDomain: "sport.o1.example" }], ctx({ primarySources: new Set(["o1.example"]) })) > imp([base]) &&
    imp([post], ctx({ primarySources: new Set(["ndr@a.example"]) })) === imp([post]));
  check("importance: a date from the future or none at all is no advantage",
    imp([item(1, { ageH: -5 })]) <= imp([item(1, { ageH: 0 })]) && imp([{ ...base, sourcePostCreatedAt: "?" }]) < imp([base]));
}
{
  const plain = item("plain", { section: "world", popularity: 0.1, ageH: 6 });
  const best = (over, c = ctx()) => compose([item("star", { section: "national", popularity: 0.95, ...over }), plain, item("x", { ageH: 9 })], null, c);
  const star = "https://ostar.example/star";
  check("the most important eligible story leads", best({}).lead === star && top(best({}))[0] === star);
  const loses = (name, over, c) => {
    const e = best(over, c);
    check(`lead: not ${name}`, e.lead === plain.canonicalUrl && top(e)[0] === plain.canonicalUrl, String(e.lead));
  };
  loses("without a picture", { imageUrl: null });
  loses("older than maxAgeMs", { ageH: K.lead.maxAgeMs / HOUR + 0.1, popularity: 1, sharers: Object.fromEntries(Array.from({ length: 9e3 }, (_, i) => [i, {}])) });
  loses("from sport", { section: "sports" });
  loses("without a section", { section: undefined });
  loses("already read", { read: true });
  loses("an opinion piece", { flags: { opinion: true } });
  loses("satire", { flags: { satire: true } });
  loses("behind a paywall", { flags: { paywalled: true } });
  loses("a live blog, whatever it is called", { flags: { live: true }, title: "Hochwasser an der Elbe" });
  check("…which may be in the top block all the same", top(best({ flags: { live: true } })).includes(star));
  loses("dated next year", { sourcePostCreatedAt: new Date(NOW + 365 * 24 * HOUR).toISOString() });
  for (const title of ["Die Lage in Gaza bleibt angespannt", "Tagesschau-Sprecherin hört auf", "Die Lage am Arbeitsmarkt"]) {
    check(`lead: "${title}" is a story`, best({ title }).lead === star);
  }
  for (const title of ["tagesschau in 100 Sekunden", "Liveblog Nahost: Lage angespannt", "+++ Newsticker +++", "Die Lage am Morgen", "F.A.Z. Podcast für Deutschland: Papst Leo"]) {
    loses(`"${title}"`, { title });
  }
  check("a video's poster counts as the picture", best({ imageUrl: null, kind: "video", video: { ...VIDEO, poster: "https://i.example/v.jpg" } }).lead === star);
  check("section and flags can come from accessors instead of the item",
    best({ section: undefined }, ctx({ sectionOf: () => "world" })).lead === star &&
    best({}, ctx({ flagsOf: (i) => (i.canonicalUrl === star ? { opinion: true } : undefined) })).lead === plain.canonicalUrl);
  check("a primary source beats a somewhat more popular story",
    best({ ageH: 1 }, ctx({ now: NOW, primarySources: new Set() })).lead === star &&
    compose([item("pop", { section: "world", popularity: 0.95 }), item("prim", { section: "world", popularity: 0.3 })], null,
      ctx({ primarySources: new Set(["oprim.example"]) })).lead === "https://oprim.example/prim");

  const none = compose([item(1, { section: "sports", popularity: 0.9 }), item(2, { section: "culture", popularity: 0.5 }), item(3, { popularity: 0.1 })]);
  check("none of the usual sections: another one's story leads, not the sport", none.lead === "https://o2.example/2" && top(none).length === 3, none.lead);
  const nobody = compose([item(1, { section: "sports" }), item(2, { imageUrl: null })]);
  check("nobody may lead: a top block without one", nobody.lead === null && top(nobody).length === 2);
  const flagged = compose(["opinion", "satire", "paywalled"].map((f, i) => item(i, { section: "world", flags: { [f]: true } })));
  check("flagged stories stay out of the top block but not off the page", top(flagged).length === 0 && pageUrls(flagged).length === 3);
}

// Clusters: injected, made safe, first in line for the lead.
{
  const items = [
    item("solo", { section: "world", popularity: 0.9 }),
    item("a", { section: "world", popularity: 0.2 }),
    item("b", { section: "world", popularity: 0.2 }),
    item("c", { section: "sports" }),
  ];
  const [solo, a, b, c] = items.map((i) => i.canonicalUrl);
  const cluster = () => [{ leadUrl: a, memberUrls: [b, "https://gone.example/", solo] }, { leadUrl: b, memberUrls: [c] }];
  const e = compose(items, null, ctx({ cluster }));
  check("a clusterer's unknown and repeated addresses are dropped, nothing is lost",
    pageUrls(e).length === 4 && new Set(pageUrls(e)).size === 4);
  check("what two newsrooms report leads before what matters more by everything else", compose(items, null, ctx({ cluster: () => [{ leadUrl: a, memberUrls: [b] }] })).lead === a);
  const read = compose([items[0], items[1], { ...items[2], read: true }], null, ctx({ cluster: () => [{ leadUrl: a, memberUrls: [b] }] }));
  check("a cluster with a read article is a read story", !pageUrls(read).includes(a));

  const same = (x, y) => [x, y].every((i) => /\/(solo|a)$/.test(i.canonicalUrl));
  const guarded = compose(items, null, ctx({ sameStory: same }));
  check("the same story never appears twice in the top block",
    top(guarded).filter((u) => u === solo || u === a).length === 1 && pageUrls(guarded).length === 4);
}

// ---- what enters at all ------------------------------------------------------------------

{
  const maxAge = getConfig().cache.maxItemAgeMs / HOUR;
  const pool = [
    item("ok", { section: "world" }),
    item("old", { ageH: maxAge + 1 }),
    item("hidden", { interestSignal: -1 }),
    item("blocked", { outletDomain: "blocked.example" }),
    item("read", { read: true }),
  ];
  const e = compose(pool, null, ctx({ excluded: (i) => i.outletDomain === "blocked.example" }));
  check("expired, hidden, excluded and read stories never enter", pageUrls(e).join() === pool[0].canonicalUrl);
  check("an empty pool gives an edition without blocks", compose([]).blocks.length === 0 && compose([]).lead === null);
}

// ---- thin pools ----------------------------------------------------------------------------

{
  const five = compose(Array.from({ length: 5 }, (_, i) => item(i, { section: SECTIONS[i], outletDomain: `o${i % 3}.example` })));
  check("five stories at six in the morning: just a short top block",
    five.blocks.map((b) => `${b.key}:${b.stories.length}`).join() === "briefing:5", JSON.stringify(five.blocks.map((b) => b.key)));

  const untagged = compose(Array.from({ length: 60 }, (_, i) => item(i, { outletDomain: `o${i % 9}.example` })));
  check("nothing has a section: top block + more news, and the most important one leads",
    untagged.blocks.map((b) => b.key).join() === "briefing,more" && untagged.lead === top(untagged)[0] && block(untagged, "more").overflow.length > 0);

  const one = compose(Array.from({ length: 12 }, (_, i) => item(i, { outletDomain: "only.example" })));
  check("one outlet: the top block stops at its minimum, the rest is more news",
    one.blocks.map((b) => b.key).join() === "briefing,more" && top(one).length === K.briefing.minSize &&
    has(one, "briefing.perOutletMax") && has(one, "outletShareMax"));

  const two = compose([0, 1].flatMap((n) => [item(`s${n}`, { section: "sports" })]).concat(Array.from({ length: 20 }, (_, i) => item(i, { section: "world", outletDomain: `o${i % 7}.example` }))));
  check("a section below minStories gets no heading; its stories aren't lost",
    !block(two, "section:sports") && ["s0", "s1"].every((id) => pageUrls(two).some((u) => u.endsWith(`/${id}`))));
}

// ---- which sections an edition has ---------------------------------------------------------------

{
  /** So many stories of each section, by ever other outlets, and a full overview that takes none of them. `tag`: of another edition. */
  const day = (sizes, over = {}, tag = "top") => [
    ...Array.from({ length: K.briefing.size }, (_, i) => item(`${tag}${i}`, { popularity: 1, sharers: Object.fromEntries(Array.from({ length: 50 }, (_, n) => [`t${i}-${n}`, {}])), section: ["national", "world", "politics"][i % 3] })),
    ...Object.entries(sizes).flatMap(([s, n]) => Array.from({ length: n }, (_, i) => item(`${s}-${i}`.replace(/[^\w-]/g, "_"), { ...(s === "none" ? {} : { section: s }), popularity: 0.1, score: 0.1 + i / 100, ageH: 7, ...over }))),
  ];
  const shown = (e) => e.blocks.filter((b) => b.kind === "section").map((b) => b.section);
  const tabs = (sizes, before = null) => shown(compose(day(sizes), before && compose(day(before, {}, "then"), null, ctx({ now: NOW - HOUR })))).join();
  const inMore = (e, name) => urlsOf(block(e, "more") ? allOf(block(e, "more")) : []).some((u) => u.includes(`/${name}-`));
  const byTopics = { filed: { by: "topics" } };

  check("every subject of the topic tree can be a section, politics and the like can't", SECTION_IDS.join() === ["national", "world", "region", ...SUBJECT_ROOTS].join() && SUBJECT_ROOTS.length === 11 && !SECTION_IDS.includes("politics"));
  const { subjectMinStories: least, subjectKeepStories: keep, minStories, max } = K.section;
  check("the numbers: four stories for a subject, three to stay, eight sections", least === 4 && keep === 3 && max === 8 && minStories === 3);
  const frame = { national: 9, world: 9 };
  check("four stories make a subject a section", tabs({ ...frame, health: least }) === "national,world,health", tabs({ ...frame, health: least }));
  check("…three don't, and they are among the rest", tabs({ ...frame, health: least - 1 }) === "national,world" && inMore(compose(day({ ...frame, health: least - 1 })), "health"));
  check("…unless it was there in the edition before", tabs({ ...frame, health: keep }, { ...frame, health: 5 }) === "national,world,health");
  check("…two are too few even then", tabs({ ...frame, health: keep - 1 }, { ...frame, health: 5 }) === "national,world");
  check("…nor does it help that another one was there", tabs({ ...frame, health: keep }, { ...frame, culture: 5 }) === "national,world");
  check("home, world and the region stand with three, as ever", tabs({ national: 3, world: 3, region: 3 }) === "national,world,region" && tabs({ ...frame, region: 2 }) === "national,world");
  check("stories on the overview don't count for it", !shown(compose(Array.from({ length: least }, (_, i) => item(`only${i}`, { section: "health", popularity: 0.9 })))).includes("health"));

  // More subjects than room.
  const many = { business: 9, technology: 8, science: 7, health: 6, environment: 5, culture: 12, Religion: 4, sports: 20 };
  check("too many: the largest stay, in the order of the page", tabs({ ...frame, ...many }) === "national,world,business,technology,science,health,culture,sports", tabs({ ...frame, ...many }));
  check("…the region comes on top", tabs({ ...frame, region: 3, ...many }) === "national,world,region,business,technology,science,health,culture,sports");
  check("…without foreign news there is room for one more", tabs({ national: 9, ...many }) === "national,business,technology,science,health,environment,culture,sports");
  const left = compose(day({ ...frame, ...many }));
  check("…what got none is where its publisher puts it: environment under science, religion under culture", !block(left, "more") && [["environment", "science", 5], ["Religion", "culture", 4]].every(([s, to, n]) => allOf(block(left, `section:${to}`)).filter((x) => x.leadUrl.includes(`/${s}-`) && x.section === to).length === n), left.blocks.map((b) => b.key));
  const unfiled = compose(day({ ...frame, ...many }, byTopics));
  check("…or among the rest, if only its topics said so", inMore(unfiled, "environment") && inMore(unfiled, "Religion") && !inMore(unfiled, "health"));
  check("as many for two: the one that was there stays", tabs({ ...frame, ...many, environment: 6 }) === "national,world,business,technology,science,health,culture,sports" && tabs({ ...frame, ...many, environment: 6 }, { ...frame, ...many, health: 0, environment: 6 }) === "national,world,business,technology,science,environment,culture,sports");
  check("never sorted by size: a day of sport and a day without have the same order", tabs({ ...frame, sports: 40, business: 4 }) === "national,world,business,sports");
  check("a root nobody looks for under its own name is no section, however many stories say so", tabs({ ...frame, politics: 30 }) === "national,world");
  const e = compose(day({ ...frame, ...many }));
  check("each story says where it stands; among the rest, where it would", unfiled.blocks.flatMap(allOf).filter((s) => s.leadUrl.includes("/Religion-")).every((s) => s.section === "Religion") && block(compose(day({ none: 5 })), "more").stories.some((s) => !("section" in s)));

  // ---- a story keeps the section its publisher gave it
  const work = "Arbeit (Sozialwissenschaften)", workUrl = "/Arbeit__Sozialwissenschaften_-";
  const strike = compose(day({ ...frame, business: 5, [work]: 2 }));
  check("a strike filed under business stays there when work has no section", shown(strike).join() === "national,world,business" && allOf(block(strike, "section:business")).filter((s) => s.leadUrl.includes(workUrl) && s.section === "business").length === 2 && !block(strike, "more"), strike.blocks.map((b) => b.key));
  check("…has one of its own when there are enough", tabs({ ...frame, business: 5, [work]: 4 }) === `national,world,business,${work}`);
  check("…and may be what business lacked", tabs({ ...frame, business: 2, [work]: 2 }) === "national,world,business" && tabs({ ...frame, business: 2 }) === "national,world");
  check("…but not with topics alone: nobody called it business", shown(compose(day({ ...frame, business: 2, [work]: 2 }, byTopics))).join() === "national,world");
  check("no section for the whole rubric either: among the rest", inMore(compose(day({ ...frame, business: 1, [work]: 2 })), "Arbeit__Sozialwissenschaften_"));
  const pairOf = (x, y, pool) => { const [a, b] = [item("pa", { ageH: 7, popularity: 0.1, flags: { paywalled: true }, ...x }), item("pb", { ageH: 7, popularity: 0.1, flags: { paywalled: true }, ...y })]; return compose([...pool, a, b], null, ctx({ cluster: () => [{ leadUrl: a.canonicalUrl, memberUrls: [b.canonicalUrl] }] })); };
  const where = (e) => e.blocks.find((b) => b.kind !== "briefing" && allOf(b).some((s) => s.leadUrl.endsWith("/pa")))?.key;
  check("reported by two, filed differently: where the other one puts it, if the first one's section is missing", where(pairOf({ section: "health" }, { section: "world" }, day(frame))) === "section:world" && where(pairOf({ section: "health" }, { section: "world" }, day({ ...frame, science: 5 }))) === "section:science");
  const above = compose([...day({ ...frame, business: 5 }), item("strike", { section: work, popularity: 1, sharers: Object.fromEntries(Array.from({ length: 90 }, (_, n) => [`w${n}`, {}])) })]);
  check("a story on the overview says the section it would stand in, too", block(above, "briefing").stories.find((s) => s.leadUrl.endsWith("/strike"))?.section === "business", block(above, "briefing").stories);

  // ---- from the region: the event, not where one outlet files it
  const near = (over) => ({ section: "region", filed: { section: "national", country: "DE" }, regional: { by: "address", place: "bayern", ...over } });
  const region = (x, y) => where(pairOf(x, y, day({ ...frame, region: 5, business: 5 })));
  const home = { country: "DE" };
  const regionAt = (x, y) => { const pool = day({ ...frame, region: 5, business: 5 }), [a, b] = [item("pa", { ageH: 7, popularity: 0.1, flags: { paywalled: true }, ...x }), item("pb", { ageH: 7, popularity: 0.1, flags: { paywalled: true }, ...y })]; return where(compose([...pool, a, b], null, ctx({ ...home, cluster: () => [{ leadUrl: a.canonicalUrl, memberUrls: [b.canonicalUrl] }] }))); };
  check("one outlet has it under its region, no report names a place there: not regional", regionAt({}, near({ filedOnly: true })) === "section:national" && regionAt({ section: "business" }, near({ filedOnly: true })) === "section:business");
  check("…it is if a report names one", region({}, near()) === "section:region" && region({}, near({ by: "title" })) === "section:region");
  check("…or if most outlets have it there", region(near({ filedOnly: true }), near({ filedOnly: true })) === "section:region" && where(compose([...day({ ...frame, region: 5 }), item("pa", { ageH: 7, popularity: 0.1, flags: { paywalled: true }, ...near({ filedOnly: true }) })])) === "section:region");

  // ---- the rest
  const full = day({ national: 40, world: 6, none: 2 });
  const f = compose(full), rest = block(f, "more");
  check("what a full section has no room for isn't among the rest", allOf(rest).length === 2 && rest.stories.every((s) => s.leadUrl.includes("/none-")), rest);
  check("…and where everything has a section there is no rest", !block(compose(day({ national: 40, world: 6 })), "more"));
  const nation = block(f, "section:national"), score = new Map(full.map((i) => [i.canonicalUrl, i.score]));
  check("…it waits in its own section, the best first", nation.stories.length + nation.overflow.length === K.section.shownSize && nation.rest.length === 40 - K.section.shownSize && nation.rest.every((s, i, l) => i === 0 || score.get(l[i - 1].leadUrl) >= score.get(s.leadUrl)), nation.rest.length);
  const almost = (n) => block(compose(day({ national: K.section.shownSize + n, world: 6 })), "section:national");
  check("one or two more are simply shown", almost(K.restMin - 1).rest.length === 0 && almost(K.restMin - 1).overflow.length === K.section.shownSize - K.section.rowSize + K.restMin - 1 && almost(K.restMin).rest.length === K.restMin);
  const crowded = compose(day({ ...frame, none: 60 }));
  check("the rest has a rest of its own", block(crowded, "more").stories.length + block(crowded, "more").overflow.length === K.more.shownSize && block(crowded, "more").rest.length === 60 - K.more.shownSize);
  // One outlet writes about sport, and has filled its share of the page with other things.
  const loud = compose([...day({}), ...["national", "world", "business", "sports"].flatMap((s) => Array.from({ length: 6 }, (_, i) => item(`${s}${i}`, { section: s, outletDomain: "loud.example", popularity: 0.1, score: 0.1, ageH: 7 })))]);
  check("a section doesn't go because its only outlet has its places elsewhere", shown(loud).join() === "national,world,business,sports" && loud.blocks.filter((b) => b.kind === "section").every((b) => b.stories.length === K.section.rowSize) && has(loud, "outletShareMax"), loud.blocks.map((b) => [b.key, b.stories.length]));
  // One outlet writes most of what belongs nowhere: its stories stand beside the others', not instead of them.
  const wordy = [...day({ ...frame, none: 8 }), ...Array.from({ length: 40 }, (_, i) => item(`wordy${i}`, { outletDomain: "wordy.example", popularity: 0.1, score: 0.9, ageH: 7 }))];
  const mixed = block(compose(wordy), "more"), atFirst = [...mixed.stories, ...mixed.overflow], ofIt = (l) => l.filter((s) => s.leadUrl.includes("wordy.example")).length;
  check("the rest: no more of one outlet at first than in any other section", ofIt(mixed.stories) <= K.more.perOutletMax && ofIt(atFirst) <= 2 * K.more.perOutletMax && K.more.perOutletMax === K.section.perOutletMax, [ofIt(mixed.stories), ofIt(atFirst)]);
  check("…all others are there, and the rest of it is behind the line", atFirst.length - ofIt(atFirst) === 8 && ofIt(mixed.rest) === 40 - ofIt(atFirst), atFirst.length);
  const alone = block(compose([...day(frame), ...wordy.slice(-40)]), "more");
  check("…with nobody else there it has a row and as many below, like a section", alone.stories.length + alone.overflow.length === 2 * K.section.rowSize && alone.rest.length === 40 - 2 * K.section.rowSize, [alone.stories.length, alone.overflow.length, alone.rest.length]);
  const strong = day({ ...frame, none: 6 }, { ageH: 1, popularity: 0.5 });
  check("the rest has a big picture, by the rule of the sections", block(compose(strong), "more").lead === block(compose(strong), "more").stories[0].leadUrl);
  check("…none if nothing is strong enough", block(compose(day({ ...frame, none: 6 }, { ageH: 20 })), "more").lead === null);
  check("…a joke is none, nor a column", block(compose(strong.map((i) => (i.canonicalUrl.includes("/none-") ? { ...i, flags: { satire: true } } : i))), "more").lead === null && block(compose(strong.map((i) => (i.canonicalUrl.includes("/none-") ? { ...i, flags: { opinion: true } } : i))), "more").lead === null);
}

// ---- no news of the day ------------------------------------------------------------------------------

{
  const DAY = 24 * HOUR, out = (days) => new Date(NOW - days * DAY).toISOString();
  const crowd = Array.from({ length: 30 }, (_, i) => item(`n${i}`, { section: ["national", "world", "culture"][i % 3], ageH: 2 + i / 10, popularity: 0.4, score: 0.4 }));
  const rest = Array.from({ length: 4 }, (_, i) => item(`r${i}`, { popularity: 0.1, score: 0.1, ageH: 9 }));
  // Shared by everybody, minutes ago — and five years old.
  const loud = { popularity: 1, score: 2, ageH: 0.1, sharers: Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`x${i}`, {}])) };
  const atFirst = (e) => e.blocks.flatMap((b) => [...b.stories, ...b.overflow]).map((s) => s.leadUrl), behind = (e) => e.blocks.flatMap((b) => b.rest).map((s) => s.leadUrl);
  const old = item("old", { ...loud, section: "culture", publishedAt: out(5 * 365) }), lost = item("lost", { ...loud, publishedAt: out(272) });
  const e = compose([...crowd, ...rest, old, lost]);
  check("old: a week is the limit", K.oldAfterMs === 7 * DAY);
  check("old: such an article is nowhere at first, however fresh and popular its post", ![old, lost].some((i) => atFirst(e).includes(i.canonicalUrl)));
  check("…it waits behind the line of its section, one alone, too", behind(e).includes(old.canonicalUrl) && block(e, "section:culture").rest.some((s) => s.leadUrl === old.canonicalUrl) && block(e, "more").rest.length === 1 && block(e, "more").rest[0].leadUrl === lost.canonicalUrl, e.blocks.map((b) => [b.key, b.rest.length]));
  const almost = compose([...crowd, item("almost", { ...loud, section: "culture", publishedAt: out(6.9) })]);
  check("…six days are no such age", atFirst(almost).some((u) => u.endsWith("/almost")));
  check("…without a date of its own it is as old as the post", atFirst(compose([...crowd, item("undated", { ...loud, section: "culture" })])).some((u) => u.endsWith("/undated")));
  const many = Array.from({ length: 5 }, (_, i) => item(`old${i}`, { section: "culture", publishedAt: out(100 + i), popularity: 0.1, score: 0.1 }));
  const found = block(compose([...crowd, ...many, old]), "section:culture").rest.map((s) => s.leadUrl);
  check("…of several the one that many share is the first, not the youngest", found.filter((u) => u.includes("old"))[0] === old.canonicalUrl, found);
  check("…they go on with no story read, and are not in the hashtags' row", (() => {
    const c = compose([...crowd, old, item("tagged", { ...loud, viaTag: "T", publishedAt: out(40) })], null, ctx({ followUpOf: () => "read before" }));
    return !block(c, "continuity")?.stories.some((s) => s.leadUrl === old.canonicalUrl) && !block(c, "topics");
  })());
  check("…nor kept on the overview", !top(compose([...crowd, old], { ...compose([...crowd, item("old", { ...loud, section: "culture" })]) })).includes(old.canonicalUrl));
  const only = compose([...Array.from({ length: 7 }, (_, i) => item(`w${i}`, { section: ["national", "world", "culture"][i % 3], popularity: 1 })), lost]);
  check("with nothing else in the last section it stands there: a line can't stand alone", block(only, "more")?.stories[0].leadUrl === lost.canonicalUrl && block(only, "more").lead === null, only.blocks.map((b) => b.key));
  const four = (n) => compose([...crowd, ...Array.from({ length: n }, (_, i) => item(`h${i}`, { section: "health", popularity: 0.1, score: 0.1, ageH: 7 })), ...Array.from({ length: 4 - n }, (_, i) => item(`o${i}`, { section: "health", publishedAt: out(30) }))]);
  check("a subject may count one for its fourth story, never for its first row", block(four(3), "section:health")?.stories.length === 3 && block(four(3), "section:health").rest.length === 1 && !block(four(2), "section:health"), four(3).blocks.map((b) => b.key));
  const clips = (over) => compose([...crowd, ...rest, ...[0, 1].map((i) => item(`v${i}`, { kind: "video", video: VIDEO, popularity: 0.1, score: 0.1, ageH: 9 })), item("clip", { ...loud, kind: "video", video: VIDEO, ...over })]);
  for (const [name, over] of [["an old video", { publishedAt: out(60) }], ["an outlet's plea for support", { flags: { form: "plea" } }]]) {
    const c = clips(over);
    check(`${name} isn't among the videos, nor anywhere at first, but there`, block(c, "videos").stories.length === 2 && !atFirst(c).some((u) => u.endsWith("/clip")) && behind(c).some((u) => u.endsWith("/clip")), c.blocks.map((b) => [b.key, b.stories.length, b.rest.length]));
  }
  check("(a video like the others is the first of them)", block(clips({}), "videos")?.stories[0].leadUrl.endsWith("/clip") || top(clips({})).some((u) => u.endsWith("/clip")));
}

// ---- local papers in the section of the country -----------------------------------------------------------

{
  const filed = { section: "national", country: "DE", by: "local" };
  const home = Array.from({ length: 24 }, (_, i) => item(`h${i}`, { section: "national", popularity: 0.5, score: 0.5, ageH: 2 + i / 2 }));
  const world = Array.from({ length: 9 }, (_, i) => item(`w${i}`, { section: "world", popularity: 0.9, score: 0.9 }));
  const village = Array.from({ length: 20 }, (_, i) => item(`v${i}`, { section: "national", filed, outletDomain: `paper${i % 5}.example`, popularity: 0.5, score: 0.5, ageH: 2 + i / 2 }));
  const e = compose([...home, ...world, ...village]), section = block(e, "section:national"), isLocal = (s) => s.leadUrl.includes("paper");
  check("local stories don't crowd out the news of the country: as good and as fresh, none is in its first row", !section.stories.some(isLocal) && section.lead !== null && !isLocal({ leadUrl: section.lead }), section.stories.map((s) => s.leadUrl));
  check("…they are there, behind the others", allOf(section).filter(isLocal).length + top(e).filter((u) => u.includes("paper")).length === 20);
  const hit = compose([...home, ...world, ...village.slice(1), item("hit", { section: "national", filed, popularity: 0.1, score: 1.9, ageH: 2 })]);
  check("…one that many share or the user likes comes forward all the same", [...block(hit, "section:national").stories, ...block(hit, "section:national").overflow].some((s) => s.leadUrl.endsWith("/hit")));
}

// Section order: fixed, whatever the user likes.
{
  const pool = SECTIONS.flatMap((s, i) => Array.from({ length: 8 }, (_, j) => item(`${s}${j}`, { section: s, outletDomain: `o${(i + j) % 9}.example`, score: i / 10 })));
  check("section order ignores scores", compose(pool).blocks.filter((b) => b.kind === "section").map((b) => b.section).join() === SECTIONS.join());
}

// ---- videos ----------------------------------------------------------------------------------

{
  const base = Array.from({ length: 40 }, (_, i) => item(i, { section: SECTIONS[i % 7], outletDomain: `o${i % 9}.example` }));
  const clips = (n, over = {}) => Array.from({ length: n }, (_, i) => item(`v${i}`, { kind: "video", video: VIDEO, section: "culture", outletDomain: `v${i}.example`, ageH: 5, ...over }));
  const e = compose([...base, ...clips(8)]);
  const v = block(e, "videos");
  check("videos: a row and what fits below it; no line behind which others wait", v.stories.length === K.videos.size && v.stories.length + v.overflow.length <= K.videos.shownSize && v.rest.length === 0);
  const flood = compose([...base, ...clips(30)]);
  check("…those that don't fit are stories of their sections", allOf(block(flood, "videos")).length === K.videos.shownSize && allOf(block(flood, "section:culture")).filter((s) => /\/v\d+$/.test(s.leadUrl)).length + top(flood).filter((u) => /\/v\d+$/.test(u)).length === 30 - K.videos.shownSize);
  check("videos sit after the second section", e.blocks.indexOf(v) === 1 + K.videos.afterSection);
  check("a single video gets no block and stays an ordinary story", !block(compose([...base, ...clips(1)]), "videos") && pageUrls(compose([...base, ...clips(1)])).some((u) => u.endsWith("/v0")));
  check("silent loops aren't videos to watch", !block(compose([...base, ...clips(8, { video: { ...VIDEO, loop: true } })]), "videos"));
  const led = compose([...base, ...clips(6, { section: "world", popularity: 1, ageH: 0 })]);
  check("a video may lead, and isn't repeated among the videos", led.lead.endsWith("/v0") && !urlsOf(block(led, "videos").stories).includes(led.lead));
}

// ---- carry-over -------------------------------------------------------------------------------

{
  const first = Array.from({ length: 7 }, (_, i) => item(`old${i}`, { section: SECTIONS[i % 4], popularity: 0.9, ageH: 2 }));
  const prev = compose(first, null, ctx({ now: NOW - HOUR }));
  const fresh = Array.from({ length: 20 }, (_, i) => item(`new${i}`, { section: SECTIONS[i % 7], popularity: 0.3, ageH: 0.5 }));
  const next = compose([...first, ...fresh], prev);
  const kept = block(next, "briefing").stories.filter((s) => s.leadUrl.includes("/old"));
  check("at most carryOverMax top stories stay", kept.length === K.carryOverMax, String(kept.length));
  check("…marked with the edition they come from", kept.every((s) => s.carriedFrom === NOW - HOUR) &&
    block(next, "briefing").stories.every((s) => s.leadUrl.includes("/old") || s.carriedFrom === undefined));
  const third = compose([...first, ...fresh], next, ctx({ now: NOW + MIN }));
  check("…which is kept when they stay again", block(third, "briefing").stories.some((s) => s.carriedFrom === NOW - HOUR));
  const readAll = first.map((i) => ({ ...i, read: true }));
  check("read ones don't stay", !pageUrls(compose([...readAll, ...fresh], prev)).some((u) => u.includes("/old")));
  const faded = compose([...first.map((i) => ({ ...i, sourcePostCreatedAt: new Date(NOW - 20 * HOUR).toISOString() })), ...fresh], prev);
  check("ones that no longer rank don't stay", !top(faded).some((u) => u.includes("/old")));
  const again = compose(first, prev);
  check("nothing new: the top block falls back to the old stories and says so",
    top(again).length >= K.briefing.minSize && has(again, "carryOverMax"));
}

// ---- what a new edition would bring --------------------------------------------------------------

{
  const r = rng(77);
  let consistent = true, unchanged = true;
  for (let seed = 1; seed <= 25; seed++) {
    const pool = realPool(80, 7, seed);
    const current = compose(pool, null, ctx({ now: NOW - HOUR }));
    const before = JSON.stringify(current);
    const later = [...pool, ...realPool(Math.floor(r() * 20), 7, seed + 500, (i) => ({ canonicalUrl: `https://late.example/${i}`, ageH: r() }))];
    const preview = E.previewUpdate(later, current, ctx());
    const next = compose(later, current);
    const placed = next.blocks.filter((b) => b.kind === "briefing" || b.kind === "section").flatMap((b) => urlsOf(b.stories));
    const expected = placed.filter((u) => u.startsWith("https://late.example/"));
    consistent &&= expected.join() === preview.newUrls.join() && E.qualifyingCount(later, current, ctx()) === expected.length;
    consistent &&= (preview.newLead?.url ?? current.lead) === next.lead;
    unchanged &&= JSON.stringify(current) === before;
  }
  check("previewUpdate counts exactly the arrivals the next edition would place", consistent);
  check("…and leaves the current edition alone", unchanged);

  const pool = realPool(80, 7, 4);
  const current = compose(pool, null, ctx({ now: NOW - HOUR }));
  check("nothing arrived: nothing new", E.qualifyingCount(pool, current, ctx()) === 0);
  const read = pool.map((i) => (top(current).includes(i.canonicalUrl) ? { ...i, read: true } : i));
  check("reading the top block doesn't make old stories new", E.qualifyingCount(read, current, ctx()) === 0);
  const older = item("older", { section: "world", popularity: 1, ageH: 0, backfilledAt: NOW });
  check("a \"load older\" story isn't new", E.qualifyingCount([...pool, older], current, ctx()) === 0);
  const scoop = item("scoop", { section: "world", popularity: 1, ageH: 0, title: "Big news" });
  const p = E.previewUpdate([...pool, scoop], current, ctx());
  check("a new lead is named", p.newLead?.title === "Big news" && p.newLead.isNew && p.newUrls.includes(scoop.canonicalUrl));
  check("without an edition everything on it is new", E.qualifyingCount(pool, null, ctx()) > 0);

  // The lead's story gains an article that leads it from now on: no new lead.
  const lead = item("lead", { section: "world", popularity: 1, ageH: 0 });
  const main = item("main", { section: "world", popularity: 1, ageH: 0 });
  const cluster = () => [{ leadUrl: main.canonicalUrl, memberUrls: [lead.canonicalUrl] }];
  const before = compose([...pool, lead], null, ctx({ now: NOW - HOUR }));
  const joined = E.previewUpdate([...pool, lead, main], before, ctx({ cluster }));
  check("another article on the lead's story is no new lead", before.lead === lead.canonicalUrl && joined.newLead === null && !joined.newUrls.includes(main.canonicalUrl), JSON.stringify(joined));
}

// ---- parts of the day ---------------------------------------------------------------------------------

{
  const at = (h, m = 0, d = 22, mo = 11, y = 2026) => new Date(y, mo, d, h, m);
  const parts = [[4, 59, "evening"], [5, 0, "morning"], [10, 59, "morning"], [11, 0, "midday"], [16, 59, "midday"], [17, 0, "evening"], [23, 59, "evening"], [0, 0, "evening"]];
  for (const [h, m, want] of parts) check(`daypart ${h}:${m} is ${want}`, E.daypartOf(at(h, m)) === want && compose([], null, ctx({ now: at(h, m).getTime() })).daypart === want);
  const start = (d) => E.daypartStart(d.getTime());
  check("the evening began yesterday until five", start(at(2)) === at(17, 0, 21).getTime() && start(at(4, 59)) === at(17, 0, 21).getTime());
  check("a part begins on the minute", start(at(5)) === at(5).getTime());
  check("across a new year", start(at(1, 0, 1, 0, 2027)) === at(17, 0, 31, 11, 2026).getTime());
  // 25 Oct 2026, 03:00 → 02:00 and 28 Mar 2027, 02:00 → 03:00.
  check("on the night the clocks go back", start(at(4, 0, 25, 9)) === at(17, 0, 24, 9).getTime() && start(at(6, 0, 25, 9)) === at(5, 0, 25, 9).getTime());
  check("…and forward", start(at(4, 0, 28, 2, 2027)) === at(17, 0, 27, 2, 2027).getTime() && E.daypartOf(at(5, 0, 28, 2, 2027)) === "morning");
  const day = (a, b) => E.editionDay(a.getTime(), b.getTime());
  check("editionDay: the evening edition of 1 a.m. is yesterday evening's at breakfast", day(at(1), at(7)) === "yesterday" && day(at(1), at(2)) === "today");
  check("editionDay: today, yesterday, older", day(at(8), at(18)) === "today" && day(at(18, 0, 21), at(8)) === "yesterday" && day(at(18, 0, 20), at(8)) === "older");
  check("editionDay: across a clock change", day(at(18, 0, 24, 9), at(8, 0, 25, 9)) === "yesterday" && day(at(18, 0, 27, 2, 2027), at(8, 0, 28, 2, 2027)) === "yesterday");
}

// ---- when to compose ------------------------------------------------------------------------------------

{
  const t = (h, m = 0, d = 22) => new Date(2026, 11, d, h, m).getTime();
  const decide = ({ now, composed, awayMin, fetchedMin = 5, n = 5, online = true }) => {
    const d = E.decideEdition({
      now,
      edition: composed === null ? null : { composedAt: composed },
      lastSeenAt: awayMin === null ? null : now - awayMin * MIN,
      lastRefreshAt: fetchedMin === null ? null : now - fetchedMin * MIN,
      online,
      qualifying: () => n,
    });
    return `${d.action}/${d.reason}/${d.stale ? "stale" : "-"}`;
  };
  // Same part of the day (11–17): only a break counts.
  const table = [
    ["a break with enough news", { now: t(13), composed: t(12), awayMin: 30, n: 3 }, "compose/break/-"],
    ["away a minute less", { now: t(13), composed: t(12), awayMin: 29, n: 9 }, "keep/null/-"],
    ["edition 45 min old", { now: t(13), composed: t(12, 15), awayMin: 40, n: 3 }, "compose/break/-"],
    ["edition a minute younger", { now: t(13), composed: t(12, 16), awayMin: 40, n: 9 }, "keep/null/-"],
    ["a break with only two new stories", { now: t(13), composed: t(12), awayMin: 31, n: 2 }, "keep/null/-"],
    // A new part of the day needs less.
    ["10:50 → 11:10, 12 min away, one story", { now: t(11, 10), composed: t(10, 50), awayMin: 12, n: 1 }, "compose/daypart/-"],
    ["…exactly 10 min away", { now: t(11, 10), composed: t(10, 50), awayMin: 10, n: 1 }, "compose/daypart/-"],
    ["…9 min away", { now: t(11, 10), composed: t(10, 50), awayMin: 9, n: 9 }, "keep/null/-"],
    ["…nothing new", { now: t(11, 10), composed: t(10, 50), awayMin: 60, n: 0 }, "keep/null/-"],
    ["on the boundary itself", { now: t(11), composed: t(10, 59), awayMin: 10, n: 1 }, "compose/daypart/-"],
    ["composed on the boundary", { now: t(11, 20), composed: t(11), awayMin: 15, n: 9 }, "keep/null/-"],
    // Midnight is no boundary.
    ["23:50 → 00:10", { now: t(0, 10, 23), composed: t(23, 50), awayMin: 15, n: 9 }, "keep/null/-"],
    ["17:30 → 05:00", { now: t(5, 0, 23), composed: t(17, 30), awayMin: 600, n: 1 }, "compose/daypart/-"],
    ["the same hour a day later", { now: t(13, 0, 23), composed: t(13), awayMin: 20, n: 1 }, "compose/daypart/-"],
    // A browser restart alone changes nothing.
    ["a new session after two minutes", { now: t(13), composed: t(12), awayMin: 2, n: 9 }, "keep/null/-"],
    // An old pool: refresh first.
    ["the next morning", { now: t(7, 0, 23), composed: t(20), awayMin: 600, fetchedMin: 600, n: 0 }, "refresh-then-compose/daypart/-"],
    ["pool exactly an hour old", { now: t(13), composed: t(12), awayMin: 60, fetchedMin: 60, n: 3 }, "compose/break/-"],
    ["pool 61 min old", { now: t(13), composed: t(11, 30), awayMin: 61, fetchedMin: 61, n: 0 }, "refresh-then-compose/break/-"],
    ["a tab restored after days", { now: t(9, 0, 25), composed: t(9), awayMin: 3 * 24 * 60, fetchedMin: 3 * 24 * 60 }, "refresh-then-compose/daypart/-"],
    ["never refreshed", { now: t(13), composed: t(12), awayMin: 40, fetchedMin: null }, "refresh-then-compose/break/-"],
    ["the next morning, offline", { now: t(7, 0, 23), composed: t(20), awayMin: 600, fetchedMin: 600, online: false }, "keep/null/stale"],
    ["old pool, but not away", { now: t(13), composed: t(12, 50), awayMin: 1, fetchedMin: 90 }, "keep/null/-"],
    // Unknown and impossible times.
    ["last seen unknown: since the edition", { now: t(13), composed: t(12), awayMin: null, n: 3 }, "compose/break/-"],
    ["last seen unknown, edition recent", { now: t(13), composed: t(12, 40), awayMin: null, n: 9 }, "keep/null/-"],
    ["an edition from the future", { now: t(13), composed: t(20), awayMin: 40, n: 3 }, "compose/daypart/-"],
    ["no edition yet", { now: t(13), composed: null, awayMin: null, n: 0 }, "compose/first/-"],
    ["no edition, old pool", { now: t(13), composed: null, awayMin: null, fetchedMin: 600 }, "refresh-then-compose/first/-"],
    ["no edition, offline", { now: t(13), composed: null, awayMin: null, fetchedMin: 600, online: false }, "compose/first/-"],
  ];
  for (const [name, state, want] of table) {
    const got = decide(state);
    check(`decide: ${name}`, got === want, `${got}, expected ${want}`);
  }
  // An edition without stories: composed on a first load that had none yet, or when all were read.
  const blank = ({ n, fetchedMin = 1, online = true }) => {
    const d = E.decideEdition({ now: t(13), edition: { composedAt: t(12, 59), blocks: [] }, lastSeenAt: t(13), lastRefreshAt: t(13) - fetchedMin * MIN, online, qualifying: () => n });
    return `${d.action}/${d.reason}`;
  };
  check("decide: an empty edition ends with the first story, no break needed", blank({ n: 1 }) === "compose/first");
  check("…and stays while there is none", blank({ n: 0 }) === "keep/null" && blank({ n: 0, fetchedMin: 600, online: false }) === "keep/null");
  check("…after a refresh, if the pool is old", blank({ n: 0, fetchedMin: 600 }) === "refresh-then-compose/first");
  check("…while one with stories is kept", E.decideEdition({ now: t(13), edition: compose(realPool(40, 6), null, ctx({ now: t(12, 59) })), lastSeenAt: t(13), lastRefreshAt: t(13), online: true, qualifying: () => 9 }).action === "keep");

  let asked = 0;
  E.decideEdition({ now: t(13), edition: { composedAt: t(12) }, lastSeenAt: t(12, 59), lastRefreshAt: t(12, 59), online: true, qualifying: () => ++asked });
  check("decide: no dry run while the user is here", asked === 0);

  const after = (outcome, n, edition = { composedAt: 1 }) => {
    const d = E.decideAfterRefresh(outcome, { edition, reason: "daypart", qualifying: () => n });
    return `${d.action}/${d.reason}/${d.stale?.since ?? "-"}`;
  };
  check("after the refresh: one new story is enough", after("done", 1) === "compose/daypart/-");
  check("…nothing new keeps the edition, which is current", after("done", 0) === "keep/null/-");
  check("…after the wait: compose with what arrived", after("timeout", 1) === "compose/daypart/-" && after("timeout", 0) === "keep/null/1");
  check("…a failed refresh keeps the edition, marked stale", after("failed", 9) === "keep/null/1");
  check("…with no edition there is nothing to keep", after("failed", 0, null) === "compose/first/-");
  check("…nor with an empty one, if there is a story after all", after("failed", 1, { composedAt: 1, blocks: [] }) === "compose/first/-" && after("done", 0, { composedAt: 1, blocks: [] }) === "keep/null/-");
}

// ---- EditionStore -------------------------------------------------------------------------------------------

{
  const m = new Map();
  const writes = [];
  const backend = {
    get: async (tier, key) => structuredClone(m.get(`${tier}/${key}`) ?? null),
    set: async (tier, key, value) => void (writes.push(`${tier}/${key}`), m.set(`${tier}/${key}`, structuredClone(value))),
    delete: async (tier, key) => void m.delete(`${tier}/${key}`),
    list: async (tier) => [...m.keys()].filter((k) => k.startsWith(`${tier}/`)).map((k) => k.slice(tier.length + 1)),
  };
  const store = new EditionStore(new StorageFacade(backend));
  check("store: empty at first", (await store.load()) === null && (await store.listPastEditions()).length === 0 && (await store.loadLastSeen()) === null);

  const editions = [];
  for (let i = 0; i < K.history.max + 3; i++) {
    const pool = realPool(60, 8, i + 1);
    editions.push(compose(pool, null, ctx({ now: NOW + i * HOUR })));
    await store.save(editions[i], pool);
  }
  const bare = (e) => ({ ...e, blocks: e.blocks.map((b) => ({ ...b, rest: [] })) });
  const current = editions.at(-1);
  check("store: the last saved edition is the current one, unchanged but for the rest", JSON.stringify((await store.load()).edition) === JSON.stringify(bare(current)));
  const past = await store.listPastEditions();
  check("store: the last `max` before it, newest first",
    past.map((p) => p.id).join() === editions.slice(-1 - K.history.max, -1).reverse().map((e) => e.id).join());
  check("store: the list has what a menu needs", past.every((p) => p.title && p.count > 0 && p.daypart === "evening") && past[0].composedAt === editions.at(-2).composedAt);
  const loaded = await store.loadPastEdition(past[0].id);
  check("store: a past edition keeps its blocks and all the stories they show",
    loaded.blocks.map((b) => b.kind).join() === editions.at(-2).blocks.map((b) => b.kind).join() &&
    loaded.blocks.flatMap((b) => b.stories.map((s) => s.url)).join() === editions.at(-2).blocks.flatMap((b) => [...b.stories, ...b.overflow]).map((s) => s.leadUrl).join());

  // The rest: apart, for as long as its edition is kept.
  const big = realPool(300, 12, 77), wide = compose(big, null, ctx({ now: NOW + 10 * HOUR })), lines = wide.blocks.filter((b) => b.rest.length > 0);
  await store.save(wide, big);
  const { page } = await store.load(), rest = await store.loadRest(wide.id);
  check("store: the page only counts the rest", lines.length > 3 && page.blocks.every((b, i) => (b.rest?.count ?? 0) === wide.blocks[i].rest.length && b.rest?.stories === undefined), page.blocks.map((b) => b.rest));
  check("…which has a record of its own, by view, in the edition's order", lines.every((b) => rest[b.section ?? b.kind].map((s) => s.url).join() === b.rest.map((s) => s.leadUrl).join()) && Object.keys(rest).length === lines.length);
  check("…and nothing is missing from the two together", page.blocks.flatMap((b) => b.stories).length + Object.values(rest).flat().length === big.filter((i) => !i.read).length);
  await store.saveOpened(wide.id, "national", 30);
  await store.saveOpened(wide.id, "world", 30);
  await store.saveOpened(wide.id, "national", 60);
  await store.saveOpened(wide.id, "world", 12); // a tab that is behind
  check("store: how much was opened is remembered for its edition, and never becomes less", JSON.stringify(await store.loadOpened(wide.id)) === '{"national":60,"world":30}' && Object.keys(await store.loadOpened("other")).length === 0, await store.loadOpened(wide.id));
  const more = realPool(200, 9, 78);
  for (let i = 1; i <= K.history.max; i++) await store.save(compose(more, null, ctx({ now: NOW + 10 * HOUR + i * MIN })), more);
  check("store: a past edition keeps its rest, what was open in it, and counts it", (await store.loadRest(wide.id)) !== null && Object.keys(await store.loadOpened(wide.id)).length === 2 && (await store.listPastEditions()).at(-1).count === big.filter((i) => !i.read).length, (await store.listPastEditions()).map((p) => p.count));
  await store.save(compose(more, null, ctx({ now: NOW + 11 * HOUR })), more);
  check("…until it is forgotten", (await store.loadRest(wide.id)) === null && Object.keys(await store.loadOpened(wide.id)).length === 0 && [...m.keys()].filter((k) => k.startsWith("CACHE/editionRest:")).length <= K.history.max + 1);
  const full = new EditionStore(new StorageFacade({ ...backend, set: async (tier, key, value) => { if (key.startsWith("editionRest:")) throw new Error("full"); await backend.set(tier, key, value); } }));
  const cut = await full.save(wide, big);
  check("store: no room for the rest: the page doesn't promise it", cut.page.blocks.every((b) => b.rest === undefined) && cut.page.blocks.length === wide.blocks.length);
  for (let i = 0; i < K.history.max + 3; i++) await store.save(editions[i], realPool(60, 8, i + 1));
  const snap = loaded.blocks[0].stories[0];
  check("store: a snapshot can be drawn on its own", snap.title && /^O\d$/.test(snap.outlet) && "imageUrl" in snap && Date.parse(snap.publishedAt) > 0, JSON.stringify(snap));
  const now = await store.load();
  check("store: the current edition comes with its page, and is no past one", now.page.id === current.id && now.page.lead === current.lead && now.page.blocks.length === current.blocks.length && (await store.loadPastEdition(current.id)) === null && (await store.loadPastEdition("nope")) === null);
  check("store: the page needs nothing from the pool", now.page.blocks.every((b) => b.stories.every((s) => s.url && s.title && s.outlet && s.publishedAt && Array.isArray(s.members))));
  await store.save(current, realPool(60, 8, K.history.max + 3));
  check("store: saving the same edition again adds nothing", (await store.listPastEditions()).length === K.history.max);

  await store.save(compose([], null, ctx({ now: NOW + 90 * HOUR })), []);
  await store.save(compose(realPool(20, 5), null, ctx({ now: NOW + 91 * HOUR })), realPool(20, 5));
  check("store: an edition without stories isn't listed among the past ones", (await store.listPastEditions()).every((p) => p.count > 0 && p.title));

  const huge = item("huge", { section: "world", title: "x".repeat(5000), imageUrl: `data:image/png;base64,${"A".repeat(9000)}`, kind: "video", video: VIDEO });
  const long = item("long", { canonicalUrl: `https://o.example/${"y".repeat(5000)}`, section: "world" });
  const e = compose([huge, long]);
  await store.save(e, [huge, long]);
  const small = (await store.load()).page.blocks.flatMap((b) => b.stories);
  check("store: snapshots are bounded", small.length === 1 && small[0].title.length === K.history.titleMaxChars && small[0].imageUrl === null && small[0].video.src === VIDEO.src);
  const size = JSON.stringify(m.get("CACHE/pastEditions")).length;
  check("store: the history stays small", size < 500_000, `${size} bytes`);
  const place = { edition: e.id, view: "world", y: 420, done: ["national"] };
  await store.savePlace(place);
  check("store: a place belongs to its edition", JSON.stringify(await store.loadPlace(e.id)) === JSON.stringify(place) && (await store.loadPlace("other")) === null);

  await store.saveRegionTold(e.id);
  check("store: an edition says once that the region has too few stories; the next one may again", (await store.isRegionTold(e.id)) && !(await store.isRegionTold("other")) && (await new EditionStore(new StorageFacade(backend)).isRegionTold(e.id)));

  writes.length = 0;
  await store.touchLastSeen(NOW);
  await store.touchLastSeen(NOW + K.lastSeenWriteMs - 1);
  check("lastSeen: written at most once per interval", writes.length === 1 && (await store.loadLastSeen()) === NOW);
  await store.touchLastSeen(NOW + 5, true);
  check("lastSeen: always when forced", (await store.loadLastSeen()) === NOW + 5);
  await store.touchLastSeen(NOW + 5 + K.lastSeenWriteMs);
  await store.touchLastSeen(NOW - HOUR);
  check("lastSeen: a corrected clock is written at once", (await store.loadLastSeen()) === NOW - HOUR);

  check("store: everything lives in CACHE", [...m.keys()].every((k) => k.startsWith("CACHE/")));
  m.set("CACHE/edition", { rev: 0, value: {} });
  check("store: another revision reads as none", (await store.load()) === null);
  await store.save(current, []);
  await store.clear();
  check("store: clear forgets the editions, not when the user was here",
    (await store.load()) === null && (await store.listPastEditions()).length === 0 && (await store.loadPlace(e.id)) === null && !(await store.isRegionTold(e.id)) && (await store.loadLastSeen()) !== null && ![...m.keys()].some((k) => k.startsWith("CACHE/editionRest:")));
}

// ---- cost ------------------------------------------------------------------------------------------------------

{
  const pool = realPool(500, 20, 42);
  const prev = compose(pool, null, ctx({ now: NOW - HOUR }));
  const times = [];
  for (let i = 0; i < 15; i++) {
    const start = performance.now();
    compose(pool, prev);
    times.push(performance.now() - start);
  }
  const median = times.sort((a, b) => a - b)[7];
  check("composing 500 items takes well under 50 ms", median < 50, `${median.toFixed(1)} ms`);
  const stored = JSON.stringify({ ...prev, blocks: prev.blocks.map((b) => ({ ...b, rest: [] })) }).length;
  check("the stored edition is small", stored < 40_000, `${stored} chars`);
  if (process.env.VERBOSE) console.log(`compose(500): median ${median.toFixed(1)} ms, edition ${JSON.stringify(prev).length} chars`);
}

if (failures.length) {
  console.error(`edition tests: ${failures.length} FAILED, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`edition tests: ${passed} checks passed`);

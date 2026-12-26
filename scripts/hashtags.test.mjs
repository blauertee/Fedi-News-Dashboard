/**
 * Following hashtags (docs/HASHTAG-FOLLOW.md). Runs against the compiled output in
 * `public/dist` (`npm test` builds first), without network: the Mastodon server is
 * a fake `NetBackend`, storage an in-memory backend behind the real facade.
 * **No real account was ever written to** — every follow / unfollow here is a fake's.
 *
 * Covered: the evidence model (three lucky clicks, one-day binges, position,
 * outlet fondness, dismissals, fading, the false-alarm bound under daily testing);
 * which hashtag stands for a topic; specificity (rubrics, umbrella terms, brands,
 * dates) and the admission rule on **real** tags (fixture); whose stories may come in;
 * the gate for strangers' posts end to end through the real pipeline; the controller's
 * whole life — follow, notice, undo, removal by hand, another account, missing
 * permission, old servers, lost answers, sign-out, a replaced profile; the front
 * page's "On your topics" and the zones of its views; and the simulation's key figures.
 */
import { readFileSync } from "node:fs";

const B = "../public/dist";
globalThis.__APP_TOPICS__ = readFileSync(new URL("../public/topics/topics.txt", import.meta.url), "utf8");
globalThis.__APP_STRINGS__ = { "en-US": JSON.parse(readFileSync(new URL("../public/lang/en-US.json", import.meta.url), "utf8")), "de-DE": JSON.parse(readFileSync(new URL("../public/lang/de-DE.json", import.meta.url), "utf8")) };
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
const { getConfig, DEFAULT_CONFIG } = await import(`${B}/config/Config.js`);
await (await import(`${B}/lang/Strings.js`)).loadStrings("de-DE");
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);
const { RateLimitGate } = await import(`${B}/platform/net/RateLimitGate.js`);
const { LocalLockRunner } = await import(`${B}/platform/sync/LockRunner.js`);
const { SettingsStore } = await import(`${B}/app/SettingsStore.js`);
const { FeedRefresher } = await import(`${B}/app/FeedRefresher.js`);
const { StatsUpdater } = await import(`${B}/app/StatsUpdater.js`);
const { WallCacheStore } = await import(`${B}/app/WallCacheStore.js`);
const { BlockedOutletStore } = await import(`${B}/app/BlockedOutletStore.js`);
const { ProfileTransfer, ACCOUNT_BOUND_KEYS } = await import(`${B}/app/ProfileTransfer.js`);
const { LocaleStore } = await import(`${B}/app/LocaleStore.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { CooccurrenceStore } = await import(`${B}/topics/CooccurrenceStore.js`);
const { MastodonApi } = await import(`${B}/mastodon/MastodonApi.js`);
const { EvidenceModel, evidenceGaps } = await import(`${B}/hashtags/evidence.js`);
const { EvidenceLog, storyId } = await import(`${B}/hashtags/EvidenceLog.js`);
const { HashtagController, reconcile } = await import(`${B}/hashtags/HashtagController.js`);
const { HashtagStore } = await import(`${B}/hashtags/HashtagStore.js`);
const { INITIAL_HASHTAG_STATE } = await import(`${B}/hashtags/state.js`);
const { broadReasons, poolView, tagKey, rubricsOf, brandKeys } = await import(`${B}/hashtags/specificity.js`);
const { topicsNow, byTag } = await import(`${B}/hashtags/topicSource.js`);
const { PageGate, recognisedOutlets } = await import(`${B}/app/loadStoryGate.js`);
const { SourceBook } = await import(`${B}/sources/SourceBook.js`);
const { bringsStories } = await import(`${B}/hashtags/state.js`);
const { isHashtag } = await import(`${B}/hashtags/specificity.js`);
const { SatireSources } = await import(`${B}/app/OutletListStore.js`);
const { EditionDesk } = await import(`${B}/app/EditionDesk.js`);
const { StoryLanguageStore } = await import(`${B}/app/StoryLanguageStore.js`);
const { EditionStore } = await import(`${B}/app/EditionStore.js`);
const { emptyData } = await import(`${B}/topics/tagStatistics.js`);
const { pageOf } = await import(`${B}/ui/editionPage.js`);
const { frontViews, storiesIn, zonesOf } = await import(`${B}/ui/frontPageModel.js`);
const { reasons } = await import(`${B}/ui/WhyDialog.js`);
const { noticeText, reasonText } = await import(`${B}/ui/hashtagText.js`);
const { screen, review, plan } = await import(`${B}/hashtags/decide.js`);
const { compose } = await import(`${B}/ui/editionLogic.js`);
const { table, ownOutlets, catalogue } = await import("./hashtags.table.mjs");
const { USERS, characterise, goodbyes, rng } = await import("./hashtags.sim.mjs");

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)}`);
}
const DAY = 86_400_000;
const cfg = getConfig().hashtagFollow;
const NOW = Date.UTC(2026, 11, 25, 12);

// ---- config --------------------------------------------------------------------

{
  const json = JSON.parse(readFileSync(new URL("../public/config.json", import.meta.url), "utf8"));
  check("config.json hashtagFollow matches the defaults", JSON.stringify(json.hashtagFollow) === JSON.stringify(DEFAULT_CONFIG.hashtagFollow));
  check("config.json edition.topics matches", JSON.stringify(json.ui.edition.topics) === JSON.stringify(DEFAULT_CONFIG.ui.edition.topics));
  check("off until switched on", INITIAL_HASHTAG_STATE.enabled === false);
  const text = JSON.stringify(json.hashtagFollow.gate);
  check("no newsroom is built in", !json.hashtagFollow.gate.outlets && !/tagesschau|spiegel|zeit\.de|bbc|reuters/.test(text), text);
}

// ---- evidence --------------------------------------------------------------------

/** `days` of ordinary reading: 20 stories a day, about `rate` of them opened, topics t0…t99. */
function ordinaryLog(days, rate, seed = 1, extra = () => []) {
  const r = rng(seed);
  const out = [];
  for (let d = days; d > 0; d--) {
    const at = NOW - d * DAY;
    const stories = Array.from({ length: 20 }, (_, i) => ({ tags: [`t${Math.floor(r.next() * 100)}`], outlet: `o${i % 7}.de`, open: r.next() < rate }));
    // Anywhere on the page, unless a story asks to come first.
    const zone = (pos) => (pos === 0 ? "lead" : pos < 7 ? "top" : (pos - 7) % 7 === 0 ? "sectionLead" : (pos - 8) % 7 < 4 ? "row" : "lowRow");
    for (const s of extra(d, r)) stories.splice(s.first ? 0 : Math.floor(r.next() * stories.length), 0, s);
    stories.forEach((s, pos) => {
      out.push({ id: `${d}-${pos}`, at, zone: zone(pos), outlet: s.outlet, tags: s.tags, ...(s.open ? { opened: at + 1000 } : {}), ...(s.dismissed ? { dismissed: true } : {}) });
    });
  }
  return out;
}
const model = (stories) => new EvidenceModel(stories, NOW, cfg.evidence);
const gapsOf = (m, tag) => evidenceGaps(m.assess(tag), m, cfg.evidence);

{
  const every = (n, open) => (d) => (d % n === 0 ? [{ tags: ["liked"], outlet: `o${d % 5}.de`, open: open(d) }] : []);
  const loved = model(ordinaryLog(90, 0.08, 1, every(3, (d) => d % 2 === 0)));
  check("a steady interest over months is recognised", gapsOf(loved, "liked").length === 0, [gapsOf(loved, "liked"), loved.assess("liked")]);
  check("ordinary topics aren't", loved.tags().filter((t) => t !== "liked" && gapsOf(loved, t).length === 0).length === 0);

  const lucky = model(ordinaryLog(90, 0.08, 2, (d) => (d <= 3 ? [{ tags: ["lucky"], outlet: `o${d}.de`, open: true }] : [])));
  check("three clicks of three are not enough", gapsOf(lucky, "lucky").includes("fewStories"));

  const binge = model(ordinaryLog(90, 0.08, 3, (d) => (d === 20 ? Array.from({ length: 12 }, (_, i) => ({ tags: ["flood"], outlet: `o${i % 5}.de`, open: i < 10 })) : [])));
  const flood = gapsOf(binge, "flood");
  check("a one-day binge is not an interest", flood.includes("notSustained"), flood);
  check("…and its ten opens count like two", binge.assess("flood").logE < loved.assess("liked").logE);

  // Same clicks, but always in first place, where everything gets opened.
  const first = model(ordinaryLog(90, 0.05, 4, (d) => [{ first: true, tags: [d % 2 ? "lead" : "other"], outlet: `o${d % 5}.de`, open: d % 3 === 0 }]));
  const lead = first.assess("lead");
  const naive = lead.opened / lead.shown / first.openRate;
  check("being the lead story explains its opens", lead.liftLow < cfg.evidence.minLift && naive > 3, { liftLow: lead.liftLow, naive });

  const fan = model(ordinaryLog(90, 0.03, 5, (d) => Array.from({ length: 4 }, (_, i) => ({ tags: [`s${(d + i) % 9}`], outlet: "favourite.de", open: (d + i) % 2 === 0 }))));
  const byOutlet = fan.tags().filter((t) => t.startsWith("s") && gapsOf(fan, t).length === 0);
  check("fondness for one outlet is not an interest in its topics", byOutlet.length === 0, byOutlet);

  const m1 = model(ordinaryLog(90, 0.08, 1, every(3, (d) => d % 2 === 0)));
  const m2 = model(ordinaryLog(90, 0.08, 1, (d) => every(3, (x) => x % 2 === 0)(d).map((s) => (s.open ? s : { ...s, dismissed: true }))));
  check("sending stories away weighs against a topic", m2.assess("liked").liftLow < m1.assess("liked").liftLow);

  const idle = ordinaryLog(90, 0.08, 1, every(3, (d) => d % 2 === 0));
  const silent = Array.from({ length: 400 }, (_, i) => ({ id: `x${i}`, at: NOW - 100 * DAY + i, zone: "top", outlet: "o1.de", tags: ["liked"] }));
  check("days without any reading say nothing", Math.abs(model([...silent, ...idle]).assess("liked").liftLow - model(idle).assess("liked").liftLow) < 1e-9);

  const once = every(3, (d) => d % 2 === 0);
  const old = model(ordinaryLog(170, 0.08, 6, (d) => (d > 90 ? once(d) : once(d).map((s) => ({ ...s, open: false })))));
  check("an interest that ended fades", old.assess("liked").liftLow < loved.assess("liked").liftLow);

  // What a followed tag brings stands in a block of its own and gets opened: that is interest, not the block's merit.
  const via = ordinaryLog(90, 0.08, 8).concat(Array.from({ length: 60 }, (_, i) => ({ id: `v${i}`, at: NOW - (i + 1) * DAY, zone: "topics", outlet: `o${i % 5}.de`, tags: ["followed"], via: "followed", ...(i % 2 ? { opened: NOW - (i + 1) * DAY } : {}) })));
  check("a block opened out of interest doesn't explain the interest away", model(via).chanceAbove("followed", cfg.control.keepLift) > 0.95, model(via).chanceAbove("followed", cfg.control.keepLift));

  // The short cut never says no to a topic that would have passed.
  const models = [loved, lucky, binge, first, fan, m2, old, model(via)];
  const wrong = models.flatMap((m) => m.tags().filter((x) => !m.mayExceedUsual(x) && m.assess(x).liftLow >= cfg.evidence.minLift));
  const spared = models.flatMap((m) => m.tags().map((x) => m.mayExceedUsual(x)));
  check("topics that are nothing special are told quickly, and rightly", wrong.length === 0 && spared.filter((x) => !x).length > 0.8 * spared.length, [wrong, spared.filter((x) => !x).length, spared.length]);

  check("an empty log is harmless", model([]).assess("x").shown === 0 && Number.isFinite(model([]).assess("x").logE));
}

{
  // The guarantee behind the multiple testing: without an interest, the evidence
  // ratio passes 1/α with probability ≤ α, however often one looks.
  const r = rng(11);
  let crossed = 0;
  const runs = 300;
  const knobs = { ...cfg.evidence, halfLifeMs: 1e15 };
  for (let i = 0; i < runs; i++) {
    const stories = [];
    let hit = false;
    for (let d = 60; d > 0; d--) {
      for (let j = 0; j < 8; j++) stories.push({ id: `${d}-${j}`, at: NOW - d * DAY, zone: "row", outlet: `o${j}.de`, tags: [j === 0 ? "x" : "y"], ...(r.next() < 0.15 ? { opened: NOW - d * DAY } : {}) });
      if (d % 5 === 0) hit ||= new EvidenceModel(stories, NOW, knobs).assess("x").logE >= Math.log(20);
    }
    if (hit) crossed++;
  }
  check(`looking again and again doesn't create interests (${crossed}/${runs} at 5 %)`, crossed / runs <= 0.05, crossed);
}

/** A pool from topic counts, every topic written as a hashtag by three outlets. */
function poolViewOf({ n, df }, rubrics, outlets, more = {}, roots = []) {
  const keys = Object.entries(df).map(([name, count]) => [tagKey(name), count]);
  const topics = new Map(keys.map(([key, count]) => [key, { df: count, outlets: 3, topShare: 0.4, hashtag: key, names: [key], ...more[key] }]));
  return poolView({ n, topics, spellings: new Map(keys.map(([key]) => [key, key])) }, rubrics, outlets, new Set(roots));
}

// ---- which hashtag stands for a topic -----------------------------------------------

{
  const node = (id, parents, interest = 0, locked = false) => ({ id, label: id, parents, children: [], df: 5, interest, locked });
  const known = (more = {}) => ({ ...structuredClone(INITIAL_HASHTAG_STATE), ...more });
  const data = {
    ...emptyData(), n: 1000,
    df: { "Künstliche Intelligenz": 30, Fußball: 20, "Alternative für Deutschland": 9, Klimapolitik: 6, "Deutsche Bahn": 8, bahnalt: 2 },
    by: { "Künstliche Intelligenz": { "a.de": 20, "b.de": 10 }, Fußball: { "a.de": 19, "b.de": 1 }, "Deutsche Bahn": { "a.de": 4, "b.de": 4 } },
    spelled: { "Künstliche Intelligenz": { "Künstliche Intelligenz": 20, AI: 5 }, Klimapolitik: { "Klima-Politik": 6 } },
    hashtags: { "Künstliche Intelligenz": { ki: 9, kunstlicheintelligenz: 4, ai: 2 }, Fußball: { fußball: 5 }, "Alternative für Deutschland": { afd: 7 }, "Deutsche Bahn": { deutsche_bahn: 1, deutschebahn: 3 }, bahnalt: { bahn: 1 } },
  };
  const relink = (id) => (id === "bahnalt" ? "Deutsche Bahn" : id);
  const at = topicsNow({}, data, relink, known());
  const tag = (id, now = at) => now.counts.topics.get(now.keyOf(id));
  check("a topic goes by the hashtag written most, not by its name", at.keyOf("Künstliche Intelligenz") === "ki" && tag("Künstliche Intelligenz").hashtag === "ki" && at.keyOf("Alternative für Deutschland") === "afd");
  check("…asked for as the server writes it, umlauts and ß included", tag("Fußball").hashtag === "fußball" && at.keyOf("Fußball") === "fussball");
  check("…of two words written together or not, what is used", tag("Deutsche Bahn").hashtag === "deutschebahn");
  check("a topic nobody writes as a hashtag has none, and none is made up", tag("Klimapolitik").hashtag === null && broadReasons(at.keyOf("Klimapolitik"), poolView(at.counts, {}, []), cfg.specificity).includes("noHashtag"));
  check("only what can stand after a #", isHashtag("künstliche_intelligenz") && isHashtag("g20") && !isHashtag("20") && !isHashtag("deutsche bahn") && !isHashtag("a-b") && !isHashtag(""));
  check("two ids of one topic are added up", tag("Deutsche Bahn").df === 10 && at.keyOf("bahnalt") === at.keyOf("Deutsche Bahn"));
  check("each outlet's share comes from the topic counts", tag("Fußball").outlets === 2 && tag("Fußball").topShare === 0.95 && broadReasons("fussball", poolView(at.counts, {}, []), cfg.specificity).includes("singleOutlet"));

  const refused = topicsNow({}, data, relink, known({ never: ["kunstlicheintelligenz"], topics: { kunstlicheintelligenz: "Künstliche Intelligenz" } }));
  check("a refusal holds for the topic, however it is written now", refused.keyOf("Künstliche Intelligenz") === "kunstlicheintelligenz");
  const faded = topicsNow({}, { ...data, hashtags: {} }, relink, known({ tags: [{ tag: "ki", status: "following" }], topics: { ki: "Künstliche Intelligenz" } }));
  check("a followed tag stands for its topic even when nobody writes it any more", faded.keyOf("Künstliche Intelligenz") === "ki");
  const own = topicsNow({}, data, relink, known({ manual: ["ai"] }));
  check("a spelling the user follows themselves settles it, too", own.keyOf("Künstliche Intelligenz") === "ai");

  const log = byTag([{ id: "1", at: 1, zone: "row", outlet: "a.de", topics: ["Künstliche Intelligenz", "bahnalt", "Deutsche Bahn"] }], at.keyOf);
  check("the diary keeps topics and is read as hashtags", log[0].tags.join() === "ki,deutschebahn" && log[0].topics === undefined, log);

  const names = topicsNow({}, { ...data, df: { ...data.df, Klima: 9 }, hashtags: { ...data.hashtags, Klima: { klima: 5 } } }, relink, known(), ["Klimaschutz", "Klimawandel", "Klimatechnik", "Klimaanlage"].map((name) => ({ id: name, name })));
  check("an umbrella term is known by the dictionary before the pool has shown it", broadReasons("klima", poolView(names.counts, {}, []), cfg.specificity).includes("umbrella"), [...names.counts.spellings.keys()]);

  const view = topicsNow({ umwelt: node("umwelt", [], -0.5), Klimawandel: node("Klimawandel", ["umwelt"]), klimawandel: node("klimawandel", []), raumfahrt: node("raumfahrt", [], 1, true), ki: node("ki", [], 0.5, true), a: node("a", ["b"]), b: node("b", ["a"]) }, emptyData(), (id) => id, known()).topics;
  check("topics that share a hashtag are one, with what is above", view.get("klimawandel").disliked && view.get("klimawandel").above.has("umwelt"), [...view.keys()]);
  check("only the highest level is an explicit wish; a loop in the tree is survived", view.get("raumfahrt").explicit && !view.get("ki").explicit && !view.get("a").explicit && view.get("a").above.has("b"));
}

// ---- specificity -------------------------------------------------------------------

{
  check("tag keys fold like the server's", tagKey("KünstlicheIntelligenz") === "kunstlicheintelligenz" && tagKey("STRAẞE") === "strasse" && tagKey("social-democrats") === "socialdemocrats");
  check("rubrics are the folders of an address", rubricsOf("https://a.de/politik/deutschland/2026/12/der-artikel.html").join() === "politik,deutschland");
  check("no rubric from a broken address", rubricsOf("nonsense").length === 0 && rubricsOf("https://a.de/%E0%A4%A/x").length === 0);
  check("brands", brandKeys("tagesschau.de").includes("tagesschau") && brandKeys("www1.wdr.de").includes("wdr"));
  const pool = poolViewOf({ n: 1000, df: { klimaWandel: 8, klima: 20, klimaSchutz: 4, klimaKrise: 3, klimaPolitik: 3, klimaGeld: 3, bigThing: 90, rente: 10, sport: 9, leipzig: 9, sonntagstalk: 9 } }, { sport: ["a.de", "b.de"], leipzig: ["a.de"] }, ["taz.de"], { sonntagstalk: { outlets: 1, topShare: 1 }, rente: { names: ["rente", "altersvorsorge"] } }, ["business"]);
  const why = (t, of = pool) => broadReasons(t, of, cfg.specificity);
  check("a narrow tag has nothing against it", why("klimawandel").length === 0 && why("rente").length === 0, why("klimawandel"));
  check("umbrella", why("klima").includes("umbrella"));
  check("rubric needs two outlets", why("sport").includes("rubric") && !why("leipzig").includes("rubric"));
  check("broad by share", why("bigthing").includes("broad"));
  check("brand, date, number, format of one outlet", why("taz").includes("outletBrand") && why("btw25").includes("dated") && why("wahl2025").includes("dated") && why("100312362").includes("malformed") && why("sonntagstalk").includes("singleOutlet"));
  const named = poolViewOf({ n: 1000, df: { economy: 9 } }, { wirtschaft: ["a.de", "b.de"] }, [], { economy: { names: ["economy", "business", "wirtschaft"] } }, ["business"]);
  check("a topic is judged by its proper name, too", why("economy", named).includes("seedRoot") && why("economy", named).includes("rubric"), why("economy", named));
  check("a tag named like an object property is no rubric", !why("constructor").includes("rubric"));
}

{
  const rows = table();
  const broad = rows.filter((r) => r.broad);
  check("real data: no broad tag is admitted", broad.length === 17 && broad.every((r) => !r.admitted), broad.filter((r) => r.admitted).map((r) => r.tag));
  const bare = table({ stoplist: false });
  check("…nor without the stoplist", bare.filter((r) => r.broad && r.admitted).length === 0, bare.filter((r) => r.broad && r.admitted).map((r) => r.tag));
  const few = table({ stoplist: false, few: true });
  check("…nor for somebody who follows only eight outlets", few.filter((r) => r.broad && r.admitted).length === 0, few.filter((r) => r.broad && r.admitted).map((r) => r.tag));
  const yes = rows.filter((r) => r.now).map((r) => r.tag);
  check("real data: narrow, sustained ones are", ["klimawandel", "raumfahrt", "deutschebahn", "astronomie", "bundeswehr"].every((t) => yes.includes(t)), yes);
  check("one topic in two spellings goes by one hashtag", rows.find((r) => r.tag === "ki").asked === rows.find((r) => r.tag === "kuenstlicheintelligenz").asked);
  const wider = table({ outlets: [...ownOutlets, ...catalogue] });
  check("the catalogue adds outlets, and no broad tag", wider.every((r) => !(r.broad && r.admitted)) && wider.reduce((n, r) => n + r.supply.qualified, 0) > rows.reduce((n, r) => n + r.supply.qualified, 0));
  const of = (t) => rows.find((r) => r.tag === t).supply.reasons;
  check("a flood of posts, a one-week event and a dead tag are not", of("ukraine").includes("flood") && of("hochwasser").includes("burst") && of("waermepumpe").includes("tooFew"));
  check("every admitted tag is in the band", rows.filter((r) => r.admitted).every((r) => r.supply.storiesPerDay >= cfg.supply.minStoriesPerDay && r.supply.storiesPerDay <= cfg.supply.maxStoriesPerDay));
}

/** Just enough DOM for the enricher (`<meta>` tags) and for a post's text. */
globalThis.DOMParser = class {
  parseFromString(html) {
    const metas = [...html.matchAll(/<meta (?:property|name)="([^"]+)" content="([^"]*)"/g)].map(([, key, content]) => ({ key, content }));
    return {
      querySelector: (sel) => metas.find((m) => sel === `meta[property="${m.key}"]` || sel === `meta[name="${m.key}"]`) ?? null,
      querySelectorAll: () => [],
      body: { textContent: html.replace(/<[^>]*>/g, " ") },
    };
  }
};

// ---- a fake server -------------------------------------------------------------------

const INSTANCE = "inst.example";
function memBackend() {
  const m = new Map();
  const id = (t, k) => `${t}\u0001${k}`;
  return {
    async get(t, k) { const v = m.get(id(t, k)); return v === undefined ? null : structuredClone(v); },
    async set(t, k, v) { m.set(id(t, k), structuredClone(v)); },
    async delete(t, k) { m.delete(id(t, k)); },
    async transactProfile(puts, deletes) { for (const k of deletes) m.delete(id("PROFILE", k)); for (const [k, v] of puts) m.set(id("PROFILE", k), structuredClone(v)); },
    async list(t, prefix = "") { return [...m.keys()].filter((k) => k.startsWith(id(t, prefix))).map((k) => k.slice(t.length + 1)); },
  };
}
const json = (status, body, headers = {}) => ({ status, ok: status < 300, headers, json: async () => body, text: async () => JSON.stringify(body) });

class FakeServer {
  me = "1";
  followedTags = new Map(); // key -> name
  following = new Set(["10", "11"]);
  timeline = [];
  tagPosts = {};
  uses = {};
  written = {}; // key -> how the server writes it
  requests = [];
  fail = null; // (path, method) => response | "drop" | null
  now = NOW;
  async request(req) {
    const u = new URL(req.url);
    const method = req.method ?? "GET";
    if (u.host !== INSTANCE) {
      this.requests.push(`PAGE ${u.host}`);
      const html = `<html><head><title>Page ${u.pathname}</title><meta property="og:type" content="article"><meta property="article:published_time" content="2026-12-25T09:00:00Z"><meta property="og:title" content="Page ${u.pathname}"></head><body></body></html>`;
      return this.brokenPages?.has(u.host) ? json(500, {}) : { status: 200, ok: true, headers: {}, text: async () => html, json: async () => ({}) };
    }
    const path = decodeURIComponent(u.pathname);
    this.requests.push(`${method} ${path}`);
    const forced = this.fail?.(path, method);
    if (forced === "drop") throw new TypeError("network down");
    let m;
    if ((m = /^\/api\/v1\/tags\/([^/]+)\/(follow|unfollow)$/.exec(path)) && method === "POST") {
      const done = () => (m[2] === "follow" ? this.followedTags.set(tagKey(m[1]), m[1]) : this.followedTags.delete(tagKey(m[1])));
      if (forced === "lost") { done(); throw new TypeError("connection reset"); }
      if (forced) return forced;
      done();
      return json(200, this.tag(m[1]));
    }
    if (forced) return forced;
    if (path === "/api/v1/accounts/verify_credentials") return json(200, { id: this.me, acct: "me", display_name: "", url: "", followers_count: 0 });
    if (path === "/api/v1/followed_tags") return json(200, [...this.followedTags.values()].map((name) => this.tag(name)));
    if ((m = /^\/api\/v1\/tags\/([^/]+)$/.exec(path))) return json(200, { ...this.tag(m[1]), name: this.written[tagKey(m[1])] ?? m[1] });
    if ((m = /^\/api\/v1\/timelines\/tag\/([^/]+)$/.exec(path))) return json(200, this.tagPosts[tagKey(m[1])] ?? []);
    if (path === "/api/v1/accounts/relationships") return json(200, u.searchParams.getAll("id[]").map((id) => ({ id, following: this.following.has(id), requested: false })));
    if (path === "/api/v1/timelines/home") {
      const since = u.searchParams.get("since_id");
      const max = u.searchParams.get("max_id");
      return json(200, this.timeline.filter((s) => (!since || +s.id > +since) && (!max || +s.id < +max)).sort((a, b) => +b.id - +a.id).slice(0, 40));
    }
    if (/^\/api\/v1\/statuses\//.test(path)) return json(404, {});
    return json(404, {});
  }
  tag(name) {
    const uses = this.uses[tagKey(name)] ?? 0;
    return {
      id: "5", name, url: "", following: this.followedTags.has(tagKey(name)),
      history: Array.from({ length: 7 }, (_, i) => ({ day: String(Math.floor(this.now / 1000) - i * 86400), uses: String(uses), accounts: String(Math.ceil(uses / 2)) })),
    };
  }
}

let nextStatus = 1000;
function post({ by = "10", url = "https://www.tagesschau.de/a", tags = [], at = NOW, ...more } = {}) {
  const id = String(nextStatus++);
  return {
    id, uri: id, url: `https://${INSTANCE}/@u${by}/${id}`, created_at: new Date(at).toISOString(), content: `<p>The stranger's own words ${id}</p>`,
    favourites_count: 0, reblogs_count: 0, tags: tags.map((name) => ({ name })), reblog: null, media_attachments: [],
    card: url ? { type: "link", url, title: `Title ${url}`, description: "", image: null, provider_name: "" } : null,
    account: { id: by, acct: `u${by}@far.example`, display_name: "", url: "", followers_count: 5, created_at: "2020-01-01T00:00:00.000Z" },
    language: "de", in_reply_to_id: null, sensitive: false, spoiler_text: "", ...more,
  };
}

function world() {
  const server = new FakeServer();
  const storage = new StorageFacade(memBackend());
  const clock = { now: NOW };
  // The time a rate limit ends is on this world's clock as well.
  const net = new NetFacade(server, storage, { apiConcurrency: 4, scrapeConcurrency: 4, scrapePerHost: 2, userAgent: "test", apiTimeoutMs: 2000, deadlineGraceMs: 100 }, new RateLimitGate(() => clock.now));
  const api = new MastodonApi(net, INSTANCE);
  const locks = new LocalLockRunner();
  const settings = new SettingsStore(storage);
  const w = { server, storage, net, api, locks, settings, clock, allowed: true };
  w.controller = () => new HashtagController({ api, storage, locks, feedSource: () => settings.feedSource, canFollow: async () => w.allowed, now: () => clock.now });
  w.state = () => new HashtagStore(storage, locks).load();
  w.patch = (f) => new HashtagStore(storage, locks).update(f);
  w.platform = { net, storage, locks };
  return w;
}

const managed = (tag, more = {}) => ({ tag, name: tag, since: NOW - 5 * DAY, reason: { shown: 15, opened: 12, days: 21 }, status: "following", storiesPerDay: 1, weak: 0, ...more });

/** What the user's own sources have brought more than once, with pages that declare news: enough to recognise the outlets (`sources/standing`). */
const familiar = (w, ...domains) => {
  const at = Date.now();
  const today = Math.floor(at / DAY);
  const site = { at, news: 3, article: 0, page: 0, stories: 3, by: { a: today, b: today }, days: [today - 1, today], sections: {} };
  return w.storage.set("CACHE", "sourceBook", { sites: Object.fromEntries(domains.map((d) => [d, site])), accounts: {} }, 1);
};

/** A world whose user has long liked `Raumfahrt`, whose server has enough of it. */
async function user({ tag = "raumfahrt", topic = "Raumfahrt", switchOn = true } = {}) {
  const w = world();
  await new LocaleStore(w.storage).save("de-DE");
  const stories = ordinaryLog(90, 0.08, 1, (d) => (d % 3 === 0 ? [{ tags: [tag], outlet: `o${d % 5}.de`, open: d % 2 === 0 }] : []));
  await w.storage.set("CACHE", "hashtagEvidence", stories.map(({ tags, ...s }) => ({ ...s, topics: tags.map((t) => (t === tag ? topic : t)) })), 1);
  const co = new CooccurrenceStore(w.storage, () => w.clock.now);
  for (let i = 0; i < 1000; i++) {
    const id = i % 100 === 0 ? topic : `t${i % 100}`;
    await co.observe([id], { outlet: `o${Math.floor(i / 100) % 5}.de`, language: "de", hashtags: { [id]: [id === topic ? tag : id] } });
  }
  await co.flush();
  await familiar(w, "tagesschau.de");
  w.server.uses[tag] = 9;
  w.server.tagPosts[tag] = Array.from({ length: 40 }, (_, i) => post({ by: String(100 + (i % 20)), url: i % 5 === 0 ? `https://www.tagesschau.de/raum/${i}` : null, tags: [tag] }));
  w.items = Array.from({ length: 60 }, (_, i) => ({ canonicalUrl: `https://o${i % 7}.de/politik/${i}`, outletDomain: `o${i % 7}.de`, sourcePostCreatedAt: new Date(NOW - DAY / 2).toISOString(), kind: "article", claim: "news", sharers: { [`p${i}`]: { favourites: 0, reblogs: 0, at: 0, acct: "a@home.example", followed: true } } }));
  if (switchOn) await w.controller().setEnabled(true);
  w.server.requests = [];
  return w;
}
const writes = (w) => w.server.requests.filter((r) => r.startsWith("POST"));

// ---- the controller --------------------------------------------------------------------

{
  const w = await user({ switchOn: null });
  await w.controller().evaluate(w.items);
  check("switched off: no request, nothing stored", w.server.requests.length === 0 && (await w.state()).nextEvalAt === 0);
}

{
  const w = await user();
  await w.controller().evaluate(w.items);
  const s = await w.state();
  check("follows the hashtag of a real interest", w.server.followedTags.has("raumfahrt") && s.tags[0]?.status === "following", [w.server.requests, s]);
  check("…and says so, with the evidence", s.notice?.kind === "followed" && s.notice.reason.opened === 15 && s.notice.reason.shown > 15 && s.notice.reason.shown <= 30, s.notice);
  check("five requests: who, which tags, the tag, its posts, the follow", w.server.requests.length === 5, w.server.requests);

  w.server.requests = [];
  await w.controller().evaluate(w.items);
  check("not again within the period", w.server.requests.length === 0);

  w.clock.now += DAY + 1;
  await w.controller().evaluate(w.items);
  check("the next day costs two requests", w.server.requests.length === 2 && writes(w).length === 0, w.server.requests);

  const undone = await w.controller().stop("raumfahrt");
  const after = await w.state();
  check("undo unfollows and is remembered", undone && !w.server.followedTags.has("raumfahrt") && after.tags.length === 0 && after.cooldown.raumfahrt > w.clock.now + 100 * DAY && after.notice === null, after);
  w.clock.now += 10 * DAY;
  await w.controller().evaluate(w.items);
  check("…and not followed again", !w.server.followedTags.has("raumfahrt"));
}

{
  // The topic is "Künstliche Intelligenz", its outlets write #KI, the server knows it as "KI".
  const w = await user({ tag: "ki", topic: "Künstliche Intelligenz" });
  w.server.written.ki = "KI";
  await w.controller().evaluate(w.items);
  let s = await w.state();
  check("a topic is followed by the hashtag its outlets write", s.tags[0]?.tag === "ki" && s.tags[0].name === "KI" && s.topics.ki === "Künstliche Intelligenz" && w.server.requests.includes("GET /api/v1/tags/ki"), [s.tags, w.server.requests]);
  // Now everybody writes the long form: the same topic must not be followed a second time.
  const co = new CooccurrenceStore(w.storage, () => w.clock.now);
  for (let i = 0; i < 30; i++) await co.observe(["Künstliche Intelligenz"], { outlet: `o${i % 5}.de`, hashtags: { "Künstliche Intelligenz": ["kunstlicheintelligenz"] } });
  await co.flush();
  w.server.uses.kunstlicheintelligenz = 9;
  w.server.tagPosts.kunstlicheintelligenz = w.server.tagPosts.ki;
  w.clock.now += 5 * DAY;
  await w.controller().evaluate(w.items);
  check("…once, though another spelling is used more by now", (await w.state()).tags.length === 1 && w.server.followedTags.size === 1, [...w.server.followedTags]);
  await w.controller().stop("ki", true);
  w.clock.now += 5 * DAY;
  await w.controller().evaluate(w.items);
  s = await w.state();
  check("…and \"never\" holds for the topic in every spelling", s.never.join() === "ki" && s.tags.length === 0 && w.server.followedTags.size === 0, [s, [...w.server.followedTags]]);
}

{
  // The first days: no outlet has been seen twice, then a few, then all of them.
  const w = await user();
  await w.storage.delete("CACHE", "sourceBook");
  await w.controller().evaluate(w.items);
  check("no familiar outlet yet: no hashtag is judged by that", !w.server.requests.some((r) => r.includes("/tags/")) && (await w.storage.list("CACHE", "hashtagProbes")).length === 0, w.server.requests);
  await familiar(w, "spiegel.de");
  w.clock.now += DAY;
  w.server.requests = [];
  const today = () => w.items.map((i) => ({ ...i, sourcePostCreatedAt: new Date(w.clock.now - DAY / 2).toISOString() }));
  await w.controller().evaluate(today());
  check("one that brings nothing from it isn't followed", w.server.requests.some((r) => r.includes("/tags/")) && writes(w).length === 0, w.server.requests);
  await familiar(w, "spiegel.de", "tagesschau.de");
  w.clock.now += DAY;
  await w.controller().evaluate(today());
  check("…and is looked at again once more outlets are familiar, not two weeks later", w.server.followedTags.has("raumfahrt"), w.server.requests);
}

{
  const w = await user();
  for (const id of ["Klimawandel", "Schach"]) await w.patch((s) => void s.tags.push(managed(tagKey(id), { name: id })));
  for (const name of ["Klimawandel", "Schach"]) w.server.followedTags.set(tagKey(name), name);
  const done = await w.controller().stopAll();
  const s = await w.state();
  check("stop all: everything unfollowed, resting, and still switched on", done && w.server.followedTags.size === 0 && s.enabled && s.tags.length === 0 && s.cooldown.schach > NOW + 100 * DAY, s);
}

{
  const w = await user();
  check("switched on: it knows for whose account", (await w.state()).accountId === "1");
  await w.controller().evaluate(w.items);
  const { notice } = await w.state();
  await w.controller().noticeSeen(notice.at - 1);
  check("a notice stays until it was seen", (await w.state()).notice !== null);
  await w.controller().noticeSeen(notice.at);
  check("…and is said once", (await w.state()).notice === null);
}

{
  // Another tab has loaded a settings file: nothing of this page may be written into the new profile, and nothing followed.
  const w = await user();
  w.server.requests = [];
  const set = w.storage.set.bind(w.storage);
  w.storage.set = async (tier, ...rest) => {
    if (tier === "PROFILE") throw new Error("the profile was replaced");
    return set(tier, ...rest);
  };
  await w.controller().evaluate(w.items);
  check("the record can't be written: nothing is followed", writes(w).length === 0 && w.server.followedTags.size === 0, w.server.requests);
}

{
  const w = await user();
  w.server.followedTags.set("raumfahrt", "Raumfahrt");
  w.server.followedTags.set("garten", "Garten");
  await w.controller().evaluate(w.items);
  let s = await w.state();
  check("a tag the user follows themselves is never adopted", s.tags.length === 0 && s.manual.includes("raumfahrt") && writes(w).length === 0, s);
  await w.controller().setEnabled(false);
  check("…nor unfollowed when switched off", writes(w).length === 0 && w.server.followedTags.size === 2);
  s = await w.state();
}

{
  const w = await user();
  await w.controller().evaluate(w.items);
  w.server.followedTags.delete("raumfahrt"); // unfollowed by hand on Mastodon
  w.server.requests = [];
  w.clock.now += DAY + 1;
  await w.controller().evaluate(w.items);
  const s = await w.state();
  check("a tag removed by hand on Mastodon is respected", s.tags.length === 0 && s.cooldown.raumfahrt > w.clock.now + 100 * DAY && writes(w).length === 0, s);
}

{
  const w = await user();
  await w.controller().evaluate(w.items);
  w.server.me = "2"; // a renewed sign-in led to another account…
  w.server.followedTags = new Map([["raumfahrt", "Raumfahrt"]]); // …which follows the tag by itself
  w.server.requests = [];
  check("another account: undo touches nothing there", (await w.controller().stop("raumfahrt")) === false && writes(w).length === 0 && w.server.followedTags.size === 1);
  const s = await w.state();
  check("…and the consent doesn't carry over", !s.enabled && s.tags.length === 0 && s.orphans[0]?.accountId === "1", s);
  await w.controller().setEnabled(true);
  check("…until it is switched on for this one as well", (await w.state()).enabled && (await w.state()).accountId === "2");
}

{
  const w = await user();
  await w.controller().evaluate(w.items);
  w.server.me = "2";
  w.clock.now += DAY + 1;
  w.server.requests = [];
  await w.controller().evaluate(w.items);
  check("the evaluation notices another account too", !(await w.state()).enabled && writes(w).length === 0);
  // Back on the first account: what was left there is cleaned up, even while off.
  w.server.me = "1";
  await w.patch((s) => void (s.nextEvalAt = 0));
  await w.controller().evaluate(w.items);
  const s = await w.state();
  check("a tag left behind is unfollowed on return", !w.server.followedTags.has("raumfahrt") && s.orphans.length === 0 && s.tags.length === 0, s);
}

{
  const w = await user();
  w.allowed = false;
  await w.controller().setEnabled(true);
  w.server.requests = [];
  check("without permission: says so at once", (await w.state()).problem === "permission");
  await w.controller().evaluate(w.items);
  check("…and asks nothing", w.server.requests.length === 0);
  w.allowed = true;
  await w.controller().evaluate(w.items);
  check("permission granted: goes on without waiting a day", w.server.followedTags.has("raumfahrt") && (await w.state()).problem === null);
}

{
  const w = await user();
  await w.settings.setFeedSource({ kind: "list", listId: "3" });
  await w.controller().evaluate(w.items);
  check("a list shows no hashtag posts: nothing is followed", writes(w).length === 0 && (await w.state()).problem === "listFeed");
}

{
  const w = await user();
  w.server.fail = (p) => (p === "/api/v1/followed_tags" ? json(404, {}) : null);
  await w.controller().evaluate(w.items);
  const s = await w.state();
  check("a server without hashtag following: noted, left alone for long", s.problem === "unsupported" && s.nextEvalAt > w.clock.now + 20 * DAY && writes(w).length === 0, s);
}

{
  const w = await user();
  w.server.fail = (p, m) => (m === "POST" ? "lost" : null); // done, but the answer never arrived
  await w.controller().evaluate(w.items);
  let s = await w.state();
  check("a lost answer leaves the tag on record", w.server.followedTags.has("raumfahrt") && s.tags[0]?.status === "pending", s);
  w.server.fail = null;
  w.clock.now += DAY;
  await w.controller().evaluate(w.items);
  s = await w.state();
  check("…and the next look settles and announces it", s.tags[0]?.status === "following" && w.server.followedTags.size === 1 && s.notice?.kind === "followed", s);
}

{
  // Switched off in a tab while the background's follow is on its way.
  const w = await user();
  let off = null;
  w.server.fail = (p, m) => {
    if (m === "POST" && p.endsWith("/follow") && !off) off = w.controller().setEnabled(false);
    return null;
  };
  await w.controller().evaluate(w.items);
  await off;
  const s = await w.state();
  check("switching off wins against a follow in flight", !w.server.followedTags.has("raumfahrt") && !s.enabled && s.tags.length === 0 && s.notice === null, s);
}

{
  const w = await user();
  w.server.fail = (p, m) => (m === "POST" ? json(403, { error: "This action is outside the authorized scopes" }) : null);
  await w.controller().evaluate(w.items);
  const s = await w.state();
  check("refused: nothing on record, the permission is asked for", s.tags.length === 0 && s.problem === "permission" && s.notice === null, s);
  const r = await user();
  r.server.fail = (p) => (/tags\/raumfahrt$/.test(p) ? json(429, {}) : null);
  await r.controller().evaluate(r.items);
  const rs = await r.state();
  check("rate limited: stops at once, tries later", writes(r).length === 0 && rs.nextEvalAt > r.clock.now && rs.nextEvalAt < Math.max(r.clock.now, Date.now()) + DAY, rs); // the server's pause goes by the real clock
}

{
  const w = await user();
  await w.controller().evaluate(w.items);
  w.server.requests = [];
  await w.controller().signingOut(true);
  let s = await w.state();
  check("signing out and keeping the settings: the tags stay, and so does the record of them", w.server.followedTags.size === 1 && s.enabled && s.tags.length === 1 && w.server.requests.length === 0, s);
  await w.controller().evaluate(w.items); // signed in again, to the same account
  s = await w.state();
  check("…so that everything goes on as before", s.enabled && s.tags[0]?.status === "following" && writes(w).length === 0, s);
  await w.controller().signingOut(false);
  check("signing out and deleting the settings unfollows them", w.server.followedTags.size === 0 && (await w.state()).tags.length === 0, await w.state());

  // Somebody else signs in on this device, and there is nothing to follow or to look after.
  const other = await user();
  await other.storage.set("CACHE", "hashtagEvidence", [], 1);
  await other.controller().signingOut(true);
  other.server.me = "2";
  await other.controller().evaluate(other.items);
  check("the settings kept, but another account: off with the first refresh, not with the first candidate", !(await other.state()).enabled && writes(other).length === 0, await other.state());

  const u = await user();
  u.server.followedTags.set("garten", "Garten");
  await u.controller().signingOut(false);
  check("…and none the user follows themselves", u.server.followedTags.size === 1);
  const d = await user();
  await d.controller().evaluate(d.items);
  d.server.fail = () => "drop";
  const t0 = Date.now();
  await d.controller().signingOut(false);
  check("…offline: the sign-out isn't held up", Date.now() - t0 < cfg.evaluation.releaseTimeoutMs + 500);
  const n = await user({ switchOn: null });
  await n.patch((x) => void (x.enabled = true)); // switched on while the server wouldn't say for whom
  await n.controller().signingOut(true);
  check("consent for nobody knows whom doesn't pass to the next account", !(await n.state()).enabled);
}

{
  const w = await user();
  await w.controller().evaluate(w.items);
  await new TopicStore(w.storage).setInterest("Raumfahrt", -1);
  w.clock.now += DAY + 1;
  await w.controller().evaluate(w.items);
  let s = await w.state();
  check("a topic hidden by the user is given up at once", !w.server.followedTags.has("raumfahrt") && s.notice?.why === "hidden", s);
  check("follow again is possible", (await w.controller().resume("raumfahrt", s.notice)) && w.server.followedTags.has("raumfahrt") && (await w.state()).tags[0].protectedUntil > w.clock.now);
  await w.controller().stop("raumfahrt", true);
  s = await w.state();
  check("never means never", s.never.includes("raumfahrt") && s.tags.length === 0);
}

{
  // Loved and locked by hand: no weeks of evidence needed, but still narrow and supplied.
  const w = await user();
  await w.storage.set("CACHE", "hashtagEvidence", [], 1);
  const topics = new TopicStore(w.storage);
  await topics.setInterest("Raumfahrt", 1);
  await topics.setInterest("politics", 1);
  for (const t of ["Raumfahrt", "politics"]) await topics.setLocked(t, true);
  await w.controller().evaluate(w.items); // teaches the pool its rubrics, too
  const s = await w.state();
  check("a topic marked by hand is followed without waiting", s.tags[0]?.tag === "raumfahrt" && s.tags[0].reason.explicit === true, s);
  check("…but a rubric isn't, even by hand", !w.server.requests.some((r) => r.includes("politik")), w.server.requests);
}

{
  const w = await user();
  const abort = new AbortController();
  abort.abort();
  await w.controller().evaluate(w.items, abort.signal);
  check("an abandoned refresh writes nothing to the account", writes(w).length === 0);
}

{
  const s = { ...structuredClone(INITIAL_HASHTAG_STATE), tags: [managed("a"), managed("b", { status: "pending" }), managed("c")] };
  reconcile(s, "1", { names: ["C", "Eigener"], complete: false }, NOW);
  check("an incomplete list proves nothing missing", s.tags.length === 3 && Object.keys(s.cooldown).length === 0);
  reconcile(s, "1", { names: ["C", "Eigener"], complete: true }, NOW);
  check("a complete one does", s.tags.map((t) => t.tag).join() === "c" && s.cooldown.a > NOW && !s.cooldown.b && s.manual.join() === "eigener", s);
}

// ---- decisions about followed tags ---------------------------------------------------------

{
  const input = (stories, tags, more = {}) => ({
    now: NOW, model: model(stories), topics: new Map(), pool: poolViewOf({ n: 1000, df: {} }, {}, []), config: cfg,
    state: { ...structuredClone(INITIAL_HASHTAG_STATE), enabled: true, tags }, ...more,
  });
  const fine = { days: 20, rawPerDay: 10, silentDays: 1 };
  const ignored = ordinaryLog(60, 0.1, 7, (d) => [{ tags: ["dull"], outlet: `o${d % 5}.de`, open: false }]);
  const dull = managed("dull", { since: NOW - 60 * DAY });
  const first = review(dull, fine, input(ignored, [dull]));
  check("one weak evaluation isn't the end", first.leave === null && first.weak === 1, first);
  const third = review({ ...dull, weak: 2 }, fine, input(ignored, [dull]));
  check("three in a row are", third.leave === "faded");
  const read = ordinaryLog(60, 0.1, 7, (d) => [{ tags: ["dull"], outlet: `o${d % 5}.de`, open: d % 4 === 0 }]);
  check("a tag read more than usual stays, and starts afresh", review({ ...dull, weak: 2 }, fine, input(read, [dull])).weak === 0);
  check("nothing is judged during probation", review(managed("dull"), { ...fine, silentDays: 5 }, input(ignored, [dull])).weak === 0);
  // Loved for a long time, and hardly looked at any more.
  const once = ordinaryLog(170, 0.1, 7, (d) => [{ tags: ["dull"], outlet: `o${d % 5}.de`, open: d > 60 }]);
  const old = managed("dull", { since: NOW - 165 * DAY });
  check("what was read long ago doesn't keep a tag", review({ ...old, weak: 2 }, fine, input(once, [old])).leave === "faded");
  const rare = ordinaryLog(170, 0.1, 7, (d) => (d % 10 === 0 ? [{ tags: ["dull"], outlet: `o${d % 5}.de`, open: true }] : []));
  check("…and a few stories, all of them read, do", review({ ...old, weak: 2 }, fine, input(rare, [old])).weak === 0);
  check("a flood ends it even then", review(managed("dull"), { days: 4, rawPerDay: 200, silentDays: 0 }, input(ignored, [dull])).leave === "flood");
  check("a tag nothing comes from is given up", review(dull, { ...fine, silentDays: 40 }, input(ignored, [dull])).leave === "silent");

  const full = Array.from({ length: cfg.control.maxTags }, (_, i) => managed(`m${i}`, { since: NOW - 60 * DAY }));
  const reviews = full.map((tag, i) => ({ tag, leave: null, weak: 0, value: 0.1 + i / 10 }));
  const newcomer = (value) => [{ admitted: true, value, reasons: [], candidate: { tag: "new", explicit: false }, supply: { storiesPerDay: 1 } }];
  check("a full set stays for a slightly better newcomer", plan(reviews, newcomer(0.12), input([], full)) === null);
  const swap = plan(reviews, newcomer(0.3), input([], full));
  check("…and makes room for a clearly better one", swap?.type === "unfollow" && swap.tag.tag === "m0" && swap.why === "replaced");
  check("one follow per few days", plan([], newcomer(1), { ...input([], []), state: { ...structuredClone(INITIAL_HASHTAG_STATE), lastFollowAt: NOW - DAY } }) === null);

  // Two passing tags on the same subject: the narrower one goes first, the wider waits.
  const both = ordinaryLog(120, 0.08, 1, (d) => (d % 2 === 0 ? [{ tags: ["klima", ...(d % 6 ? ["klimawandel"] : ["wetter"])], outlet: `o${d % 5}.de`, open: d % 4 === 0 }] : []));
  const pair = screen({ ...input(both, []), pool: poolViewOf({ n: 1000, df: { klima: 20, klimawandel: 9 } }, {}, []) });
  const verdict = (t) => pair.find((c) => c.tag === t);
  check("the narrower of two is preferred", verdict("klimawandel")?.verdict === "probe" && verdict("klima")?.reasons.includes("narrowerExists"), pair.map((c) => [c.tag, c.verdict, c.reasons]));
  const next = screen({ ...input(both, [managed("klimawandel")]), pool: poolViewOf({ n: 1000, df: { klima: 20, klimawandel: 9 } }, {}, []) });
  check("never an umbrella next to its own compound", next.find((c) => c.tag === "klima")?.reasons.includes("covered"), next.map((c) => [c.tag, c.reasons]));
}

// ---- the gate, through the real pipeline ------------------------------------------------------

{
  const w = world();
  await new LocaleStore(w.storage).save("de-DE");
  await w.patch((s) => Object.assign(s, { enabled: true, accountId: "1", tags: [managed("raumfahrt", { name: "Raumfahrt" })], manual: ["garten"] }));
  await new BlockedOutletStore(w.storage).block("spiegel.de");
  await familiar(w, "tagesschau.de", "zeit.de", "spiegel.de", "der-postillon.com", "youtu.be", "heise.de");
  const at = Date.now() - 3_600_000;
  const T = ["Raumfahrt"];
  const p = (o) => post({ at, ...o });
  const good = p({ by: "50", url: "https://www.tagesschau.de/raum/gut", tags: T });
  const both = [p({ by: "51", url: "https://www.tagesschau.de/raum/beide", tags: T }), p({ by: "10", url: "https://www.tagesschau.de/raum/beide", tags: [] })];
  const boosted = { ...p({ by: "10", url: null }), card: null, reblog: p({ by: "52", url: "https://fremd.example/geteilt", tags: T }) };
  w.server.timeline = [
    good, ...both, boosted,
    p({ by: "11", url: "https://klein.example/eigene-quelle", tags: T }), // followed account: untouched, whatever its domain
    p({ by: "53", url: "https://unbekannt.example/x", tags: T }),
    p({ by: "54", url: null, tags: T }),
    p({ by: "55", url: "https://www.zeit.de/antwort", tags: T, in_reply_to_id: "9" }),
    p({ by: "56", url: "https://www.zeit.de/warnung", tags: T, sensitive: true }),
    p({ by: "57", url: "https://www.zeit.de/englisch", tags: T, language: "en" }),
    p({ by: "58", url: "https://www.zeit.de/neu", tags: T, account: { id: "58", acct: "u58", display_name: "", url: "", followers_count: 0, created_at: new Date(Date.now() - DAY).toISOString() } }),
    p({ by: "59", url: "https://www.zeit.de/viele", tags: [...T, ...Array.from({ length: 14 }, (_, i) => `x${i}`)] }),
    p({ by: "60", url: "https://www.spiegel.de/gesperrt", tags: T }),
    p({ by: "61", url: "https://www.der-postillon.com/satire", tags: T }),
    p({ by: "62", url: "https://youtu.be/abcdefghijk", tags: T }),
    p({ by: "63", url: "https://unbekannt.example/garten", tags: ["Garten", ...T] }), // through a tag the user follows: untouched
    p({ by: "1", url: "https://unbekannt.example/selbst", tags: T }), // the user's own post
  ];
  const topics = new TopicStore(w.storage);
  const refresher = new FeedRefresher(w.platform, w.settings, topics, INSTANCE);
  const { newItems } = await refresher.refresh(new Set());
  await refresher.commitCursor();
  const by = new Map(newItems.map((i) => [new URL(i.canonicalUrl).pathname, i]));
  check("the right stories come through", [...by.keys()].sort().join() === ["/eigene-quelle", "/garten", "/geteilt", "/raum/beide", "/raum/gut", "/selbst"].join(), [...by.keys()]);
  const via = by.get("/raum/gut");
  check("a stranger's story says how it came", via?.viaTag === "Raumfahrt");
  check("…shows nothing the stranger wrote, and doesn't link the post", via.postUrl === null && !JSON.stringify(via).includes("own words"), via);
  check("shared by a followed account too: an ordinary story", by.get("/raum/beide").viaTag === undefined && by.get("/raum/beide").postUrl !== null);
  check("ordinary stories carry no mark", ["/eigene-quelle", "/garten", "/geteilt", "/selbst"].every((k) => by.get(k).viaTag === undefined));
  check("one request asks about all unknown accounts", w.server.requests.filter((r) => r.includes("relationships")).length === 1);
  check("ranking: averagely popular, never at the very top", via.popularity === cfg.gate.neutralPopularity && via.score <= cfg.gate.maxScore);
  const { df } = await new CooccurrenceStore(w.storage).snapshot();
  check("neither what a tag brings nor what was boosted from a site nobody knows counts into the topic statistics", (df.Raumfahrt ?? 0) === 3, df);
  check("…and the hashtags of the user's own sources do", Object.keys((await new CooccurrenceStore(w.storage).snapshot()).hashtags.Raumfahrt ?? {}).join() === "raumfahrt");

  // Next refresh: accounts are remembered; the per-tag room is limited.
  const wall = new WallCacheStore(w.storage);
  await wall.save(newItems);
  w.server.requests = [];
  w.server.timeline = [
    ...Array.from({ length: 6 }, (_, i) => p({ by: "50", url: `https://www.tagesschau.de/raum/n${i}`, tags: T })),
    p({ by: "10", url: "https://www.tagesschau.de/raum/gut", tags: [] }),
  ];
  const second = await refresher.refresh(new Set(newItems.map((i) => i.canonicalUrl)));
  check("known accounts aren't asked about again", !w.server.requests.some((r) => r.includes("relationships")));
  check("at most a few stories per tag in the pool", second.newItems.filter((i) => i.viaTag).length === cfg.gate.maxPerTagInPool - 1, second.newItems.length);
  const updated = await new StatsUpdater(w.platform, topics, INSTANCE).update(newItems, second.knownStatuses);
  check("a followed account shares it later: the mark goes", updated.find((i) => i.canonicalUrl.endsWith("/raum/gut")).viaTag === undefined);

  // The page can't be read: nothing vouches for it.
  w.server.brokenPages = new Set(["www.heise.de"]);
  await wall.save([]);
  w.server.timeline = [p({ by: "50", url: "https://www.heise.de/kaputt", tags: T }), p({ by: "10", url: "https://www.heise.de/quelle" })];
  const third = await new FeedRefresher(w.platform, w.settings, topics, INSTANCE).refresh(new Set());
  check("a stranger's story needs its page; a followed account's doesn't", third.newItems.map((i) => i.canonicalUrl).join() === "https://www.heise.de/quelle", third.newItems.map((i) => i.canonicalUrl));

  // The server won't say who is followed: strangers' rules for everybody unknown.
  w.server.brokenPages = null;
  await w.storage.delete("CACHE", "hashtagAccounts");
  await wall.save([]);
  w.server.fail = (path) => (path.endsWith("relationships") ? json(500, {}) : null);
  w.server.timeline = [p({ by: "77", url: "https://unbekannt.example/y", tags: T }), p({ by: "10", url: "https://www.tagesschau.de/z", tags: T })];
  const fourth = await new FeedRefresher(w.platform, w.settings, topics, INSTANCE).refresh(new Set());
  check("in doubt a stranger is a stranger", fourth.newItems.length === 1 && fourth.newItems[0].viaTag === "Raumfahrt", fourth.newItems.map((i) => [i.canonicalUrl, i.viaTag, i.sharers]));
}

{
  const w = world();
  w.server.timeline = [post({ by: "99", url: "https://unbekannt.example/frei", tags: ["Garten"], at: Date.now() - 1000 })];
  const { newItems } = await new FeedRefresher(w.platform, w.settings, new TopicStore(w.storage), INSTANCE).refresh(new Set());
  check("feature never used: the timeline is untouched, no extra request", newItems.length === 1 && newItems[0].viaTag === undefined && !w.server.requests.some((r) => /relationships|tags/.test(r)));
}

// ---- whose stories may come in ---------------------------------------------------------------

{
  const w = world();
  const known = async () => [...(await recognisedOutlets(w.storage))].sort().join();
  const by = (acct, more = {}) => ({ account: { id: acct, acct: `${acct}@a.example`, displayName: acct }, card: null, content: "", ...more });
  /** A run of the pipeline on one day: who brought what, and what the pages said. */
  const day = async (at, ...posts) => {
    const book = await SourceBook.open(w.storage, at);
    for (const [status, url, claim = "news"] of posts) {
      book.brought(status, url, true);
      if (!status.viaTag) book.read(url, claim);
    }
    await book.close();
  };
  const at = Date.now() - 3 * DAY;
  await day(at, [by("anna"), "https://www.zeit.de/a"], [by("anna"), "https://blog.example/einmal", "article"]);
  check("an outlet seen once is no familiar one", (await known()) === "");
  await day(at + DAY, [by("bert"), "https://www.zeit.de/b"], [by("bert"), "https://blog.example/nochmal", "article"], [by("fremd", { viaTag: "KI" }), "https://fremd.example/x"]);
  await day(at + 2 * DAY, [by("fremd", { viaTag: "KI" }), "https://fremd.example/y"]);
  check("the outlets the followed accounts bring again and again are, if their pages declare news; what a hashtag brought never becomes one", (await known()) === "zeit.de", await known());
  const candidate = (website, more = {}) => ({ acct: "a@b.example", name: "x", kind: "outlet", satire: false, website, ...more });
  await w.storage.set("CACHE", "discover:wikidata:de:de", { at: NOW - 400 * DAY, value: [candidate("https://www.taz.de/"), candidate("https://witz.example/"), candidate("https://person.example/", { kind: "person" }), candidate(null)] }, 2);
  w.server.requests = [];
  await new SatireSources(w.storage).add("witz.example");
  check("…and what \"Find news sources\" has found before, without satire and people", (await known()) === "taz.de,zeit.de", await known());
  check("…without asking anybody", w.server.requests.length === 0);
  await new SatireSources(w.storage).add("zeit.de");
  check("satire never is", (await known()) === "taz.de", await known());
}

// ---- the exposure log --------------------------------------------------------------------------

{
  const w = world();
  const log1 = new EvidenceLog(w.storage, w.locks, () => NOW);
  const log2 = new EvidenceLog(w.storage, w.locks, () => NOW + 1000);
  const item = (n) => ({ url: `https://a.de/${n}`, topics: ["Klimawandel", "ki", "ki"], outletDomain: "a.de" });
  log1.shown(item(1), "top");
  log1.opened(item(1), "top");
  log2.shown(item(2), "lead");
  log2.dismissed(item(2), "lead", true);
  await Promise.all([log1.flush(), log2.flush()]);
  log2.shown(item(1), "lowRow"); // in the next edition, further down
  await log2.flush();
  const all = await log1.load();
  const one = all.find((s) => s.id === storyId("https://a.de/1"));
  check("two tabs don't lose each other's observations", all.length === 2 && all.find((s) => s !== one).dismissed === true, all);
  check("the first sight and the open are kept", one.zone === "top" && one.opened === NOW && one.topics.join() === "Klimawandel,ki" && all.length === 2, one);
  log2.dismissed(item(2), "lead", false);
  await log2.flush();
  check("\"Less like this\" taken back is taken back here, too", (await log1.load()).find((s) => s.id !== one.id).dismissed === false);
  check("no address in the log", !JSON.stringify(all).includes("https://"));
  check("the diary is cache, not profile", (await w.storage.list("PROFILE")).length === 0);
  await log1.clear();
  check("clearing forgets it", (await log1.load()).length === 0);
}

{
  const w = await user();
  await w.controller().evaluate(w.items);
  const { text } = await new ProfileTransfer(w.storage).exportFile();
  check("neither consent, tags nor reading diary are in a saved profile file", !/hashtag|raumfahrt.*following/i.test(text) && ACCOUNT_BOUND_KEYS.includes("hashtagFollow"), text);
  await w.controller().setEnabled(false);
  check("off: unfollowed, and the diary is gone", w.server.followedTags.size === 0 && !(await w.storage.list("CACHE")).includes("hashtagEvidence"));
}

// ---- the front page -------------------------------------------------------------------------------

{
  const story = (n, more = {}) => ({
    claim: "news", canonicalUrl: `https://o${n % 9}.de/${n}`, postUrl: null, sharers: {}, sourcePostCreatedAt: new Date(NOW - 3_600_000 - n * 1000).toISOString(),
    kind: "article", title: `Story ${n}`, description: "", imageUrl: "https://o.de/x.jpg", outletDomain: `o${n % 9}.de`, tags: [], topics: [],
    engagement: { favourites: 0, reblogs: 0 }, popularity: 0.5, score: 0.5, interestSignal: 0, gatingTopic: null, read: false,
    section: ["germany", "world", "economy", "sport"][n % 4], ...more,
  });
  const own = Array.from({ length: 60 }, (_, i) => story(i));
  const strong = { popularity: 1, score: 5, sourcePostCreatedAt: new Date(NOW - 1000).toISOString() };
  const via = [0, 1, 2].flatMap((i) => [story(100 + i, { ...strong, viaTag: "Raumfahrt" }), story(200 + i, { ...strong, viaTag: "Bahn" }), story(300 + i, { ...strong, viaTag: "Rente" })]);
  const edition = compose([...own, ...via], null, { now: NOW });
  const viaUrls = new Set(via.map((i) => i.canonicalUrl));
  const block = edition.blocks.find((b) => b.kind === "topics");
  const elsewhere = edition.blocks.filter((b) => b.kind !== "topics").flatMap((b) => [...b.stories, ...b.overflow]).filter((s) => viaUrls.has(s.leadUrl));
  check("tag stories have their own block and are nowhere else", block?.stories.length === getConfig().ui.edition.topics.max && elsewhere.length === 0, edition.blocks.map((b) => [b.key, b.stories.length]));
  check("…never the lead", !viaUrls.has(edition.lead));
  const tagOf = (s) => via.find((i) => i.canonicalUrl === s.leadUrl).viaTag;
  const per = block.stories.map(tagOf);
  check("…at most two of one hashtag, nothing behind a button", per.every((t) => per.filter((x) => x === t).length <= 2) && block.overflow.length === 0, per);
  check("…below what happened next, above the sections", edition.blocks.findIndex((b) => b.kind === "topics") === edition.blocks.findIndex((b) => b.kind === "section") - 1);
  check("strangers' finds alone make no edition", compose(via, null, { now: NOW }).blocks.length === 0);
  const repeated = compose([...own, ...via], null, { now: NOW, sameStory: (a, b) => a.section === b.section });
  check("nothing the overview has already", !repeated.blocks.some((b) => b.kind === "topics"), repeated.blocks.map((b) => b.key));

  const page = pageOf(edition, [...own, ...via], (i) => i.outletDomain);
  const [overview, ...inner] = frontViews(page);
  check("the overview has them, no other view", overview.id === "overview" && overview.topics.length === 4 && inner.every((v) => v.topics.length === 0 && storiesIn(v).every((s) => !s.viaTag)));
  const zones = zonesOf([overview, ...inner]);
  check("every story stands in one zone", storiesIn(overview).every((s, i) => zones.get(s.url) === (i === 0 ? "lead" : s.viaTag ? "topics" : "top")) && inner.every((v) => storiesIn(v).every((s, i) => zones.get(s.url) === (v.lead ? (i === 0 ? "sectionLead" : i <= cfg.evidence.lowRowFrom ? "row" : "lowRow") : i < cfg.evidence.lowRowFrom ? "row" : "lowRow"))), [...zones.values()]);
  const [stranger] = overview.topics;
  check("\"Why am I seeing this?\" names the hashtag and no stranger", reasons(stranger, true).join() === `Die Meldung kam über #${stranger.viaTag}. Der Hashtag wurde für Sie abonniert, weil Sie das Thema interessiert.`, reasons(stranger, true));

  // A hashtag given up, in any tab: the next edition does without what it brought.
  const w = world();
  await w.patch((s) => void s.tags.push(managed("raumfahrt"), managed("bahn", { status: "leaving" })));
  const pool = { currentItems: [...own, ...via], markRead() {} };
  const desk = new EditionDesk({ storage: w.storage, pool, editions: new EditionStore(w.storage), history: { list: async () => [] }, steering: { load: async () => {}, excludes: () => false }, languages: new StoryLanguageStore(w.storage), sources: new PageGate(w.storage), now: () => NOW });
  const made = await desk.compose(null);
  check("only hashtags still followed bring stories", made.page.blocks.find((b) => b.kind === "topics").stories.every((s) => s.viaTag === "Raumfahrt"), made.page.blocks.find((b) => b.kind === "topics"));
  check("…that is what the state says", bringsStories(await w.state(), "raumfahrt") && !bringsStories(await w.state(), "bahn") && !bringsStories(await w.state(), "rente"));

  check("without tag stories the page is as before", !compose(own, null, { now: NOW }).blocks.some((b) => b.kind === "topics"));
  const mixed = compose([...own, ...via], null, { now: NOW, cluster: () => [{ leadUrl: via[0].canonicalUrl, memberUrls: [own[0].canonicalUrl] }] });
  const joined = mixed.blocks.filter((b) => b.kind !== "topics").flatMap((b) => [...b.stories, ...b.overflow]).find((s) => s.memberUrls.length > 0);
  check("a story a followed outlet has too is that outlet's, and gains nothing", joined === undefined && !mixed.blocks.flatMap((b) => [...b.stories, ...b.overflow]).some((s) => s.leadUrl === via[0].canonicalUrl), joined);
}

{
  const reason = { shown: 15, opened: 12, days: 21 };
  check("the reason in plain words", reasonText(reason) === "12 von 15 Meldungen gelesen in 3 Wochen" && reasonText({ ...reason, days: 4 }) === "12 von 15 Meldungen gelesen in 1 Woche", reasonText(reason));
  const notice = { kind: "followed", tag: "klimawandel", name: "klimawandel", at: NOW, reason };
  check("…and the announcement", noticeText(notice) === "Neu abonniert: #klimawandel – weil Sie oft darüber lesen." && noticeText({ ...notice, kind: "unfollowed", why: "silent" }) === "Nicht mehr abonniert: #klimawandel – weil lange nichts Neues kam." && !noticeText({ ...notice, reason: { ...reason, explicit: true } }).includes("oft"));
}

// ---- operating characteristics --------------------------------------------------------------------

{
  // A small run of what scripts/dev/hashtag-sim.mjs reports at length.
  const run = (who, n, opts = {}) => characterise(USERS[who], n, { days: 180, every: 4, ...opts });
  const two = run("two narrow interests", 6);
  check("simulation: a real interest is found within 6 months", two.reached >= 0.8 && two.broad === 0, two.reached);
  check("simulation: …and little of the page is taken", two.maxPageShare < 0.1, two.maxPageShare);
  check("simulation: …for a few requests a day", two.maxRequestsPerDay < 5, two.maxRequestsPerDay);
  check("simulation: …without flicker", two.unfollowsPerMonth <= 0.05, two.unfollowsPerMonth);
  // The first version took 61 days in the median, and 15 of 17 were gone within 210.
  const past = USERS["interest ends after 90 days"];
  const gone = goodbyes(run("interest ends after 90 days", 8, { days: past.until + 210 }).runs, past.until);
  check("simulation: an interest that ended isn't followed for long", gone.length >= 8 && gone[Math.floor(gone.length / 2)] <= 70 && gone.filter(Number.isFinite).length >= 0.85 * gone.length, gone);
  let wrong = two.falsePerMonth;
  let broad = two.broad;
  let doubles = two.doubles;
  for (const who of ["heavy clicker, none", "average user, none", "one-day binge", "loves one outlet", "5 opens a week, none"]) {
    const c = run(who, 3);
    wrong += c.falsePerMonth;
    broad += c.broad;
  }
  check("simulation: nobody without an interest gets a tag", wrong === 0, wrong);
  for (const opts of [{ world: { smallServer: true } }, { world: { rubricsKnown: false } }, { places: "steep" }, { places: "flat" }]) {
    for (const who of ["broad: politics", "average user, none"]) {
      const c = run(who, 2, opts);
      broad += c.broad;
      wrong += c.falsePerMonth;
      doubles += c.doubles;
    }
  }
  check("simulation: never a broad tag, even on a small server, without rubrics, or read quite differently than assumed", broad === 0 && wrong === 0, { broad, wrong });
  check("simulation: never two hashtags of one topic", doubles === 0, doubles);
}

console.log(`hashtags: ${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  FAIL ${f}`);
process.exit(failures.length === 0 ? 0 : 1);

/**
 * Topics: how raw tags become clean topics (docs/TOPICS.md). Runs in Node
 * against the compiled output in public/dist (`npm test` builds first), with the
 * shipped config and the shipped dictionary, on the tags of 1480 real stories
 * and hand-made labels (scripts/fixtures/topics/).
 *
 * The floors below are a little under what was measured when they were set. A
 * wrong merge or a wrong broader topic can hide stories the user wants to see;
 * a missed one costs a line in a list. So precision is held much tighter.
 *
 * Run: `npm test` (or `tsc && node scripts/topics.test.mjs`).
 */
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const B = "../public/dist";
const file = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const configFile = JSON.parse(file("../public/config.json"));
const dictionaryText = file("../public/topics/topics.txt");
globalThis.__APP_CONFIG__ = structuredClone(configFile);
globalThis.__APP_STRINGS__ = { "en-US": JSON.parse(file("../public/lang/en-US.json")), "de-DE": JSON.parse(file("../public/lang/de-DE.json")) };
globalThis.__APP_TOPICS__ = dictionaryText;
// Nothing here may touch the network.
let fetches = 0;
globalThis.fetch = async (url) => {
  fetches++;
  throw new Error(`unexpected request: ${url}`);
};

const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
const { loadConfig, getConfig, DEFAULT_CONFIG } = await import(`${B}/config/Config.js`);
await loadConfig();
const { loadStrings } = await import(`${B}/lang/Strings.js`);
await loadStrings("de-DE");
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { tagText, foldKey, unwrap, isJunk, namesOutlet, shorterForms } = await import(`${B}/topics/tagText.js`);
const { EntityIndex, KIND_LETTERS } = await import(`${B}/topics/EntityIndex.js`);
const { TopicLinker } = await import(`${B}/topics/TopicLinker.js`);
const { TagNormalizer, topicLabel } = await import(`${B}/topics/TagNormalizer.js`);
const { CooccurrenceStore } = await import(`${B}/topics/CooccurrenceStore.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { TopicHierarchy } = await import(`${B}/topics/TopicHierarchy.js`);
const { TopicScorer } = await import(`${B}/topics/TopicScorer.js`);
const { TopicCatalog } = await import(`${B}/topics/TopicCatalog.js`);
const { WikipediaLookup, readAnswer, describe, questions } = await import(`${B}/topics/WikipediaLookup.js`);
const stats = await import(`${B}/topics/tagStatistics.js`);
const { InterestLearner } = await import(`${B}/topics/InterestLearner.js`);
const { TopicTagger } = await import(`${B}/pipeline/stages/TopicTagger.js`);
const { ProfileTransfer } = await import(`${B}/app/ProfileTransfer.js`);
const { SEED_TOPIC_ROOTS, TOPIC_ROOTS } = await import(`${B}/domain/taxonomy.js`);
const { BRANCH, PARENTS } = await import("./dev/topics/curated.mjs");

let passed = 0;
const failures = [];
function check(name, cond, detail = "") {
  if (cond) passed++;
  else failures.push(detail === "" ? name : `${name} — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
}
const percent = (n, of) => (100 * n) / of;

const cfg = getConfig();
const K = cfg.topics;
const DAY = 24 * 60 * 60 * 1000;
const labels = JSON.parse(file("fixtures/topics/labels.json"));
const corpus = JSON.parse(file("fixtures/topics/stories.json"));
const stories = corpus.stories.map(([hour, outlet, language, tags]) => ({ hour, outlet: corpus.outlets[outlet], language, tags }));
const index = EntityIndex.parse(dictionaryText);
const linker = new TopicLinker(index);
const tagOf = (s) => ({ language: s.slice(0, 2), tag: s.slice(3) });
const idOf = (s, by = linker) => by.link(tagOf(s).tag, { language: tagOf(s).language })?.id ?? null;

function memBackend() {
  const store = new Map();
  const at = (tier, key) => `${tier}:${key}`;
  return {
    async get(tier, key) {
      const v = store.get(at(tier, key));
      return v === undefined ? null : structuredClone(v);
    },
    async set(tier, key, value) {
      store.set(at(tier, key), structuredClone(value));
    },
    async remove(tier, key) {
      store.delete(at(tier, key));
    },
    async keys(tier) {
      return [...store.keys()].filter((k) => k.startsWith(`${tier}:`)).map((k) => k.slice(tier.length + 1));
    },
  };
}
const memStorage = () => new StorageFacade(memBackend());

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

/** Tag stories the way the pipeline does, one run a day, and return what came of it. */
async function read(list, { days = 8, storage = memStorage(), now = () => Date.parse(corpus.from) } = {}) {
  const counts = new CooccurrenceStore(storage, now);
  const topics = new TopicStore(storage);
  const hierarchy = new TopicHierarchy(topics, counts, K);
  for (let day = 0; day < days; day++) {
    const tagger = new TopicTagger(new TagNormalizer(storage), counts);
    await tagger.prepare();
    for (const s of list) if (Math.floor(s.hour / 24) === day) await tagger.tag(s.tags, { outlet: s.outlet, language: s.language });
    await tagger.flush();
    await hierarchy.recompute();
  }
  return { storage, counts, topics, hierarchy, tree: await topics.getTree(), data: await counts.snapshot() };
}
const inUse = (tree) => Object.values(tree).filter((n) => n.df > 0);

// ---- text ---------------------------------------------------------------------

{
  const key = (s) => foldKey(unwrap(tagText(s)));
  const same = ["Künstliche Intelligenz", "#KünstlicheIntelligenz", "künstliche-intelligenz", "kunstlicheintelligenz", "Schwerpunkt Künstliche Intelligenz", "topic:Künstliche Intelligenz", "Künstliche Intelligenz 2026"];
  check("spellings of one tag share a key", new Set(same.map(key)).size === 1, same.map(key));
  check("entities are decoded, also when escaped twice", tagText("Krisen &amp;amp; Konflikte") === "Krisen & Konflikte" && tagText("Men&#39;s") === "Men's");
  check("ß, ø and accents fold", foldKey("Fußball") === "fussball" && foldKey("Élysée") === "elysee" && foldKey("Tromsø") === "tromso");
  check("an abbreviation in brackets goes", key("Alternative für Deutschland (AfD)") === key("Alternative für Deutschland") && key("SpaceX (Space Exploration Technologies Corporation)") === "spacex");
  check("a bracket that tells two apart stays", key("Frankfurt (Oder)") !== key("Frankfurt"));
  check("a number that is the name stays", key("G20") === "g20" && key("2. Bundesliga") === "2bundesliga" && key("F-16") === "f16");
  const junk = ["100312362", "pagetype:story", "lang:English", "package-dmcyOnBhY2thZ2U6MTA1MTYzNA==", "11.00", "1000-1999", "eoy-2026-package", "k", "News", "Eilmeldung", "Thursday", "Liveblog", "", "#", "constructor", "Weinheim Schwetzingen Rheinneckar Rhein-Neckar Kreis Leimen Schriesheim Ladenburg"];
  check("codes, rubrics, lists and built-ins are no topics", junk.every((t) => isJunk(tagText(t))), junk.filter((t) => !isJunk(tagText(t))));
  const real = ["Category: AI", "topic:Immigration", "KI", "EU", "G20-Gipfel", "2. Bundesliga", "Bundestagswahl 2025", "40c3", "Stadt Köln"];
  check("real topics are not junk", real.every((t) => !isJunk(tagText(t))), real.filter((t) => isJunk(tagText(t))));
  check("an outlet's own name is no topic there", namesOutlet("tagesschaude", "tagesschau.de") && namesOutlet("heiseserien", "heise.de") && namesOutlet("taz", "taz.de"));
  check("… short names only exactly, and elsewhere it is one", !namesOutlet("dwdl", "dw.com") && !namesOutlet("tagesschau", "taz.de"));
  check("singulars come from known endings, never too short", shorterForms("drohnen", "de").includes("drohne") && shorterForms("reise", "de").length === 0);
}

// ---- merges, on the hand-made labels -------------------------------------------

{
  const pairs = labels.same.flatMap((g) => g.flatMap((a, i) => g.slice(i + 1).map((b) => [a, b])));
  const joined = ([a, b]) => idOf(a) !== null && idOf(a) === idOf(b);
  const cross = pairs.filter(([a, b]) => a.slice(0, 2) !== b.slice(0, 2));
  const found = pairs.filter(joined).length;
  const wrong = labels.different.filter(joined);
  check("at least 150 labelled groups and 300 look-alikes", labels.same.length >= 150 && labels.different.length >= 300);
  check("spellings and translations come together (≥ 93 %)", percent(found, pairs.length) >= 93, percent(found, pairs.length).toFixed(1));
  check("… across languages just as well", percent(cross.filter(joined).length, cross.length) >= 93, percent(cross.filter(joined).length, cross.length).toFixed(1));
  check("look-alikes stay apart (≤ 8 of 313)", wrong.length <= 8, wrong.map((p) => p.join(" = ")));
  check("precision ≥ 98 %", percent(found, found + wrong.length) >= 98);
  // Tags of the later days, which a dictionary built from the first four had never seen: judged one by one.
  const right = labels.judged.filter(([, , ok]) => ok);
  const kept = right.filter(([tag, id]) => idOf(tag) === id).length;
  check("the hold-out sample was right in ≥ 97 %", percent(right.length, labels.judged.length) >= 97);
  check("… and what was right still is (≥ 95 %)", percent(kept, right.length) >= 95, right.filter(([tag, id]) => idOf(tag) !== id).map(([t, id]) => `${t}: ${id} → ${idOf(t)}`));
  check("… and the mistakes found then are gone", labels.judged.filter(([tag, id, ok]) => !ok && idOf(tag) === id).length <= 2);

  const one = (id, ...tags) => tags.every((t) => idOf(t) === id);
  check("one topic, many ways to write it: AI", one("Künstliche Intelligenz", "de:KI", "de:K.I.", "de:Künstliche Intelligenz", "en:AI", "en:artificial-intelligence", "fr:Intelligence artificielle"));
  check("… climate change", one("Klimawandel", "de:Klimawandel", "en:climate change", "fr:changement climatique"));
  check("… the war in Ukraine", one("Russisch-Ukrainischer Krieg", "de:Ukraine-Krieg", "en:war in Ukraine", "de:Ukrainekrieg"));
  check("… names that are one thing in both languages", ["Google", "Xbox", "Africa", "Ireland", "País Vasco", "Verfassungsschutz"].every((t) => idOf(`de:${t}`) === idOf(`en:${t}`)));
  check("… football", one("Fußball", "de:Fußball", "de:Fussball", "de:fussball"));
  check("… an election and its year", idOf("de:Bundestagswahl 2025") === idOf("de:Bundestagswahl"));
  check("a word of its own language is not explained by another's", idOf("de:Rat") === "rat" && idOf("de:ICE") === "ice");
  check("unknown language: only what German and English agree on", linker.link("Klimawandel")?.id === "Klimawandel" && linker.link("brand")?.entity === undefined);
}

// ---- the dictionary file ----------------------------------------------------------

{
  const entities = [...index.entities()];
  check("the dictionary has a few thousand topics", entities.length > 3000 && entities.length < 6000, entities.length);
  check("… and stays small (≤ 600 KB)", Buffer.byteLength(dictionaryText) <= 600 * 1024, Buffer.byteLength(dictionaryText));
  check("every topic has a name, a number and a kind", entities.every((e) => Object.values(e.names).some(Boolean) && /^Q\d+$/.test(e.qid) && Object.values(KIND_LETTERS).includes(e.kind)));
  check("every broader topic is in it", entities.every((e) => e.parent === null || index.get(e.parent)), entities.filter((e) => e.parent && !index.get(e.parent)).map((e) => e.id));
  const loops = entities.filter((e) => {
    const seen = new Set([e.id]);
    for (let up = e.parent; up; up = index.get(up)?.parent) {
      if (seen.has(up)) return true;
      seen.add(up);
    }
    return seen.size > cfg.profileTransfer.maxTopicDepth;
  });
  check("no circles, and never deeper than a saved profile may be", loops.length === 0, loops.map((e) => e.id));
  check("no country belongs to a root (hiding \"world\" must not hide it)", ["Deutschland", "Frankreich", "Vereinigte Staaten"].every((c) => index.get(c)?.parent === null));
  check("it names its sources and licence", /Wikidata/.test(dictionaryText) && /CC BY-SA 4\.0/.test(dictionaryText) && /IPTC/.test(dictionaryText));
  check("a broken line is skipped, not fatal", EntityIndex.parse("garbage\n\tx\n!\n!\tzz\ta,b\nA\t1\ts\t\tA\t\ta").size === 1);
}

// ---- the tree of docs/TOPICS.md §3.4 -------------------------------------------------

{
  // Whoever adds a root decides that a general reader would take it for the name of a section, and writes it down there.
  const documented = ["politics", "business", "Arbeit (Sozialwissenschaften)", "technology", "science", "health", "environment", "Wetter", "culture", "Religion", "Ausbildung", "sports", "justice", "conflict", "disaster"];
  const doc = file("../docs/TOPICS.md").split("### 3.4")[1].split("### 3.5")[0];
  check("the roots are the documented ones, and no others", isDeepStrictEqual([...SEED_TOPIC_ROOTS], documented), SEED_TOPIC_ROOTS);
  check("… documented they are", documented.every((id) => doc.includes(`| \`${id}\` |`)) && (doc.match(/^\| `[^`]+` \|/gm) ?? []).length === documented.length, documented.filter((id) => !doc.includes(`| \`${id}\` |`)));
  check("the dictionary is built for exactly these", isDeepStrictEqual(new Set(Object.values(BRANCH).filter(Boolean)), new Set(documented)));
  check("… which stand at its top", documented.every((id) => index.get(id)?.parent === null), documented.filter((id) => index.get(id)?.parent !== null));
  const topOf = (id) => {
    let at = index.get(id);
    while (at.parent) at = index.get(at.parent);
    return at.id;
  };
  const sizes = new Map();
  for (const { id } of index.entities()) sizes.set(topOf(id), (sizes.get(topOf(id)) ?? 0) + 1);
  const heaps = [...sizes].filter(([id, n]) => n > 20 && !documented.includes(id) && index.get(id).kind !== "place");
  check("nothing else gathers topics like a root", heaps.length === 0, heaps);
  check("no root is empty", documented.every((id) => sizes.get(id) >= 5), [...sizes].filter(([id]) => documented.includes(id)));
  check("readers look for four of them under a country", isDeepStrictEqual(TOPIC_ROOTS.filter((r) => r.byCountry).map((r) => r.id), ["politics", "justice", "conflict", "disaster"]));

  const under = (id, root) => topOf(id) === root;
  check("school, work, church and weather have roots of their own", under("Schule", "Ausbildung") && under("Gewerkschaft", "Arbeit (Sozialwissenschaften)") && under("Papst", "Religion") && under("Regen", "Wetter") && under("Schnee", "Wetter"));
  const alone = ["society", "world", "opinion", "Weihnachten", "Silvester", "Ostern", "Familie", "Kind", "Lebensstil", "Reise"];
  check("society, a place, a form, feasts and everyday life have none", alone.every((id) => index.get(id)?.parent === null && !documented.includes(id)), alone.filter((id) => index.get(id)?.parent !== null));
  check("… nor has what belongs to them", ["Weihnachtsmarkt", "Heiliger Abend", "Einsamkeit"].every((id) => !documented.includes(topOf(id))));
  check("rights, discrimination, poverty and welfare are politics: news of a country, not of nowhere", ["Pressefreiheit", "Diskriminierung", "Rassismus", "Armut", "Obdachlosigkeit", "Grundsicherung"].every((id) => under(id, "politics")));
  check("drugs are mostly a matter of the police", under("Droge", "justice") && under("Kokain", "justice") && index.get("Kokain").parent === "Droge");
  check("what the hand files elsewhere takes along what is below it", under("Schulden", "business") && under("Monopol", "business") && under("Straftat", "justice"));
  check("a topic keeps its id when a word for it goes to another", index.get("Techno")?.parent === "Musik" && index.find("Techno", "de").id === "Techno" && index.find("Techno", "fr").id === "technology" && index.get("Allianz SE") && index.find("Allianz", "de") === undefined && index.find("Allianz", "en").id === "Allianz SE");
  const news = [...index.entities()].filter((e) => e.isNews);
  check("general words that tell news of a country: few, all general, none under a subject", news.length >= 8 && news.length <= 40 && news.every((e) => e.general && ["politics", "justice", "conflict", "disaster"].includes(topOf(e.id))) && ["Regierung", "Krieg", "Wahl"].every((id) => index.get(id).isNews) && !index.get("Sicherheit").isNews, news.map((e) => e.id));
  check("nothing is filed under society any more", ![...index.entities()].some((e) => e.parent === "society") && !PARENTS.society);
  check("entertainment is below culture, not the same as it", index.get("entertainment")?.parent === "culture" && idOf("en:entertainment") === "entertainment" && under("Netflix", "culture") && index.get("Netflix").parent === "entertainment");
  check("an outlet among the tags is no subject", ["NDR Info", "Die Tageszeitung", "The New York Times"].every((id) => index.get(id)?.parent === null));
  check("somebody of several trades belongs to none of them for one", index.get("Jesus von Nazaret")?.parent === null && index.get("Joanne K. Rowling")?.parent === "culture");
  check("roots and \"society\" say too little for a headline", ["society", "politics", "culture", "entertainment", "world"].every((id) => index.get(id).general && !linker.isTelling(id)));
  check("… weather, religion and education say enough", ["Wetter", "Religion", "Ausbildung"].every((id) => linker.isTelling(id)));
}

// ---- a week of real stories --------------------------------------------------------

const week = await read(stories);
{
  const { tree, data } = week;
  const nodes = inUse(tree);
  check("a week gives a list one can read (≤ 420 topics from half the stories)", nodes.length <= 420 && nodes.length >= 200, nodes.length);
  const unknown = nodes.filter((n) => !linker.entity(n.id));
  check("≥ 90 % of them are known topics", percent(nodes.length - unknown.length, nodes.length) >= 90, unknown.map((n) => n.id));
  const stillThere = labels.noise.filter((t) => !isJunk(tagText(t)) && stories.some((s) => s.tags.includes(t))).filter((t) =>
    stories.some((s) => s.tags.includes(t) && ((l) => l && !l.entity && tree[l.id]?.df > 0)(linker.link(t, s))),
  );
  check("rubrics, formats and codes are gone (≤ 3 % left)", stillThere.length <= 0.03 * labels.noise.length, stillThere);
  const often = labels.topics.filter((t) => stories.filter((s) => s.tags.includes(t)).length >= K.MIN_TAG_DF);
  const lost = often.filter((t) => !stories.some((s) => s.tags.includes(t) && tree[linker.link(t, s)?.id]?.df > 0));
  check("real topics survive (≥ 88 %)", percent(often.length - lost.length, often.length) >= 88, lost);

  const wellFormed = Object.values(tree).every((n) => n.parents.length <= 1 && n.parents.every((p) => tree[p]?.children.includes(n.id)) && n.children.every((c) => tree[c]?.parents[0] === n.id));
  check("the tree is a proper forest", wellFormed);
  check("every broader topic comes from knowledge, not from counts", Object.values(tree).every((n) => n.parents.length === 0 || linker.entity(n.id)));
  const has = ([broader, narrower]) => {
    const [a, b] = [linker.relink(broader), linker.relink(narrower)];
    return a !== b && tree[b]?.parents[0] === a;
  };
  const nonsense = labels.edges.filter((e) => e[2] === "n");
  check("of 136 nonsense links in the old tree, none is left", nonsense.length >= 130 && nonsense.filter(has).length === 0, nonsense.filter(has));
  const twice = labels.edges.filter((e) => e[2] === "d");
  check("a topic is no longer filed under itself", twice.filter(has).length === 0, twice.filter(has));
  check("people, parties and places sit where one looks for them", [["Friedrich Merz", "politics"], ["Köln", "Nordrhein-Westfalen"], ["Alternative für Deutschland", "politics"], ["Klimawandel", "environment"]].every(([c, p]) => tree[c]?.parents[0] === p));
  check("the counts stay within their caps", Object.keys(data.df).length <= cfg.cooccurrence.maxTags && Object.keys(data.co).length <= cfg.cooccurrence.maxPairs);

  const again = await read(shuffled(stories, rng(5)));
  const essence = (t) => Object.keys(t).sort().map((id) => [id, t[id].parents, t[id].df]);
  check("the order stories come in changes nothing", isDeepStrictEqual(essence(again.tree), essence(tree)));
  const before = JSON.stringify(tree);
  await week.hierarchy.recompute();
  check("rebuilding without news changes nothing", JSON.stringify(await week.topics.getTree()) === before);
}

// ---- names -------------------------------------------------------------------------

{
  check("labels are in the interface language", topicLabel("Künstliche Intelligenz") !== "" && topicLabel("politics") === "Politik" && week.tree["politics"].label === "Politik");
  await loadStrings("en-US");
  const tree = await week.topics.getTree();
  check("… and follow it when it changes", topicLabel("politics") === "Politics" && tree["Köln"].label === "Cologne");
  await loadStrings("de-DE");
  check("without a stored name the id is readable", topicLabel("Bundesrat (Österreich)") === "Bundesrat" && topicLabel("doppelhaushalt") === "Doppelhaushalt" && topicLabel("socialDemocrats") === "Social Democrats");
  const roots = async (locale) => {
    await loadStrings(locale);
    return ["Ausbildung", "Religion", "Wetter", "Arbeit (Sozialwissenschaften)"].map(topicLabel).join();
  };
  check("the roots are called by the dictionary's names", (await roots("en-US")) === "Education,Religion,Weather,Work" && (await roots("de-DE")) === "Bildung,Religion,Wetter,Arbeitswelt");
  check("an unknown topic is written the way outlets write it", stats.bestSpelling({ sicherheitslucken: 9, "Sicherheitslücken": 4 }) === "Sicherheitslücken");
}

// ---- what the user set survives ------------------------------------------------------

{
  // A tree of the old kind: camelCase ids, one topic in several spellings.
  const storage = memStorage();
  const topics = new TopicStore(storage);
  const old = (id, interest, locked = false) => ({ id, label: id, parents: [], children: [], df: 5, interest, locked });
  await topics.setTree(Object.fromEntries([old("künstlicheIntelligenz", 0.3), old("kunstlicheintelligenz", 0.6), old("ki", 0.5), old("ukraineKrieg", -1, true), old("ukrainekrieg", 0.4), old("sicherheitslücken", 0.5), old("doppelhaushalt", -0.4), old("politics", 0.2), old("wetter", 0), old("eilmeldung", 0.3), old("newsticker", -1, true)].map((n) => [n.id, n])));
  await new TopicHierarchy(topics, new CooccurrenceStore(storage), K).recompute();
  const tree = await topics.getTree();
  check("old interests follow their topic to its new id", tree["Künstliche Intelligenz"]?.interest === 0.6 && tree["Sicherheitslücke"]?.interest === 0.5, Object.keys(tree));
  check("… what was pinned beats what was learned", tree["Russisch-Ukrainischer Krieg"]?.interest === -1 && tree["Russisch-Ukrainischer Krieg"].locked);
  check("… an unknown topic keeps its own", tree["doppelhaushalt"]?.interest === -0.4 && tree["politics"].interest === 0.2);
  check("… and nothing is left under the old ids", !("künstlicheIntelligenz" in tree) && !("ukraineKrieg" in tree) && !("wetter" in tree));
  check("… what was learned about a rubric goes, a pinned one stays", !("eilmeldung" in tree) && tree["newsticker"]?.interest === -1);
  // German "KI" or Japanese "ki"? An id doesn't say, and a guess could hide the wrong stories.
  check("… except where the id alone doesn't say what was meant", tree["ki"]?.interest === 0.5);
  check("a rare topic still sits under its root", tree["Künstliche Intelligenz"].parents[0] === "technology");

  // Equally strong and opposite: the dislike counts, in whichever order they are stored.
  for (const order of [["kunstlicheintelligenz", "künstlicheIntelligenz"], ["künstlicheIntelligenz", "kunstlicheintelligenz"]]) {
    const s = memStorage();
    const t = new TopicStore(s);
    await t.setTree(Object.fromEntries(order.map((id) => [id, old(id, id === "kunstlicheintelligenz" ? 0.5 : -0.5)])));
    await new TopicHierarchy(t, new CooccurrenceStore(s), K).recompute();
    check(`opposite feelings, stored ${order[0]} first: the dislike counts`, (await t.getInterest("Künstliche Intelligenz")) === -0.5);
  }
}

// ---- learning, and taking it back, across a topic's new name ------------------------------

{
  const old = (id, interest, locked = false) => ({ id, label: id, parents: [], children: [], df: 5, interest, locked });
  const felt = async (t) => JSON.stringify(Object.fromEntries(Object.values(await t.getTree()).filter((n) => n.interest !== 0).map((n) => [n.id, n.interest]).sort()));
  const world = async (...nodes) => {
    const storage = memStorage();
    const topics = new TopicStore(storage);
    await topics.setTree(Object.fromEntries(nodes.map((n) => [n.id, n])));
    const counts = new CooccurrenceStore(storage);
    return { topics, counts, learner: new InterestLearner(topics, counts), rebuild: () => new TopicHierarchy(topics, counts, K).recompute() };
  };

  // A story from before the dictionary, and two old spellings of its topic in the tree.
  {
    const w = await world(old("künstlicheIntelligenz", 0.3), old("kunstlicheintelligenz", 0.6), old("doppelhaushalt", -0.4));
    const step = await w.learner.devalue(["künstlicheIntelligenz", "doppelhaushalt", "eilmeldung", "neuesWort"]);
    check("a story from before teaches its topics of today", step.map((c) => c.id).join() === "Künstliche Intelligenz,doppelhaushalt,neueswort" && step[0].before === 0.6, step);
    await w.rebuild();
    await w.learner.undo(step);
    await w.rebuild();
    check("… undone after a rebuild: exactly what was felt before", (await felt(w.topics)) === JSON.stringify({ "Künstliche Intelligenz": 0.6, doppelhaushalt: -0.4 }), await felt(w.topics));
  }
  // Topics of today need no dictionary: the click doesn't wait for it.
  {
    const w = await world();
    await w.counts.observe(["Künstliche Intelligenz", "neu"]);
    let opened = 0;
    w.learner.hierarchy = () => (opened++, new TopicHierarchy(w.topics, w.counts, K));
    await w.learner.undo(await w.learner.reinforce(["Künstliche Intelligenz", "neu"]));
    check("a story of today is learned without the dictionary", opened === 0, opened);
  }
  // The dictionary itself learns a word between the click and its undo (an update of the app).
  {
    const w = await world(old("wmFinale", 0.2));
    const later = (name) => new TopicLinker(EntityIndex.parse(`${name}\t99\te\t\t${name}\t\twmfinale`));
    const step = [{ id: "wmFinale", before: 0.2, after: 0.35 }];
    await w.topics.setInterest("wmFinale", 0.35);
    const rename = () => new TopicHierarchy(w.topics, w.counts, K, async () => later("Weltmeisterschaftsfinale"));
    w.learner.hierarchy = rename;
    await rename().recompute();
    check("renamed since", (await felt(w.topics)) === JSON.stringify({ Weltmeisterschaftsfinale: 0.35 }));
    await w.learner.undo(step);
    check("… the step is taken back under the new name", (await felt(w.topics)) === JSON.stringify({ Weltmeisterschaftsfinale: 0.2 }), await felt(w.topics));
    await w.topics.setInterest("Weltmeisterschaftsfinale", 0.9);
    await w.learner.undo(step);
    check("… but an affinity that isn't the step's own stays", (await felt(w.topics)) === JSON.stringify({ Weltmeisterschaftsfinale: 0.9 }));
  }
}

// ---- hiding ----------------------------------------------------------------------------

{
  const { topics, hierarchy, counts } = week;
  await topics.setInterest("sports", -1);
  const score = await new TopicScorer(hierarchy, counts).snapshot();
  check("hiding a root hides what belongs to it", score(["Fußball"]).gate === 0 && score(["FC Bayern München"]).gatingTopic === "sports");
  check("… also a topic too rare to be in the tree", !(await topics.getTree())["Bobsport"] && score(["Bobsport"]).gate === 0);
  check("… also on a story kept from before, under the old id", score(["fussball"]).gate === 0);
  check("… and nothing else", score(["Köln"]).gate === 1 && score(["doppelhaushalt"]).gate === 1);
  await topics.setInterest("sports", 0);

  // What was chosen for the roots there were until 0.9.4 still means that topic, and only what is filed under it today.
  await topics.setInterest("entertainment", -1);
  const quiet = await new TopicScorer(hierarchy, counts).snapshot();
  check("entertainment hidden: its own topics are, culture isn't", quiet(["entertainment"]).gate === 0 && quiet(["Computerspiel"]).gate === 0 && quiet(["culture"]).gate === 1 && quiet(["Literatur"]).gate === 1);
  await topics.setInterest("entertainment", 0);
  await topics.setInterest("culture", -1);
  check("culture hidden: entertainment as well", (await new TopicScorer(hierarchy, counts).snapshot())(["Computerspiel"]).gate === 0);
  await topics.setInterest("culture", 0);
  await topics.setInterest("society", -1);
  const narrow = await new TopicScorer(hierarchy, counts).snapshot();
  check("society hidden: the tag is, church, school and Christmas aren't", narrow(["society"]).gate === 0 && ["Papst", "Schule", "Weihnachten", "Familie"].every((t) => narrow([t]).gate === 1));
  await topics.setInterest("society", 0);

  // An edition made while a tab opens reads the dictionary only if that can change a score.
  let read = 0;
  const counting = { current: () => hierarchy.current(), linker: () => (read++, hierarchy.linker()) };
  const known = ["Fußball", "FC Bayern München", "Köln"];
  const all = [...known, "Bobsport", "fussball", "doppelhaushalt", "never heard of"];
  const compare = async (what, interests, asked, reads) => {
    for (const [id, a] of interests) await topics.setInterest(id, a);
    read = 0;
    const quick = await new TopicScorer(counting, counts).snapshot(asked);
    const opened = read;
    const full = await new TopicScorer(hierarchy, counts).snapshot();
    const same = [...asked.map((t) => [t]), asked].every((t) => JSON.stringify(quick(t)) === JSON.stringify(full(t)));
    check(`scoring for an edition: ${what}`, same && opened === reads, { same, opened });
    for (const [id] of interests) await topics.setInterest(id, 0);
  };
  await compare("no interests, no dictionary", [], all, 0);
  await compare("something liked, all topics known: none either", [["Fußball", 0.8]], known, 0);
  await compare("something liked, and a topic under an old name", [["Fußball", 0.8]], all, 1);
  await compare("something turned down: what belongs to it", [["sports", -1]], known, 1);
}

// ---- "these are not the same" -------------------------------------------------------------

{
  const storage = memStorage();
  const catalog = new TopicCatalog(storage);
  const link = async (tag) => {
    const n = new TagNormalizer(storage);
    await n.prepare();
    return n.normalize(tag, { language: "de" });
  };
  check("KI is taken for Künstliche Intelligenz", (await link("KI")) === "Künstliche Intelligenz");
  await catalog.separate("Künstliche Intelligenz", "KI");
  check("… until it is separated", (await link("KI")) === "ki" && (await link("K.I.")) === "ki");
  check("… which touches no other spelling", (await link("Künstliche Intelligenz")) === "Künstliche Intelligenz");
  check("… and is remembered", isDeepStrictEqual(await catalog.separated(), { ki: ["Künstliche Intelligenz"] }));
  const transfer = new ProfileTransfer(storage);
  const { text } = await transfer.exportFile();
  const plan = transfer.parse(text);
  check("… also in the settings file", plan.ok && isDeepStrictEqual(plan.plan.entries.get("topics:splits")?.value, { ki: ["Künstliche Intelligenz"] }));
  const forged = (value) => {
    const f = JSON.parse(text);
    f.entries["topics:splits"].value = value;
    return transfer.parse(JSON.stringify(f)).ok;
  };
  check("… which is checked when loaded", !forged({ ki: [] }) && !forged({ ki: [1] }) && !forged({ constructor: ["x"] }) && !forged(["ki"]) && forged({}));
  await catalog.rejoin("Künstliche Intelligenz", "KI");
  check("… and can be taken back", (await link("KI")) === "Künstliche Intelligenz" && Object.keys(await catalog.separated()).length === 0);
}

// ---- the list as data ------------------------------------------------------------------------

{
  const list = await new TopicCatalog(week.storage, undefined, () => Date.parse(corpus.from)).list();
  const ai = list.find((t) => t.id === "Künstliche Intelligenz");
  check("the catalog knows name, kind, number and broader topic", ai?.qid === "Q11660" && ai.kind === "subject" && ai.parent?.id === "technology" && ai.parent.label === "Technik", ai);
  check("… what was taken for the same", ai.aliases.length >= 1 && !ai.aliases.some((a) => foldKey(a) === foldKey(ai.label)), ai.aliases);
  check("… and what turns up with it", ai.related.length > 0 && ai.related.every((r) => r.id !== ai.id && r.label));
  check("sorted by use, without empty roots", list.every((t, i) => i === 0 || list[i - 1].stories >= t.stories) && list.every((t) => !t.root || t.stories > 0 || list.some((o) => o.parent?.id === t.id)));
  const related = stats.relatedTopics(week.data, new Set(Object.keys(week.tree)), K.statistics.related);
  check("related topics were seen together in several outlets", [...related].every(([a, list]) => list.every((b) => Object.keys(week.data.by[a]).filter((o) => week.data.by[b][o]).length >= K.statistics.related.minOutlets)));
  check("… and never are a rubric's whole page", !(related.get("politics") ?? []).includes("Deutschland"));
}

// ---- counts: fading, house style, late understanding --------------------------------------------

{
  let day = 20_000;
  const storage = memStorage();
  const counts = new CooccurrenceStore(storage, () => day * DAY);
  for (let i = 0; i < 40; i++) await counts.observe(["alt", "dauer"], { outlet: "a.example" });
  await counts.flush();
  day += K.statistics.halfLifeDays;
  const half = await counts.snapshot();
  check("counts halve in halfLifeDays", half.df.alt === 20 && half.n === 20 && half.outlets["a.example"] === 20);
  check("… shares don't", half.df.alt / half.n === 1);
  for (let i = 0; i < 12; i++) {
    day += K.statistics.halfLifeDays;
    await counts.observe(["dauer"], { outlet: "a.example" });
    await counts.flush();
  }
  const later = await counts.snapshot();
  check("what nobody writes about any more disappears", !("alt" in later.df) && !("alt" in later.by) && later.df.dauer > 1, later.df);

  const data = stats.emptyData();
  data.n = 100;
  data.outlets = { a: 50, b: 50 };
  data.df = { spalte: 20, beide: 20, selten: 3, Bekannt: 20 };
  data.by = { spalte: { a: 20 }, beide: { a: 10, b: 10 }, selten: { a: 3 }, Bekannt: { a: 20 } };
  const known = (id) => id === "Bekannt";
  check("one outlet's habit is house style", stats.isHouseStyle(data, "spalte", known, K.statistics));
  check("… not what a second one uses, or what is a known topic", !stats.isHouseStyle(data, "beide", known, K.statistics) && !stats.isHouseStyle(data, "Bekannt", known, K.statistics));
  check("the vocabulary leaves house style and one-offs out", isDeepStrictEqual(stats.vocabulary(data, known, K), ["Bekannt", "beide"]));

  // Counted before it was understood, then learned: the counts join the topic, stories with both count once.
  const s = memStorage();
  const c = new CooccurrenceStore(s);
  await c.observe(["klimakrise", "Klimawandel"], { outlet: "a" });
  await c.observe(["klimakrise"], { outlet: "a" });
  await c.observe(["klimakrise", "x"], { outlet: "b" });
  await c.regroup((id) => (id === "klimakrise" ? "Klimawandel" : id));
  const d = await c.snapshot();
  check("late understanding moves the counts", d.df.Klimawandel === 3 && !("klimakrise" in d.df) && d.co[stats.pairKey("Klimawandel", "x")] === 1 && d.n === 3, d.df);
}

// ---- without the dictionary ------------------------------------------------------------------------

{
  const bare = new TopicLinker(EntityIndex.parse(""));
  check("no dictionary: tags stand for themselves, spellings still meet", bare.link("Künstliche Intelligenz")?.id === "kunstlicheintelligenz" && bare.link("#kunstlicheintelligenz")?.id === "kunstlicheintelligenz" && bare.link("News") === null);
  check("nothing so far asked the network", fetches === 0, String(fetches));
}

// ---- asking Wikipedia ---------------------------------------------------------------------------------

{
  const real = JSON.parse(file("fixtures/topics/wikipedia-de.json"));
  const asked = real.titles.map((title) => ({ id: foldKey(title), title, language: "de" }));
  const found = readAnswer(real.answer, "de", asked, linker, K.lookup.descriptions);
  const of = (title) => found.get(foldKey(title));
  check("a redirect leads to its article", of("Doppelhaushalt")?.id === "Doppelbudget" && of("Rheinisches Revier")?.qid === "Q2147825", of("Doppelhaushalt"));
  check("… or to the topic the dictionary already has", of("Trump")?.id === "Donald Trump" && of("Klimawandel") === linker.byQid("Q125928"));
  check("a person's trade says where they belong", of("Hendrik Wüst")?.parent === "politics" && of("Hendrik Wüst").kind === "person");
  check("ambiguous, missing or only a section: no answer", of("Brandmauer") === null && of("Xyzzy123 gibt es nicht") === null && of("Kandidatur") === null);
  check("a description that says nothing claims nothing", isDeepStrictEqual(describe("Maßnahme der Zwangsvollstreckung", K.lookup.descriptions), { kind: "subject", parent: null }));
  check("\"factors\" is no actor", describe("Behaviour due to innate biological factors", K.lookup.descriptions).parent === null);

  // A storage in which three outlets use a word nobody knows.
  const setUp = async () => {
    const storage = memStorage();
    const counts = new CooccurrenceStore(storage);
    for (let i = 0; i < 6; i++) await counts.observe(["doppelhaushalt", "Köln"], { outlet: `o${i % 3}.example`, language: "de", spelled: { doppelhaushalt: "Doppelhaushalt", Köln: "Köln" } });
    await counts.observe(["selten"], { outlet: "o1.example", language: "de" });
    await counts.flush();
    return storage;
  };
  const requests = [];
  const net = (respond) => ({
    async scrape(req) {
      requests.push(req);
      return respond(req);
    },
  });
  const ok = () => ({ ok: true, status: 200, headers: {}, json: async () => real.answer });
  const lookup = structuredClone(K.lookup);

  check("switched off by default", K.lookup.enabled === false);
  check("… and then nothing is ever sent", (await new WikipediaLookup(net(ok), await setUp()).learn()) === 0 && requests.length === 0);

  K.lookup.enabled = true;
  const storage = await setUp();
  let now = Date.now();
  const wiki = new WikipediaLookup(net(ok), storage, () => now);
  check("one request settles the unknown tag", (await wiki.learn()) === 1 && requests.length === 1, requests.length);
  const url = new URL(requests[0].url);
  check("only the word is sent, to the page's language", url.host === "de.wikipedia.org" && url.searchParams.get("titles") === "Doppelhaushalt", url.searchParams.get("titles"));
  check("… no address, outlet or account", !/example|http|@/.test(url.search.replace(/origin=[^&]*/, "")), url.search);
  check("… anonymously, naming the app as Wikimedia asks", requests[0].headers["Api-User-Agent"] === cfg.app.userAgent && url.searchParams.get("origin") === "*" && url.searchParams.get("maxlag") === "5");
  check("the answer is kept, not asked for again", (await wiki.learn()) === 0 && requests.length === 1);
  const topics = new TopicStore(storage);
  const tree = await new TopicHierarchy(topics, new CooccurrenceStore(storage), K).recompute();
  check("… and the topic takes its place, counts and all", tree["Doppelbudget"]?.df === 6 && !("doppelhaushalt" in tree), Object.keys(tree));

  // Trouble: nothing breaks, and Wikipedia is left alone for as long as it asks.
  requests.length = 0;
  const busy = new WikipediaLookup(net(() => ({ ok: false, status: 429, headers: { "retry-after": "120" }, json: async () => ({}) })), await setUp(), () => now);
  check("a 429 is taken quietly", (await busy.learn()) === 0 && requests.length === 1);
  await busy.learn();
  check("… and nothing is sent until the time it named", requests.length === 1);
  now += 121_000;
  await busy.learn();
  check("… then again", requests.length === 2);
  const down = new WikipediaLookup(net(() => { throw new Error("offline"); }), await setUp(), () => now);
  check("offline is no error", (await down.learn()) === 0);
  const lagging = new WikipediaLookup(net(() => ({ ok: true, status: 200, headers: {}, json: async () => ({ error: { code: "maxlag" } }) })), await setUp(), () => now);
  check("a lagging server gets a pause", (await lagging.learn()) === 0);

  K.lookup.maxRequestsPerDay = 1;
  requests.length = 0;
  const day = await setUp();
  const thrifty = new WikipediaLookup(net(() => ({ ok: true, status: 200, headers: {}, json: async () => ({ query: {} }) })), day, () => now);
  await thrifty.learn();
  const counts = new CooccurrenceStore(day);
  for (let i = 0; i < 6; i++) await counts.observe(["neueswort"], { outlet: `o${i % 3}.example`, language: "en", spelled: { neueswort: "Neueswort" } });
  await counts.flush();
  await thrifty.learn();
  check("the daily budget holds", requests.length === 1, requests.length);
  now += DAY;
  await thrifty.learn();
  check("… for a day", requests.length === 2 && new URL(requests[1].url).host === "en.wikipedia.org");
  Object.assign(K.lookup, lookup);

  const data = await new CooccurrenceStore(await setUp()).snapshot();
  const apart = new TopicLinker(index, new Map(), { doppelhaushalt: ["Doppelbudget"] });
  check("a word the user set apart is not asked about", questions(data, linker, K).length === 1 && questions(data, apart, K).length === 0);
}

// ---- config ------------------------------------------------------------------------------------------------

check("config.json and DEFAULT_CONFIG agree on topics", isDeepStrictEqual(configFile.topics, DEFAULT_CONFIG.topics));
check("… and on cooccurrence", isDeepStrictEqual(configFile.cooccurrence, DEFAULT_CONFIG.cooccurrence));
check("every description rule names a kind and a real root", configFile.topics.lookup.descriptions.every((d) => Object.values(KIND_LETTERS).includes(d.kind) && (d.parent === null || SEED_TOPIC_ROOTS.includes(d.parent))));

if (failures.length) {
  console.error(`topics: ${failures.length} FAILED, ${passed} passed`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`topics: all ${passed} checks passed`);

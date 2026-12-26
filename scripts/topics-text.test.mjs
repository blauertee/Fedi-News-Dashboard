/**
 * Topics read out of headlines, for stories nobody tagged (docs/TOPICS.md §10):
 * the shipped dictionary and config on 1025 real headlines with hand-made labels
 * (scripts/fixtures/topics/headlines.json), the known traps, and what reading them
 * does to counting, learning and hiding. Runs in Node against public/dist.
 *
 * The bar is precision. A wrong topic teaches a wrong interest and can hide a story;
 * a missing one leaves the story where it was. Publishers' own tags are beside the
 * point in about one of five cases by the yardstick used here; what is read must be
 * clearly better than that, or it would make things worse: at least 95 %.
 *
 * Run: `npm test` (or `tsc && node scripts/topics-text.test.mjs`).
 */
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { MiniDOMParser } from "./minidom.mjs";

const B = "../public/dist";
const file = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
globalThis.DOMParser = MiniDOMParser;
globalThis.__APP_CONFIG__ = JSON.parse(file("../public/config.json"));
globalThis.__APP_STRINGS__ = { "en-US": JSON.parse(file("../public/lang/en-US.json")), "de-DE": JSON.parse(file("../public/lang/de-DE.json")) };
globalThis.__APP_TOPICS__ = file("../public/topics/topics.txt");
globalThis.fetch = async (url) => {
  throw new Error(`unexpected request: ${url}`);
};

const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
const { loadConfig, getConfig } = await import(`${B}/config/Config.js`);
await loadConfig();
const { loadStrings } = await import(`${B}/lang/Strings.js`);
await loadStrings("de-DE");
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);
const { EntityIndex } = await import(`${B}/topics/EntityIndex.js`);
const { TopicLinker } = await import(`${B}/topics/TopicLinker.js`);
const { TagNormalizer } = await import(`${B}/topics/TagNormalizer.js`);
const { CooccurrenceStore } = await import(`${B}/topics/CooccurrenceStore.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { TopicHierarchy } = await import(`${B}/topics/TopicHierarchy.js`);
const { TopicScorer } = await import(`${B}/topics/TopicScorer.js`);
const { TopicCatalog } = await import(`${B}/topics/TopicCatalog.js`);
const { InterestLearner } = await import(`${B}/topics/InterestLearner.js`);
const { TopicTagger } = await import(`${B}/pipeline/stages/TopicTagger.js`);
const { listedTags } = await import(`${B}/pipeline/stages/MetadataEnricher.js`);
const { FeedRefresher } = await import(`${B}/app/FeedRefresher.js`);
const { SettingsStore } = await import(`${B}/app/SettingsStore.js`);
const { MastodonApi } = await import(`${B}/mastodon/MastodonApi.js`);
const { StatusListSource } = await import(`${B}/pipeline/stages/StatusListSource.js`);

let passed = 0;
const failures = [];
function check(name, cond, detail = "") {
  if (cond) passed++;
  else failures.push(detail === "" ? name : `${name} — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
}

const index = EntityIndex.parse(globalThis.__APP_TOPICS__);
const linker = new TopicLinker(index);
const { labelled, fresh } = JSON.parse(file("fixtures/topics/headlines.json"));
const read = (title, teaser = "", language = "de", outlet = undefined) => linker.inText({ title, teaser, language }, { outlet }).map((t) => t.id);
function memStorage() {
  const store = new Map();
  return new StorageFacade({
    get: async (tier, key) => structuredClone(store.get(`${tier}:${key}`) ?? null),
    set: async (tier, key, value) => void store.set(`${tier}:${key}`, structuredClone(value)),
    delete: async (tier, key) => void store.delete(`${tier}:${key}`),
    list: async (tier) => [...store.keys()].filter((k) => k.startsWith(`${tier}:`)).map((k) => k.slice(tier.length + 1)),
  });
}

// ---- real headlines ------------------------------------------------------------------

{
  const count = (rows) => {
    const n = { stories: rows.length, covered: 0, topics: 0, right: 0, wanted: 0, found: 0, wrong: [], unknown: [] };
    for (const { title, teaser, language, outlet, must, may, not } of rows) {
      const got = read(title, teaser, language, outlet);
      n.topics += got.length;
      n.wanted += must.length;
      n.found += must.filter((t) => got.includes(t)).length;
      const right = got.filter((t) => must.includes(t) || may.includes(t));
      n.right += right.length;
      if (right.length > 0) n.covered++;
      for (const t of got) if (not.includes(t)) n.wrong.push(`${t}: ${title}`);
      for (const t of got) if (!not.includes(t) && !right.includes(t)) n.unknown.push(`${t}: ${title}`);
    }
    return n;
  };
  const share = (a, b) => Math.round((1000 * a) / b) / 10;
  const rows = labelled.map(([outlet, language, title, teaser, must, may, not, tagged]) => ({ outlet, language, title, teaser, must, may, not, tagged }));
  const poor = count(rows.filter((r) => !r.tagged));
  const control = count(rows.filter((r) => r.tagged));
  const later = count(fresh.map(([outlet, language, title, teaser, may, not]) => ({ outlet, language, title, teaser, must: [], may, not })));
  console.log(
    `  headlines without telling tags: ${poor.stories}, ${share(poor.covered, poor.stories)} % get a right topic, precision ${share(poor.right, poor.topics)} %, recall ${share(poor.found, poor.wanted)} %` +
      `\n  well tagged ones: ${control.stories}, ${share(control.covered, control.stories)} %, precision ${share(control.right, control.topics)} %, recall ${share(control.found, control.wanted)} %` +
      `\n  judged after the rules were made: ${later.stories}, ${share(later.covered, later.stories)} %, precision ${share(later.right, later.topics)} %`,
  );
  check("enough labels", poor.stories >= 250 && control.stories >= 150 && later.stories >= 500);
  // Whatever is neither right nor wrong by the labels counts as wrong here: a new rule has to be judged first.
  check("precision without telling tags ≥ 97 %", share(poor.right, poor.topics) >= 97, [...poor.wrong, ...poor.unknown]);
  check("precision on well tagged stories ≥ 97 %", share(control.right, control.topics) >= 97, [...control.wrong, ...control.unknown]);
  check("precision on headlines the rules weren't made with ≥ 95 %", share(later.right, later.topics) >= 95, [...later.wrong, ...later.unknown]);
  check("three of five untagged stories get a right topic (≥ 60 %)", share(poor.covered, poor.stories) >= 60, share(poor.covered, poor.stories));
  check("… two of three later ones (≥ 64 %)", share(later.covered, later.stories) >= 64, share(later.covered, later.stories));
  check("recall ≥ 35 %", share(poor.found, poor.wanted) >= 35 && share(control.found, control.wanted) >= 35);

  const all = [...labelled, ...fresh].map(([outlet, language, title, teaser]) => ({ outlet, language, title, teaser }));
  const once = all.map((s) => linker.inText(s, s));
  const backwards = [...all].reverse().map((s) => new TopicLinker(EntityIndex.parse(globalThis.__APP_TOPICS__)) && linker.inText(s, s)).reverse();
  check("the same words give the same topics, whatever was read before", isDeepStrictEqual(once, backwards));
  check("never more than maxTopics, no repeats, no roots", once.every((t) => t.length <= getConfig().topics.inText.maxTopics && new Set(t.map((x) => x.id)).size === t.length && t.every((x) => linker.isTelling(x.id))));
  let best = Infinity;
  for (let i = 0; i < 5; i++) {
    const t = performance.now();
    for (const s of all) linker.inText(s, s);
    best = Math.min(best, (performance.now() - t) / all.length);
  }
  console.log(`  ${best.toFixed(3)} ms a story`);
  check("reading a story takes well under a millisecond (≤ 1 ms, on a machine busy with tests)", best <= 1, best);
}

// ---- traps ------------------------------------------------------------------------------

{
  const none = (name, unwanted, title, language = "de", teaser = "") => {
    const got = read(title, teaser, language);
    check(name, !unwanted.some((t) => got.includes(t)), got);
  };
  none("Essen is a meal", ["Essen"], "Spazieren nach dem Essen: Was bringt es wirklich?");
  none("the Bund is no nature club", ["Bund für Umwelt und Naturschutz Deutschland"], "Länder fordern mehr Geld vom Bund");
  none("a council or advice, never a rat", ["Ratten", "rat"], "Guter Rat ist teuer");
  none("ICE: a train here, an agency there", ["Eis", "United States Immigration and Customs Enforcement"], "Reisende stecken stundenlang im ICE fest");
  none("Georgia: a state or a country", ["Georgien", "Georgia"], "Volunteers in Georgia help parents with gifts", "en");
  none("a child in a headline is no subject", ["Kind", "Mann", "Regierung", "Familie"], "Mann rettet Kind, Regierung dankt der Familie");
  none("small words are no abbreviations", ["Weltgesundheitsorganisation", "Vereinigte Staaten", "Informationstechnik"], "Those who helped us say it was worth it", "en");
  none("strikes aren't always about wages", ["Streik"], "Two killed in strikes on the capital", "en");
  none("Christmas truce: not the one of 1914", ["Weihnachtsfrieden (Erster Weltkrieg)"], "Ukraine-Krieg: Kurz vor der Weihnachtswaffenruhe");
  none("Jean-Claude is no chatbot", ["Claude"], "Jean-Claude Juncker warnt vor Alleingängen");
  none("further is not Fürth", ["Fürth"], "»The Further Adventures«: ein Film zu viel");
  none("in German a topic is a noun with a capital", ["Weihnachten", "Musik", "Feuer"], "so klingt musik zu weihnachten");
  none("teams aren't towns", ["Freiburg im Breisgau", "Stuttgart"], "Fußball-Bundesliga: Freiburg besiegt Stuttgart");
  none("what the teaser mentions is only a mention", ["Berlin", "Norddeutscher Rundfunk", "Krankenhaus"], "Zu schnell gefahren", "de", "Wie der NDR berichtet, kam der Fahrer in Berlin ins Krankenhaus.");
  none("part of a name is no topic", ["Islam", "Deutschland"], "Die Islamische Republik und die Deutsche Sprache");
  none("words don't grow together", ["Indien"], "Er kam in Dien Bien Phu an");

  const some = (name, wanted, title, language = "de", teaser = "") => {
    const got = read(title, teaser, language);
    check(name, wanted.every((t) => got.includes(t)), got);
  };
  some("names, declined", ["Vereinigte Staaten", "Donald Trump", "Israel"], "Trumps Rede in den USA: Israels Antwort");
  some("names of several words, declined", ["Europäische Union", "Demokratische Republik Kongo"], "In der Europäischen Union und der Demokratischen Republik Kongo");
  some("abbreviations", ["Künstliche Intelligenz", "Alternative für Deutschland", "NATO"], "KI, AfD und Nato: was 2027 bringt");
  some("both halves of a hyphenated word", ["Krim-Brücke"], "Angriff auf die Krim-Brücke");
  some("countries by their adjectives", ["Russland", "Ukraine"], "Fünf Tote bei russischen Angriffen auf ukrainische Stadt");
  some("English: genitives, adjectives, dots", ["Donald Trump", "Israel", "Vereinigte Staaten"], "Trump’s plan for Israeli arms splits the U.S.", "en");
  some("English: subjects are written small", ["Klimawandel", "Rechenzentrum"], "How data centers drive climate change", "en");
  some("college football is another game", ["American Football"], "College Football Playoff kicks off", "en");
  some("a person in the first sentence below", ["Friedrich Merz"], "Scharfe Kritik am Kanzler", "de", "Friedrich Merz hat die Länder enttäuscht. Mehr dazu am Abend.");
  check("… only the first", !read("Scharfe Kritik", "Die Länder sind enttäuscht. Friedrich Merz schweigt.").includes("Friedrich Merz"));

  const unsaid = (title, teaser, postLanguage) => linker.inText({ title, teaser, language: null, postLanguage }).map((t) => t.id);
  check("no page language: the words tell, not the post", unsaid("Finnland sieht hinter dem Marschflugkörper keinen gezielten Angriff", "Die Informationen sind weiter spärlich", "en").includes("Marschflugkörper"));
  check("… but a post in a third language isn't read", unsaid("La France et la Russie", "Le président est à Paris", "fr").length === 0);
  check("… nor a page in one", read("Donald Trump e la Russia", "", "it").length === 0);
  check("the outlet itself is no topic", !read("Spiegel Online bekommt neue Leser", "", "de", "spiegel.de").some((t) => /Spiegel/.test(t)) && !read("BBC announces new season", "", "en", "bbc.co.uk").includes("British Broadcasting Corporation"));
  check("nothing in, nothing out", read("").length === 0 && read("!!! — ???", "…").length === 0 && read("constructor __proto__ toString", "", "en").length === 0);
}

// ---- tags first ---------------------------------------------------------------------------

{
  const storage = memStorage();
  const counts = new CooccurrenceStore(storage);
  const tagger = new TopicTagger(new TagNormalizer(storage), counts);
  await tagger.prepare();
  const text = { url: "https://news.example/politik/deutschland/chips-100.html", title: "Streit um Nvidia: USA verschärfen Exportkontrollen", teaser: "", language: "de" };
  const at = { outlet: "news.example", language: "de" };
  const READ = ["Nvidia", "Vereinigte Staaten", "Exportkontrolle"];
  check("no tags: the headline speaks", isDeepStrictEqual(tagger.normalize([], at, text), READ), tagger.normalize([], at, text));
  check("a root and the page's own folder say too little", isDeepStrictEqual(tagger.normalize(["Politik", "Deutschland"], at, text), ["politics", "Deutschland", ...READ]));
  check("a rubric or a general word, too", tagger.normalize(["Nachrichten", "Regierung"], at, text).includes("Nvidia"));
  check("a telling tag is enough", isDeepStrictEqual(tagger.normalize(["Halbleiterindustrie"], at, text), ["Halbleiterindustrie"]));
  check("without the text nothing changes", isDeepStrictEqual(tagger.normalize(["Politik"], at), ["politics"]));
  getConfig().topics.inText.enabled = false;
  check("it can be switched off", tagger.normalize([], at, text).length === 0);
  getConfig().topics.inText.enabled = true;

  // ---- counted as topics, not as tags ----
  for (let i = 0; i < 3; i++) await tagger.tag([], at, [], text);
  await tagger.tag(["Politik"], at, ["politik"], text);
  await tagger.flush();
  const data = await counts.snapshot();
  check("they count for the vocabulary and with each other", data.n === 4 && data.df["Nvidia"] === 4 && data.co[CooccurrenceStore.pairKeyFor("Nvidia", "Vereinigte Staaten")] === 4);
  check("… but nobody tagged with them: no outlet, spelling or hashtag", !data.by["Nvidia"] && !data.spelled["Nvidia"] && !data.hashtags["Nvidia"] && isDeepStrictEqual(data.by["politics"], { "news.example": 1 }) && data.outlets["news.example"] === 1);

  // ---- what a story without tags can do now ----
  const topics = new TopicStore(storage);
  const hierarchy = new TopicHierarchy(topics, counts, getConfig().topics);
  await hierarchy.recompute();
  const listed = await new TopicCatalog(storage).list();
  check("they are in the interests list, by name", listed.some((t) => t.id === "Nvidia" && t.stories === 4 && t.aliases.length === 0));
  const learner = new InterestLearner(topics, counts);
  const before = await new TopicScorer(hierarchy, counts).score(READ);
  const step = await learner.wantMore(READ);
  const more = await new TopicScorer(hierarchy, counts).score(READ);
  check("\"More like this\" teaches something, and says what", step.length === 3 && learner.mainTopic(step) !== null && before.signal === 0 && (await topics.getInterest("Nvidia")) > 0, more);
  await learner.undo(step);
  check("… and is taken back exactly", (await topics.getInterest("Nvidia")) === 0);
  await topics.setInterest("Nvidia", -1);
  check("a hidden topic hides the story", (await new TopicScorer(hierarchy, counts).score(READ)).gate === 0);
  await topics.setInterest("Nvidia", 0);

  // ---- the user's corrections hold here as well ----
  await new TopicCatalog(storage).separate("Vereinigte Staaten", "USA");
  await tagger.prepare();
  check("a spelling taken out of a topic isn't read as it", isDeepStrictEqual(tagger.normalize([], at, text), ["Nvidia", "Exportkontrolle"]));
}

// ---- tags a site only shows its readers ------------------------------------------------------

{
  const bbc = `<ul><li><a href="/news/topics/cmj34zmwm1zt">Climate</a></li></ul><p>Text</p><div data-block="topicList"><div data-testid="topic-list"><h2>Related topics</h2><ul role="list"><li><a href="/news/topics/cx1m7zg05wpt" class="x">Severe weather</a></li><li><a href="/news/topics/crz4004j5zet" class="x">Air travel</a></li></ul></div></div><ul><li><a href="/more">More</a></li></ul>`;
  check("a tag list is read, the site's menu isn't", isDeepStrictEqual(listedTags(bbc, "https://www.bbc.co.uk/news/articles/x"), ["Severe weather", "Air travel"]), listedTags(bbc, "https://www.bbc.co.uk/news/articles/x"));
  const netzpolitik = `<div class="taxonomy-category wp-block-post-terms"><a href="https://netzpolitik.org/category/datenschutz/" rel="tag">Datenschutz</a></div><div class="taxonomy-post_tag wp-block"><a href="https://netzpolitik.org/tag/biometrie/" rel="tag">Biometrie</a><span>, </span><a href="https://netzpolitik.org/tag/k/" rel="tag">K&amp;K</a></div>`;
  check("… another site's as well", isDeepStrictEqual(listedTags(netzpolitik, "https://netzpolitik.org/2026/x/"), ["Datenschutz", "Biometrie", "K&K"]));
  check("… and nowhere else", listedTags(bbc, "https://news.example/x").length === 0 && listedTags("", "https://www.bbc.co.uk/").length === 0);
}

// ---- through the pipeline ----------------------------------------------------------------------

{
  const page = (title, extra = "") => `<html lang="de"><head><meta property="og:type" content="article"><meta property="og:title" content="${title}">${extra}</head><body></body></html>`;
  const pages = {
    "https://a.example/lokales/polen-drohnen-100.html": page("Polen testet neue Drohnen an der Grenze"),
    "https://a.example/wissen/polen-drohnen-200.html": page("Polen testet neue Drohnen an der Grenze", '<meta name="keywords" content="Rüstungsindustrie">'),
  };
  const post = (id, url, title, language) => ({
    id, created_at: "2026-12-25T10:00:00Z", language, content: `<p>${title} <a href="${url}">${url}</a></p>`, url: `https://home.example/@a/${id}`, reblog: null, tags: [], media_attachments: [], favourites_count: 0, reblogs_count: 0,
    account: { id: "1", acct: "a", display_name: "A", url: "https://home.example/@a" },
    card: { url, title, description: "", type: "link", provider_name: "A", image: null, html: "" },
  });
  const raws = [...Object.keys(pages), "https://b.example/gone/ukraine-300.html"].map((url, i) => post(String(i + 1), url, i === 2 ? "Die Ukraine und Russland verlängern die Waffenruhe" : "Karte", "en"));
  const backend = {
    async request({ url }) {
      const body = url.startsWith("https://home.example/") ? raws : (pages[url] ?? "");
      const ok = body !== "";
      return { finalUrl: url, status: ok ? 200 : 503, ok, headers: {}, text: async () => body, json: async () => body };
    },
  };
  const storage = memStorage();
  await storage.set("SECRET", "accessToken", "t", 1);
  const net = new NetFacade(backend, storage, { apiConcurrency: 2, scrapeConcurrency: 2, scrapePerHost: 2, userAgent: "test", apiTimeoutMs: 9e4, deadlineGraceMs: 9e4 });
  const settings = new SettingsStore(storage);
  await settings.load();
  const api = new MastodonApi(net, "home.example");
  const refresher = new FeedRefresher({ net, storage, locks: null, channel: () => null }, settings, new TopicStore(storage), "home.example");
  const items = new Map();
  for await (const e of refresher.buildPipeline(new StatusListSource(api, await api.accountStatuses("1", 40))).run({})) if (e.type === "settled" && e.item) items.set(e.item.canonicalUrl, e.item);
  const [bare, tagged, unread] = [...Object.keys(pages), "https://b.example/gone/ukraine-300.html"].map((u) => items.get(u));
  check("a page without tags: topics from its own headline", isDeepStrictEqual(bare?.topics, ["Polen", "Unbemanntes Luftfahrzeug"]) && bare.tags.length === 0, bare?.topics);
  check("a page with a telling tag: that one", isDeepStrictEqual(tagged?.topics, ["Rüstungsindustrie"]), tagged?.topics);
  check("a page that couldn't be read: topics from the post's card", isDeepStrictEqual(unread?.topics, ["Ukraine", "Russland", "Waffenruhe"]), unread?.topics);
  const data = await new CooccurrenceStore(storage).snapshot();
  check("… which aren't counted, as before", data.n === 2 && !data.df["Waffenruhe"], data.df);
}

if (failures.length) {
  console.error(`topics in text: ${failures.length} FAILED, ${passed} passed`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`topics in text: all ${passed} checks passed`);

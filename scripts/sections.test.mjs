/**
 * Front-page sections, story flags and outlet lists. Like the other suites it
 * runs against the compiled output in `public/dist` with no dependencies, but
 * with the shipped `public/config.json` — the word lists there are what is
 * being tested.
 *
 * Countries, towns, politicians are looked up in the shipped topic dictionary (docs/TOPICS.md §11);
 * there is no list of them in the config. `national` is home news of whichever country: the cases say
 * whose, and the last part goes through a day as somebody in Austria or Switzerland sees it.
 *
 * The accuracy part runs the real page harvester and classifier over
 * `fixtures/supply/articles.json`: 370 stories of 26 German-language outlets and
 * Ars Technica (December 2026), each reduced to its headline, address, section
 * metadata and keywords, and labelled **by hand** from headline and teaser with
 * the rubric(s) a reader would look for it in (`sections`, the first being the
 * best: `RubricId`, which covers several of the page's sections). News from a town or Land at home, labelled `region`, may stand under `national`: which
 * region is the user's nobody has said. `unread` marks pages that answered with a consent page or a refusal;
 * `holdout` stories were fetched and labelled after the word lists were written
 * (88 % right at that point; two kinds of error they showed were then fixed, so
 * they are no longer unseen).
 *
 * Run: `npm test` (built first).
 */
import { readFileSync } from "node:fs";
import { MiniDOMParser } from "./minidom.mjs";

const B = "../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
const json = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
globalThis.__APP_CONFIG__ = json("../public/config.json");
const { loadConfig, DEFAULT_CONFIG } = await import(`${B}/config/Config.js`);
const cfg = await loadConfig();
const { RUBRIC_IDS, rubricOf } = await import(`${B}/domain/models.js`);
const { TOPIC_ROOTS, SUBJECT_ROOTS, wholeOf } = await import(`${B}/domain/taxonomy.js`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const { classifySection, countryOfOutlet, sectionBetween, sectionByTopics, foldLabel, pathLabels, placedSection } = await import(`${B}/pipeline/stages/SectionClassifier.js`);
const { flagStory } = await import(`${B}/pipeline/stages/StoryFlagger.js`);
const { classifyStory, applyOutletLists } = await import(`${B}/pipeline/stages/StoryClassifier.js`);
const { parsePage, hasPaywallMark } = await import(`${B}/pipeline/stages/MetadataEnricher.js`);
const { normalizeOutletId, matchesOutlet, matchedOutletId, outletIdentity } = await import(`${B}/pipeline/outletIdentity.js`);
const { primarySources, regionalOutlets, SatireSources, loadOutletLists, isOutletIdList } = await import(`${B}/app/OutletListStore.js`);
const { EntityIndex } = await import(`${B}/topics/EntityIndex.js`);
const { TopicLinker } = await import(`${B}/topics/TopicLinker.js`);
const { TopicTagger } = await import(`${B}/pipeline/stages/TopicTagger.js`);
const PLACES = EntityIndex.parse(readFileSync(new URL("../public/topics/topics.txt", import.meta.url), "utf8"));
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { ProfileTransfer } = await import(`${B}/app/ProfileTransfer.js`);

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)}`);
}

// ---- word lists --------------------------------------------------------------

{
  const c = cfg.pipeline.sectionClassifier;
  for (const [name, table] of [["aliases", c.aliases], ["tagHints", c.tagHints]]) {
    check(`${name}: lists of rubrics`, Object.keys(table).every((id) => RUBRIC_IDS.includes(id)));
    const all = Object.values(table).flat();
    check(`${name}: written folded`, all.every((l) => foldLabel(l) === l), all.filter((l) => foldLabel(l) !== l));
    check(`${name}: no label in two rubrics`, new Set(all).size === all.length, all.filter((l, i) => all.indexOf(l) !== i));
  }
  const labels = new Set(Object.values(c.aliases).flat());
  const narrowing = [c.politicsLabels, c.newsLabels, c.mixedLabels, c.localLabels];
  check("undecided labels are in no section, and in one list only", narrowing.flat().every((l) => !labels.has(l)) && new Set(narrowing.flat()).size === narrowing.flat().length);
  for (const list of [...narrowing, c.institutions]) check("label lists are folded", list.every((l) => foldLabel(l) === l), list.filter((l) => foldLabel(l) !== l));
  // Places come from the dictionary. "Welt", "Region" are rubrics; a name on these lists would be a hand-made map of the world.
  const named = [...Object.values(c.aliases), ...Object.values(c.tagHints), ...narrowing, c.institutions].flat().filter((l) => {
    const entity = PLACES.find(l.replace(/-/g, " "), "de");
    // "Essen" the meal, not the town.
    return l !== "essen" && entity?.kind === "place" && PLACES.countriesOf(entity).length > 0;
  });
  check("no word list names a place", named.length === 0, named);
  const outlets = cfg.pipeline.outlets;
  // What an outlet is called, writes about, whether it is satire or from the region: from itself, the catalogue or the user.
  check("the app names no outlet", JSON.stringify(Object.keys(outlets).sort()) === JSON.stringify(["abbreviationMaxChars", "genericNames", "maxListEntries", "satireUrl"]) && outlets.genericNames.every((n) => !n.includes(".")), outlets);
  // Which subjects there are is said in the topic tree alone.
  const roots = TOPIC_ROOTS.map((r) => r.id).filter((id) => !RUBRIC_IDS.includes(id));
  const strings = (v) => (typeof v === "string" ? [v] : v && typeof v === "object" ? [...(Array.isArray(v) ? [] : Object.keys(v)), ...Object.values(v).flatMap(strings)] : []);
  const about = { ...cfg.pipeline.sectionClassifier, aliases: Object.keys(c.aliases), tagHints: Object.keys(c.tagHints), newsLabels: [], politicsLabels: [] };
  check("no setting for the sections names a root of the topic tree", [about, cfg.ui.edition.section, cfg.ui.edition.lead, cfg.region.matching].flatMap(strings).every((s) => !roots.includes(s)), [about, cfg.ui.edition.section, cfg.ui.edition.lead, cfg.region.matching].flatMap(strings).filter((s) => roots.includes(s)));
  check("every subject has its rubric, and each rubric one that stands for it", SUBJECT_ROOTS.every((id) => ["economy", "science", "culture", "sport"].includes(rubricOf(id))) && ["economy", "science", "culture", "sport"].every((r) => rubricOf(wholeOf(r)) === r && TOPIC_ROOTS.filter((x) => x.rubric === r && x.isWhole).length === 1) && TOPIC_ROOTS.every((r) => Boolean(r.rubric) !== Boolean(r.byCountry)));
  // The in-code fallback may be shorter, never of another shape.
  const shape = (v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v).sort().map((k) => [k, k === "tagHints" ? 0 : shape(v[k])]) : 0);
  for (const slice of ["statusLinks", "sectionClassifier", "storyFlagger", "outlets"]) {
    check(`DEFAULT_CONFIG.${slice} has the same keys`, JSON.stringify(shape(cfg.pipeline[slice])) === JSON.stringify(shape(DEFAULT_CONFIG.pipeline[slice])));
  }
}

// ---- labels, priority, politics ----------------------------------------------

{
  const fold = [["Köln", "koeln"], ["Science & Environment", "science-environment"], ["Baden-Württemberg", "baden-wuerttemberg"], ["Fußball", "fussball"], ["  POLITIK ", "politik"], ["Économie", "economie"], ["Gesellschaft &amp; Politik", "gesellschaft-politik"]];
  for (const [raw, want] of fold) check(`fold: ${raw}`, foldLabel(raw) === want, foldLabel(raw));
  check("path labels: directories without the article", pathLabels("https://x.de/politik/ausland/foo-bar-100.html").join() === "politik,ausland");
  check("path labels: broken escapes don't throw", pathLabels("https://x.de/%E0%A4%A/story").length === 1);
  check("path labels: not a URL", pathLabels("nope").length === 0);

  const S = (over) => classifySection({ url: "https://news.de/story-123", language: "de", ...over }, PLACES);
  const cases = [
    ["ld section", { ldSections: ["Wirtschaft"] }, "business", "ld"],
    ["ld beats breadcrumb, meta and URL", { ldSections: ["Sport"], breadcrumb: ["Kultur"], metaSections: ["Wissen"], url: "https://news.de/wirtschaft/x" }, "sports", "ld"],
    ["breadcrumb beats meta and URL", { breadcrumb: ["Kultur"], metaSections: ["Wissen"], url: "https://news.de/wirtschaft/x" }, "culture", "breadcrumb"],
    ["meta beats URL", { metaSections: ["Wissen"], url: "https://news.de/wirtschaft/x" }, "science", "meta"],
    ["an unknown label is skipped, not trusted", { ldSections: ["Topposts"], breadcrumb: ["Startseite", "Wirtschaft"] }, "business", "breadcrumb"],
    ["URL path", { url: "https://news.de/nachrichten/wissen/foo-bar" }, "science", "url"],
    ["the article's own slug is not a label", { url: "https://news.de/sport-und-mehr-im-test" }, null],
    ["root-most label decides (Inland > Gesellschaft)", { breadcrumb: ["Inland", "Gesellschaft"] }, "national DE", "breadcrumb"],
    ["root-most label decides (Wirtschaft > Schweiz)", { breadcrumb: ["Wirtschaft", "Schweiz"] }, "business", "breadcrumb"],
    ["Wirtschaft, but every keyword says culture", { breadcrumb: ["tagesschau.de", "Wirtschaft"], tags: ["Medien", "Serien", "Streaming", "Harry Potter", "London", "tagesschau.de", "Wirtschaft"], title: "Harry Potter kehrt zurück - diesmal als Serie" }, "culture", "keywords"],
    ["…one keyword is not enough", { breadcrumb: ["Wirtschaft"], tags: ["Streaming", "Netflix-Aktie"] }, "business", "breadcrumb"],
    ["…nor are several beside one of economy", { breadcrumb: ["Wirtschaft"], tags: ["Film", "Fernsehen", "Aktien"] }, "business", "breadcrumb"],
    ["…nor two that disagree", { breadcrumb: ["Wirtschaft"], tags: ["Film", "Bundeswehr"] }, "business", "breadcrumb"],
    ["…keywords that say home news say whose", { url: "https://derstandard.at/wirtschaft/x", tags: ["Innenpolitik", "Parteien"] }, "national AT", "keywords"],
    ["other labels are not doubted", { breadcrumb: ["Ausland"], tags: ["Film", "Fernsehen"] }, "world", "breadcrumb"],
    ["compound label", { ldSections: ["Science & Environment"] }, "science", "ld"],
    ["compound label by parts", { ldSections: ["Geld und Haushalt"] }, "business", "ld"],
    ["a country's name: news of that country", { breadcrumb: ["Nachrichten", "Ukraine"] }, "national UA", "breadcrumb"],
    ["…also in a rubric of several words", { breadcrumb: ["Krieg in der Ukraine"] }, "national UA", "breadcrumb"],
    ["…or in English", { url: "https://news.example/us-news/x-y", language: "en" }, "national US", "url"],
    ["a continent is world", { breadcrumb: ["Afrika"] }, "world", "breadcrumb"],
    ["a German state is home news", { url: "https://news.de/bayern/x-y" }, "national DE", "url"],
    ["a German city, umlaut or not", { url: "https://blatt.de/koeln/x-y" }, "national DE", "url"],
    ["…one the topics don't know", { url: "https://blatt.de/bielefeld/x-y" }, "national DE", "url"],
    ["a series called like a town is no town", { breadcrumb: ["Serie", "Dr. Nice"] }, null],
    // "Politik"
    ["Politik > Ausland", { breadcrumb: ["Politik", "Ausland", "USA"] }, "world", "breadcrumb"],
    ["/politik/deutschland/", { url: "https://news.de/politik/deutschland/x" }, "national DE", "url"],
    ["ld Politik, URL /politik/ausland/", { ldSections: ["Politik"], url: "https://news.de/politik/ausland/x" }, "world", "url"],
    ["Politik + a German party", { ldSections: ["Politik"], title: "CDU streitet über Rente" }, "national DE", "politics"],
    ["Politik + a place abroad", { ldSections: ["Politik"], title: "Wahl in Frankreich" }, "national FR", "politics"],
    ["Politik + a genitive", { ldSections: ["Politik"], title: "Israels neuer Premier" }, "national IL", "politics"],
    ["Politik + a people", { ldSections: ["Politik"], title: "Russische Truppen ziehen ab" }, "national RU", "politics"],
    ["Politik + keywords", { ldSections: ["Politik"], tags: ["Bundestag"] }, "national DE", "politics"],
    ["Politik about both: open", { ldSections: ["Politik"], title: "Merz trifft Trump" }, "open DE", "politics"],
    ["Politik about neither: open", { ldSections: ["Politik"], title: "Was nun?" }, "open DE", "politics"],
    ["…without a country's address only its language is known", { ldSections: ["Politik"], title: "Was nun?", url: "https://news.example/x" }, "open (de)", "politics"],
    ["Inland of an address without a country: whoever speaks its language", { ldSections: ["Inland"], url: "https://news.example/x", language: "fr" }, "national (fr)", "ld"],
    ["Justiz, no place in headline or tags: the teaser's", { ldSections: ["Justiz"], title: "Haftstrafe für früheren Minister", teaser: "Ein Gericht in Nigeria sprach ihn schuldig." }, "national NG", "news"],
    ["Politik, then Wirtschaft: the politics first", { ldSections: ["Politik", "Wirtschaft"], title: "USA gegen China" }, "world", "politics"],
    ["Politik, then Wirtschaft: undecided falls to it", { ldSections: ["Politik", "Wirtschaft"], title: "Was nun?" }, "business", "ld"],
    // mixed bags
    ["Panorama alone says nothing", { breadcrumb: ["Panorama"], title: "Kuh auf der Autobahn" }, null],
    ["…culture if the story speaks of it", { breadcrumb: ["Panorama"], tags: ["Panorama", "Schauspieler"], title: "Er wurde 96" }, "culture", "tags"],
    ["…or whatever its topics are about", { breadcrumb: ["Panorama"], topics: ["Schule"], title: "Was nun?" }, "Ausbildung", "topics"],
    ["…before the place it names", { breadcrumb: ["Panorama"], topics: ["Theater", "Berlin"], title: "Neues Theater in Berlin" }, "culture", "topics"],
    ["…but not if a crime is among them", { breadcrumb: ["Panorama"], topics: ["Theater", "Diebstahl", "Kunst"], title: "Einbruch in Theater in Berlin" }, "national DE", "mixed"],
    ["…a feast says when something happens, not what", { breadcrumb: ["Gesellschaft"], tags: ["Gesellschaft", "Weihnachten"], topics: ["Weihnachten"], title: "Was unter dem Baum liegt" }, null],
    ["…its own label among the keywords is no such word", { breadcrumb: ["Gesellschaft"], tags: ["Gesellschaft"], title: "Was nun?" }, null],
    ["Panorama abroad is that country's news", { breadcrumb: ["Panorama"], title: "19 Tote bei Gedränge in Nigeria" }, "national NG", "mixed"],
    ["Panorama at home is home news", { breadcrumb: ["Panorama"], title: "Explosion in Hamburg: zwei Verletzte" }, "national DE", "mixed"],
    ["…crime is no culture, whatever film it is like", { breadcrumb: ["Panorama"], tags: ["Mord", "Film"], title: "Prozess in München beginnt" }, "national DE", "mixed"],
    // crime, courts, accidents, weather
    ["…nor is the weather, whatever feast it is for", { breadcrumb: ["Panorama"], tags: ["Panorama", "Wetter", "Weihnachten"], title: "Es wird mild und nass" }, "national DE", "news"],
    ["…an outlet's address among the tags is no programme of its", { breadcrumb: ["Panorama"], tags: ["Panorama", "tagesschau.de"], title: "Wohnungen in Berlin geräumt" }, "national DE", "mixed"],
    ["one word among many tags decides nothing", { tags: ["Literatur", ...Array.from({ length: 12 }, (_, i) => `Stichwort ${i}`)], title: "Offener Brief" }, null],
    ["…among a few it does", { tags: ["Literatur", "Stichwort"], title: "Ein neues Buch" }, "culture", "tags"],
    ["Panorama > Justiz: where it happened", { breadcrumb: ["Panorama", "Justiz"], title: "Urteil in Nigeria" }, "national NG", "news"],
    ["…nowhere said: the outlet's own country", { breadcrumb: ["Panorama", "Justiz"], title: "Vater muss ins Gefängnis" }, "national DE", "news"],
    ["Kriminalität is home news", { ldSections: ["Kriminalität"], title: "Einbrecher bleibt im Kamin stecken" }, "national DE", "news"],
    ["the weather, too", { url: "https://news.de/wetter/x-y", title: "Lawinen: zweithöchste Warnstufe" }, "national DE", "news"],
    ["…but what the page files under culture is culture", { breadcrumb: ["Kultur"], tags: ["Mord"], title: "Der Krimi der Woche" }, "culture", "breadcrumb"],
    ["…and economy stands beside a court", { ldSections: ["Justiz", "Wirtschaft"], title: "Klage gegen Sparkasse" }, "national DE", "news"],
    // tag bags
    ["a tag bag yields to the breadcrumb", { ldSections: ["Reisen", "USA", "Sport"], breadcrumb: ["Sport", "Reisen"] }, "sports", "breadcrumb"],
    ["…and counts if nothing else does", { ldSections: ["Reisen", "USA"] }, "culture", "ld"],
    // other countries
    ["Austrian domestic news", { url: "https://derstandard.at/inland/x-y" }, "national AT", "url"],
    ["Swiss politics: its Bundesrat isn't the German one", { ldSections: ["Politik"], url: "https://watson.ch/x/y", title: "Bundesrat entscheidet" }, "national CH", "politics"],
    ["news from abroad in an Austrian paper: which country is noted", { url: "https://derstandard.at/ausland/x-y", title: "Merz sagt Reise ab" }, "world", "url"],
    ["…if a place says so", { url: "https://derstandard.at/ausland/x-y", title: "Schnee in Bayern" }, "world DE", "url"],
    ["a domain everybody uses is no country", { url: "https://news.tv/inland/x-y" }, "national (de)", "url"],
    ["an Austrian outlet's economy stays economy", { url: "https://derstandard.at/wirtschaft/x" }, "business", "url"],
    // outlets
    ["a kind of article is no section", { url: "https://arstechnica.com/features/2026/12/x-y-z/" }, null],
    ["nor is a language", { url: "https://news.example/it/notizie/x-y-z" }, null],
    // "Lokales" says no section, and that it is at home, wherever the people in it have gone
    ["a local page without another sign", { url: "https://blatt.de/lokales/x-y", title: "Neue Bänke für den Park" }, null],
    ["…is not about where somebody emigrated to", { url: "https://blatt.de/lokales/x-y", title: "Aus dem Dorf in die USA" }, null],
    ["…its sport is sport", { url: "https://blatt.de/lokales/x-y", tags: ["Handball"] }, "sports", "tags"],
    // tags
    ["tags last", { tags: ["Bundesliga", "Trainer"] }, "sports", "tags"],
    ["headline words count as tags", { title: "Raumfahrt - Chinesische Mission startet 2027" }, "science", "tags"],
    ["a country beside home politics stays open", { title: "Dobrindt verhandelt mit den USA" }, null],
    ["…alone it is that country's news", { title: "Wieder Streik in Frankreich" }, "national FR", "tags"],
    ["a company's country says nothing", { title: "SAP stellt neue Software vor", tags: ["SAP"] }, "science", "tags"],
    ["a town at home beside a subject is an aside", { title: "Neue Oper für Hamburg", tags: ["Oper"] }, "culture", "tags"],
    ["a tie stays open", { tags: ["Film", "Donald Trump"] }, null],
    ["nothing known", { title: "Frohe Weihnachten" }, null],
    ["garbage", { ldSections: ["", "???", "<b>"], breadcrumb: [" "], url: "::" }, null],
    // A rubric is broader than a section: the topics say which.
    ["Wissen about medicine is health", { ldSections: ["Wissen"], topics: ["Krebs (Medizin)", "Universität Heidelberg"] }, "health", "ld"],
    ["…about computers technology", { breadcrumb: ["Wissen"], topics: ["Künstliche Intelligenz"] }, "technology", "breadcrumb"],
    ["…about most of its topics, not the first", { ldSections: ["Wissen"], topics: ["Künstliche Intelligenz", "Krankenhaus", "Pflege"] }, "health", "ld"],
    ["…of as many for each the one named first", { ldSections: ["Wissen"], topics: ["Künstliche Intelligenz", "Krankenhaus"] }, "technology", "ld"],
    ["…without a topic of its kind simply science", { ldSections: ["Wissen"], topics: ["Fußball", "Oper", "Berlin"] }, "science", "ld"],
    ["Kultur about a church is religion", { url: "https://news.de/kultur/x-y", topics: ["Papst"] }, "Religion", "url"],
    ["Wirtschaft about a strike is work", { ldSections: ["Wirtschaft"], topics: ["Streik"] }, "Arbeit (Sozialwissenschaften)", "ld"],
    ["…about a medicine stays business: the publisher's word goes first", { ldSections: ["Wirtschaft"], topics: ["Arzneimittel"] }, "business", "ld"],
    ["home and world come before any subject", { ldSections: ["Inland"], topics: ["Krankenhaus", "Pflege"] }, "national DE", "ld"],
    ["…also what is only tagged with a country", { title: "Wieder Streik in Frankreich", topics: ["Streik", "Frankreich"] }, "national FR", "tags"],
  ];
  const saying = ({ section, country, language }) => [section ?? "open", country, language && `(${language})`].filter(Boolean).join(" ");
  for (const [name, signals, section, source] of cases) {
    const got = S(signals);
    const said = got && saying(got);
    check(name, said === section && (section === null || got.source === source), got);
  }
  // What a story is about places it only where its publisher says nothing.
  const about = (over) => {
    const got = sectionByTopics({ url: "https://news.de/story-123", language: "de", ...over }, PLACES);
    return got && saying(got);
  };
  const byTopics = [
    ["a subject", { topics: ["Krankenhaus"] }, "health"],
    ["the one most topics lie under", { topics: ["Oper", "Krankenhaus", "Pflege"] }, "health"],
    ["of equals none", { topics: ["Oper", "Krankenhaus"] }, null],
    ["…unless one is what happened: a theft at a petrol station", { topics: ["Tankstelle", "Polizei"] }, "national DE"],
    // One of many tags mustn't decide.
    ["one incidental tag of eight", { title: "Mythos Elternschaft", topics: ["society", "Alltag", "Säugling", "eltern", "Deutsche Bahn", "neugeboren", "gns", "Oper"] }, null],
    ["one of five on an essay about a country", { title: "Die falsche Erzählung über Israel", topics: ["Gazastreifen", "Israel", "Literatur", "Naher Osten", "Palästina (Staat)"] }, null],
    ["…but if the headline names it, it does", { title: "Streit um die Oper in Köln", topics: ["Köln", "Berlin", "umbau", "kosten", "Oper"] }, "culture"],
    ["…also what is no tag at all", { title: "Wie der Klimawandel die Welt teilt", topics: ["entwicklung", "globalersuden", "hitzewellen", "science"] }, "environment"],
    ["two of eight that agree, and no other beside them", { topics: ["a1", "b2", "c3", "d4", "e5", "f6", "Krankenhaus", "Pflege"] }, "health"],
    ["…two against two don't", { topics: ["a1", "b2", "c3", "d4", "Oper", "Theater", "Krankenhaus", "Pflege"] }, null],
    ["…nor two of twenty", { topics: [..."abcdefghijklmnopqr"].map((c) => c.repeat(4)).concat("Krankenhaus", "Pflege") }, null],
    ["what says nothing isn't counted: a form, a drawer, the paper itself", { topics: ["opinion", "society", "Die Tageszeitung", "Krankenhaus"] }, "health"],
    ["a company alone is no business news", { title: "Fahranfängerin im Mercedes zu schnell unterwegs", topics: ["Mercedes-Benz"] }, null],
    ["…with a subject of business it is", { title: "Mercedes baut Stellen ab", topics: ["Mercedes-Benz", "Elektroauto"] }, "business"],
    ["…a football club is about football", { topics: ["FC Bayern München"] }, "sports"],
    ["a bench is no bank", { title: "Der Schlosspark hat eine neue Bank" }, null],
    ["…banks are", { title: "Banken senken die Zinsen" }, "business"],
    ["the insurer isn't meant by an alliance", { title: "Eine neue Allianz im Norden" }, null],
    // Words too general for a topic, and the teaser: enough for a country, and for nothing else.
    ["the government, a minister-president: news of the country", { title: "Regierung: Neustart im Kleinen", url: "https://news.at/x" }, "national AT"],
    ["…in English, too", { title: "Solar farm approval to be quashed by government", language: "en", url: "https://news.co.uk/x" }, "national GB"],
    ["…money and time aren't", { title: "Das liebe Geld und die Zeit" }, null],
    ["a crime in the teaser", { title: "Zwei Türöffnungen und Rauch", teaser: "Die Feuerwehr rückte aus. Danach war Ruhe." }, "national DE"],
    ["…only in its first sentence", { title: "Ein stiller Abend", teaser: "Es war ruhig. Die Feuerwehr rückte nicht aus." }, null],
    ["…and no subject from there", { title: "Ein stiller Abend", teaser: "Im Krankenhaus wird gesungen." }, null],
    ["…nor beside one", { title: "Ein stiller Abend", teaser: "Im Krankenhaus half die Polizei." }, null],
    ["a root itself counts, too", { topics: ["Wetter"] }, "Wetter"],
    ["no topic", { topics: [] }, null],
    ["topics nobody knows, or that belong nowhere", { topics: ["doppelhaushalt", "Berlin", "Weihnachten"] }, null],
    // politics, crime, war, disasters: by country
    ["politics: the country the headline names", { topics: ["Parlament"], title: "Neue Regierung in Frankreich", tags: ["Deutschland"] }, "national FR"],
    ["…else the one the tags name", { topics: ["Parlament"], title: "Neue Regierung", tags: ["Frankreich"] }, "national FR"],
    ["…else the outlet's own", { topics: ["Polizei"], title: "Zwei Festnahmen" }, "national DE"],
    ["…a word for its own institutions says the same", { topics: ["Polizei"], title: "Bundesrat berät über Polizei", tags: ["Frankreich"], url: "https://news.at/x" }, "national AT"],
    ["…but the teaser goes before that: a German outlet writes about the war as well", { topics: ["Krieg"], title: "Angriffe vor der Waffenruhe", teaser: "Die Ukraine meldet viele Drohnen." }, "national UA"],
    ["…not before the headline", { topics: ["Krieg"], title: "Angriffe auf Kiew", teaser: "In Berlin berät die Regierung." }, "national UA"],
    ["deported from here: home news, although the headline names a country abroad only", { topics: ["Migration", "Abschiebung (Recht)", "Pflege", "Fachkräftemangel"], title: "Pflegehelferin in den Irak abgeschoben", teaser: "In Schleswig-Holstein wird eine junge Frau nachts abgeholt." }, "national IQ+DE"],
    ["…that the country itself is mentioned isn't enough", { topics: ["Krieg"], title: "Kämpfe im Irak", teaser: "Auch in Deutschland wächst die Sorge." }, "national IQ"],
    ["a Rep. is no German party", { topics: ["politics"], title: "Rep. Raskin on the plan", language: "en", url: "https://news.example/x" }, "national (en)"],
    ["…nor is a centre", { topics: ["Droge"], title: "Zentrum für Drogenbekämpfung: neue Routen", url: "https://news.at/x" }, "national AT"],
    ["…the SPD is", { topics: ["politics"], title: "SPD berät sich", url: "https://news.at/x" }, "national DE"],
    ["the European Central Bank is nobody's own, wherever it sits", { topics: ["Europäische Zentralbank"], title: "EZB berät über neue Regeln" }, "world"],
    ["…nor for a people it mentions", { topics: ["Polizei"], title: "Zwei Festnahmen", teaser: "Unter den Zeugen sind zwei Franzosen und ein italienischer Koch." }, "national DE"],
    ["…an address that says nothing: whoever speaks its language", { topics: ["Polizei"], title: "Zwei Festnahmen", url: "https://news.example/x" }, "national (de)"],
    ["…if not even that is known, it stays open", { topics: ["Polizei"], title: "Zwei Festnahmen", url: "https://news.example/x", language: null }, null],
    ["a crime", { topics: ["Mord"], title: "Urteil in Nigeria" }, "national NG"],
    ["a war", { topics: ["Krieg"], title: "Kämpfe in der Ukraine" }, "national UA"],
    ["a disaster of several countries", { topics: ["Erdbeben"], title: "Erdbeben in Griechenland und in der Türkei" }, "national GR+TR"],
    ["…of a continent", { topics: ["Dürre"], title: "Dürre in Afrika" }, "world"],
  ];
  for (const [name, signals, want] of byTopics) check(`by topics: ${name}`, about(signals) === want, about(signals));
  // Whose an address is. The ending of a service that passes on what others publish is half a word, no country.
  const whose = (url, over = {}) => countryOfOutlet(url, { language: "de", ...over });
  for (const url of ["https://bsky.brid.gy/r/https://bsky.app/profile/x/post/1", "https://youtu.be/abc", "https://nyti.ms/4abc", "https://redd.it/abc", "https://archive.ph/abc"]) {
    check(`no country: ${url}`, whose(url) === null && whose(url, { language: "en" }) === null && whose(url, { language: null }) === null, [whose(url), whose(url, { language: "en" }), whose(url, { language: null })]);
  }
  check("…a German post through a bridge is home news", about({ url: "https://bsky.brid.gy/r/x", title: "Bundespräsident Steinmeier warnt", topics: ["politics"] }) === "national DE", about({ url: "https://bsky.brid.gy/r/x", title: "Bundespräsident Steinmeier warnt", topics: ["politics"] }));
  check("an outlet's own address is its country's", whose("https://zeitung.at/x") === "AT" && whose("https://www.bbc.co.uk/x", { language: "en" }) === "GB" && whose("https://lemonde.fr/x", { language: "fr" }) === "FR");
  check("…in another language than the one mostly spoken there only if its page is an article", whose("https://lapresse.ca/x", { language: "fr" }) === null && whose("https://lapresse.ca/x", { language: "fr", claim: "news" }) === "CA" && whose("https://zeitung.at/x", { language: null }) === null && whose("https://zeitung.at/x", { language: null, claim: "news" }) === "AT" && whose("https://redd.it/x", { claim: "page" }) === null);
  // The last thing asked: a headline between countries.
  const between = [
    ["home and a neighbour", "Weniger Kontrollen - Polen begrüßt flexiblere Regeln Deutschlands an den Grenzen", "national PL+DE"],
    ["two others", "Russland und die Ukraine tauschen 500 Gefangene aus", "national RU+UA"],
    ["a town stands for its country", "München: Mann mit Israel-Flagge bei Kundgebung verletzt", "national DE+IL"],
    ["one country says too little", "Vom Dorf nach Neuseeland: ein Jahr am anderen Ende der Welt", null],
    ["…two places of the same one, too", "Von Hamburg nach Berlin mit dem Rad", null],
    ["nothing but countries is a match", "Halbfinale: Ungarn - Deutschland", null],
    ["a subject beside them is what it is about", "Deutsche Handballerinnen verlieren gegen Frankreich", null],
    ["a continent is no country", "Russland und Europa streiten weiter", null],
  ];
  for (const [name, title, want] of between) {
    const got = sectionBetween({ url: "https://news.de/story-123", language: "de", title }, PLACES);
    check(`between countries: ${name}`, (got && saying(got)) === want && (got === null || got.source === "tags"), got);
  }
  const spoken = (home, language, section = "national") => placedSection({ ...(section ? { section } : {}), language }, home) ?? null;
  check("a country nobody can tell: at home where its outlet's language is spoken, else the world's", spoken("DE", "de") === "national" && spoken("DE", "en") === "world" && spoken("US", "en") === "national" && spoken("AT", "de") === "national" && spoken(null, "en") === "national");
  check("…politics nobody could place likewise", spoken("DE", "en", null) === "world" && spoken("DE", "de", null) === null);
  const at = (home) => (section, country) => placedSection({ ...(section ? { section } : {}), ...(country ? { country } : {}) }, home) ?? null;
  const [de, ch, nowhere] = [at("DE"), at("CH"), at(null)];
  check("home news is national at home and the world elsewhere", de("national", "DE") === "national" && ch("national", "DE") === "world" && de("national") === "national");
  check("a paper's news from abroad may be the user's home", de("world", "DE") === "national" && ch("world", "DE") === "world" && de("world") === "world");
  check("a place two countries claim is at home in both", at("UA")("national", "RU+UA") === "national" && at("RU")("national", "RU+UA") === "national" && de("national", "RU+UA") === "world");
  check("open politics of an outlet from abroad is about abroad", de(null, "AT") === "world" && de(null, "DE") === null && de(null) === null);
  check("other sections stand where they stand", de("sports") === "sports" && ch("culture", "DE") === "culture");
  check("a story that names home and abroad is at home for whoever lives in either", de("national", "DE+FR") === "national" && at("FR")("national", "DE+FR") === "national" && ch("national", "DE+FR") === "world");
  check("nobody knows where home is: a paper's home news are", nowhere("national", "DE") === "national" && nowhere("world") === "world");
}

// An outlet between two sections has none by default: netzpolitik.org writes about technology and about
// politics, and its pages don't say which. What the headline doesn't settle stands under "More news".
{
  const lists = await loadOutletLists(new StorageFacade(memBackend()));
  const section = (title) => {
    const url = "https://netzpolitik.org/2026/x-y-z/";
    const item = { canonicalUrl: url, title, tags: [], outletDomain: "netzpolitik.org", sharers: {}, lang: "de" };
    classifyStory(item, { url, page: parsePage(new MiniDOMParser().parseFromString("<html><head></head></html>")), postText: "" }, lists, PLACES);
    return item.section;
  };
  const open = "Was uns umgetrieben hat – und worauf wir unseren Blick richten";
  check(`left open: ${open}`, section(open) === undefined, section(open));
  check("…what its words are about is politics here, technology there", section("„Hinter der Forderung nach Bürokratieabbau stehen Verteilungskonflikte“") === "national" && section("Neue Lücke im Betriebssystem") === "technology");
  check("…what is between home and another country is home news", section("Innenminister Dobrindt verhandelt mit den USA über Zugriff auf deutsche Polizeidaten") === "national");
}

// The order of the three: the publisher's word, what the outlet usually writes about, the story's topics.
{
  const lists = await loadOutletLists(new StorageFacade(memBackend()));
  const { SourceBook } = await import(`${B}/sources/SourceBook.js`);
  const file = (host, over, book) => {
    const url = `https://${host}/${over.path ?? "x/y"}`;
    const item = { canonicalUrl: url, title: "Was nun?", tags: [], topics: [], outletDomain: host, sharers: {}, lang: "de", ...over };
    classifyStory(item, { url, page: null, postText: "" }, lists, PLACES, book);
    return item;
  };
  const only = file("blatt.de", { topics: ["Krankenhaus"] });
  check("placed by its topics, and noted as such", only.filed.section === "health" && only.filed.by === "topics" && only.section === "health", only.filed);
  const words = file("blatt.de", { title: "Regierung: Neustart im Kleinen" });
  check("…by words that only tell news of a country, and noted as such", same(words.filed, { section: "national", country: "DE", by: "words" }), words.filed);
  check("…a word of the headline, too", file("blatt.de", { title: "Neue Oper eröffnet", topics: [] }).filed.by === "tags");
  check("…a rubric is noted without", file("blatt.de", { path: "wissen/x", topics: ["Krankenhaus"] }).filed.by === undefined);
  const open = file("blatt.de", { path: "politik/x", title: "Merz trifft Trump", topics: ["politics"] });
  check("politics nobody could place: at home, as home is named", open.filed.section === "national" && open.filed.by === "topics" && placedSection(open.filed, "DE") === "national" && placedSection(open.filed, "CH") === "world", open.filed);
  const none = file("blatt.de", { path: "politik/x", title: "Was nun?" }), both = file("blatt.de", { path: "politik/x", title: "Merz trifft Trump" });
  check("…without a topic: of the countries it names, else of the outlet's own", none.filed.country === "DE" && none.filed.section === "national" && none.filed.by === undefined && placedSection(both.filed, "DE") === "national" && placedSection(both.filed, "US") === "national" && placedSection(both.filed, "CH") === "world", [none.filed, both.filed]);
  check("…what it is about goes before that", file("blatt.de", { path: "politik/x", title: "Was nun?", topics: ["Krankenhaus"] }).filed.section === "health");
  // Local papers file under a town what is news of the country to nobody else, and to nobody abroad.
  const local = file("blatt.de", { path: "lokales/musterstadt/x", title: "Neue Bänke für den Park" }), region = file("anzeiger.example", { path: "region/x", title: "Neue Bänke für den Park" });
  check("local news of nobody knows what: of the outlet's own country, and noted as such", same(local.filed, { section: "national", country: "DE", by: "local" }) && local.section === "national" && same(region.filed, { section: "national", language: "de", by: "local" }), [local.filed, region.filed]);
  check("…at home for who lives there; no news of the world to anybody else", placedSection(local.filed, "DE") === "national" && placedSection(local.filed, "AT") === undefined && placedSection(region.filed, "DE") === "national" && placedSection(region.filed, "FR") === undefined);
  check("…what it is about goes before that, and so does a rubric", file("blatt.de", { path: "lokales/x", title: "Was nun?", topics: ["Krankenhaus"] }).filed.section === "health" && file("blatt.de", { path: "lokales/sport/x", title: "Was nun?" }).filed.section === "sports");
  check("…and nothing is made of a story without such a folder", file("blatt.de", { title: "Neue Bänke für den Park" }).filed === undefined);
  check("neither filed nor about anything: between countries, by its words", same(file("blatt.de", { title: "Polen begrüßt Deutschlands neue Regeln" }).filed, { section: "national", country: "PL+DE", by: "tags" }));
  const abroad = file("paper.example", { lang: "en", topics: ["Polizei"], title: "Two arrested" });
  check("an address without a country: noted with the language", same(abroad.filed, { section: "national", language: "en", by: "topics" }) && placedSection(abroad.filed, "DE") === "world", abroad.filed);

  const computers = SourceBook.empty();
  for (let i = 0; i < 10; i++) file("rechner.de", { path: `digital/${i}`, topics: ["Künstliche Intelligenz"] }, computers);
  check("an outlet's usual rubric is learned from its pages", computers.usualSection("rechner.de") === "science");
  check("…goes before the topics of a story that says nothing, which make it more precise", file("rechner.de", { topics: ["Oper", "Theater", "Krankenhaus"] }, computers).filed.section === "health" && file("rechner.de", { topics: ["Oper"] }, computers).filed.section === "science");
  const silent = SourceBook.empty();
  for (let i = 0; i < 20; i++) file("stumm.de", { topics: ["Krankenhaus"] }, silent);
  check("…and never from topics alone: the page would confirm itself", silent.usualSection("stumm.de") === undefined);
  // Learned after the story came.
  const before = file("rechner.de", { topics: ["Oper"] }), kin = file("rechner.de", { topics: ["Künstliche Intelligenz"] });
  for (const item of [before, kin]) applyOutletLists(item, lists, computers);
  check("…it holds for stories that were there before", before.filed.section === "science" && before.filed.by === undefined && kin.filed.section === "technology", [before.filed, kin.filed]);
}

// ---- accuracy on real pages --------------------------------------------------

/** The reduced page as HTML again, for the real harvester. */
function pageOf({ meta = {}, ld = [] }) {
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<html><head>${Object.entries(meta).map(([k, v]) => `<meta property="${k}" name="${k}" content="${esc(v)}">`).join("")}${ld
    .map((n) => `<script type="application/ld+json">${JSON.stringify(n)}</script>`)
    .join("")}</head><body></body></html>`;
}

{
  const articles = json("fixtures/supply/articles.json");
  const lists = await loadOutletLists(new StorageFacade(memBackend()));
  const linker = new TopicLinker(PLACES);
  const tagger = new TopicTagger({ dictionary: PLACES, links: (raws, c) => linker.linkAll(raws, c), inText: (text, c) => linker.inText(text, c), isTelling: (id) => linker.isTelling(id), isSubject: (id) => linker.isSubject(id) }, {});
  const stats = { all: tally(), readable: tally(), holdout: tally(), topics: tally() };
  function tally() {
    return { n: 0, classified: 0, right: 0 };
  }
  const wrong = [];
  const places = { n: 0, right: 0, swapped: [] };
  // Pages that say nothing about sections at all: no JSON-LD section or breadcrumb, no path.
  const silent = /derstandard\.at|deutschlandfunk\.de|nd-aktuell\.de|swr3\.de|fr\.de\/meinung/;
  for (const a of articles) {
    const page = a.unread ? null : parsePage(new MiniDOMParser().parseFromString(pageOf(a)));
    const item = {
      canonicalUrl: a.url,
      title: a.title,
      tags: page?.tags ?? [],
      lang: a.outlet.startsWith("arstechnica") ? "en" : "de",
      outletDomain: new URL(a.url).hostname.replace(/^www\./, ""),
      sharers: { 1: { favourites: 0, reblogs: 0, at: 0, acct: a.outlet.toLowerCase() } },
    };
    item.topics = tagger.normalize(item.tags, { language: item.lang, outlet: item.outletDomain }, { title: a.title, teaser: a.teaser ?? "", language: item.lang, url: a.url });
    classifyStory(item, { url: a.url, page, postText: "" }, lists, PLACES);
    const placed = placedSection(item.filed ?? {}, "DE"), section = placed && rubricOf(placed);
    const right = a.sections.includes(section) || (section === "national" && a.sections.includes("region"));
    if (a.sections[0] === "national" || a.sections[0] === "world") {
      if (right) places.right++;
      else if (section === "national" || section === "world") places.swapped.push(a.title);
      places.n++;
    }
    for (const [key, applies] of [["all", true], ["readable", !silent.test(a.url) && !a.unread], ["holdout", a.holdout === true], ["topics", item.filed?.by === "topics"]]) {
      if (!applies) continue;
      const t = stats[key];
      t.n++;
      if (section) t.classified++;
      if (right) t.right++;
    }
    if (section && !right) wrong.push(`${section} for ${a.sections[0]}: ${a.title}`);
  }
  const pct = (a, b) => Math.round((a / b) * 1000) / 10;
  const report = Object.fromEntries(
    Object.entries(stats).map(([k, t]) => [k, { n: t.n, coverage: pct(t.classified, t.n), precision: pct(t.right, t.classified) }]),
  );
  // Measured: 83 % classified, 95.8 % of those right; the rest are local stories whose region nobody has
  // set, and stories no topic is known of. Without the topics it was 75 % and 96.8 %: they place 31 stories more, 27 of them
  // rightly. (With the hand-made lists of places and outlets it was 84 % and 96.5 %, home and abroad taken
  // for each other twice.) The thresholds leave a margin for word-list edits, not for a broken classifier.
  check("at least 350 labelled stories", stats.all.n >= 350, stats.all.n);
  check("≥ 80 % of all stories classified", report.all.coverage >= 80, report);
  check("≥ 86 % where the page says something", report.readable.coverage >= 86, report);
  check("the topics place some that nothing else does, ≥ 80 % of them rightly", stats.topics.n >= 25 && report.topics.precision >= 80, report);
  check("home and abroad are never taken for each other", places.swapped.length === 0, places.swapped);
  check("…and told in ≥ 86 %", places.right / places.n >= 0.86, places);
  check("≥ 92 % of the sections are right", report.all.precision >= 92, wrong);
  check("≥ 90 % right on the holdout", report.holdout.precision >= 90, report);
  console.log("sections:", JSON.stringify(report));
}

// ---- a day in another country ----------------------------------------------------------

// The same outlets, read from Vienna or Bern: their own country's news is home, Germany's is abroad.
{
  const lists = await loadOutletLists(new StorageFacade(memBackend()));
  const day = [
    ["https://zeitung.at/inland/x-y", "Nationalrat beschließt Budget", "AT"],
    ["https://zeitung.at/politik/x-y", "ÖVP und SPÖ streiten über Pensionen", "AT"],
    ["https://zeitung.at/chronik/x-y", "Lawine in Vorarlberg", "AT"],
    ["https://zeitung.ch/panorama/x-y", "Unfall in Bern: drei Verletzte", "CH"],
    ["https://zeitung.ch/politik/x-y", "Bundesrat lehnt Initiative ab", "CH"],
    ["https://nachrichten.de/inland/x-y", "Bundestag stimmt zu", "DE"],
    ["https://nachrichten.de/politik/x-y", "CDU und SPD einigen sich", "DE"],
    ["https://nachrichten.de/panorama/x-y", "Großbrand in Hannover", "DE"],
    ["https://nachrichten.de/ausland/x-y", "Schnee legt Salzburg lahm", "AT"],
    ["https://nachrichten.de/ausland/x-y", "Wahl in Frankreich", "FR"],
  ];
  for (const [url, title, about] of day) {
    const item = { canonicalUrl: url, title, tags: [], outletDomain: new URL(url).hostname, sharers: {}, lang: "de" };
    classifyStory(item, { url, page: null, postText: "" }, lists, PLACES);
    for (const home of ["AT", "CH", "DE"]) {
      const got = placedSection(item.filed ?? {}, home);
      check(`in ${home}: ${title}`, got === (home === about ? "national" : "world"), [got, item.filed]);
    }
  }
}

// What an outlet usually writes about, for a story that says nothing: "home news" is some country's.
{
  const lists = await loadOutletLists(new StorageFacade(memBackend()));
  const { SourceBook } = await import(`${B}/sources/SourceBook.js`);
  /** Where a silent story of `host` stands in Germany, Austria and France, after ten filed as `titles` say. */
  const silent = (host, title) => {
    const book = SourceBook.empty();
    const read = (path, title) => {
      const url = `https://${host}/${path}`;
      const item = { canonicalUrl: url, title, tags: [], outletDomain: host, sharers: {}, lang: "de" };
      classifyStory(item, { url, page: null, postText: "" }, lists, PLACES, book);
      return item;
    };
    for (let i = 0; i < 10; i++) read(`politik/meldung-${i}`, title);
    const now = read("x/y", "Was nun?"), before = { canonicalUrl: "https://x.example/", title: "Was nun?", tags: [], outletDomain: host, sharers: {}, lang: "de" };
    applyOutletLists(before, lists, book);
    check(`${host}: the same for a story that was here before`, JSON.stringify(before.filed) === JSON.stringify(now.filed), [before.filed, now.filed]);
    return ["DE", "AT", "FR"].map((home) => placedSection(now.filed ?? {}, home) ?? "-").join();
  };
  check("an Austrian outlet's usual home news are Austria's", silent("innenpolitik.at", "Nationalrat beschließt Budget") === "world,national,world", silent("innenpolitik.at", "Nationalrat beschließt Budget"));
  check("…what a German one usually reports from France is abroad to it, not \"home\"", silent("paris-berichte.de", "Wahl in Frankreich") === "world,world,world", silent("paris-berichte.de", "Wahl in Frankreich"));
  check("…of an address without a country nobody knows whose", silent("dailynews.example", "Wahl in Frankreich") === "-,-,-", silent("dailynews.example", "Wahl in Frankreich"));
}

// ---- flags -------------------------------------------------------------------

{
  const F = (over) => flagStory({ url: "https://news.de/a/b-c", title: "Eine Meldung", ...over }) ?? {};
  const page = (over) => ({ ldTypes: ["NewsArticle"], ldSections: [], breadcrumb: [], metaSections: [], ...over });
  const on = (f) => Object.keys(f).sort().join();

  check("a plain story has no flags at all", flagStory({ url: "https://news.de/a", title: "Eine Meldung", page: page() }) === undefined);
  check("opinion: JSON-LD type", on(F({ page: page({ ldTypes: ["OpinionNewsArticle"] }) })) === "opinion");
  check("opinion: section", on(F({ page: page({ breadcrumb: ["Meinung", "Kommentare"] }) })) === "opinion");
  check("opinion: path", on(F({ url: "https://www.fr.de/meinung/kolumnen/x-y-z" })) === "opinion");
  check("opinion: headline", on(F({ title: "Kommentar: So geht es nicht" })) === "opinion");
  check("not opinion: a word in a headline", on(F({ title: "Merz kommentiert die Meinung der SPD" })) === "");
  check("not opinion: a slug", on(F({ url: "https://news.de/politik/meinung-der-woche-zu-x" })) === "");

  check("paywalled: the page says closed", on(F({ page: page({ freeToRead: false }) })) === "paywalled");
  check("free page: no flag", on(F({ page: page({ freeToRead: true }) })) === "");
  check("paywalled: welt.de plus URL", on(F({ url: "https://www.welt.de/politik/deutschland/plus6b2b8afde9cfd9da2668e5e9/x.html" })) === "paywalled");
  check("a welt.de article id is no plus mark", on(F({ url: "https://www.welt.de/politik/article246102742/x-plus-y.html" })) === "");
  check("paywalled: the post's mark (HZ+)", on(F({ postText: "(HZ+)Diese Verbesserungen http://dlvr.it/x" })) === "paywalled");
  check("paywalled: the post's € before the link", on(F({ postText: "Leicht verletzt € https://www.ejz.de/x" })) === "paywalled");
  check("an amount of money is no mark", on(F({ postText: "Bußgeld von 150 € für einen Wecker" })) === "");
  for (const postText of ["Strompreise steigen um 30 € https://news.de/x", "Umbau kostet 2,5 Mio. € https://news.de/x", "Gewinn: 3 Milliarden € https://news.de/x", "Gespendet: 5.000 €"]) {
    check(`…nor at the end: ${postText}`, on(F({ postText })) === "");
  }
  check("a page that says free beats the post's mark", on(F({ postText: "(HZ+) x", page: page({ freeToRead: true }) })) === "");
  check("Spiegel claims every story closed: ignored", on(F({ url: "https://www.spiegel.de/panorama/x", page: page({ freeToRead: false }) })) === "");
  check("…its own mark counts", on(F({ url: "https://www.spiegel.de/panorama/x", page: page({ freeToRead: false, paywalled: true }) })) === "paywalled");
  const spiegel = (active) => `<script>{"paywall":{"attributes":{"decision_rule":"none","is_active":${active}},"category":{}}}</script>`;
  check("Spiegel mark: paid", hasPaywallMark(spiegel(true), "https://www.spiegel.de/a") === true);
  check("Spiegel mark: free", hasPaywallMark(spiegel(false), "https://www.spiegel.de/a") === false);
  check("Spiegel mark elsewhere means nothing", hasPaywallMark(spiegel(true), "https://news.de/a") === false);
  const parse = (html) => parsePage(new MiniDOMParser().parseFromString(`<html><head>${html}</head></html>`));
  for (const [title, want] of [[": Zu Unrecht geräumt?", "Zu Unrecht geräumt?"], ["taz: Zu Unrecht geräumt?", "taz: Zu Unrecht geräumt?"], ["-5 Grad in Berlin", "-5 Grad in Berlin"]]) {
    check(`headline: ${title}`, parse(`<meta property="og:title" content="${title}">`).title === want);
  }
  const ld = (o) => `<script type="application/ld+json">${JSON.stringify({ "@type": "NewsArticle", headline: "H", ...o })}</script>`;
  for (const [v, want] of [[false, false], ["False", false], ["http://schema.org/False", false], [true, true], ["true", true], [undefined, undefined], ["maybe", undefined]]) {
    check(`isAccessibleForFree ${JSON.stringify(v)}`, parse(ld({ isAccessibleForFree: v })).freeToRead === want);
  }
  check("content_tier locked wins", parse(ld({ isAccessibleForFree: true }) + '<meta property="article:content_tier" content="locked">').freeToRead === false);
  check("content_tier metered: undecided", parse(ld({ isAccessibleForFree: false }) + '<meta property="article:content_tier" content="metered">').freeToRead === undefined);

  check("satire: outlet", on(F({ satireOutlet: true })) === "satire");
  check("satire: the page's own section", on(F({ url: "https://www.l-iz.de/leben/satire/2026/12/x-y" })) === "satire");

  const live = [
    "Liveblog zum Krieg in der Ukraine", "Ukraine-Newsblog: ++ Feuerpause hält ++", "+++ Eilmeldung +++ Minister tritt zurück",
    "tagesschau in 100 Sekunden", "tagesschau 20:00 Uhr, 24.12.2026", "Die Lage am Morgen: Was heute wichtig wird",
    "News kompakt: Hollywood trauert", "Live: Die Pressekonferenz", "Newsticker (2489)",
  ];
  for (const title of live) check(`live: ${title}`, F({ title }).live === true);
  for (const title of ["Die Lage in Gaza bleibt angespannt", "So lebt es sich in Köln", "Live-Musik im Park", "Warum die tagesschau umzieht", "Heute beginnt der Winter", "Die Lage am Arbeitsmarkt bleibt angespannt", "Das Wichtigste vom Parteitag", "Sperrung ab heute 19:00 Uhr"]) {
    check(`not live: ${title}`, F({ title }).live === undefined);
  }
  check("live: LiveBlogPosting", F({ page: page({ ldTypes: ["LiveBlogPosting"] }) }).live === true);
  check("flags combine", on(F({ title: "Kommentar: x y", page: page({ freeToRead: false }), satireOutlet: true })) === "opinion,paywalled,satire");
}

// ---- page titles -------------------------------------------------------------

{
  const parse = (html) => parsePage(new MiniDOMParser().parseFromString(`<html><head>${html}</head></html>`));
  const ld = (o) => `<script type="application/ld+json">${JSON.stringify({ "@type": "NewsArticle", ...o })}</script>`;
  const long = "Nach Heiligabend naht der Moment der Besinnung. ".repeat(5).trim();
  const og = '<meta property="og:title" content="Bischöfe zu Weihnachten">';
  check("a teaser in the JSON-LD headline gives way to og:title", parse(ld({ headline: long }) + og).title === "Bischöfe zu Weihnachten");
  check("…and stays when there is nothing else", parse(ld({ headline: long })).title === long);
  check("a normal headline wins over og:title", parse(ld({ headline: "Kurz und gut" }) + og).title === "Kurz und gut");
  const m = parse(ld({ headline: "Hausverkauf &quot;zumutbar&quot;", description: "Nach <em>MDR</em>-Informationen &amp; mehr" }));
  check("markup and entities in JSON-LD become text", m.title === 'Hausverkauf "zumutbar"' && m.description === "Nach MDR-Informationen & mehr", m);
}

// ---- outlet identity and lists -------------------------------------------------

function memBackend() {
  const m = new Map();
  const key = (t, k) => `${t}\u0001${k}`;
  return {
    async get(t, k) {
      const v = m.get(key(t, k));
      return v === undefined ? null : structuredClone(v);
    },
    async set(t, k, v) {
      m.set(key(t, k), structuredClone(v));
    },
    async delete(t, k) {
      m.delete(key(t, k));
    },
    async replaceProfile(entries, keep) {
      for (const k of [...m.keys()]) if (k.startsWith(key("PROFILE", "")) && !keep.some((x) => key("PROFILE", x) === k)) m.delete(k);
      for (const [k, v] of entries) m.set(key("PROFILE", k), structuredClone(v));
    },
    async list(t, prefix = "") {
      return [...m.keys()].filter((k) => k.startsWith(key(t, prefix))).map((k) => k.slice(t.length + 1));
    },
  };
}

{
  const ids = [
    ["@Tagesschau@ard.social", "tagesschau@ard.social"], ["https://ard.social/@tagesschau", "tagesschau@ard.social"], ["acct:a@b.de", "a@b.de"],
    ["www.HZ.de", "hz.de"], ["https://www.rnz.de/region/x", "rnz.de"], [" taz.de ", "taz.de"],
    ["tagesschau", null], ["", null], ["https://", null], ["a b.de", null], ["-x.de", null], ["javascript:alert(1)", null], ["1.2.3.4", null],
  ];
  for (const [raw, want] of ids) check(`outlet id: ${raw}`, normalizeOutletId(raw) === want, normalizeOutletId(raw));

  const item = { outletDomain: "sport.tagesschau.de", sharers: { 1: { acct: "tagesschau@ard.social" }, 2: { acct: "x@y.social" }, 3: { acct: "x@y.social" }, 4: {} } };
  const outlet = outletIdentity(item);
  check("identity: domain and accounts, once each", outlet.domain === "sport.tagesschau.de" && outlet.accounts.join() === "tagesschau@ard.social,x@y.social");
  check("matches by account", matchesOutlet(outlet, new Set(["x@y.social"])));
  check("matches by parent domain", matchedOutletId(outlet, new Set(["tagesschau.de"])) === "tagesschau.de");
  check("no match by look-alike domain", !matchesOutlet({ domain: "nottagesschau.de", accounts: [] }, new Set(["tagesschau.de"])));
  check("no match by top-level domain", !matchesOutlet(outlet, new Set(["de"])));

  const storage = new StorageFacade(memBackend());
  const main = primarySources(storage);
  check("starts empty", (await main.list()).length === 0);
  const refused = await main.add("https://www.tagesschau.de/", "@taz@mastodon.social", "nonsense", "tagesschau.de");
  check("add: normalises, dedupes, keeps the order", (await main.list()).join() === "tagesschau.de,taz@mastodon.social");
  check("add: reports what it refused", refused.join() === "nonsense");
  await Promise.all([main.add("hz.de"), main.add("rnz.de"), main.remove("www.tagesschau.de")]);
  check("concurrent changes are all kept", (await main.list()).sort().join() === "hz.de,rnz.de,taz@mastodon.social");
  await main.replace(["rnz.de", "hz.de"]);
  check("replace sets the order", (await main.list()).join() === "rnz.de,hz.de");
  const cap = cfg.pipeline.outlets.maxListEntries;
  await main.replace(Array.from({ length: cap + 20 }, (_, i) => `n${i}.example`));
  check("the list is capped", (await main.list()).length === cap);
  await main.replace(["rnz.de", "hz.de"]);
  await storage.set("PROFILE", "primarySources", ["OK.de", 7], 1);
  check("a malformed stored list reads as empty", (await main.list()).length === 0);
  await main.replace(["rnz.de", "hz.de"]);

  await regionalOutlets(storage).add("lokalblatt@mastodon.social");
  const satire = new SatireSources(storage);
  await satire.add("witz@social.example", "satireblatt.de");
  const lists = await loadOutletLists(storage);
  check("regional: the user's own marks, no others", (await regionalOutlets(storage).list()).join() === "lokalblatt@mastodon.social");
  check("satire: what was marked (without the shipped data, which has a test of its own)", [...lists.satire].sort().join() === "satireblatt.de,witz@social.example", [...lists.satire]);

  // The catalogue Discover has stored knows satire by Wikidata's classes, however the user came to follow it.
  const entry = (acct, name, website, satire = true) => ({ acct, name, website, satire, kind: "outlet" });
  await storage.set("CACHE", "discover:wikidata:de:de", { at: 0, value: [entry("Witz@ard.example", "Witz am Abend", "https://www.sender.example/witz"), entry("Blatt@social.example", "Das Lügenblatt", "https://www.luegenblatt.example/"), entry("ernst@social.example", "Ernst", "https://ernst.example/", false)] }, 2);
  const known = (await loadOutletLists(storage)).satire;
  check("…and what the stored catalogue calls so: account and website", known.has("blatt@social.example") && known.has("luegenblatt.example") && known.has("satireblatt.de"));
  check("…but not the broadcaster's website a satire show is on", known.has("witz@ard.example") && !known.has("sender.example"));
  check("…nor a newspaper", !known.has("ernst.example") && !known.has("ernst@social.example"));
  await storage.delete("CACHE", "discover:wikidata:de:de");

  // Lists changed after the story arrived: the next refresh applies them.
  const joke = { outletDomain: "satireblatt.de", flags: { paywalled: true }, sharers: {} };
  applyOutletLists(joke, lists);
  check("a later satire mark is added to the flags", joke.flags.satire && joke.flags.paywalled);

  // They travel with the profile file.
  const file = await new ProfileTransfer(storage).exportFile();
  const other = new StorageFacade(memBackend());
  const plan = new ProfileTransfer(other).parse(file.text);
  check("the profile file with outlet lists loads", plan.ok, plan.problem);
  await new ProfileTransfer(other).apply(plan.plan);
  check("main sources move, in order", (await primarySources(other).list()).join() === "rnz.de,hz.de");
  check("regional and satire marks move", (await regionalOutlets(other).list()).includes("lokalblatt@mastodon.social") && (await new SatireSources(other).ids()).has("satireblatt.de"));
  const hostile = JSON.parse(file.text);
  for (const value of [["<img>"], ["HZ.de"], "hz.de", ["hz.de", "hz.de"], [null]]) {
    hostile.entries.primarySources.value = value;
    const r = new ProfileTransfer(other).parse(JSON.stringify(hostile));
    check(`refused: main sources ${JSON.stringify(value)}`, !r.ok && r.problem === "damaged");
  }
}

// ---- report ------------------------------------------------------------------

if (failures.length) {
  console.error(`section tests: ${failures.length} FAILED, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`section tests: ${passed} checks passed`);

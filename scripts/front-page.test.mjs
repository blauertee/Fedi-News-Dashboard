/**
 * The front page without a browser: from an edition to its views, contents lines
 * and words (`src/ui/frontPageModel.ts`), the page an edition is drawn from
 * (`src/ui/editionPage.ts`), outlet names, follow-ups, saved and read stories, and
 * the exact undo of a story menu's actions (`src/app/StorySteering.ts`). Runs
 * against `public/dist` (`npm test` builds first), storage in memory.
 */
import { readFileSync } from "node:fs";
import { isDeepStrictEqual as same } from "node:util";

process.env.TZ = "Europe/Berlin"; // times of day are part of what is tested
const B = "../public/dist";
const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
globalThis.__APP_CONFIG__ = read("public/config.json");
globalThis.__APP_TOPICS__ = readFileSync(new URL("../public/topics/topics.txt", import.meta.url), "utf8");
globalThis.__APP_STRINGS__ = { "en-US": read("public/lang/en-US.json"), "de-DE": read("public/lang/de-DE.json") };
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
const { loadConfig, getConfig, DEFAULT_CONFIG } = await import(`${B}/config/Config.js`);
await loadConfig();
const L = await import(`${B}/lang/Strings.js`);
const M = await import(`${B}/ui/frontPageModel.js`);
const { pageOf, asNewsItem, countOf, storiesOf } = await import(`${B}/ui/editionPage.js`);
const { nextSlice } = await import(`${B}/ui/SlicedList.js`);
const E = await import(`${B}/ui/editionLogic.js`);
const N = await import(`${B}/ui/viewNames.js`);
const { subjectNames, saveTopicNames } = await import(`${B}/topics/topicNames.js`);
const { SUBJECT_ROOTS } = await import(`${B}/domain/taxonomy.js`);
const { outletNameFrom, outletNameOf, nameOfDomain, outletNames } = await import(`${B}/pipeline/outletName.js`);
const { followUpMatcher } = await import(`${B}/pipeline/followUps.js`);
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { interestRows, isFoundBy, levelOf } = await import(`${B}/topics/interestRows.js`);
const { CooccurrenceStore } = await import(`${B}/topics/CooccurrenceStore.js`);
const { InterestLearner } = await import(`${B}/topics/InterestLearner.js`);
const { BlockedOutletStore } = await import(`${B}/app/BlockedOutletStore.js`);
const { DismissedStore } = await import(`${B}/app/DismissedStore.js`);
const { ReadHistoryStore } = await import(`${B}/app/ReadHistoryStore.js`);
const { SavedStore } = await import(`${B}/app/SavedStore.js`);
const { StorySteering } = await import(`${B}/app/StorySteering.js`);
const { StoryLanguageStore } = await import(`${B}/app/StoryLanguageStore.js`);
const { EditionStore } = await import(`${B}/app/EditionStore.js`);
const { EditionDesk } = await import(`${B}/app/EditionDesk.js`);
const { PageGate } = await import(`${B}/app/loadStoryGate.js`);
const { NewsPool } = await import(`${B}/app/NewsPool.js`);
const { patiently } = await import(`${B}/app/patiently.js`);
const { AppError, HttpError, NetworkError, RateLimitedError } = await import(`${B}/platform/net/NetErrors.js`);
const { primarySources } = await import(`${B}/app/OutletListStore.js`);
const { reasons } = await import(`${B}/ui/WhyDialog.js`);
const { outletsIn } = await import(`${B}/app/SettingsController.js`);

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)}`);
}
const HOUR = 3600_000;
const at = (day, h, m = 0, month = 11) => new Date(2026, month, day, h, m).getTime();
const NOW = at(25, 17, 5);

function memStorage() {
  const m = new Map();
  const k = (t, key) => `${t}|${key}`;
  return new StorageFacade({
    get: async (t, key) => structuredClone(m.get(k(t, key)) ?? null),
    set: async (t, key, v) => void m.set(k(t, key), structuredClone(v)),
    delete: async (t, key) => void m.delete(k(t, key)),
    list: async (t) => [...m.keys()].filter((x) => x.startsWith(`${t}|`)).map((x) => x.slice(t.length + 1)),
  });
}

/** A story as an edition's page holds it. */
const story = (id, over = {}) => ({
  url: `https://news.example/${id}`, title: `Title ${id}`, description: "A teaser.", outlet: "News", outletDomain: "news.example",
  imageUrl: "https://news.example/p.jpg", publishedAt: new Date(NOW - HOUR).toISOString(), kind: "article", postUrl: null, topics: ["politics"], tags: [], members: [], ...over,
});
const VIDEO = { kind: "file", src: "https://v.example/a.mp4", poster: null, width: 0, height: 0, durationSec: 90, provider: "", rule: "file" };
const page = (blocks, over = {}) => ({ id: "e1", composedAt: NOW, daypart: "evening", lead: null, blocks, ...over });
const url = (id) => `https://news.example/${id}`;
const ids = (list) => list.map((s) => s.url.split("/").pop()).join();

check("config.json and DEFAULT_CONFIG agree on the page's own slices",
  ["story", "appearance", "settings", "frontPage"].every((k) => same(getConfig().ui[k], DEFAULT_CONFIG.ui[k])) &&
  same(getConfig().pipeline.followUps, DEFAULT_CONFIG.pipeline.followUps) && same(getConfig().cache, DEFAULT_CONFIG.cache) && same(getConfig().learning, DEFAULT_CONFIG.learning));

// ---- from an edition to its views -----------------------------------------------------
{
  const p = page([
    { kind: "briefing", lead: url("b"), stories: [story("a", { imageUrl: null, section: "world" }), story("b", { section: "national" }), story("c", { section: "world" })] },
    { kind: "continuity", stories: [story("f", { follows: "Earlier" })] },
    { kind: "section", section: "national", lead: url("g2"), stories: [story("g1", { imageUrl: null }), story("g2"), story("g3")] },
    { kind: "section", section: "world", lead: url("w2"), stories: [story("w1", { flags: { satire: true } }), story("w2"), story("w3")] },
    { kind: "videos", stories: [story("v1", { kind: "video", video: VIDEO }), story("v2", { kind: "video", video: { ...VIDEO, durationSec: 7200 } }), story("v3", { video: VIDEO })] },
    { kind: "section", section: "sports", lead: null, stories: [story("s1", { imageUrl: null }), story("s2", { imageUrl: null })] },
    { kind: "more", lead: null, stories: [story("m1", { flags: { satire: true } }), story("m2")] },
  ], { lead: "https://news.example/b" });
  const views = M.frontViews(p);
  check("views: overview, sections, videos, the rest — whatever order the blocks have", views.map((v) => v.id).join() === "overview,national,world,sports,videos,more", views.map((v) => v.id));
  const [overview, national, world, sport, videos, more] = views;
  check("overview: the composer's choice stands out, the others follow in order", overview.lead.url.endsWith("/b") && ids(overview.stories) === "a,c" && ids(overview.followUps) === "f");
  check("section: its larger story is the composer's choice, too", national.lead.url.endsWith("/g2") && ids(national.stories) === "g1,g3");
  check("section: …wherever it stands,", world.lead.url.endsWith("/w2") && ids(world.stories) === "w1,w3");
  check("section: where no story may stand out, none does", sport.lead === null && ids(sport.stories) === "s1,s2");
  check("section: every story of it, once", national.stories.length + 1 === 3 && M.storiesIn(world).length === 3);
  check("videos: those on the overview are listed too", (() => { const v = M.frontViews(page([{ kind: "briefing", stories: [story("t", { kind: "video", video: { kind: "file", src: "https://x.example/a.mp4", poster: null, durationSec: 9 } })] }, { kind: "videos", stories: [story("u", { kind: "video" })] }])); return ids(v[1].already) === "t"; })());
  check("section: its top stories are listed as already read about on the overview", ids(world.already) === "a,c" && ids(national.already) === "b" && sport.already.length === 0);
  check("the rest: where nothing is worth a larger story there is none", more.lead === null && more.stories.length === 2);
  const [strong] = M.frontViews(page([{ kind: "more", lead: url("m3"), stories: [story("m1", { flags: { satire: true } }), story("m2"), story("m3")] }]));
  check("…else the composer's choice stands there, as in any section, and for the same reason", strong.lead.url.endsWith("/m3") && strong.leadWhy === "sectionLead" && ids(strong.stories) === "m2,m1", strong);
  check("contents line: the first headline; not a joke's, if there is another", M.firstTitle(national) === "Title g2" && M.firstTitle(more) === "Title m2" && M.firstTitle({ ...more, stories: [more.stories[1]] }) === "Title m1");
  check("the way on: from view to view, ending after the last", M.nextView(views, "national").id === "world" && M.nextView(views, "videos").id === "more" && M.nextView(views, "more") === null && M.nextView(views, "culture") === null);
  check("watch all: the short ones, in page order", ids(M.queueOf(videos)) === "v1,v3");

  const settled = new Set(["g1", "g2"].map((i) => `https://news.example/${i}`));
  check("finished: only when every story is read or sent away", !M.isFinished(national, settled) && M.isFinished(national, new Set([...settled, "https://news.example/g3"])));
  check("finished overview: follow-ups count too", !M.isFinished(overview, new Set(["a", "b", "c"].map((i) => `https://news.example/${i}`))));
  check("first open view", M.firstOpen(views, new Set(["national"])).id === "world" && M.firstOpen(views, new Set(["national", "world", "sports", "videos", "more"])) === null);

  // More than the view shows.
  const long = page([{ kind: "section", section: "world", lead: url("w1"), stories: [story("w1"), story("w2")], rest: { count: 3 } }, { kind: "more", lead: null, stories: [story("m1")], rest: { count: 4 } }]);
  const [before] = M.frontViews(long), shownRead = new Set([url("w1"), url("w2")]);
  check("the rest: only counted, until somebody opens it", before.rest.count === 3 && before.rest.stories === undefined && ids(M.storiesIn(before)) === "w1,w2" && storiesOf(long).length === 3 && countOf(long) === 10);
  check("…and as long as it is closed, having read what is shown doesn't finish the view", !M.isFinished(before, shownRead));
  const kept = { world: [story("w3"), story("w4"), story("w5")], more: [story("m2")] };
  M.openRest(long, kept, { world: 1 });
  check("…opened step by step: those are on the page, the others still counted behind the line", ids(M.storiesIn(before)) === "w1,w2,w3" && M.leftOf(before.rest) === 2 && before.rest.count === 3 && countOf(long) === 10 && !M.isFinished(before, new Set(["w1", "w2", "w3"].map(url))));
  M.openRest(long, kept, { world: 1 });
  check("…told the same again, nothing changes", ids(M.storiesIn(before)) === "w1,w2,w3");
  M.openRest(long, kept, { world: 3 });
  const [after, others] = M.frontViews(long);
  check("…opened: stories of the view and the page like the others, after them, in their order", ids(M.storiesIn(after)) === "w1,w2,w3,w4,w5" && ids(storiesOf(long)) === "w1,w2,w3,w4,w5,m1" && before.rest.stories?.length === 3 && others.rest.stories === undefined);
  check("…finished when all of them are read", !M.isFinished(after, shownRead) && M.isFinished(after, new Set(["w1", "w2", "w3", "w4", "w5"].map(url))));
  check("…each further down the page", M.zonesOf([after]).get(url("w5")) === "lowRow");
  M.openRest(long, null, { more: 2 });
  check("…none is kept any more: then there is none", M.frontViews(long)[1].rest.count === 0 && countOf(long) === 6 && M.isFinished(M.frontViews(long)[1], new Set([url("m1")])));

  // How far a press goes, and in which order the stories are drawn.
  const { restStep } = getConfig().ui.frontPage, { restMin } = getConfig().ui.edition;
  const press = (count, open = 0) => M.afterPress(page([{ kind: "section", section: "world", stories: [story("p")], rest: { count, stories: Array.from({ length: open }, (_, i) => story(`p${i}`)) } }]), "world");
  check("a press opens so many more", press(300) === restStep && press(300, restStep) === 2 * restStep && press(10) === 10 && press(300, 290) === 300);
  check("…and one or two that would be left come along", press(restStep + restMin - 1) === restStep + restMin - 1 && press(restStep + restMin) === restStep);
  check("…in a view without a line nothing", M.afterPress(page([{ kind: "more", stories: [story("q")] }]), "more") === 0 && M.afterPress(page([]), "world") === 0 && M.leftOf(null) === 0);
  check("drawn first: from what is on the screen downwards", nextSlice([-300, -150, 0, 150, 300, 450, 600], 3).join() === "3,6" && nextSlice([10, 20], 12).join() === "0,2");
  check("…then what is closest above it", nextSlice([-600, -450, -300, -150], 3).join() === "1,4" && nextSlice([-150], 12).join() === "0,1" && nextSlice([], 12).join() === "0,0");

  const noLead = M.frontViews(page([{ kind: "briefing", lead: url("y"), stories: [story("x", { imageUrl: null }), story("y")] }]));
  check("no story fit to lead the edition: the overview's big story is the composer's second best", noLead[0].lead.url.endsWith("/y") && noLead.length === 1);
  check("nothing with a picture: no larger story", M.frontViews(page([{ kind: "briefing", stories: [story("x", { imageUrl: null })] }]))[0].lead === null);
  check("the rest: satire comes last", ids(M.storiesIn(M.frontViews(page([{ kind: "more", stories: [story("joke", { flags: { satire: true } }), story("a"), story("b")] }]))[0])) === "a,b,joke");
  for (const flag of ["satire", "opinion", "paywalled", "live"]) {
    const odd = (id, over = {}) => story(id, { flags: { [flag]: true }, ...over });
    // In the overview and the sections the composer sees to it (scripts/sources.test.mjs).
    const views = M.frontViews(page([
      { kind: "videos", stories: [odd("v1", { kind: "video", video: VIDEO }), story("v2", { kind: "video", video: VIDEO })] },
      { kind: "more", stories: [odd("m1"), story("m2")] },
    ]));
    const leads = Object.fromEntries(views.map((v) => [v.id, v.lead ? ids([v.lead]) : null]));
    check(`${flag}: doesn't stand at the top of the videos or of the rest`, same(leads, { videos: "v2", more: null }), leads);
    check(`${flag}: nor opens "More news"`, ids(M.storiesIn(views.at(-1))) === "m2,m1");
  }
  check("an empty edition has no views", M.frontViews(page([])).length === 0);
  check("no top block: the page starts with the first section", M.frontViews(page([{ kind: "section", section: "world", stories: [story("x")] }])).map((v) => v.id).join() === "world");
  check("only follow-ups: still an overview, without a larger story", (() => { const [v] = M.frontViews(page([{ kind: "continuity", stories: [story("x")] }])); return v.id === "overview" && v.lead === null && v.followUps.length === 1; })());
}

// ---- what the views are called -------------------------------------------------------------
{
  const storage = memStorage();
  const names = await subjectNames(storage);
  check("names: right after an update, with nothing stored, they are the dictionary's", same(Object.keys(names), [...SUBJECT_ROOTS]) && names["Ausbildung"].de === "Bildung" && names["Ausbildung"].en === "Education", names);
  const want = {
    "de-DE": { labels: ["Wirtschaft", "Arbeitswelt", "Technik", "Wissenschaft", "Gesundheit", "Umwelt", "Wetter", "Kultur", "Religion", "Bildung", "Sport"], go: "Weiter: Bildung", end: "Das war: Bildung.", home: ["Deutschland", "Weiter: Deutschland", "Das war: Deutschland."], world: "Weiter: Welt", more: "Weiter: Vermischtes", moreAt: ["Vermischtes", "Vermischtes", "Das war: Vermischtes.", "Vermischtes: eine weitere Meldung"], rest: ["Welt: 12 weitere Meldungen", "Sport: 3 weitere Meldungen", "Aus der Region: eine weitere Meldung", "Vermischtes: 1.240 weitere Meldungen"] },
    "en-US": { labels: ["Business", "Work", "Technology", "Science", "Health", "Environment", "Weather", "Culture", "Religion", "Education", "Sports"], go: "On to: Education", end: "That was: Education.", home: ["Germany", "On to: Germany", "That was: Germany."], world: "On to: World", more: "On to the rest of the news", moreAt: ["More news", "More", "That was the rest of the news.", "One more story"], rest: ["World: 12 more stories", "Sports: 3 more stories", "Your region: one more story", "1,240 more stories"] },
  };
  for (const [lang, w] of Object.entries(want)) {
    await L.loadStrings(lang);
    N.setViewsOf({ country: "DE", names });
    check(`${lang}: a subject is called what the dictionary calls it, on its tab and in the lists`, same(SUBJECT_ROOTS.map(N.viewName), w.labels) && same(SUBJECT_ROOTS.map(N.viewTab), w.labels), SUBJECT_ROOTS.map(N.viewName));
    check(`${lang}: the line for the rest reads right with every name`, same([N.viewRest("world", 12), N.viewRest("sports", 3), N.viewRest("region", 1), N.viewRest("more", 1240)], w.rest) && SUBJECT_ROOTS.every((id) => N.viewRest(id, 5).startsWith(`${N.viewName(id)}: `)), [N.viewRest("world", 12), N.viewRest("region", 1), N.viewRest("more", 1240)]);
    check(`${lang}: …and stands in the general sentences`, N.viewGoTo("Ausbildung") === w.go && N.viewEnd("Ausbildung") === w.end, [N.viewGoTo("Ausbildung"), N.viewEnd("Ausbildung")]);
    check(`${lang}: home by its country, the world and the rest by their own words`, same([N.viewTab("national"), N.viewGoTo("national"), N.viewEnd("national")], w.home) && N.viewGoTo("world") === w.world && N.viewGoTo("more") === w.more && same([N.viewName("more"), N.viewTab("more"), N.viewEnd("more"), N.viewRest("more", 1)], w.moreAt), [N.viewName("more"), N.viewTab("more"), N.viewEnd("more"), N.viewRest("more", 1)]);
    // A later version may do without a subject: what is stored with the edition still names it.
    N.setViewsOf({ names: { "Gewesen (Thema)": { de: "Früher", en: "Once" } } });
    check(`${lang}: a past edition brings the names of its sections`, N.viewTab("Gewesen (Thema)") === { "de-DE": "Früher", "en-US": "Once" }[lang]);
    check(`${lang}: …without one it isn't the raw id of the topic`, N.viewTab("national") === L.getStrings().view.homeNews && !N.viewTab("Gewesen (Thema)").includes("("));
  }
  const kept = { edition: { id: "x", composedAt: NOW, daypart: "evening", lead: null, relaxed: [], known: [], blocks: [] }, page: null };
  const store = new EditionStore(storage), made = await store.save(kept.edition, []);
  check("names: every edition is stored with them", made.page.names["Arbeit (Sozialwissenschaften)"].de === "Arbeitswelt" && (await store.load()).page.names.Wetter.en === "Weather");
  await saveTopicNames(storage, Object.fromEntries(SUBJECT_ROOTS.map((id) => [id, { de: `${id}!`, en: `${id}!` }])));
  check("names: once they are stored the dictionary isn't read for them", (await subjectNames(storage)).Wetter.de === "Wetter!");
  await saveTopicNames(storage, {});
  check("addresses and ids of elements know no spaces", M.slugOf("Arbeit (Sozialwissenschaften)") === "arbeit-sozialwissenschaften" && M.slugOf("sports") === "sports" && SUBJECT_ROOTS.every((id) => /^[a-z-]+$/.test(M.slugOf(id))) && new Set(SUBJECT_ROOTS.map(M.slugOf)).size === SUBJECT_ROOTS.length);
}

// ---- words: times, days, editions ---------------------------------------------------------
for (const [lang, w] of [
  ["de-DE", { today: "8:05 Uhr", noon: "14:05 Uhr", yesterday: "gestern", weekday: "Mittwoch", date: "18. Dezember", oldStory: "vom 18. Dezember 2026", ancient: "vom 18. April 2021", midday: "Heute Mittag", yEvening: "Gestern Abend", older: "Mittwochabend", old: "10. Dezember", from: "von gestern Abend", fromOld: "vom 23. Dezember", line: "Abendausgabe · Stand 17:05", line2: "Gestern Abend · Stand 17:05", also: "Auch bei taz und FAZ", more: "Auch bei taz, FAZ, WDR und weiteren" }],
  ["en-US", { today: "8:05 AM", noon: "2:05 PM", yesterday: "yesterday", weekday: "Wednesday", date: "December 18", oldStory: "from December 18, 2026", ancient: "from April 18, 2021", midday: "Midday today", yEvening: "Yesterday evening", older: "Wednesday evening", old: "December 10", from: "from yesterday evening", fromOld: "from December 23", line: "Evening edition · as of 5:05 PM", line2: "Yesterday evening · as of 5:05 PM", also: "Also in taz and FAZ", more: "Also in taz, FAZ, WDR and others" }],
]) {
  await L.loadStrings(lang);
  const t = (ms) => M.storyTime(new Date(ms).toISOString(), NOW).replace(/\u202f/g, " ");
  const plain = (s) => s.replace(/\u202f/g, " ");
  check(`${lang}: today by the clock, without a leading zero`, t(at(25, 8, 5)) === w.today && t(at(25, 14, 5)) === w.noon, [t(at(25, 8, 5)), t(at(25, 14, 5))]);
  check(`${lang}: midnight is the border, not 24 hours`, t(at(25, 0, 0)) !== w.yesterday && t(at(24, 23, 59)) === w.yesterday && t(at(24, 0, 0)) === w.yesterday);
  check(`${lang}: then the weekday, after a week the date`, t(at(23, 23, 59)) === w.weekday && t(at(19, 12)) !== t(at(18, 12)) && t(at(18, 18)) === w.date, [t(at(23, 23, 59)), t(at(18, 12))]);
  check(`${lang}: an old article says so, with its year`, t(at(18, 12)) === w.oldStory && t(new Date(2021, 3, 18, 12).getTime()) === w.ancient && M.isOldStory(new Date(at(18, 12)).toISOString(), NOW) && !M.isOldStory(new Date(at(18, 18)).toISOString(), NOW), [t(at(18, 12)), t(new Date(2021, 3, 18, 12).getTime())]);
  check(`${lang}: a post from the future is of today`, t(NOW + HOUR).length > 0 && t(NOW + HOUR) !== w.yesterday);
  check(`${lang}: an unreadable date says nothing`, M.storyTime("soon", NOW) === "");
  const e = (composedAt, daypart) => ({ composedAt, daypart });
  check(`${lang}: days of editions`, same([M.editionDayLabel(e(at(25, 11, 20), "midday"), NOW), M.editionDayLabel(e(at(24, 17, 15), "evening"), NOW), M.editionDayLabel(e(at(23, 18), "evening"), NOW), M.editionDayLabel(e(at(10, 18), "evening"), NOW)], [w.midday, w.yEvening, w.older, w.old]));
  check(`${lang}: the evening edition made at one in the morning is yesterday's`, M.editionDayLabel(e(at(25, 1), "evening"), NOW) === w.yEvening);
  check(`${lang}: the same inside a sentence`, M.editionFrom(e(at(24, 17), "evening"), NOW) === w.from && M.editionFrom(e(at(23, 17), "evening"), NOW) === w.fromOld, M.editionFrom(e(at(23, 17), "evening"), NOW));
  check(`${lang}: the edition line, naming another day`, plain(M.editionLine(e(NOW, "evening"), NOW)) === w.line && plain(M.editionLine(e(NOW, "evening"), at(26, 9))) === w.line2, [M.editionLine(e(NOW, "evening"), NOW), M.editionLine(e(NOW, "evening"), at(26, 9))]);
  check(`${lang}: also at`, M.alsoAt(["taz", "FAZ"]) === w.also && M.alsoAt(["taz", "FAZ", "WDR", "NDR"]) === w.more, M.alsoAt(["taz", "FAZ", "WDR", "NDR"]));
}
{
  // Clocks go back in the night to 25 October: that day has 25 hours.
  const oct = at(26, 0, 30, 9);
  check("a 25-hour day is one day", M.storyTime(new Date(at(25, 0, 30, 9)).toISOString(), oct) === L.getStrings().story.time.yesterday);
}

// ---- outlet names --------------------------------------------------------------------------
{
  const cases = [["tagesschau.de", "tagesschau"], ["FAZ.NET", "FAZ"], ["n-tv.de", "n-tv"], ["DER SPIEGEL", "DER SPIEGEL"], ["ZEIT ONLINE | Nachrichten, News", "ZEIT ONLINE"], ["watson.ch - News", "watson"], [" The  Guardian ", "The Guardian"], ["NDR :verified: 📻", "NDR"], ["Radio Nord 🇩🇰", "Radio Nord"],["TAZ Verlags- und Vertriebs GmbH", null], ["", null], ["…", null], ["x".repeat(100), null], ["Startseite | NDR", "NDR"], ["ndr.de", "NDR"], ["Nachrichten", null], ["הארץ", null],
    ["franceinfo [🤖]", "franceinfo"], ["Radio Nord (🇩🇰)", "Radio Nord"], ["Radio [:verified:] Nord", "Radio Nord"], ["Blatt ([ 📯 ]) <>", "Blatt"], ["Blatt 👩‍💻 { }", "Blatt"], ["[🤖]", null], ["France Culture 🤖 [Bot]", "France Culture [Bot]"], ["Blatt (inoffiziell)", "Blatt (inoffiziell)"]];
  for (const [provider, want] of cases) check(`outlet name: ${provider.slice(0, 40)}`, outletNameFrom(provider) === want, outletNameFrom(provider));
  check("name of a domain", nameOfDomain("spiegel.de") === "Spiegel" && nameOfDomain("faz.net") === "FAZ" && nameOfDomain("news.bbc.co.uk") === "BBC");
  const item = (outletDomain, outletName) => ({ outletDomain, ...(outletName ? { outletName } : {}) });
  const nameOf = outletNames([item("a.example", "A Paper"), item("a.example", "A Paper"), item("a.example", "Breaking"), item("a.example")]);
  check("one name per outlet: what most of its posts say", nameOf(item("a.example")) === "A Paper" && nameOf(item("a.example", "Breaking")) === "A Paper");
  // Videos posted on one server by different accounts, and an article of the same server.
  const clip = (id, outletName) => ({ canonicalUrl: `https://social.example/@${id}/1`, postUrl: `https://social.example/@${id}/1`, ...item("social.example", outletName) });
  const page = { canonicalUrl: "https://social.example/about", postUrl: "https://social.example/@a/2", ...item("social.example", "Social") };
  const clips = [clip("a", "Radio Nord"), clip("b", "Jazz Club"), clip("c", "Jazz Club"), clip("d")];
  const named = outletNames([...clips, page]);
  check("a post that is the story goes by its own account, not by its server's others", clips.map(named).join() === "Radio Nord,Jazz Club,Jazz Club,Social" && named(page) === "Social", clips.map(named));
  const programme = outletNames([...Array(5).fill(item("deutschlandfunk.de", "Die Nachrichten")), item("deutschlandfunk.de", "Deutschlandfunk")]);
  check("…but a name that fits the address before the one of a programme", programme(item("deutschlandfunk.de")) === "Deutschlandfunk");

  // As real outlets have it on their pages, on the card, and as the name of their account.
  const said = [
    ["franceinfo.fr", { accounts: ["franceinfo [🤖]"] }, "franceinfo"],
    ["taz.de", { page: ["taz.de", "taz"], card: "TAZ Verlags- und Vertriebs GmbH" }, "taz"],
    ["taz.de", { card: "TAZ Verlags- und Vertriebs GmbH", accounts: ["taz"] }, "taz"],
    ["ndr.de", { page: ["ndr.de", "ndr.de"], card: "ndr.de" }, "NDR"],
    ["tagesschau.de", { page: ["tagesschau.de"], card: "tagesschau.de", accounts: ["tagesschau"] }, "tagesschau"],
    ["mdr.de", { page: ["mdr.de", "MDR"] }, "MDR"],
    ["deutschlandfunk.de", { page: ["Die Nachrichten"], card: "Die Nachrichten", accounts: ["Deutschlandfunk (inoffiziell)"] }, "Deutschlandfunk"],
    ["der-postillon.com", { page: ["Der Postillon", "Blogger"], card: "Blogger" }, "Der Postillon"],
    ["der-postillon.com", { card: "Blogger", accounts: ["Der Postillon 📯"] }, "Der Postillon"],
    ["der-postillon.com", { card: "Blogger", accounts: ["Jemand"] }, null],
    ["heise.de", { page: ["c't Magazin", "heise online"], card: "c't Magazin" }, "heise online"],
    ["n-tv.de", { page: ["n-tv.de", "ntv NACHRICHTEN"], card: "ntv NACHRICHTEN" }, "ntv"],
    ["dw.com", { page: ["dw.com", "Deutsche Welle"] }, "Deutsche Welle"],
    ["ksta.de", { card: "Kölner Stadt-Anzeiger" }, "Kölner Stadt-Anzeiger"],
    ["sueddeutsche.de", { page: ["Süddeutsche.de", "Süddeutsche Zeitung"] }, "Süddeutsche Zeitung"],
    ["srf.ch", { page: ["Schweizer Radio und Fernsehen (SRF)"] }, "SRF"],
    ["bz-berlin.de", { page: ["bz-berlin.de"], card: "B.Z." }, "B.Z."],
    ["netzpolitik.org", { card: "netzpolitik.org", accounts: ["netzpolitik.org"] }, "netzpolitik.org"],
    ["youtu.be", { card: "YouTube" }, "YouTube"],
    ["meinblog.example", { card: "Gedanken am Rand", accounts: ["Jemand"] }, "Gedanken am Rand"],
    ["zeit.de", { accounts: ["Zeitungsleserin"] }, null],
  ];
  for (const [domain, sources, want] of said) check(`${domain}: ${JSON.stringify(sources).slice(0, 70)}`, outletNameOf(domain, sources) === want, outletNameOf(domain, sources));
}

// ---- the page an edition is drawn from --------------------------------------------------------
let made = 0;
function item(id, over = {}) {
  const { ageH = 1, ...rest } = over;
  const outletDomain = rest.outletDomain ?? `o${++made}.example`;
  return {
    claim: "news", canonicalUrl: `https://${outletDomain}/${id}`, postUrl: `https://home.example/@o/${id}`, sharers: { [`s${id}`]: { favourites: 1, reblogs: 0, at: 0, acct: "outlet@home.example", followed: true } },
    sourcePostCreatedAt: new Date(NOW - ageH * HOUR).toISOString(), kind: "article", title: `Title ${id}`, description: "Teaser", imageUrl: "https://i.example/p.jpg", outletDomain,
    tags: [], topics: ["politics"], engagement: { favourites: 1, reblogs: 0 }, popularity: 0.5, score: 0.5, interestSignal: 0, gatingTopic: null, read: false, ...rest,
  };
}
{
  const a = item("a", { section: "world", outletName: "Paper", interestSignal: 0.4 });
  const [b, c, d] = [item("b", { outletName: "Radio" }), item("c", { outletDomain: "radio2.example", outletName: "Radio" }), item("d", { outletName: "Paper" })];
  const edition = { id: "x", composedAt: NOW, daypart: "evening", lead: a.canonicalUrl, relaxed: [], known: [], blocks: [{ kind: "briefing", key: "briefing", stories: [{ leadUrl: a.canonicalUrl, memberUrls: [b, c, d].map((i) => i.canonicalUrl), follows: "Before" }], overflow: [{ leadUrl: "https://gone.example/", memberUrls: [] }], rest: [] }] };
  const { page: p } = pageOf(edition, [a, b, c, d], (i) => i.outletName);
  const s = p.blocks[0].stories[0];
  const placed = pageOf({ ...edition, blocks: [{ ...edition.blocks[0], stories: [{ leadUrl: a.canonicalUrl, memberUrls: [], section: "culture" }] }] }, [a], () => "x").page.blocks[0].stories[0];
  check("page: a story belongs where the composer put it, not where one of its articles says", placed.section === "culture" && a.section === "world");
  check("page: a story has everything to be drawn", s.outlet === "Paper" && s.publishedAt === a.sourcePostCreatedAt && s.postedBy === "outlet@home.example" && s.follows === "Before" && s.liked === true);
  const old = pageOf(edition, [{ ...a, publishedAt: "2026-01-05T08:00:00.000Z" }, b, c, d], (i) => i.outletName).page.blocks[0].stories[0];
  check("page: an old article shared again shows its own date, not the post's", old.publishedAt === "2026-01-05T08:00:00.000Z");
  check("page: one article per further outlet, none of its own", s.members.length === 1 && s.members[0].outlet === "Radio");
  check("page: a story the pool lost is left out", p.blocks[0].stories.length === 1);
  check("page: a copy — later changes to the pool don't reach it", (() => { a.title = "Changed"; return s.title === "Title a"; })());
  const back = asNewsItem({ ...s, video: VIDEO });
  check("page: a story as the player's item", back.canonicalUrl === s.url && back.video === VIDEO && back.outletName === "Paper");
  await L.loadStrings("en-US");
  check("why: only what is known", same(reasons(s, false), ["You read “Before”. This is what happened next.", "A post by @outlet@home.example on Mastodon brought this story.", "Radio reports on it too.", "The story matches your interests."]), reasons(s, false));
  check("why: on the overview interests play no part", reasons({ ...s, follows: undefined, members: [] }, true).at(-1) === "The overview holds what matters most. Your interests play no part there.");
}

// ---- saved, read --------------------------------------------------------------------------------
{
  const storage = memStorage();
  const saved = new SavedStore(storage);
  await saved.add(story("1"), 1);
  await saved.add(story("2"), 2);
  await saved.add(story("1"), 3);
  check("saved: newest first, each once", same((await saved.list()).map((s) => s.savedAt), [3, 2]));
  await saved.remove(story("1").url);
  check("saved: removed", ids(await saved.list()) === "2");
  await saved.add(story("bad", { url: "javascript:alert(1)" }));
  check("saved: only web addresses", (await saved.list()).length === 1);
  const max = getConfig().ui.story.savedMax;
  await Promise.all(Array.from({ length: max + 5 }, (_, i) => saved.add(story(`n${i}`), 10 + i)));
  const list = await saved.list();
  check("saved: capped, the oldest go", list.length === max && list[0].savedAt === 10 + max + 4 && !list.some((s) => s.savedAt === 2));
  await storage.set("PROFILE", "savedStories", [{ url: "javascript:1" }], 1);
  check("saved: a tampered list isn't used", (await saved.list()).length === 0);

  const history = new ReadHistoryStore(storage);
  await history.add(story("1", { tags: ["x"], description: "y".repeat(9000) }), NOW);
  await history.add(story("2"), NOW + 1);
  await history.add(story("1"), NOW + 2);
  let read = await history.list(NOW + 3);
  check("read: newest first, each once, bounded", ids(read) === "1,2" && read[0].readAt === NOW + 2 && read.every((r) => r.description.length <= getConfig().ui.edition.history.teaserMaxChars));
  check("read: knows what follow-ups need", read[0].publishedAt && read[0].outletDomain && Array.isArray(read[0].tags));
  check("read: forgotten after a while", (await history.list(NOW + 3 + getConfig().cache.readKeepMs)).length === 0);
  await Promise.all(Array.from({ length: getConfig().cache.readMax + 3 }, (_, i) => history.add(story(`r${i}`), NOW + 10 + i)));
  check("read: capped", (await history.list(NOW + 1000)).length === getConfig().cache.readMax);
}

// ---- topics as the Interests dialog lists them --------------------------------------------------------
{
  const topic = (label, interest, stories = 1, locked = false) => ({ id: label, label, kind: null, qid: null, root: false, parent: null, aliases: [], related: [], stories, share: 0, interest, locked });
  const rows = interestRows([topic("seen", 0, 9), topic("hated", -0.9), topic("liked", 0.3), topic("set", 0, 1, true), topic("often", 0, 20)]);
  check("topics: the strongest first, then the most frequent", rows.map((r) => r.id).join() === "hated,liked,often,seen,set", rows.map((r) => r.id));
  check("topics: chosen, learned or just seen", rows.filter((r) => r.chosen).map((r) => r.id).join() === "set" && rows.filter((r) => r.learned).map((r) => r.id).join() === "hated,liked");
  check("topics: the nearest of the five levels", rows.find((r) => r.id === "hated").level === 0 && rows.find((r) => r.id === "liked").level === 3 && levelOf(0) === 2 && levelOf(1) === 4);
  const [ai] = interestRows([{ ...topic("Künstliche Intelligenz", 0), aliases: ["AI", "KI"] }]);
  check("topics: found by any name they go by", ["intell", " KÜNST", "ai", "Ki"].every((q) => isFoundBy(ai, q)) && !isFoundBy(ai, "klima") && isFoundBy(ai, ""));
}

// ---- less, more, nothing from here — and back ------------------------------------------------------
{
  const storage = memStorage();
  const topics = new TopicStore(storage);
  await topics.setInterest("politics", 0.123456789);
  await topics.setInterest("pinned", -0.4);
  await topics.setLocked("pinned", true);
  const posted = [];
  const steering = new StorySteering({
    learner: new InterestLearner(topics, new CooccurrenceStore(storage)), blockedOutlets: new BlockedOutletStore(storage), dismissedStories: new DismissedStore(storage),
    onDismissed: (url, on) => posted.push([url.split("/").pop(), on]),
  });
  await steering.load();
  const s = story("s", { topics: ["politics", "brandnew", "pinned"] });
  const pool = item("x", {});
  const before = JSON.stringify(await topics.getTree());

  let undo = await steering.less(s);
  check("less: the topics count for less, the story is out of the next edition", (await topics.getInterest("politics")) < 0.12 && (await topics.getInterest("brandnew")) < 0 && steering.excludes({ canonicalUrl: s.url, outletDomain: "news.example" }));
  check("less: remembered for other tabs and later", (await new DismissedStore(storage).load()).includes(s.url) && same(posted, [["s", true]]));
  await undo();
  check("less, undone: every affinity exactly as before, new topics gone again", JSON.stringify(await topics.getTree()) === before, await topics.getTree());
  check("less, undone: the story is back", !steering.excludes({ canonicalUrl: s.url, outletDomain: "news.example" }) && (await new DismissedStore(storage).load()).length === 0 && same(posted.at(-1), ["s", false]));

  undo = await steering.more(s);
  const wanted = await topics.getInterest("politics");
  const opened = memStorage();
  const other = new TopicStore(opened);
  await other.setInterest("politics", 0.123456789);
  await new InterestLearner(other, new CooccurrenceStore(opened)).reinforce(s.topics);
  check("more: counts for more than an open", wanted > (await other.getInterest("politics")) && (await topics.getInterest("brandnew")) > 0 && (await topics.getInterest("pinned")) === -0.4);
  await undo();
  check("more, undone: exactly as before", JSON.stringify(await topics.getTree()) === before);

  undo = await steering.less(s);
  await topics.updateInterests(["politics"], (a) => a + 0.2); // something else was learned meanwhile
  const between = await topics.getInterest("politics");
  await undo();
  check("undone later: only the step itself is taken back", (await topics.getInterest("politics")) > between && Math.abs((await topics.getInterest("politics")) - 0.323456789) < 1e-9, await topics.getInterest("politics"));

  // The same story sent away in two tabs, each working from storage: one Undo takes back all of it.
  const tab = () => new StorySteering({ learner: new InterestLearner(topics, new CooccurrenceStore(storage)), blockedOutlets: new BlockedOutletStore(storage), dismissedStories: new DismissedStore(storage), onDismissed() {} });
  const asItWas = JSON.stringify(await topics.getTree());
  const [here, there] = [tab(), tab()];
  await here.less(s);
  await (await there.less(s))();
  check("sent away in two tabs, undone in one: exactly as before", JSON.stringify(await topics.getTree()) === asItWas, await topics.getInterest("politics"));
  await here.block(s);
  await there.less(s);
  await here.restore(s.url);
  check("…also a hidden outlet and a topic", JSON.stringify(await topics.getTree()) === asItWas && !(await new BlockedOutletStore(storage).isBlocked("news.example")));

  undo = await steering.block(s);
  check("nothing from here: the outlet is blocked, the topics keep their weight", (await new BlockedOutletStore(storage).isBlocked("news.example")) && steering.excludes({ canonicalUrl: pool.canonicalUrl, outletDomain: "news.example" }));
  await undo();
  check("…undone", !(await new BlockedOutletStore(storage).isBlocked("news.example")) && !steering.blocked.has("news.example"));
  await new BlockedOutletStore(storage).block("news.example");
  steering.setBlocked(["news.example"]);
  await (await steering.block(s))();
  check("undo doesn't unblock what was blocked before", await new BlockedOutletStore(storage).isBlocked("news.example"));
}

// ---- where editions are made -------------------------------------------------------------------------
{
  const realNow = Date.now;
  Date.now = () => NOW;
  const storage = memStorage();
  const sections = ["national", "world", "business", "culture"];
  const pool = new NewsPool(Array.from({ length: 60 }, (_, i) => item(`p${i}`, { outletDomain: `o${i % 12}.example`, section: sections[i % 4], popularity: (i % 10) / 10, ageH: 1 + (i % 9) })));
  const editions = new EditionStore(storage);
  const history = new ReadHistoryStore(storage);
  const steering = new StorySteering({ learner: new InterestLearner(new TopicStore(storage), new CooccurrenceStore(storage)), blockedOutlets: new BlockedOutletStore(storage), dismissedStories: new DismissedStore(storage), onDismissed() {} });
  let now = NOW;
  const desk = new EditionDesk({ storage, pool, editions, history, steering, languages: new StoryLanguageStore(storage), sources: new PageGate(storage), now: () => now });
  await primarySources(storage).replace(["o5.example"]);
  const first = await desk.compose(null);
  check("desk: composed and stored", same(await editions.load(), first) && storiesOf(first.page).length > 20);
  check("desk: the main source leads", first.page.blocks[0].stories[0].outletDomain === "o5.example", first.page.blocks[0].stories[0].outletDomain);
  check("desk: nothing new, nothing to announce", (await desk.count(first)) === 0);

  // Read, dismissed and blocked stories stay out of the next one.
  const [s1, s2, s3] = first.page.blocks[0].stories;
  await history.add(s1, now);
  await steering.less(s2);
  await steering.block(s3);
  now += 2 * HOUR;
  pool.appendItems([0, 1, 2, 3].map((i) => item(`new${i}`, { ageH: -1, section: "world", popularity: 0.9, outletDomain: `n${i}.example` })));
  check("desk: arrivals are seen without a dry run", desk.hasArrivals(first, 4) && !desk.hasArrivals(first, 5));
  check("desk: new stories are counted", (await desk.count(first)) >= 3, await desk.count(first));
  const matched = desk.matched;
  const second = await desk.compose(first);
  check("desk: the stories counted and the stories shown come from one matching", matched !== null && desk.matched === matched && matched.count === pool.currentItems.length);
  const urls = storiesOf(second.page).map((s) => s.url);
  check("desk: read, dismissed and blocked are not in the next edition", !urls.includes(s1.url) && !urls.includes(s2.url) && !storiesOf(second.page).some((s) => s.outletDomain === s3.outletDomain));
  check("desk: the one before can be looked at again, story by story", same(await editions.loadPastEdition(first.page.id), first.page));
  check("desk: …drawn with the same views as then, though the pool has moved on", (() => { pool.reset(); return same(M.frontViews(first.page).map((v) => [v.id, ids(M.storiesIn(v))]), M.frontViews(structuredClone(first.page)).map((v) => [v.id, ids(M.storiesIn(v))])); })());
  check("desk: an empty pool makes no edition and keeps the last", (await desk.compose(second)) === null && (await editions.load()).edition.id === second.edition.id);
  // Two tabs at once: one makes the edition, the other takes it.
  pool.appendItems(Array.from({ length: 40 }, (_, i) => item(`more${i}`, { outletDomain: `m${i % 12}.example`, section: sections[i % 4], ageH: -1.5 })));
  now += HOUR;
  const [a, b] = await Promise.all([desk.compose(second), desk.compose(second)]);
  check("desk: two at once make one edition", a.edition.id === b.edition.id && (await editions.listPastEditions()).length === 2, (await editions.listPastEditions()).length);

  // Another tab has hidden an outlet since: an edition made here goes by it all the same.
  pool.reset();
  await new BlockedOutletStore(storage).block("o7.example");
  pool.appendItems([0, 1, 2, 3].map((i) => item(`far${i}`, { ageH: -1.2, section: "world", popularity: 0.9, outletDomain: i ? `f${i}.example` : "o7.example" })));
  const far = storiesOf((await desk.compose(a)).page).map((s) => s.outletDomain);
  check("desk: what another tab has hidden stays out", far.length === 3 && !far.includes("o7.example"), far);
  // A full disk: the edition is shown, though it can't be kept.
  const refusing = new EditionStore({ get: async () => null, set: async () => { throw new Error("full"); } });
  check("editions: one that can't be stored is there all the same", (await refusing.next(null, async () => ({ edition: first.edition, pool: [], provisional: false })))?.edition.id === first.edition.id);

  // The first edition ever, made while the pool is still being filled.
  await editions.clear();
  pool.reset();
  const early = Array.from({ length: 12 }, (_, i) => item(`early${i}`, { outletDomain: `e${i}.example`, section: sections[i % 4], ageH: -2 }));
  pool.appendItems(early);
  const thin = await desk.compose(null, true);
  pool.appendItems(Array.from({ length: 40 }, (_, i) => item(`late${i}`, { outletDomain: `l${i % 12}.example`, section: sections[i % 4], popularity: 0.9, ageH: 1 })));
  check("desk: a first edition from half a pool is provisional", thin.provisional === true && (await editions.load()).provisional === true);
  check("desk: …the older stories that follow are no news", (await desk.count(thin)) === 0, await desk.count(thin));
  pool.appendItems([item("really-new", { outletDomain: "x.example", section: "world", popularity: 1, ageH: -4 })]);
  now += HOUR;
  check("desk: …a story posted since is", (await desk.count(thin)) === 1, await desk.count(thin));
  const full = await desk.compose(thin);
  check("desk: …the full one takes its place, not a place after it", !full.provisional && storiesOf(full.page).length > storiesOf(thin.page).length && (await editions.listPastEditions()).length === 0);
  check("outlets to choose from: one per website, by name", same(outletsIn([item("1", { outletDomain: "taz.de", outletName: "taz" }), item("2", { outletDomain: "taz.de" }), item("3", { outletDomain: "ard.example", outletName: "ARD" })]), [{ id: "ard.example", name: "ARD" }, { id: "taz.de", name: "taz" }]));
  Date.now = realNow;
}

// ---- what happened next ---------------------------------------------------------------------------------
{
  // Real headlines; `items` are in time order (see cluster.test.mjs).
  const { items } = read("scripts/fixtures/cluster/headlines.json");
  const news = items.map((i) => item("h", { canonicalUrl: i.url, title: i.title, description: i.teaser ?? "", tags: i.tags ?? [], outletDomain: i.outlet, sourcePostCreatedAt: i.at }));
  const find = (part) => news.find((i) => i.title.includes(part));
  const asRead = (i) => ({ url: i.canonicalUrl, title: i.title, description: i.description, tags: i.tags, outletDomain: i.outletDomain, publishedAt: i.sourcePostCreatedAt });
  const last = Date.parse(items.at(-1).at);
  const follow = (reads, now = last) => followUpMatcher(news, reads.map((r) => asRead(find(r))), now);
  const pairs = [
    ["Handball-Frauen erreichen EM-Halbfinale", "Deutsche Handballerinnen erreichen EM-Finale", "from semi-final to final"],
    ["Präsident Trump legt Veto gegen Gesetz zur Epstein", "US-Senat kippt Trumps Veto", "from the veto to its end"],
    ["EZB womöglich vor dritter Leitzins", "EZB hebt Leitzins zum dritten Mal an", "from the expectation to the decision"],
    ["AfD-Verbot: Bundesrat beschließt Arbeitsgruppe", "Merz klar gegen Bund-Länder-Arbeitsgruppe", "from the decision to the answer"],
  ];
  for (const [before, after, name] of pairs) {
    check(`follow-up: ${name}`, (await follow([before], Date.parse(find(after).sourcePostCreatedAt)))(find(after)) === find(before).title);
  }
  const all = ["Handball-Frauen erreichen EM-Halbfinale", "Corona-Masken: Erfolg für Bund", "Krim-Brücke: Ukraine greift offenbar erneut an"];
  const next = await follow(all, Date.parse(find(all[2]).sourcePostCreatedAt) + 3 * 24 * HOUR);
  const found = news.filter((i) => next(i) !== null);
  const topics = { [all[0]]: /handball/i, [all[1]]: /mask/i, [all[2]]: /krim/i };
  check("follow-ups: each really continues what was read", found.length > 0 && found.every((i) => Object.entries(topics).some(([r, re]) => next(i) === find(r).title && re.test(i.title))), found.map((i) => i.title));
  check("follow-ups: never the story itself, nor the same news an hour later", next(find(all[0])) === null && found.every((i) => all.every((r) => next(i) !== find(r).title || Date.parse(i.sourcePostCreatedAt) - Date.parse(find(r).sourcePostCreatedAt) >= getConfig().pipeline.followUps.minGapMs)));
  check("follow-ups: nothing read, nothing continued", (await followUpMatcher(news, [], last))(news[0]) === null);
  check("follow-ups: what was read long ago is over", (await follow([pairs[0][0]], last + 30 * 24 * HOUR))(find(pairs[0][1])) === null);

  const read1 = find(pairs[1][0]);
  const when = Date.parse(find(pairs[1][1]).sourcePostCreatedAt) + HOUR;
  const poolNow = news.filter((i) => Date.parse(i.sourcePostCreatedAt) <= when && when - Date.parse(i.sourcePostCreatedAt) < 30 * HOUR && i !== read1);
  const e = E.compose(poolNow, null, { now: when, followUpOf: await followUpMatcher(poolNow, [asRead(read1)], when) });
  const block = e.blocks.find((b) => b.kind === "continuity");
  const inTop = e.blocks[0].stories.map((s) => s.leadUrl);
  check("composer: follow-ups stand in their own block, once per story read, never twice on the page", block === undefined ? inTop.some((u) => /veto/i.test(news.find((i) => i.canonicalUrl === u).title)) : block.stories.length === 1 && block.stories[0].follows === read1.title && !e.blocks.some((b) => b !== block && [...b.stories, ...b.overflow, ...b.rest].some((s) => s.leadUrl === block.stories[0].leadUrl)), block);
}

// ---- waiting for a connection ------------------------------------------------------------------
{
  /** What came of it, with what `answers` says attempt by attempt (null: it worked), and when each began. */
  const run = async (answers, { retries = 5, until = 12_000, takes = 10, goOn = () => true } = {}) => {
    let clock = 0;
    const began = [];
    const end = await patiently(async () => {
      began.push(clock);
      clock += takes;
      return answers[Math.min(began.length - 1, answers.length - 1)];
    }, { pauseMs: 2000, retries, until, goOn, now: () => clock, wait: async (ms) => void (clock += ms) });
    return { end, began, clock };
  };
  const none = new NetworkError("no connection", "network");
  const once = await run([none, null]);
  check("no connection yet: asked again after a pause, and that is it", once.end === null && same(once.began, [0, 2010]), once);
  const never = await run([none]);
  check("never one: every attempt within the time there is, then the failure", never.end === none && never.began.length === 6 && never.clock <= 12_000 + 10, never);
  const slow = await run([none], { takes: 5000 });
  check("…and none begins that the page wouldn't wait for", same(slow.began, [0, 7000]), slow);
  check("no retries wanted: none", (await run([none], { retries: 0 })).began.length === 1);
  for (const [what, error] of [["signed out", new HttpError("x", 401)], ["forbidden", new HttpError("x", 403)], ["too many requests", new RateLimitedError("h", 1)], ["trouble on the server", new HttpError("x", 503)], ["no answer in time", new NetworkError("x", "timeout")], ["anything else", new AppError("x", "unknown")]]) {
    const r = await run([error, null]);
    check(`an answer stands: ${what}`, r.end === error && r.began.length === 1, r.began);
  }
  let here = true;
  const gone = await run([none, none, null], { goOn: () => here && ((here = false), true) });
  check("nobody waits any more (signed out, offline): no further attempt", gone.end === none && gone.began.length === 1, gone);
}

if (failures.length) {
  console.error(`front page tests: ${failures.length} FAILED, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`front page tests: ${passed} checks passed`);

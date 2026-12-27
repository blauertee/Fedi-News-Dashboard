/**
 * The language of stories, and a page limited to some of them: the detector on short
 * texts (`src/pipeline/languageDetector.ts`), which sign counts before which
 * (`storyLanguage.ts`) — both on hand-labelled real stories
 * (`fixtures/language/stories.json`) —, a mixed timeline through the real pipeline
 * including the pages it needn't open, and that no block of an edition, no count and
 * no evidence ever has a story in another language once some were chosen
 * (`src/app/StoryLanguageStore.ts`, `EditionDesk.ts`). Runs against `public/dist`
 * (`npm test` builds first), storage in memory, the network a fake.
 */
import { readFileSync } from "node:fs";
import { MiniDOMParser } from "./minidom.mjs";

globalThis.DOMParser = MiniDOMParser;
const B = "../public/dist";
const json = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
globalThis.__APP_CONFIG__ = json("../public/config.json");
globalThis.__APP_STRINGS__ = { "en-US": json("../public/lang/en-US.json"), "de-DE": json("../public/lang/de-DE.json") };
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
const { loadConfig, getConfig, DEFAULT_CONFIG } = await import(`${B}/config/Config.js`);
await loadConfig();
await (await import(`${B}/lang/Strings.js`)).loadStrings("de-DE");
const { detectLanguage } = await import(`${B}/pipeline/languageDetector.js`);
const { isOtherLanguage, languageOfStory, languageCode, languageOfUrl } = await import(`${B}/pipeline/storyLanguage.js`);
const { parsePage } = await import(`${B}/pipeline/stages/MetadataEnricher.js`);
const { StoryLanguageStore } = await import(`${B}/app/StoryLanguageStore.js`);
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);
const { SettingsStore } = await import(`${B}/app/SettingsStore.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { FeedRefresher } = await import(`${B}/app/FeedRefresher.js`);
const { NewsPool } = await import(`${B}/app/NewsPool.js`);
const { EditionDesk } = await import(`${B}/app/EditionDesk.js`);
const { PageGate } = await import(`${B}/app/loadStoryGate.js`);
const { EditionStore } = await import(`${B}/app/EditionStore.js`);
const { ProfileTransfer } = await import(`${B}/app/ProfileTransfer.js`);
const { storiesOf } = await import(`${B}/ui/editionPage.js`);
const { LocalLockRunner } = await import(`${B}/platform/sync/LockRunner.js`);
const { userLanguages } = await import(`${B}/hashtags/TagGate.js`);
const { nameOfLanguage, languagesText } = await import(`${B}/ui/LanguageSettings.js`);
const { HashtagStore } = await import(`${B}/hashtags/HashtagStore.js`);

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)}`);
}
const HOUR = 3600_000;

function memStorage() {
  const m = new Map();
  return new StorageFacade({
    get: async (t, k) => structuredClone(m.get(`${t}|${k}`) ?? null),
    set: async (t, k, v) => void m.set(`${t}|${k}`, structuredClone(v)),
    delete: async (t, k) => void m.delete(`${t}|${k}`),
    replaceProfile: async (entries) => {
      for (const k of [...m.keys()]) if (k.startsWith("PROFILE|")) m.delete(k);
      for (const [k, v] of entries) m.set(`PROFILE|${k}`, structuredClone(v));
    },
    list: async (t) => [...m.keys()].filter((x) => x.startsWith(`${t}|`)).map((x) => x.slice(t.length + 1)),
  });
}

check("config.json and DEFAULT_CONFIG agree on pipeline.language", JSON.stringify(getConfig().pipeline.language) === JSON.stringify(DEFAULT_CONFIG.pipeline.language));

// ---- the detector ----------------------------------------------------------------------

const { stories } = json("fixtures/language/stories.json");
const labelled = stories.filter((s) => s.lang !== null);
/** How well `of` tells `lang` from everything else; "can't tell" is neither right nor wrong. */
function against(lang, list, of) {
  const n = { right: 0, wrong: [], unsure: 0 };
  for (const s of list) {
    const said = of(s);
    if (said === null) n.unsure++;
    else if ((said === lang) === (s.lang === lang)) n.right++;
    else n.wrong.push(`${s.lang} taken for ${said}: ${s.title}`);
  }
  return { ...n, accuracy: n.right / Math.max(1, n.right + n.wrong.length), said: 1 - n.unsure / list.length };
}
{
  const headline = (s) => detectLanguage(s.title).lang;
  const both = (s) => detectLanguage(`${s.title}\n${s.teaser ?? ""}`).lang;
  // Measured: 99.5 % and 100 % right; a headline alone is told in nine of ten cases. The bars leave room for one story.
  for (const [lang, what] of [["de", "German vs not German"], ["en", "English vs not English"]]) {
    const h = against(lang, labelled, headline);
    check(`detector, headline alone, ${what}: at least 99 % right`, h.accuracy >= 0.99, h);
    check(`detector, headline alone, ${what}: an answer for 88 %`, h.said >= 0.88, h.said);
    const b = against(lang, labelled.filter((s) => s.teaser), both);
    check(`detector, headline and teaser, ${what}: at least 99.5 % right`, b.accuracy >= 0.995, b);
    check(`detector, headline and teaser, ${what}: an answer for 98 %`, b.said >= 0.98, b.said);
  }
  const names = ["Merz, Macron, Tusk", "Clint Eastwood", "Real Madrid - FC Barcelona 2:1", "Donald Trump / Xi Jinping", "Taylor Swift: Elizabeth Taylor", "Volkswagen, Mercedes, BMW", "Kyiv, Odessa, Donezk", "Angela Merkel – Barack Obama", "2026", "", "🎄🎄🎄", "https://example.com/der-die-das"];
  for (const n of names) check(`detector: "${n}" is in no language in particular`, detectLanguage(n).lang === null, detectLanguage(n));

  const told = {
    de: ["Weihnachten ohne Strom", "Bundesgericht bestätigt Urteil gegen Raser", "Gas wird wieder teurer"], en: ["Why the war is not over yet", "Police find missing girl"],
    fr: ["Grève à la SNCF : ce qui vous attend", "L’Italie en deuil"], es: ["El presidente pide perdón a las víctimas"], it: ["Il governo cambia le regole della scuola"],
    nl: ["Hoe het kabinet de huren wil verlagen"], pt: ["O que muda na saúde em 2027"], pl: ["Rząd nie chce już czekać na prezydenta"], tr: ["Yeni yılda neler değişecek ve ne kadar?"],
    sv: ["Regeringen vill höja skatten efter valet"], da: ["Regeringen vil hæve skatten efter valget, men hvornår?"], no: ["Regjeringen vil øke skatten etter valget, men når?"],
    ru: ["Что известно о переговорах"], uk: ["Що відомо про переговори"], ar: ["ما نعرفه عن المفاوضات"], he: ["מה ידוע על השיחות"], el: ["Τι γνωρίζουμε για τις συνομιλίες"],
    zh: ["关于谈判我们知道什么"], ja: ["交渉について分かっていること"], ko: ["협상에 대해 알려진 것"],
  };
  for (const [lang, texts] of Object.entries(told)) for (const t of texts) check(`detector: ${lang} — ${t}`, detectLanguage(t).lang === lang, detectLanguage(t));
  check("detector: always the same answer", labelled.slice(0, 50).every((s) => JSON.stringify(detectLanguage(s.title)) === JSON.stringify(detectLanguage(s.title))));
  const t0 = performance.now();
  detectLanguage("ä".repeat(2_000_000));
  detectLanguage("a b ".repeat(500_000));
  check("detector: an endless text takes no time", performance.now() - t0 < 500, performance.now() - t0);
}

// ---- which sign counts -----------------------------------------------------------------

const signsOf = (s) => ({ title: s.title, description: s.teaser ?? "", url: s.url, page: s.page ?? [], card: s.card ?? null, status: s.status ?? null });
{
  const all = (s) => languageOfStory(signsOf(s)).lang;
  for (const set of ["tuned", "heldOut"]) {
    const list = labelled.filter((s) => s.set === set);
    for (const [lang, what] of [["de", "German vs not German"], ["en", "English vs not English"]]) {
      const a = against(lang, list, all);
      check(`all signs, ${set}, ${what}: at least 99.5 % right`, a.accuracy >= 0.995, a);
      check(`all signs, ${set}, ${what}: undetermined at most 2 %`, a.said >= 0.98, a.said);
    }
  }
  check("no story in another language passes for German, in either set", against("de", labelled.filter((s) => s.lang !== "de"), all).wrong.length === 0, against("de", labelled.filter((s) => s.lang !== "de"), all).wrong);
  const sure = labelled.filter((s) => languageOfStory(signsOf(s)).sure);
  check("what is called sure is right, without exception, and most of it", sure.every((s) => languageOfStory(signsOf(s)).lang === s.lang) && sure.length >= 0.9 * labelled.length, sure.length / labelled.length);
  // Why the language set on the post comes last.
  const post = against("de", labelled.filter((s) => s.status), (s) => languageCode(s.status));
  check("the language set on the post alone would be clearly worse", post.accuracy < 0.97, post.accuracy);
}
{
  const GERMAN = { title: "Merz trifft Macron", description: "Der Bundeskanzler ist am Freitag nach Paris gereist, um mit dem Präsidenten über die Ukraine zu sprechen.", url: "https://a.example/x" };
  const NAMES = { title: "Merz, Macron, Tusk", description: "", url: "https://a.example/x" };
  const lang = (signs) => languageOfStory({ ...NAMES, ...signs }).lang;
  check("names: what the page declares decides, whatever the post says", lang({ page: ["fr_FR"], status: "de" }) === "fr");
  check("names: … JSON-LD and Open Graph before <html lang>", lang({ page: ["es", "eu"] }) === "es");
  check("names: … the card stands in for a page not read", lang({ card: "it", status: "en" }) === "it");
  check("names: … and the page is asked before the card", lang({ page: ["it"], card: "en" }) === "it");
  check("names: nothing declared, the address says it", lang({ url: "https://www.dw.com/es/x/a-1", status: "de" }) === "es");
  check("names: only the post is left", lang({ status: "de-AT" }) === "de");
  check("names: no sign at all is no answer", lang({}) === null && lang({ status: "und" }) === null);
  check("short German headline on a page that says so, though its words look English", languageOfStory({ title: "This or that?", description: "", url: "https://a.example/x", page: ["de"] }).lang === "de");
  check("a template that says \"en\" doesn't make a German article English", languageOfStory({ ...GERMAN, page: ["en_US", "en"] }).lang === "de");
  check("… nor does the post's language", languageOfStory({ ...GERMAN, status: "en" }).lang === "de" && languageOfStory({ ...GERMAN, card: "de", status: "en" }).sure);
  check("an aggregator's English headline over a German teaser stays English, as it says", languageOfStory({ title: "Car explosion kills three in the capital, police say", description: GERMAN.description, url: "https://a.example/x", card: "en" }).lang === "en");
  check("a language the detector doesn't know is taken at its word", languageOfStory({ title: "As barreiras do acceso á cultura en Galiza", description: "A Deputación da Coruña impulsa a Rede Cultural Accesible para derrubar as barreiras.", url: "https://a.example/x", page: ["gl"] }).lang === "gl");
  check("Latin letters are no Arabic, whatever the site declares", languageOfStory({ title: "German missile contracts", description: "What we know about the award and the local production.", url: "https://a.example/x", card: "ar", status: "ar" }).lang === "en");
  check("another script settles it", ["ru", "bg"].join() === [{ status: "de" }, { page: ["bg-BG"] }].map((s) => languageOfStory({ title: "Какво знаем за преговорите", description: "", url: "https://a.example/x", ...s }).lang).join());
  check("subtags", ["de-AT", "de_DE", "DEU", "nb-NO", "en", "unknown", "", null, "x-default", "mul"].map(languageCode).join("|") === "de|de|de|no|en|||||");
  const urls = { "https://www.dw.com/de/a/b-1": "de", "https://www.dw.com/en/a": "en", "https://es.euronews.com/2026/12/x": "es", "https://www.arte.tv/fr/videos/1/x": "fr", "https://de.wikipedia.org/wiki/X": "de", "https://a.example/de-de/x": "de",
    "https://www.bbc.co.uk/news/uk/1": null, "https://a.example/uk/x": null, "https://ca.news.example/x": null, "https://a.example/news/de/x": null, "https://demo.example/x": null, "https://en.de/x": null, "nonsense": null };
  for (const [url, want] of Object.entries(urls)) check(`address: ${url}`, languageOfUrl(url) === want, languageOfUrl(url));
}
{
  const doc = (head, lang = "en") => new MiniDOMParser().parseFromString(`<html lang="${lang}"><head>${head}</head><body></body></html>`);
  const ld = (o) => `<script type="application/ld+json">${JSON.stringify({ "@type": "NewsArticle", headline: "x", ...o })}</script>`;
  check("page: JSON-LD, then Open Graph, then <html lang>, then content-language", parsePage(doc(`<meta property="og:locale" content="de_DE"><meta http-equiv="content-language" content="nl">${ld({ inLanguage: "fr" })}`)).languages.join() === "fr,de_DE,en,nl");
  check("page: a language as an object", parsePage(doc(ld({ inLanguage: { "@type": "Language", name: "German", alternateName: "de" } }))).languages.join() === "de,en");
  check("page: nothing declared", parsePage(new MiniDOMParser().parseFromString("<html><head></head></html>")).languages.length === 0);
}

// ---- a mixed timeline through the pipeline ------------------------------------------------

const TEXTS = {
  de: ["Regierung einigt sich auf neues Gesetz", "Nach langen Verhandlungen haben sich die Parteien auf einen Entwurf geeinigt, der im Januar kommen soll."],
  en: ["Government agrees on a new law after long talks", "The parties have settled on a draft that is expected to be passed in January, officials said on Friday."],
  fr: ["Le gouvernement trouve un accord sur la nouvelle loi", "Après de longues négociations, les partis se sont mis d’accord sur un texte qui doit être adopté en janvier."],
  ru: ["Правительство договорилось о новом законе", "После долгих переговоров партии согласовали проект, который должен быть принят в январе."],
};
const page = (lang, [title, teaser]) => `<html lang="${lang}"><head><meta property="og:type" content="article"><meta property="og:title" content="${title}"><meta property="og:description" content="${teaser}"></head><body></body></html>`;
let nextId = 100;
function post(url, { text = null, cardLang = null, status = null, boost = false, content = "", image = false, video = false } = {}) {
  const id = String(nextId++);
  const s = {
    id, uri: `https://o.example/s/${id}`, url: `https://o.example/@o/${id}`, created_at: new Date(Date.now() - HOUR).toISOString(), content, favourites_count: 1, reblogs_count: 0, language: status,
    card: text && { type: "link", url, title: text[0], description: text[1], image: null, provider_name: "", language: cardLang },
    tags: [], reblog: null, account: { id: "9", acct: "o@o.example", display_name: "", url: "https://o.example/@o", followers_count: 0 },
    media_attachments: image ? [{ type: "image", url: "https://o.example/i.jpg" }] : video ? [{ type: "video", url: "https://o.example/v.mp4", preview_url: "https://o.example/v.jpg", meta: { original: { width: 16, height: 9, duration: 60 } } }] : [],
  };
  // A boost: the entry of the timeline is the booster's, in the booster's language.
  return boost ? { ...s, id: String(nextId++), uri: `https://o.example/b/${id}`, card: null, content: "", language: "de", reblog: s } : s;
}
async function load(timeline, pages, languages = null) {
  const storage = memStorage();
  await storage.set("SECRET", "accessToken", "t", 1);
  await new StoryLanguageStore(storage).save(languages);
  const opened = [];
  const answer = (status, body, finalUrl) => ({ finalUrl, status, ok: status < 300, headers: {}, text: async () => (typeof body === "string" ? body : JSON.stringify(body)), json: async () => body });
  const backend = {
    async request({ url }) {
      const u = new URL(url);
      if (u.host !== "inst.example") {
        opened.push(url);
        return url in pages ? answer(200, pages[url], url) : answer(503, "", url);
      }
      return answer(200, u.searchParams.has("max_id") ? [] : timeline, url);
    },
  };
  const net = new NetFacade(backend, storage, { apiConcurrency: 4, scrapeConcurrency: 4, scrapePerHost: 4, userAgent: "t", apiTimeoutMs: 5000, deadlineGraceMs: 100 });
  const settings = new SettingsStore(storage);
  await settings.load();
  const pool = new NewsPool();
  for await (const e of new FeedRefresher({ net, storage }, settings, new TopicStore(storage), "inst.example").stream({ delta: false })) if (e.type === "settled" && e.item) pool.appendItems([e.item]);
  return { storage, pool, opened, lang: (part) => pool.currentItems.find((i) => i.canonicalUrl.includes(part))?.lang ?? null };
}
{
  const U = (path) => `https://news.example/${path}`;
  const timeline = [
    post(U("german-1"), { text: TEXTS.de, cardLang: "de", status: "de" }),
    post(U("german-posted-as-english-2"), { text: TEXTS.de, cardLang: null, status: "en" }),
    post(U("english-boosted-3"), { text: TEXTS.en, cardLang: "en", status: "en", boost: true }),
    post(U("english-shared-in-german-4"), { text: TEXTS.en, cardLang: "en", status: "de", content: "<p>Das hier sollte jeder lesen, weil es so wichtig ist.</p>" }),
    post(U("russian-boosted-5"), { text: TEXTS.ru, status: null, boost: true }),
    post(U("french-no-card-6"), { status: "fr", image: true, content: `<p>${TEXTS.fr[0]}<br>${TEXTS.fr[1]} <a href="${U("french-no-card-6")}">x</a></p>` }),
    post(U("names-only-7"), { text: ["Merz, Macron, Tusk", ""], status: "en" }),
    post(U("english-card-german-page-8"), { text: ["Merz, Macron, Tusk", ""], cardLang: "en", status: "de" }),
    post(U("card-says-german-9"), { text: TEXTS.en, cardLang: "de", status: "en" }),
    post(U("de/english-words-10"), { text: TEXTS.en, status: "en" }),
    post(U("clip"), { status: "de", video: true, content: `<p>${TEXTS.de[1]}</p>` }),
    post(U("clip"), { status: "en", video: true, content: `<p>${TEXTS.en[1]}</p>` }),
  ];
  const pages = Object.fromEntries(Object.entries({ "german-1": page("de", TEXTS.de), "german-posted-as-english-2": page("de", TEXTS.de), "english-boosted-3": page("en", TEXTS.en), "english-shared-in-german-4": page("en", TEXTS.en), "russian-boosted-5": page("ru", TEXTS.ru), "french-no-card-6": page("fr", TEXTS.fr), "names-only-7": page("pl", ["Merz, Macron, Tusk", ""]), "english-card-german-page-8": page("de", TEXTS.de), "card-says-german-9": page("en", TEXTS.en), "de/english-words-10": page("en", TEXTS.en) }).map(([k, v]) => [U(k), v]));
  const all = await load(timeline, pages);
  const want = { "german-1": "de", "as-english-2": "de", "boosted-3": "en", "in-german-4": "en", "russian": "ru", "french": "fr", "names-only": "pl", "german-page-8": "de", "says-german-9": "en", "words-10": "en" };
  for (const [part, lang] of Object.entries(want)) check(`pipeline: ${part} is ${lang}`, all.lang(part) === lang, all.lang(part));
  check("pipeline: a clip is in the language of its post", all.pool.currentItems.filter((i) => i.kind === "video").map((i) => i.lang).sort().join() === "de,en", all.pool.currentItems.filter((i) => i.kind === "video").map((i) => [i.title, i.lang]));
  check("pipeline: with all languages every page is read", all.opened.length === 10, all.opened);

  const german = await load(timeline, pages, ["de"]);
  const skipped = all.opened.filter((u) => !german.opened.includes(u)).map((u) => u.split("/").pop()).sort();
  check("only German: pages of stories certainly in another language aren't opened", skipped.join() === "english-boosted-3,english-shared-in-german-4,russian-boosted-5", skipped);
  check("… but every one that could be German is: names only, a card or an address that says so, no card", ["names-only-7", "german-page-8", "says-german-9", "words-10", "french-no-card-6"].every((p) => german.opened.some((u) => u.endsWith(p))), german.opened);
  check("… no story is lost, and each has the same language as before", Object.entries(want).every(([part, lang]) => german.lang(part) === lang) && german.pool.currentItems.length === all.pool.currentItems.length);
  check("… and its card stands in for the page", german.pool.currentItems.find((i) => i.canonicalUrl.includes("boosted-3")).title === TEXTS.en[0]);
  const both = await load(timeline, pages, ["en", "de"]);
  check("German and English: only the Russian page isn't opened", both.opened.length === 9 && !both.opened.some((u) => u.includes("russian")), both.opened);
}

// ---- strictly these languages ---------------------------------------------------------------

const NOW = new Date(2026, 11, 22, 18, 0).getTime();
const SECTIONS = ["national", "world", "region", "business", "science", "culture", "sports"];
const item = (id, over = {}) => {
  const outletDomain = over.outletDomain ?? `o${id}.example`;
  return {
    claim: "news", canonicalUrl: `https://${outletDomain}/${id}`, postUrl: null, sharers: { [`s${id}`]: { favourites: 1, reblogs: 0, at: 0, acct: "a@b", followed: true } }, sourcePostCreatedAt: new Date(NOW - (over.ageH ?? 1) * HOUR).toISOString(), kind: "article",
    title: `Title ${id}`, description: "", imageUrl: "https://i.example/p.jpg", tags: [], topics: [], engagement: { favourites: 1, reblogs: 0 }, popularity: 0.5, score: 0.5, interestSignal: 0, gatingTopic: null, read: false, ...(over.section ? { filed: { section: over.section } } : {}), ...over, outletDomain,
  };
};
const VIDEO = { kind: "file", src: "https://v.example/a.mp4", poster: null, width: 0, height: 0, durationSec: 60, provider: "", rule: "file" };
/** A day's news in which the other languages have the more important stories, in every block. */
const LANGS = ["de", "en", "de", "fr", "de", undefined, "de", "en"];
const mixed = Array.from({ length: 160 }, (_, i) => {
  const lang = LANGS[i % LANGS.length];
  return item(i, {
    outletDomain: `o${i % 23}.example`, ...(lang ? { lang } : {}), ageH: 1 + (i % 9), popularity: lang === "de" ? 0.3 : 0.95, score: lang === "de" ? 0.3 : 1.8,
    ...(i % 11 === 0 ? {} : { section: SECTIONS[Math.floor(i / 8) % SECTIONS.length] }), ...(i % 7 === 0 ? { kind: "video", video: VIDEO } : {}),
    ...(i % 13 === 0 ? { viaTag: i % 2 ? "Raumfahrt" : "Klima" } : {}),
  });
});
async function deskWith(items, languages, read = []) {
  const storage = memStorage();
  await new HashtagStore(storage, new LocalLockRunner()).update((s) => {
    s.enabled = true;
    for (const name of ["Raumfahrt", "Klima"]) s.tags.push({ tag: name.toLowerCase(), name, since: 0, reason: { shown: 0, opened: 0, days: 0 }, status: "following", storiesPerDay: 1, weak: 0 });
  });
  const store = new StoryLanguageStore(storage);
  await store.save(languages);
  const pool = new NewsPool(items);
  const editions = new EditionStore(storage);
  const clock = { now: NOW };
  const desk = new EditionDesk({ storage, pool, editions, history: { list: async () => read }, steering: { load: async () => {}, excludes: () => false }, languages: store, sources: new PageGate(storage), now: () => clock.now });
  return { storage, store, pool, editions, desk, clock };
}
const langOf = new Map(mixed.map((i) => [i.canonicalUrl, i.lang]));
const urlsOn = (current) => storiesOf(current.page).flatMap((s) => [s.url, ...s.members.map((m) => m.url)]);
{
  const realNow = Date.now;
  Date.now = () => NOW;
  const open = await deskWith(mixed, null);
  const everything = await open.desk.compose(null);
  check("nothing chosen: stories of every language", ["de", "en", "fr", undefined].every((l) => urlsOn(everything).some((u) => langOf.get(u) === l)));

  const strict = await deskWith(mixed, ["de"]);
  const german = await strict.desk.compose(null);
  const kinds = german.page.blocks.map((b) => b.kind);
  check("only German: there is something in every kind of block", ["briefing", "topics", "section", "videos", "more"].every((k) => kinds.includes(k)), kinds);
  for (const block of german.page.blocks) {
    const others = block.stories.flatMap((s) => [s.url, ...s.members.map((m) => m.url)]).filter((u) => langOf.get(u) !== "de");
    check(`only German: nothing else in ${block.kind} ${block.section ?? ""}`, others.length === 0, others);
  }
  const two = new Set(urlsOn(await (await deskWith(mixed, ["fr", "en"])).desk.compose(null)).map((u) => langOf.get(u)));
  check("two languages: both, and nothing else", [...two].sort().join() === "en,fr", [...two]);
  check("a story in no known language is not shown under any choice, and is under \"all\"", !urlsOn(german).some((u) => langOf.get(u) === undefined) && isOtherLanguage({}, new Set(["de"])) && !isOtherLanguage({}, null) && !isOtherLanguage({ lang: "en" }, null));

  // News that would not be shown is no news.
  const more = (n, lang, from) => Array.from({ length: n }, (_, i) => item(`${lang}-new-${from + i}`, { lang, ageH: -0.5, section: "world", popularity: 0.99, score: 1.9, outletDomain: `n${from + i}.example` }));
  strict.clock.now += HOUR;
  strict.pool.appendItems(more(12, "en", 0));
  check("only German: twelve English arrivals are none", !strict.desk.hasArrivals(german, 1) && (await strict.desk.count(german)) === 0 && (await strict.desk.preview(german)).newLead?.isNew !== true, await strict.desk.count(german));
  strict.pool.appendItems(more(4, "de", 100));
  check("… of four German ones, four count", strict.desk.hasArrivals(german, 4) && !strict.desk.hasArrivals(german, 5) && (await strict.desk.count(german)) === 4, await strict.desk.count(german));

  // Back to all: the next edition has them again, the one before stays what it was.
  await strict.store.save(null);
  strict.clock.now += HOUR;
  const again = await strict.desk.compose(german);
  check("all languages again: they are back in the next edition", urlsOn(again).some((u) => u.includes("en-new")) && urlsOn(again).some((u) => langOf.get(u) === "en"));
  await strict.store.save(["fr"]);
  check("the edition before is still the one that was composed", JSON.stringify(await strict.editions.loadPastEdition(german.page.id)) === JSON.stringify(german.page));
  Date.now = realNow;
}
{
  // One event in two languages and several outlets. Grouping never crosses languages; a wrong label must not leak through it either.
  const realNow = Date.now;
  Date.now = () => NOW;
  const T = { title: "Erdbeben in Kalabrien: Dutzende Verletzte in Cosenza", description: "Ein Erdbeben der Stärke 5,8 hat in der Nacht die Region Kalabrien erschüttert. In Cosenza stürzten Häuser ein, Dutzende Menschen wurden verletzt." };
  const group = [
    item("a", { ...T, lang: "de", section: "world", popularity: 0.2, imageUrl: null }), item("b", { ...T, lang: "de", section: "world", popularity: 0.3 }),
    item("c", { ...T, lang: "lb", section: "world", popularity: 0.99 }), item("d", { ...T, section: "world", popularity: 0.9 }),
    ...Array.from({ length: 12 }, (_, i) => item(`f${i}`, { lang: "de", title: `Meldung Nummer ${i} aus dem Rathaus`, section: SECTIONS[i % 4] })),
  ];
  const find = (current) => storiesOf(current.page).find((s) => /Erdbeben/.test(s.title));
  const all = find(await (await deskWith(group, null)).desk.compose(null));
  check("all languages: four outlets, one story", all.members.length === 3 && all.url.endsWith("/c"), all);
  const german = find(await (await deskWith(group, ["de"])).desk.compose(null));
  check("only German: a German article leads it, and \"Also in …\" names German ones only", german.url.endsWith("/b") && german.members.map((m) => m.url).join() === "https://oa.example/a", german);

  // What happened next to a story that was read, in the wrong language: not told.
  const F = { title: "Nach Erdbeben in Kalabrien: Zahl der Verletzten in Cosenza steigt auf 120", description: "Nach dem Erdbeben in Kalabrien ist die Zahl der Verletzten in Cosenza auf 120 gestiegen. Häuser stürzten ein." };
  const follow = [...group.slice(4), ...Array.from({ length: 12 }, (_, i) => item(`g${i}`, { lang: "de", title: `Beschluss Nummer ${i} im Landtag`, popularity: 0.9, section: SECTIONS[i % 4] }))];
  const read = [{ url: "https://old.example/1", ...T, tags: [], outletDomain: "old.example", publishedAt: new Date(NOW - 30 * HOUR).toISOString() }];
  const next = async (lang, chosen) => storiesOf((await (await deskWith([...follow, item("next", { ...F, lang, popularity: 0.01, ageH: 9 })], chosen, read)).desk.compose(null)).page).find((s) => s.url.endsWith("/next"));
  check("what happened next: told in an allowed language", (await next("de", ["de"]))?.follows === T.title, await next("de", ["de"]));
  check("… not in another", (await next("en", ["de"])) === undefined && (await next("en", null))?.follows === T.title);
  Date.now = realNow;
}

// ---- the edition on the page when the choice changes ------------------------------------------
{
  const w = await deskWith(mixed, null);
  const realNow = Date.now;
  Date.now = () => NOW;
  const before = await w.desk.compose(null);
  check("an edition isn't outdated by itself", !(await w.editions.isOutdated()));
  await w.store.save(["de"]);
  await w.editions.outdate();
  w.clock.now += 60_000;
  // A tab that doesn't know the current edition yet must not be handed the outdated one.
  const made = await w.desk.compose(null);
  check("outdated: a new one takes its place, whoever asks", made.edition.id !== before.edition.id && urlsOn(made).every((u) => langOf.get(u) === "de") && !(await w.editions.isOutdated()));
  check("… and the old one joins the past ones, as it was", JSON.stringify(await w.editions.loadPastEdition(before.page.id)) === JSON.stringify(before.page));
  await w.store.save(["pl"]);
  await w.editions.outdate();
  check("no story in the chosen language: no edition, not the old one", (await w.desk.compose(made)) === null && (await w.editions.load()) === null && (await w.editions.listPastEditions()).length === 2 && !(await w.editions.isOutdated()));
  Date.now = realNow;
}

// ---- the setting itself -------------------------------------------------------------------------
{
  const storage = memStorage();
  const store = new StoryLanguageStore(storage);
  check("an installation that never chose: all languages", (await store.load()) === null && !store.hides({ lang: "en" }) && !store.hides({}));
  await store.save(["de", "en", "de"]);
  check("stored, each once", [...(await new StoryLanguageStore(storage).load())].join() === "de,en" && store.hides({ lang: "fr" }) && !store.hides({ lang: "en" }));
  const { text } = await new ProfileTransfer(storage).exportFile();
  check("exported with the settings", JSON.parse(text).entries.storyLanguages?.value.join() === "de,en");
  const other = memStorage();
  const parsed = new ProfileTransfer(other).parse(text);
  await new ProfileTransfer(other).apply(parsed.plan);
  check("… and taken over on another device", [...(await new StoryLanguageStore(other).load())].join() === "de,en" && parsed.plan.parts.includes("settings"));
  for (const bad of ["de", ["DE"], ["de-AT"], ["de", "de"], [1], [""], { 0: "de" }, null]) {
    const file = JSON.parse(text);
    file.entries.storyLanguages.value = bad;
    check(`a file with ${JSON.stringify(bad)} for languages is refused`, new ProfileTransfer(other).parse(JSON.stringify(file)).problem === "damaged");
  }
  check("saving nonsense fails", await store.save(["Deutsch"]).then(() => false, () => true));
  await store.save([]);
  check("none is all", (await store.load()) === null && (await new StoryLanguageStore(storage).load()) === null);
  check("hashtags' stories follow the choice; without one, the page's language", [...(await userLanguages(other))].join() === "de,en" && (await userLanguages(storage)).size === 1);
  check("languages by name, from the browser", nameOfLanguage("de") === "Deutsch" && nameOfLanguage("tr") === "Türkisch" && nameOfLanguage("lfn").length > 0 && languagesText(null) === "Alle Sprachen" && languagesText(["de", "en"]) === "Deutsch und Englisch");
}

if (failures.length) {
  console.error(`language tests: ${failures.length} FAILED, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`language tests: ${passed} checks passed`);

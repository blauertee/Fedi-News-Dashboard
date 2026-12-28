/**
 * Whose stories make the page (docs/ARCHITECTURE.md, "Whose stories"): what an address, a
 * page and a preview card say, who counts as a newsroom, what the gate lets through, the
 * setting for boosts, warned media, the rule for the lead story, and what the bar says
 * while a first load is still filling the day. Runs in Node against public/dist
 * (`npm test` builds first). Every account, post and site is made up.
 */
import { readFileSync } from "node:fs";
import { MiniDOMParser } from "./minidom.mjs";

const B = "../public/dist";
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const configFile = JSON.parse(read("public/config.json"));
globalThis.__APP_CONFIG__ = structuredClone(configFile);
globalThis.__APP_TOPICS__ = read("public/topics/topics.txt");
globalThis.__APP_STRINGS__ = { "en-US": JSON.parse(read("public/lang/en-US.json")), "de-DE": JSON.parse(read("public/lang/de-DE.json")) };
globalThis.DOMParser = MiniDOMParser;
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
const { loadConfig, getConfig, DEFAULT_CONFIG } = await import(`${B}/config/Config.js`);
await loadConfig();
await (await import(`${B}/lang/Strings.js`)).loadStrings("de-DE");
const { siteOf, noNewsKind, originalOf, isCarrier, isHosted } = await import(`${B}/sources/sourceKind.js`);
const { claimOf, cardClaim, noNewsPage } = await import(`${B}/sources/pageClaim.js`);
const { standingOfSite, standingOfStory } = await import(`${B}/sources/standing.js`);
const { storyGate, SHARED_POSTS } = await import(`${B}/sources/gate.js`);
const { leftOut } = await import(`${B}/sources/leftOut.js`);
const { leftOutText } = await import(`${B}/ui/LeftOutSettings.js`);
const { SourceBook } = await import(`${B}/sources/SourceBook.js`);
const { parsePage } = await import(`${B}/pipeline/stages/MetadataEnricher.js`);
const { Ranker } = await import(`${B}/pipeline/stages/Ranker.js`);
const { reactionsOf, isMarkedSensitive } = await import(`${B}/pipeline/sharers.js`);
const { applyOutletLists } = await import(`${B}/pipeline/stages/StoryClassifier.js`);
const { storyMatcher } = await import(`${B}/pipeline/StoryClusterer.js`);
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);
const { LocalLockRunner } = await import(`${B}/platform/sync/LockRunner.js`);
const { SettingsStore } = await import(`${B}/app/SettingsStore.js`);
const { FeedRefresher } = await import(`${B}/app/FeedRefresher.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { SharedPostsStore } = await import(`${B}/app/SharedPostsStore.js`);
const { NewsPool } = await import(`${B}/app/NewsPool.js`);
const { EditionDesk } = await import(`${B}/app/EditionDesk.js`);
const { EditionStore } = await import(`${B}/app/EditionStore.js`);
const { ReadHistoryStore } = await import(`${B}/app/ReadHistoryStore.js`);
const { StoryLanguageStore } = await import(`${B}/app/StoryLanguageStore.js`);
const { PageGate, loadStoryGate, recognisedOutlets } = await import(`${B}/app/loadStoryGate.js`);
const { primarySources } = await import(`${B}/app/OutletListStore.js`);
const { FrontPageController } = await import(`${B}/app/FrontPageController.js`);
const { storiesOf } = await import(`${B}/ui/editionPage.js`);
const { frontViews } = await import(`${B}/ui/frontPageModel.js`);
const { cameOutAt, declaredTime } = await import(`${B}/util/age.js`);
const E = await import(`${B}/ui/editionLogic.js`);

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)}`);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const cfg = getConfig().pipeline.sources;

// ---- config ----------------------------------------------------------------------------------

{
  check("config.json and the defaults agree on pipeline.sources", same(configFile.pipeline.sources, DEFAULT_CONFIG.pipeline.sources));
  check("…and on the lead rule", same(configFile.ui.edition, DEFAULT_CONFIG.ui.edition) && same(configFile.ranking, DEFAULT_CONFIG.ranking));
  const patterns = [...Object.values(cfg.noNewsAddresses), cfg.noNewsPages.encyclopediaGenerators, cfg.archivedOriginalPattern];
  check("every pattern compiles", patterns.every((p) => new RegExp(p, "i")));
  const ids = new Set(JSON.stringify(cfg).match(/[a-z0-9-]+\.[a-z.]+/g));
  check("no newsroom is named in it", ["tagesschau.de", "spiegel.de", "zeit.de", "taz.de", "bbc.co.uk", "nytimes.com", "heise.de"].every((d) => !ids.has(d)));
}

// ---- what an address says ----------------------------------------------------------------------

{
  const kinds = {
    "https://de.wikipedia.org/wiki/Fackelzug": "encyclopedia",
    "https://ein-wiki.example/wiki/Fackelzug": "encyclopedia",
    "https://archive.is/AbCdE": "archive",
    "https://web.archive.org/web/2026/https://zeitung.example/a": "archive",
    "https://shop.verlag.example/buch": "shop",
    "https://laden.example/products/lampe": "shop",
    "https://weact.campact.de/petitions/x": "campaign",
    "https://verein.example/petition/x": "campaign",
    "https://verein.example/mitmachen/urgent-action/abc": "campaign",
    "https://verein.example/termine/34274": "event",
    "https://zeitung.example/spenden": "appeal",
    "https://zeitung.example/newsletter/": "appeal",
    "https://zeitung.example/abo/": "appeal",
    "https://paper.example/en/subscribe": "appeal",
    "https://paper.example/gift-subscription": "appeal",
    "https://zeitung.example/abo/politik/wahl-100.html": null, // an article for subscribers
    "https://zeitung.example/wirtschaft/abo-falle-im-netz-100.html": null,
    "https://zeitung.example/newsletter/der-morgen/ausgabe-12-2026": null, // an issue of one
    "https://zeitung.example/politik/termine-der-woche-im-bundestag-100.html": null,
    "https://archiveofourown.org/works/1": "fiction",
    "https://github.com/a/b": "code",
    "https://www.openstreetmap.org/way/1": "document",
    "https://bsky.app/profile/a/post/b": "social",
    "https://zeitung.example/politik/wahl-100.html": null,
    "https://zeitung.example/politik/petition-gegen-olympia-100.html": null, // about one
    "https://zeitung.example/wirtschaft/onlineshop-pleite": null,
    "not an address": null,
  };
  const got = Object.fromEntries(Object.keys(kinds).map((u) => [u, noNewsKind(u)]));
  check("pages that are never news are known by host or address", same(got, kinds), got);
  const originals = {
    "https://archive.is/20261225101112/https://zeitung.example/a?b=1": "https://zeitung.example/a?b=1",
    "https://web.archive.org/web/20261225101112if_/https://zeitung.example/a": "https://zeitung.example/a",
    "https://archive.ph/https://zeitung.example/a": "https://zeitung.example/a",
    "https://archive.is/AbCdE": "https://archive.is/AbCdE",
    "https://zeitung.example/a/https://andere.example/": "https://zeitung.example/a/https://andere.example/",
  };
  check("an archived copy stands for its original, if the address names it", Object.entries(originals).every(([u, o]) => originalOf(u) === o), Object.keys(originals).map(originalOf));
  check("a site is the registered domain, and on a hosting service the name", siteOf("sport.zeitung.example") === "zeitung.example" && siteOf("www.news.co.uk") === "news.co.uk" && siteOf("anna.substack.com") === "anna.substack.com" && isHosted("anna.substack.com") && isCarrier("m.youtube.com"));
}

// ---- what a page and a card say -----------------------------------------------------------------

const ld = (o) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;
// It is always six in the evening: what was posted within the last 22 hours is then of two days.
{
  const real = Date.now.bind(Date);
  const shift = new Date(real()).setHours(18, 0, 0, 0) - real();
  Date.now = () => real() + shift;
}
const DATE = new Date(Date.now() - 2 * HOUR).toISOString();
const OG = '<meta property="og:type" content="article">';
const DATED = `<meta property="article:published_time" content="${DATE}">`;
const html = (head) => `<html lang="de"><head>${head}</head><body></body></html>`;
const page = (head) => parsePage(new MiniDOMParser().parseFromString(html(head)));
const NEWS = ld({ "@type": "NewsArticle", headline: "x", datePublished: DATE, publisher: { "@type": "Organization", name: "Zeitung" } });
{
  const claims = {
    news: OG + NEWS,
    article: OG + DATED,
    page: OG, // every CMS says so, also of "About us"
    diary: OG + ld({ "@type": "NewsArticle", datePublished: DATE, publisher: { "@type": "Person", name: "Anna" } }),
    undatedNews: OG + ld({ "@type": "NewsArticle", publisher: { "@type": "Organization", name: "Verein" } }),
    template: '<meta property="og:type" content="website">' + NEWS, // the head knows no article
  };
  const got = Object.fromEntries(Object.entries(claims).map(([k, h]) => [k, claimOf(page(h))]));
  check("a page declares news, an article, or nothing", same(got, { news: "news", article: "article", page: "page", diary: "page", undatedNews: "page", template: "article" }), got);
  check("an encyclopedia that calls its page an article isn't believed", noNewsPage(page(OG + DATED + '<meta name="generator" content="MediaWiki 1.43">')) === "encyclopedia");
  check("nor is a shop's or a book's", noNewsPage(page('<meta property="og:type" content="product">')) !== null && noNewsPage(page(OG + ld({ "@type": "Product", name: "Lampe" }))) === "Product");
  check("a news page that sells something beside is one", noNewsPage(page(OG + NEWS + ld({ "@type": "Product", name: "Abo" }))) === null);
  const card = { publishedAt: DATE, authorName: "Anna Muster", providerName: "Zeitung" };
  check("an unread page: the card's date, author and publisher speak for it, a bare card doesn't", cardClaim(card) === "news" && cardClaim({ ...card, authorName: "" }) === "article" && cardClaim({ ...card, publishedAt: null }) === undefined && cardClaim(null) === undefined);

  // When it came out.
  check("a page's date is read, from its data or its head", page(NEWS).publishedAt === DATE && page(OG + DATED).publishedAt === DATE && page(OG).publishedAt === undefined && page(OG + '<meta name="date" content="gestern">').publishedAt === undefined);
  const endOfDay = new Date(2026, 11, 25).getTime() - 1;
  check("a mere day, or its midnight, may have been any time of it", ["2026-12-24", "2026-12-24T00:00:00+01:00", "2026-12-24T00:00:00.000Z", "2026-12-24T00:00"].every((d) => Date.parse(declaredTime(d)) === endOfDay));
  check("…a time is taken as it stands; an empty field or nonsense isn't one", declaredTime("2026-12-24T08:30:00+01:00") === "2026-12-24T07:30:00.000Z" && ["", null, undefined, "1970-01-01T00:00:00Z", "soon"].every((d) => declaredTime(d) === null));
  const posted = "2026-12-24T12:00:00Z";
  const out = (publishedAt) => new Date(cameOutAt({ sourcePostCreatedAt: posted, publishedAt })).toISOString();
  check("a story is as old as its article; without a date, or with one after the post, as the post", out("2026-12-01T08:00:00Z") === "2026-12-01T08:00:00.000Z" && [undefined, "x", "2026-12-24T15:00:00Z"].every((d) => out(d) === "2026-12-24T12:00:00.000Z") && Number.isNaN(cameOutAt({ sourcePostCreatedAt: "x", publishedAt: posted })));
}

// ---- who is a newsroom ---------------------------------------------------------------------------

{
  const none = { chosen: false, listed: false };
  const facts = (o = {}) => ({ claims: { news: 0, article: 0, page: 0, ...o.claims }, hasVoice: false, accounts: 1, days: 1, stories: 3, ...o, ...(o.claims ? { claims: { news: 0, article: 0, page: 0, ...o.claims } } : {}) });
  const table = [
    ["nothing known", undefined, none, "unknown"],
    ["the user's own mark", undefined, { chosen: true, listed: false }, "trusted"],
    ["the catalogue alone", undefined, { chosen: false, listed: true }, "probable"],
    ["catalogue and news pages", facts({ claims: { news: 2 } }), { chosen: false, listed: true }, "trusted"],
    ["its own account and news pages", facts({ hasVoice: true, claims: { news: 2 } }), none, "trusted"],
    ["its own account, pages refused", facts({ hasVoice: true }), none, "probable"],
    ["its own account, one story so far", facts({ hasVoice: true, stories: 1 }), none, "unknown"],
    ["its own account, pages that are no articles", facts({ hasVoice: true, claims: { page: 3 } }), none, "unknown"],
    ["news pages from one account", facts({ claims: { news: 2 } }), none, "probable"],
    ["news pages, several accounts and days", facts({ claims: { news: 2 }, accounts: 2, days: 2 }), none, "trusted"],
    ["three accounts, pages refused", facts({ accounts: 3 }), none, "probable"],
    ["two accounts, plain articles", facts({ accounts: 2, days: 2, claims: { article: 3 } }), none, "unknown"],
  ];
  for (const [name, f, marks, want] of table) check(`standing: ${name}`, standingOfSite(f, marks) === want, standingOfSite(f, marks));
}

/** A post as the pipeline sees it. */
const account = (acct, sites = [], displayName = acct) => ({ id: acct, acct, displayName, url: "", followersCount: 1, sites });
const status = (acct, url, o = {}) => ({ createdAt: new Date(Date.now() - (o.daysAgo ?? 0) * DAY).toISOString(), account: account(acct, o.sites, o.name), card: url ? { url } : null, content: "", ...o });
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

{
  const voice = (acct, links, o = {}) => {
    const book = SourceBook.empty();
    for (const url of links) book.posted(status(acct, url, o));
    return book.voiceOf(acct);
  };
  const Z = "https://www.nordkurier.example/a", X = "https://anderswo.example/b";
  const own = { sites: ["nordkurier.example"] };
  check("an outlet's account: its profile names the site, its posts lead there", voice("nordkurier@inst.example", [Z, Z, X], own) === "nordkurier.example");
  check("…by its display name too", voice("redaktion@inst.example", [Z], { ...own, name: "Nordkurier" }) === "nordkurier.example");
  check("a journalist who links the paper isn't it", voice("anna@inst.example", [Z, Z, Z], own) === null);
  check("an account that mostly links elsewhere isn't", voice("nordkurier@inst.example", [Z, X, X], own) === null);
  check("without the site in the profile it isn't", voice("nordkurier@inst.example", [Z, Z]) === null);
  check("what it boosts says nothing", voice("nordkurier@inst.example", [Z, Z], { ...own, boostedBy: account("anna") }) === null);
  check("short names: a word of their own, not letters in another", voice("mirable@inst.example", ["https://ab.example/x"], { sites: ["ab.example"], name: "Mirable" }) === null && voice("wetter@inst.example", ["https://ab.example/x"], { sites: ["ab.example"], name: "Wetterdienst (AB)" }) === "ab.example");

  check("its own server says as much as a profile", voice("nordkurier@nordkurier.example", [Z, Z, X]) === "nordkurier.example");

  // Links to hardly anything else: a site is vouched for though no profile names it.
  const vouches = (acct, urls, o = {}) => {
    const book = SourceBook.empty();
    urls.forEach((url, i) => book.posted(status(acct, url, { daysAgo: i % 3, ...o })));
    return [book.facts("nordkurier.example")?.hasVoice ?? false, book.voiceOf(acct)];
  };
  const articles = Array.from({ length: 12 }, (_, i) => `https://www.nordkurier.example/politik/2026-12/ein-langer-titel-${i}`);
  check("a feed of a paper vouches for it, by whatever name", same(vouches("schlagzeilen@inst.example", articles), [true, null]));
  check("…and speaks for it if it goes by that", same(vouches("DerNordkurier@inst.example", articles), [true, "nordkurier.example"]));
  check("…not after a few posts, nor on one day", same(vouches("schlagzeilen@inst.example", articles.slice(0, 6)), [false, null]) && same(vouches("schlagzeilen@inst.example", articles, { daysAgo: 0 }), [false, null]));
  check("…nor if it links elsewhere as well", same(vouches("schlagzeilen@inst.example", [...articles, X, X]), [false, null]));
  check("…nor if what it links to doesn't look like articles: a daily puzzle, a price list", same(vouches("raetsel@inst.example", articles.map((_, i) => `https://nordkurier.example/?n=${i}`)), [false, null]));

  // Kept, faded, and never learned from a hashtag.
  const storage = new StorageFacade(memBackend());
  const t0 = Date.now() - 40 * DAY;
  const book = await SourceBook.open(storage, t0);
  for (const i of [0, 1, 2, 3]) {
    book.brought(status("a", null), `https://blatt.example/${i}`, true);
    book.read(`https://blatt.example/${i}`, "news");
    book.brought(status("tagger", null, { viaTag: "KI" }), `https://fremd.example/${i}`, true);
  }
  book.brought(status("a", null), "https://www.youtube.com/watch?v=x", true);
  await book.close();
  const later = await SourceBook.open(storage, t0 + 31 * DAY);
  later.brought(status("b", null), "https://blatt.example/9", true);
  const f = later.facts("blatt.example");
  check("evidence halves in a month and is added to", Math.abs(f.stories - (4 * 2 ** (-31 / 30) + 1)) < 1e-6 && f.accounts === 2 && f.days === 2, f);
  check("platforms and what a hashtag brought leave no note", same(later.sites(), ["blatt.example"]));
  check("nobody's name is stored with a site", !JSON.stringify(await storage.peek("CACHE", "sourceBook")).includes('"a"'));

  // The section nearly all of an outlet's stories are in.
  const usual = (counts) => {
    const b = SourceBook.empty();
    for (const [section, n] of Object.entries(counts)) for (let i = 0; i < n; i++) b.classified("https://blatt.example/x", section);
    const story = { canonicalUrl: "https://blatt.example/neu", outletDomain: "blatt.example", sharers: {} };
    applyOutletLists(story, { satire: new Set(), notSatire: new Set() }, b);
    return story.section;
  };
  check("an outlet's usual section needs many stories and near unanimity", usual({ science: 9 }) === "science" && usual({ science: 5 }) === undefined && usual({ national: 6, science: 6 }) === undefined);
}

// ---- the gate ------------------------------------------------------------------------------------

const NOW = Date.now();
let n = 0;
const item = (o = {}) => {
  const { ageH = 1, by = [["anna@inst.example", true]], ...rest } = o;
  const outletDomain = rest.outletDomain ?? `o${n}.example`;
  return {
    canonicalUrl: `https://${outletDomain}/${n++}`, postUrl: null, title: `Nachricht ${n}`, description: "", kind: "article",
    sharers: Object.fromEntries(by.map(([acct, followed], i) => [`p${n}-${i}`, { favourites: 0, reblogs: 0, at: 0, acct, ...(followed ? { followed: true } : {}) }])),
    sourcePostCreatedAt: new Date(NOW - ageH * HOUR).toISOString(), imageUrl: "https://i.example/p.jpg", outletDomain, tags: [], topics: [],
    engagement: { favourites: 0, reblogs: 0 }, popularity: 0.5, score: 0.5, interestSignal: 0, gatingTopic: null, read: false, claim: "article", ...rest,
  };
};
const known = {
  site: (s) => ({ "zeitung.example": "trusted", "blatt.example": "probable" })[s] ?? "unknown",
  voiceOf: (acct) => (acct === "zeitung@inst.example" ? "zeitung.example" : acct === "verein@inst.example" ? "verein.example" : null),
};
{
  const boosted = [["fremd@far.example", false]];
  const video = { kind: "embed", src: "https://www.youtube-nocookie.com/embed/x", poster: null };
  const cases = {
    ownArticle: item({}),
    ownNoDate: item({ claim: "page" }),
    ownUnread: item({ claim: undefined }),
    newsroomUnread: item({ claim: undefined, outletDomain: "blatt.example" }),
    boostedNoDate: item({ by: boosted, claim: "page" }),
    boostedUnread: item({ by: boosted, claim: undefined }),
    boostedNewsroomUnread: item({ by: boosted, claim: undefined, outletDomain: "blatt.example" }),
    boostedArticle: item({ by: boosted }),
    boostedNews: item({ by: boosted, claim: "news" }),
    boostedNewsroom: item({ by: boosted, outletDomain: "zeitung.example" }),
    boostedHosted: item({ by: boosted, claim: "news", outletDomain: "anna.substack.com" }),
    boostedPlatformVideo: item({ by: boosted, claim: "news", kind: "video", video, outletDomain: "youtube.com" }),
    postedPlatformVideo: item({ claim: "news", kind: "video", video, outletDomain: "youtube.com" }),
    newsroomsVideo: item({ kind: "video", video, outletDomain: "youtube.com", by: [["zeitung@inst.example", true]] }),
    viaTag: item({ by: boosted, viaTag: "KI" }),
  };
  const problems = (mode) => Object.fromEntries(Object.entries(cases).map(([k, i]) => [k, storyGate(mode, known).problem(i)]).filter(([, p]) => p));
  const news = {
    boostedNoDate: "noStory", boostedUnread: "unknownSource", boostedArticle: "unknownSource", boostedHosted: "unknownSource",
    boostedPlatformVideo: "unknownVideo", postedPlatformVideo: "unknownVideo",
  };
  check("boosts of news sources only (as shipped)", same(problems("news"), news) && cfg.sharedPosts === "news", problems("news"));
  check("no boosts: the user's own sources, by the same measure", same(problems("none"), {
    boostedNoDate: "boosted", boostedUnread: "boosted", boostedNewsroomUnread: "boosted", boostedArticle: "boosted", boostedNews: "boosted",
    boostedNewsroom: "boosted", boostedHosted: "boosted", boostedPlatformVideo: "boosted", postedPlatformVideo: "unknownVideo",
  }), problems("none"));
  check("all boosts: whatever calls itself an article or video", same(problems("all"), {}));
  check("a platform's own template never makes a newsroom", standingOfStory(cases.boostedPlatformVideo, known) === "none" && standingOfStory(cases.newsroomsVideo, known) === "trusted");
}

// ---- whose stories are missing: said in the settings ----------------------------------------------------

{
  const boosted = [["fremd@far.example", false]];
  const clip = (acct) => item({ kind: "video", outletDomain: "inst.example", by: [[acct, true]] });
  const items = [
    item({ outletDomain: "zeitung.example", by: [["bert@inst.example", true]] }), clip("bert@inst.example"),
    clip("clips@inst.example"), clip("clips@inst.example"), clip("clips@inst.example"),
    item({ by: boosted, outletDomain: "www.blog.example" }), item({ by: boosted, outletDomain: "blog.example", claim: "page" }),
    item({ by: boosted, outletDomain: "zeitung.example" }), item({ viaTag: "KI", by: boosted }),
  ];
  const rows = leftOut(items, storyGate("news", known), ["bert@inst.example", "still@inst.example"]);
  check("whoever is missing altogether comes first, accounts before websites", same(rows.map((r) => [r.acct ?? r.site, r.shown, r.hidden]), [["clips@inst.example", 0, 3], ["still@inst.example", 0, 0], ["blog.example", 0, 2], ["bert@inst.example", 1, 1]]), rows);
  check("…with the reason in words", leftOutText(rows[0]).startsWith("Erscheint derzeit nicht (3 Meldungen). ") && leftOutText(rows[3]).startsWith("Ausgeblendet: 1 von 2. ") && /\(1\); .*\(1\)\.$/.test(leftOutText(rows[2])) && leftOutText(rows[1]).includes("keine Artikel"), rows.map(leftOutText));
  check("everything on the page: nothing to say", leftOut(items.slice(0, 1), storyGate("news", known)).length === 0);
}

// ---- warned media ----------------------------------------------------------------------------------

{
  const post = (o) => ({ sensitive: false, spoilerText: "", ...o });
  const followed = post({}), boost = (o) => post({ boostedBy: account("anna"), ...o });
  check("a story whose post is marked or carries a warning is", isMarkedSensitive([boost({ sensitive: true })]) && isMarkedSensitive([post({ spoilerText: "Gewalt" })]) && !isMarkedSensitive([boost({})]));
  check("…unless somebody followed posted it without", !isMarkedSensitive([boost({ sensitive: true }), followed]) && isMarkedSensitive([boost({ sensitive: true }), boost({})]));
}

// ---- the lead ----------------------------------------------------------------------------------------

const K = getConfig().ui.edition;
const compose = (pool, ctx = {}) => E.compose(pool, null, { now: NOW, standingOf: (i) => storyGate("news", known).standingOf(i), ...ctx });
const newsroom = (o = {}) => item({ claim: "news", section: "national", ...o });
const grouped = (...groups) => ({ cluster: () => groups.map(([lead, ...rest]) => ({ leadUrl: lead.canonicalUrl, memberUrls: rest.map((m) => m.canonicalUrl) })) });
{
  const lead = (pool, ctx) => pool.findIndex((i) => i.canonicalUrl === compose(pool, ctx).lead);
  const c3 = [newsroom({ ageH: 7 }), newsroom({ ageH: 7 }), newsroom({ ageH: 7 })];
  check("the newest doesn't win: seven hours and three newsrooms beat ten minutes and one", lead([newsroom({ ageH: 0.2 }), ...c3], grouped(c3)) === 1);
  check("…but a day-old one doesn't lead, whoever has it", lead([newsroom({ ageH: 0.2 }), ...c3.map((i) => ({ ...i, sourcePostCreatedAt: new Date(NOW - 13 * HOUR).toISOString() }))], grouped(c3)) === 0);
  const one = (o) => E.importance([newsroom(o)], { now: NOW });
  const reshared = (o) => newsroom({ ageH: 0.2, popularity: 0.99, publishedAt: new Date(NOW - 20 * DAY).toISOString(), ...o });
  check("an old article shared again doesn't lead, nor weigh like a new one", lead([reshared(), newsroom({ ageH: 2 })]) === 1 && E.importance([reshared()], { now: NOW }) < 0.01);
  check("within the first hours nothing is lost", one({ ageH: 0.1 }) === one({ ageH: K.briefing.freshMs / HOUR }) && one({ ageH: 1 }) > one({ ageH: 12 }));

  // Coverage counts newsrooms.
  const at = { now: NOW, standingOf: (i) => storyGate("news", known).standingOf(i) };
  const alone = newsroom({ outletDomain: "zeitung.example" });
  const weigh = (...others) => E.importance([alone, ...others.map((o) => ({ ...item(o), sharers: alone.sharers }))], at);
  check("an archive's copy is no second newsroom", weigh({ outletDomain: "archive.is", claim: "news" }) === weigh());
  check("nor are a blog, or another host of the same house", weigh({ claim: "article" }) === weigh() && weigh({ outletDomain: "sport.zeitung.example", claim: "news" }) === weigh());
  check("another newsroom is", weigh({ outletDomain: "blatt.example" }) > weigh());

  // Nobody has reacted yet.
  const ranker = new Ranker(getConfig().ranking);
  const stats = (count, mean) => ({ count, mean, variance: 0.5 });
  const snapshot = { outlet: (d) => ({ "bekannt.example": stats(40, 3) })[d] ?? stats(0, 0), pooled: () => stats(200, 1.5) };
  const pop = (d, i) => ranker.popularity(snapshot, d, reactionsOf(i));
  const quiet = item({});
  check("no reaction yet: a known and an unknown outlet are equal", pop("bekannt.example", quiet) === pop("neu.example", quiet));
  const delivered = item({ by: [["fremd@far.example", false]], engagement: { favourites: 0, reblogs: 1 } });
  check("the boost that brought a story isn't counted", pop("neu.example", delivered) === pop("neu.example", quiet) && pop("neu.example", item({ engagement: { favourites: 0, reblogs: 1 } })) > pop("neu.example", quiet));

  // Who may.
  check("only a newsroom's story leads", lead([item({ section: "national", popularity: 0.99 }), newsroom({ popularity: 0.1 })]) === 1);
  check("nor one with a warning, however big", lead([newsroom({ popularity: 0.99, sensitive: true }), newsroom({ popularity: 0.1 })]) === 1);
  check("main sources first", lead([newsroom({ popularity: 0.99 }), newsroom({ outletDomain: "haupt.example", popularity: 0.1 })], { primarySources: new Set(["haupt.example"]) }) === 1);
  const light = "culture";
  const many = Array.from({ length: K.lead.anySectionMinOutlets }, () => newsroom({ section: light, ageH: 2 }));
  check("a light section doesn't lead by one report", lead([newsroom({ section: light, popularity: 0.99 }), newsroom({ popularity: 0.1 })]) === 1);
  check("…but what many newsrooms report does", lead([newsroom({ popularity: 0.1 }), ...many], grouped(many)) === 1);
  const sectionOf = (...members) => Object.keys(E.composeWithReport(members, null, { ...at, ...grouped(members) }).report.sections).join();
  const says = (section) => newsroom({ section });
  check("a story is in the section most of its newsrooms put it in", sectionOf(says("culture"), says("national"), says("national")) === "national");
  check("…a blog has no say, nor who names none; divided, the leading article decides", sectionOf(says("national"), item({ section: "culture" }), item({ section: "culture" })) === "national" && sectionOf(says(undefined), says("world")) === "world" && sectionOf(says("culture"), says("national")) === "culture");

  const about = (section) => newsroom({ section, filed: { section, by: "topics" } });
  check("…one publisher's word goes before what the topics of all others come to", sectionOf(about("culture"), about("culture"), says("health")) === "health");
  const word = (section) => newsroom({ section, filed: { section, by: "tags" } });
  check("…nor is a word in one headline a publisher's: it has one vote among the topics of the others", sectionOf(word("technology"), about("Religion"), about("Religion")) === "Religion" && sectionOf(word("technology"), about("Religion"), says("culture")) === "culture");
  check("…which count where no publisher says anything", sectionOf(says(undefined), about("culture"), about("health"), about("health")) === "health");
  check("…a place of the user's region is no mere topic", sectionOf(about("culture"), newsroom({ section: "region", filed: { section: "culture", by: "topics" } }), newsroom({ section: "region", filed: { section: "culture", by: "topics" } })) === "region");

  // The composer's word reaches the page: a section whose best story may not stand out has no big one.
  const shy = Array.from({ length: 8 }, (_, i) => item({ outletDomain: `s${i}.example`, section: "science", popularity: 0.9 - i / 100 }));
  const loud = Array.from({ length: 12 }, (_, i) => newsroom({ outletDomain: `t${i}.example`, section: i % 2 ? "national" : "world" }));
  const e = compose([...shy, ...loud]);
  const block = (key) => e.blocks.find((b) => b.key === key);
  check("a section of unknown sources has no big story, one of newsrooms has", block("section:science")?.lead === null && typeof block("section:world")?.lead === "string", e.blocks.map((b) => [b.key, b.lead]));

  // One outlet has every picture of a section, and all its places on the page are taken: a hole is worse.
  const plenty = Array.from({ length: 9 }, (_, i) => newsroom({ outletDomain: "viel.example", section: ["national", "world", "business"][i % 3], popularity: 0.9, score: 0.9 }));
  const others = Array.from({ length: 12 }, (_, i) => newsroom({ outletDomain: `u${i}.example`, section: ["national", "world", "business"][i % 3], popularity: 0.3, score: 0.3 }));
  const sport = (o) => Array.from({ length: 6 }, (_, i) => newsroom({ outletDomain: `w${i}.example`, section: "sports", imageUrl: null, ...o }));
  const only = newsroom({ outletDomain: "viel.example", section: "sports", popularity: 0.2, score: 0.1 });
  const sportOf = (pool) => { const e = compose(pool); return { e, sport: e.blocks.find((b) => b.key === "section:sports") }; };
  const full = sportOf([...plenty, ...others, ...sport(), only]);
  const big = full.e.relaxed.find((r) => r.cap === "section.bigStory");
  check("a section's only picture stands large although its outlet has all its places", full.sport?.lead === only.canonicalUrl && full.sport.stories[0].leadUrl === only.canonicalUrl, full.sport);
  check("…and the edition says so", big && big.actual === big.limit + 1, full.e.relaxed);
  const choice = sportOf([...plenty, ...others, ...sport().map((i, k) => (k ? i : { ...i, imageUrl: "https://i.example/p.jpg", popularity: 0.1 })), { ...only, popularity: 0.99 }]);
  check("…but an outlet that still has places comes first", new URL(choice.sport.lead).hostname === "w0.example" && !choice.e.relaxed.some((r) => r.cap === "section.bigStory"), [choice.sport.lead, choice.e.relaxed]);
  const late = newsroom({ outletDomain: "x.example", section: "sports", ageH: K.lead.sectionMaxAgeMs / HOUR + 3 });
  check("one of the day before is none any more: a plain list", sportOf([...others, ...sport(), late]).sport.lead === null && sportOf([...others, ...sport(), late, only]).sport.lead === only.canonicalUrl);
  check("…a month-old article isn't", sportOf([...others, ...sport(), ...sport({ ageH: 5 }), reshared({ section: "sports" })]).sport.lead === null);
}

// ---- one event, several reports; topics -------------------------------------------------------------

{
  const report = (outletDomain, title, description) => item({ outletDomain, title, description, sourcePostCreatedAt: new Date(NOW - HOUR).toISOString() });
  const teaser = "Am Flughafen Musterstadt ist am Samstagmorgen nach einem Drohnenalarm der Betrieb eingestellt worden. 14 Flüge wurden umgeleitet.";
  const a = report("a.example", "Drohnenalarm: Flughafen Musterstadt stellt Betrieb ein", teaser);
  const b = report("b.example", "Musterstadt: Flughafen nach Drohnenalarm geschlossen", "Nach einem Drohnenalarm ist am Flughafen Musterstadt der Betrieb eingestellt worden, 14 Flüge wurden umgeleitet.");
  const c = report("c.example", "Flughafen Musterstadt bekommt neues Terminal", "Der Flughafen Musterstadt bekommt für 400 Millionen Euro ein neues Terminal. Baubeginn ist im Frühjahr.");
  const m = storyMatcher([a, b, c]);
  check("one event under two headlines is one story; another at the same place isn't", m.sameStory(a, b) && !m.sameStory(a, c) && !m.sameStory(b, c));
}

// ---- through the pipeline ------------------------------------------------------------------------------

const INSTANCE = "inst.example";
const json = (code, body) => ({ status: code, ok: code < 300, headers: {}, json: async () => body, text: async () => JSON.stringify(body) });
let nextId = 1000;
/** A timeline entry as the server sends it. */
function entry(by, url, o = {}) {
  const { card = {}, site, at = Date.now() - HOUR, ...rest } = o;
  const id = String(nextId++);
  return {
    id, uri: id, url: `https://${INSTANCE}/@${by}/${id}`, created_at: new Date(at).toISOString(), content: "<p>Schaut mal</p>", favourites_count: 0, reblogs_count: 0,
    tags: [], reblog: null, media_attachments: [], language: "de", in_reply_to_id: null, sensitive: false, spoiler_text: "",
    card: url ? { type: "link", url, title: `Bericht ${id}`, description: "Ein Bericht.", image: "https://i.example/p.jpg", provider_name: "", ...card } : null,
    account: { id: by, acct: by, display_name: by, url: "", followers_count: 5, created_at: "2020-01-01T00:00:00Z", note: site ? `<a href="https://${site}/">Web</a>` : "", fields: [] },
    ...rest,
  };
}
const boost = (by, original) => ({ ...entry(by, null), content: "", reblog: original });

function world(pages) {
  const storage = new StorageFacade(memBackend());
  const w = { storage, timeline: [], requests: [], pages };
  const backend = {
    async request({ url }) {
      const u = new URL(url);
      if (u.host === INSTANCE) {
        if (u.pathname !== "/api/v1/timelines/home") return json(404, {});
        const since = u.searchParams.get("since_id"), max = u.searchParams.get("max_id");
        return json(200, w.timeline.filter((s) => (!since || +s.id > +since) && (!max || +s.id < +max)).sort((x, y) => +y.id - +x.id).slice(0, 40));
      }
      w.requests.push(url);
      const head = Object.entries(w.pages).find(([part]) => url.includes(part))?.[1];
      const finalUrl = w.follow?.(url) || url;
      return head === undefined ? { ...json(403, {}), finalUrl } : { finalUrl, status: 200, ok: true, headers: {}, text: async () => html(head), json: async () => ({}) };
    },
  };
  const net = new NetFacade(backend, storage, { apiConcurrency: 4, scrapeConcurrency: 4, scrapePerHost: 2, userAgent: "test", apiTimeoutMs: 2000, deadlineGraceMs: 100 });
  const platform = { net, storage, locks: new LocalLockRunner() };
  w.pool = new NewsPool();
  w.refresh = async (...entries) => {
    w.timeline.push(...entries);
    const refresher = new FeedRefresher(platform, new SettingsStore(storage), new TopicStore(storage), INSTANCE);
    const { newItems } = await refresher.refresh(new Set(w.pool.currentItems.map((i) => i.canonicalUrl)));
    await refresher.commitCursor();
    w.pool.appendItems(newItems);
    return newItems;
  };
  w.gate = async () => {
    const gate = await loadStoryGate(storage);
    return Object.fromEntries(w.pool.currentItems.map((i) => [new URL(i.canonicalUrl).pathname.slice(1), gate.problem(i)]));
  };
  w.sources = new PageGate(storage);
  w.desk = new EditionDesk({
    storage, pool: w.pool, editions: new EditionStore(storage, platform.locks), history: new ReadHistoryStore(storage),
    steering: { load: async () => {}, excludes: () => false, dismissed: new Set() }, languages: new StoryLanguageStore(storage), sources: w.sources,
  });
  return w;
}

const PAGES = {
  "zeitung.example/": OG + NEWS + '<meta property="article:section" content="Ausland">',
  "blog.example/": OG + DATED,
  "lexikon.example/": OG + DATED + '<meta name="generator" content="MediaWiki 1.43">',
  "laden.example/": '<meta property="og:type" content="product">',
  "youtube.com/": '<meta property="og:type" content="video.other">',
};
{
  const w = world(PAGES);
  const paper = (path) => entry("zeitung", `https://www.zeitung.example/${path}`, { site: "zeitung.example" });
  const clip = { type: "video", html: '<iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe>', provider_name: "YouTube" };
  await w.refresh(
    paper("p1"), paper("p2"), paper("p3"),
    entry("anna", "https://blog.example/eigener"),
    boost("anna", entry("fremd@far.example", "https://blog.example/geteilt")),
    boost("anna", entry("fremd@far.example", "https://www.zeitung.example/z1")),
    boost("anna", entry("fremd@far.example", "https://lexikon.example/artikel/Fackelzug")),
    boost("anna", entry("fremd@far.example", "https://de.wikipedia.org/wiki/Fackelzug")),
    boost("anna", entry("fremd@far.example", "https://laden.example/lampe")),
    boost("anna", entry("fremd@far.example", "https://www.youtube.com/watch?v=abcdefghijk", { card: clip, sensitive: true, spoiler_text: "Musik, NS-Symbole" })),
    boost("anna", entry("fremd@far.example", "https://gesperrt.example/ohne")), // 403, and a bare card
    boost("anna", entry("fremd@far.example", "https://tor.example/mit", { card: { published_at: DATE, author_name: "Berta Beispiel", provider_name: "Torblatt" } })),
    boost("anna", entry("fremd@far.example", "https://archive.is/20261225101112/https://www.zeitung.example/kopie")),
    boost("anna", entry("fremd@far.example", "https://archive.is/AbCdE")),
  );
  const urls = w.pool.currentItems.map((i) => i.canonicalUrl);
  check("no encyclopedia, shop or bare archive gets into the pool, whatever the page says", !urls.some((u) => /lexikon|wikipedia|laden|AbCdE/.test(u)), urls);
  check("an archived copy is its original's story, under its outlet's name", w.pool.currentItems.some((i) => /zeitung\.example\/kopie$/.test(i.canonicalUrl) && siteOf(i.outletDomain) === "zeitung.example") && !urls.some((u) => u.includes("archive.is")), urls);
  check("the refused page was asked for once", w.requests.filter((u) => u.includes("gesperrt.example")).length === 1);
  const gate = await w.gate();
  check("what the page leaves out, and why", same(Object.entries(gate).filter(([, p]) => p).sort(), [["geteilt", "unknownSource"], ["ohne", "unknownSource"], ["watch", "unknownVideo"]]), gate);
  const film = w.pool.currentItems.find((i) => i.outletDomain === "youtube.com");
  check("the warned video carries its mark, and its picture is no video still", film.sensitive === true);
  check("the paper is a newsroom by now, and nobody else", same([...(await recognisedOutlets(w.storage))], ["zeitung.example"]), [...(await recognisedOutlets(w.storage))]);

  // The setting: worked out with every edition, nothing fetched again.
  const asked = w.requests.length;
  const shown = async () => {
    await new EditionStore(w.storage).clear();
    const { page, edition } = await w.desk.compose(null);
    return { page, lead: edition.lead, paths: storiesOf(page).map((s) => new URL(s.url).pathname.slice(1)).sort() };
  };
  const store = new SharedPostsStore(w.storage);
  const news = await shown();
  check("as shipped: own sources, and boosts of news sources", same(news.paths, ["eigener", "kopie", "mit", "p1", "p2", "p3", "z1"]), news.paths);
  check("…led by an outlet's story, no video anywhere", new URL(news.lead ?? "x:y").hostname === "www.zeitung.example" && !frontViews(news.page).some((v) => v.id === "videos"), news.lead);
  await store.save("none");
  check("without boosts: the own sources", same((await shown()).paths, ["eigener", "p1", "p2", "p3"]));
  await store.save("all");
  const all = await shown();
  const warned = storiesOf(all.page).find((s) => s.outletDomain === "youtube.com");
  check("with all: the rest too", same(all.paths, ["eigener", "geteilt", "kopie", "mit", "ohne", "p1", "p2", "p3", "watch", "z1"]), all.paths);
  check("…the warned video without its picture, never large, never among the videos", warned && !warned.imageUrl && !warned.video?.poster && !all.page.blocks.some((b) => b.lead === warned.url) && !frontViews(all.page).some((v) => v.id === "videos"), warned);
  check("nothing was fetched for any of it", w.requests.length === asked);

  // A second day's evidence: the refused site comes into its own once enough people bring it.
  await store.save("news");
  await w.refresh(...["berta", "carl", "dora"].map((who, i) => entry(who, `https://gesperrt.example/n${i}`)));
  check("a site that three followed accounts bring is a newsroom, readable or not", (await w.gate()).ohne === null && (await w.gate()).n0 === null, await w.gate());
}

// Following nothing but outlets, "Find news sources" never opened: whatever they post is there, whether
// their websites let anybody read them or not. A whole newspaper must never go missing.
{
  const w = world({ "tagblatt.example/": OG + NEWS, "laden.example/": '<meta property="og:type" content="product">' });
  const slug = (site, i) => `https://www.${site}/politik/2026-12/meldung-aus-der-welt-nummer-${i}`;
  const posts = (acct, site, n, o = {}) => Array.from({ length: n }, (_, i) => entry(acct, slug(site, i), { at: Date.now() - (1 + (i * 22) / n) * HOUR, ...o }));
  await w.refresh(
    ...posts("feed@platform.example", "gesperrt.example", 20), // 403, bare cards, a profile that says nothing, on somebody else's server
    ...posts("inoffiziell@inst.example", "rundfunk.example", 4), // the same, and hardly any posts yet
    ...posts("tagblatt", "tagblatt.example", 6, { site: "tagblatt.example" }),
    entry("tagblatt", "https://www.laden.example/abo-tasse", { site: "tagblatt.example" }),
  );
  const gate = await loadStoryGate(w.storage);
  const per = {};
  for (const i of w.pool.currentItems) {
    const acct = Object.values(i.sharers)[0].acct;
    (per[acct] ??= { shown: 0, hidden: 0 })[gate.problem(i) ? "hidden" : "shown"]++;
  }
  check("outlets only: no followed account loses a story because its pages can't be read", per["feed@platform.example"]?.shown === 20 && per["inoffiziell@inst.example"]?.shown === 4 && per[`tagblatt@${INSTANCE}`]?.shown === 6 && Object.values(per).every((p) => p.hidden === 0), per);
  check("…what is no news all the same isn't there", !w.pool.currentItems.some((i) => i.outletDomain === "laden.example"));
  const leads = await loadStoryGate(w.storage);
  const of = (site) => leads.standingOf(w.pool.currentItems.find((i) => i.outletDomain.endsWith(site)));
  check("…and the one nobody can read is a newsroom by its feed, may lead and counts as coverage", of("gesperrt.example") === "probable" && of("rundfunk.example") === "unknown" && of("tagblatt.example") === "trusted", ["gesperrt.example", "rundfunk.example", "tagblatt.example"].map(of));
}

// An outlet that posts short links: once its pages are read (or only reached), all of that is about its own site.
{
  const w = world({});
  const short = (acct, i, o) => entry(acct, null, { content: `<p>Rathaus der Stadt Nummer ${i} wird im Frühjahr umgebaut <a href="https://dlvr.it/T${i}">dlvr.it/T${i}</a></p>`, ...o });
  w.follow = (url) => { const id = /dlvr\.it\/T(\d+)/.exec(url)?.[1]; return id && `https://www.${id < 20 ? "kurier" : "refused"}.example/politik/2026-12/rathaus-wird-umgebaut-nummer-${id}`; };
  w.pages["dlvr.it/T1"] = OG + NEWS;
  await w.refresh(...[10, 11, 12, 13].map((i) => short("kurier", i, { site: "kurier.example" })), ...[20, 21, 22].map((i) => short("refused", i, { site: "refused.example" })));
  const gate = await loadStoryGate(w.storage);
  const standing = Object.fromEntries(w.pool.currentItems.map((i) => [i.outletDomain, gate.standingOf(i)]));
  check("short links: the outlet vouches for its own site, and may lead", standing["kurier.example"] === "trusted" && standing["refused.example"] === "probable", standing);
  const book = await SourceBook.open(w.storage);
  check("…its account speaks for it, and the shortener is nobody", book.voiceOf(`kurier@${INSTANCE}`) === "kurier.example" && same(book.sites().sort(), ["kurier.example", "refused.example"]), book.sites());
  check("…each story counted once", Math.abs(book.facts("kurier.example").stories - 4) < 1e-6, book.facts("kurier.example"));
}

// The article's own date reaches the pool: from its page, else from the card.
{
  const old = "2026-11-02T09:00:00.000Z";
  const w = world({ "alt.example/": OG + ld({ "@type": "NewsArticle", datePublished: old, publisher: { "@type": "Organization", name: "Alt" } }) });
  await w.refresh(entry("anna", "https://alt.example/politik/ein-alter-artikel"), entry("anna", "https://zu.example/politik/ein-gesperrter-artikel", { card: { published_at: old } }), entry("anna", "https://zu.example/politik/ohne-jedes-datum"));
  const dates = Object.fromEntries(w.pool.currentItems.map((i) => [new URL(i.canonicalUrl).pathname.split("/").pop(), i.publishedAt]));
  check("an article's date comes from its page, else from the card, else not at all", same([dates["ein-alter-artikel"], dates["ein-gesperrter-artikel"], dates["ohne-jedes-datum"]], [old, old, undefined]), dates);
}

// The user's own marks are the strongest word.
{
  const w = world(PAGES);
  await w.refresh(boost("anna", entry("fremd@far.example", "https://blog.example/geteilt")));
  check("a boosted blog post stays out", (await w.gate()).geteilt === "unknownSource");
  await primarySources(w.storage).add("blog.example");
  check("…until the blog is made a main source", (await w.gate()).geteilt === null);
}

// ---- the stored choice (in a settings file: scripts/profile.test.mjs) ------------------------------------

{
  check("three choices, one of them shipped", same(SHARED_POSTS, ["news", "none", "all"]) && SHARED_POSTS.includes(cfg.sharedPosts));
  const storage = new StorageFacade(memBackend());
  await storage.set("PROFILE", "sharedPosts", "everything", 1);
  check("an unknown value counts as none chosen", (await new SharedPostsStore(storage).load()) === cfg.sharedPosts);
}

// ---- the first edition ----------------------------------------------------------------------------------

{
  const say = (o, state) => {
    const said = [];
    const self = { checking: false, isCutOff: false, isUpToDate: true, isFilled: false, current: { provisional: true }, page: { setUpdate: (s) => said.push(s.kind) }, ...o };
    FrontPageController.prototype.say.call(self, state);
    return said.join();
  };
  check("while the day is still being loaded the bar never says all is up to date", say({}, { kind: "current" }) === "filling" && say({}, { kind: "none" }) === "filling" && say({}, { kind: "idle" }) === "filling");
  check("when it is there, the full edition is offered", say({ isFilled: true }, { kind: "current" }) === "complete");
  check("new stories come first, trouble too", say({}, { kind: "new", count: 3 }) === "new" && say({ isCutOff: true }, { kind: "current" }) === "silent");
  check("a full edition is up to date", say({ current: { provisional: false } }, { kind: "current" }) === "current");
}

if (failures.length) {
  console.error(`sources: ${failures.length} FAILED, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`sources: ${passed} checks passed`);

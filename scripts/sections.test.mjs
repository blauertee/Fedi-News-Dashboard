/**
 * Front-page sections, story flags and outlet lists. Like the other suites it
 * runs against the compiled output in `public/dist` with no dependencies, but
 * with the shipped `public/config.json` — the word lists there are what is
 * being tested.
 *
 * The accuracy part runs the real page harvester and classifier over
 * `fixtures/supply/articles.json`: 370 stories of 26 German-language outlets and
 * Ars Technica (December 2026), each reduced to its headline, address, section
 * metadata and keywords, and labelled **by hand** from headline and teaser with
 * the section(s) a reader would look for it in (`sections`, the first being the
 * best). `unread` marks pages that answered with a consent page or a refusal;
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
const { SECTION_IDS } = await import(`${B}/domain/models.js`);
const { classifySection, foldLabel, pathLabels } = await import(`${B}/pipeline/stages/SectionClassifier.js`);
const { flagStory } = await import(`${B}/pipeline/stages/StoryFlagger.js`);
const { classifyStory, applyOutletLists } = await import(`${B}/pipeline/stages/StoryClassifier.js`);
const { parsePage, hasPaywallMark } = await import(`${B}/pipeline/stages/MetadataEnricher.js`);
const { normalizeOutletId, matchesOutlet, matchedOutletId, outletIdentity } = await import(`${B}/pipeline/outletIdentity.js`);
const { primarySources, regionalOutlets, SatireSources, loadOutletLists, isOutletIdList } = await import(`${B}/app/OutletListStore.js`);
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
    check(`${name}: one list per section`, Object.keys(table).sort().join() === [...SECTION_IDS].sort().join());
    const all = Object.values(table).flat();
    check(`${name}: written folded`, all.every((l) => foldLabel(l) === l), all.filter((l) => foldLabel(l) !== l));
    check(`${name}: no label in two sections`, new Set(all).size === all.length, all.filter((l, i) => all.indexOf(l) !== i));
  }
  const labels = new Set(Object.values(c.aliases).flat());
  check("undecided labels are in no section", [...c.politicsLabels, ...c.mixedLabels].every((l) => !labels.has(l)));
  for (const list of [c.foreignPlaces, c.germanRegions, c.worldHints, c.germanyHints, c.politicsLabels, c.mixedLabels]) {
    check("place/hint lists are folded", list.every((l) => foldLabel(l) === l), list.filter((l) => foldLabel(l) !== l));
  }
  check("no place is both abroad and German", c.foreignPlaces.every((p) => !c.germanRegions.includes(p)));
  const outlets = cfg.pipeline.outlets;
  for (const key of ["regional", "satire"]) {
    check(`outlets.${key}: valid ids`, isOutletIdList(outlets[key]), outlets[key].filter((id) => normalizeOutletId(id) !== id));
  }
  check("outlets.sections: valid ids and sections", Object.entries(outlets.sections).every(([id, s]) => normalizeOutletId(id) === id && SECTION_IDS.includes(s)));
  // The in-code fallback may be shorter, never of another shape.
  const shape = (v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v).sort().map((k) => [k, k === "sections" || k === "names" ? 0 : shape(v[k])]) : 0);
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

  const S = (over) => classifySection({ url: "https://news.de/story-123", ...over });
  const cases = [
    ["ld section", { ldSections: ["Wirtschaft"] }, "economy", "ld"],
    ["ld beats breadcrumb, meta and URL", { ldSections: ["Sport"], breadcrumb: ["Kultur"], metaSections: ["Wissen"], url: "https://news.de/wirtschaft/x" }, "sport", "ld"],
    ["breadcrumb beats meta and URL", { breadcrumb: ["Kultur"], metaSections: ["Wissen"], url: "https://news.de/wirtschaft/x" }, "culture", "breadcrumb"],
    ["meta beats URL", { metaSections: ["Wissen"], url: "https://news.de/wirtschaft/x" }, "science", "meta"],
    ["an unknown label is skipped, not trusted", { ldSections: ["Topposts"], breadcrumb: ["Startseite", "Wirtschaft"] }, "economy", "breadcrumb"],
    ["URL path", { url: "https://news.de/nachrichten/wissen/foo-bar" }, "science", "url"],
    ["the article's own slug is not a label", { url: "https://news.de/sport-und-mehr-im-test" }, null],
    ["root-most label decides (Inland > Gesellschaft)", { breadcrumb: ["Inland", "Gesellschaft"] }, "germany", "breadcrumb"],
    ["root-most label decides (Wirtschaft > Schweiz)", { breadcrumb: ["Wirtschaft", "Schweiz"] }, "economy", "breadcrumb"],
    ["Wirtschaft, but every keyword says culture", { breadcrumb: ["tagesschau.de", "Wirtschaft"], tags: ["Medien", "Serien", "Streaming", "Harry Potter", "London", "tagesschau.de", "Wirtschaft"], title: "Harry Potter kehrt zurück - diesmal als Serie" }, "culture", "keywords"],
    ["…one keyword is not enough", { breadcrumb: ["Wirtschaft"], tags: ["Streaming", "Netflix-Aktie"] }, "economy", "breadcrumb"],
    ["…nor are several beside one of economy", { breadcrumb: ["Wirtschaft"], tags: ["Film", "Fernsehen", "Aktien"] }, "economy", "breadcrumb"],
    ["…nor two that disagree", { breadcrumb: ["Wirtschaft"], tags: ["Film", "Bundeswehr"] }, "economy", "breadcrumb"],
    ["other labels are not doubted", { breadcrumb: ["Ausland"], tags: ["Film", "Fernsehen"] }, "world", "breadcrumb"],
    ["compound label", { ldSections: ["Science & Environment"] }, "science", "ld"],
    ["compound label by parts", { ldSections: ["Geld und Haushalt"] }, "economy", "ld"],
    ["a country is world", { breadcrumb: ["Nachrichten", "Ukraine"] }, "world", "breadcrumb"],
    ["a German state is region", { url: "https://news.de/bayern/x-y" }, "region", "url"],
    ["a German city, umlaut or not", { url: "https://ksta.de/koeln/x-y" }, "region", "url"],
    // "Politik"
    ["Politik > Ausland", { breadcrumb: ["Politik", "Ausland", "USA"] }, "world", "breadcrumb"],
    ["/politik/deutschland/", { url: "https://news.de/politik/deutschland/x" }, "germany", "url"],
    ["ld Politik, URL /politik/ausland/", { ldSections: ["Politik"], url: "https://news.de/politik/ausland/x" }, "world", "url"],
    ["Politik + a German party", { ldSections: ["Politik"], title: "CDU streitet über Rente" }, "germany", "politics"],
    ["Politik + a place abroad", { ldSections: ["Politik"], title: "Wahl in Frankreich" }, "world", "politics"],
    ["Politik + a genitive", { ldSections: ["Politik"], title: "Israels neuer Premier" }, "world", "politics"],
    ["Politik + keywords", { ldSections: ["Politik"], tags: ["Bundestag"] }, "germany", "politics"],
    ["Politik about both: open", { ldSections: ["Politik"], title: "Merz trifft Trump" }, null],
    ["Politik about neither: open", { ldSections: ["Politik"], title: "Was nun?" }, null],
    ["Politik, then Wirtschaft: the politics first", { ldSections: ["Politik", "Wirtschaft"], title: "USA gegen China" }, "world", "politics"],
    ["Politik, then Wirtschaft: undecided falls to it", { ldSections: ["Politik", "Wirtschaft"], title: "Was nun?" }, "economy", "ld"],
    // mixed bags
    ["Panorama is culture", { breadcrumb: ["Panorama"], title: "Kuh auf der Autobahn" }, "culture", "mixed"],
    ["Panorama abroad is world", { breadcrumb: ["Panorama"], title: "19 Tote bei Gedränge in Nigeria" }, "world", "mixed"],
    ["Panorama > Justiz: the clearer label", { breadcrumb: ["Panorama", "Justiz"], title: "Urteil in Nigeria" }, "culture", "breadcrumb"],
    ["Panorama of a regional outlet", { breadcrumb: ["Panorama"], regional: true }, "region", "regional"],
    // tag bags
    ["a tag bag yields to the breadcrumb", { ldSections: ["Reisen", "USA", "Sport"], breadcrumb: ["Sport", "Reisen"] }, "sport", "breadcrumb"],
    ["…and counts if nothing else does", { ldSections: ["Reisen", "USA"] }, "culture", "ld"],
    // other countries
    ["Austrian domestic news is world", { url: "https://derstandard.at/inland/x-y" }, "world", "url"],
    ["Swiss politics is world", { ldSections: ["Politik"], url: "https://watson.ch/x/y", title: "Bundesrat entscheidet" }, "world", "politics"],
    ["an Austrian outlet's economy stays economy", { url: "https://derstandard.at/wirtschaft/x" }, "economy", "url"],
    // outlets
    ["outlet default", { outletSection: "science" }, "science", "outlet"],
    ["a kind of article is no section", { outletSection: "science", url: "https://arstechnica.com/features/2026/12/x-y-z/" }, "science", "outlet"],
    ["nor is a language", { url: "https://news.example/it/notizie/x-y-z" }, null],
    ["a label beats the outlet default", { outletSection: "science", ldSections: ["Kultur"] }, "culture", "ld"],
    ["regional outlet without a label", { regional: true }, "region", "regional"],
    ["regional outlet with a label", { regional: true, url: "https://hz.de/sport/x-y" }, "sport", "url"],
    ["regional outlet, local politics", { regional: true, ldSections: ["Politik"], title: "Stadtrat in Leipzig tagt" }, "region", "politics"],
    ["regional outlet, national politics", { regional: true, ldSections: ["Politik"], title: "SPD in Berlin berät" }, "germany", "politics"],
    ["regional outlet, unclear politics: open", { regional: true, ldSections: ["Politik"], title: "Was nun?" }, null],
    // tags
    ["tags last", { tags: ["Bundesliga", "Trainer"] }, "sport", "tags"],
    ["headline words count as tags", { title: "Raumfahrt - Chinesische Mission startet 2027" }, "science", "tags"],
    ["a country beside German politics stays open", { title: "Dobrindt verhandelt mit den USA" }, null],
    ["…alone it is world", { title: "Wieder Streik in Frankreich" }, "world", "tags"],
    ["a tie stays open", { tags: ["Film", "Donald Trump"] }, null],
    ["the outlet beats the tags", { tags: ["Bundesliga"], outletSection: "economy" }, "economy", "outlet"],
    ["nothing known", { title: "Frohe Weihnachten" }, null],
    ["garbage", { ldSections: ["", "???", "<b>"], breadcrumb: [" "], url: "::" }, null],
  ];
  for (const [name, signals, section, source] of cases) {
    const got = S(signals);
    check(name, (got?.section ?? null) === section && (section === null || got.source === source), got);
  }
}

// An outlet between two sections has none by default: netzpolitik.org writes about technology and about
// politics, and its pages don't say which. What the headline doesn't settle stands under "More news".
{
  const lists = await loadOutletLists(new StorageFacade(memBackend()));
  const section = (title) => {
    const url = "https://netzpolitik.org/2026/x-y-z/";
    const item = { canonicalUrl: url, title, tags: [], outletDomain: "netzpolitik.org", sharers: {} };
    classifyStory(item, { url, page: parsePage(new MiniDOMParser().parseFromString("<html><head></head></html>")), postText: "" }, lists);
    return item.section;
  };
  for (const title of ["„Hinter der Forderung nach Bürokratieabbau stehen Verteilungskonflikte“", "Innenminister Dobrindt verhandelt mit den USA über Zugriff auf deutsche Polizeidaten"]) {
    check(`left open: ${title}`, section(title) === undefined, section(title));
  }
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
  const stats = { all: tally(), readable: tally(), holdout: tally() };
  function tally() {
    return { n: 0, classified: 0, right: 0 };
  }
  const wrong = [];
  // Pages that say nothing about sections at all: no JSON-LD section or breadcrumb, no path.
  const silent = /derstandard\.at|deutschlandfunk\.de|nd-aktuell\.de|swr3\.de|fr\.de\/meinung/;
  for (const a of articles) {
    const page = a.unread ? null : parsePage(new MiniDOMParser().parseFromString(pageOf(a)));
    const item = {
      canonicalUrl: a.url,
      title: a.title,
      tags: page?.tags ?? [],
      outletDomain: new URL(a.url).hostname.replace(/^www\./, ""),
      sharers: { 1: { favourites: 0, reblogs: 0, at: 0, acct: a.outlet.toLowerCase() } },
    };
    classifyStory(item, { url: a.url, page, postText: "" }, lists);
    const right = a.sections.includes(item.section);
    for (const [key, applies] of [["all", true], ["readable", !silent.test(a.url) && !a.unread], ["holdout", a.holdout === true]]) {
      if (!applies) continue;
      const t = stats[key];
      t.n++;
      if (item.section) t.classified++;
      if (right) t.right++;
    }
    if (item.section && !right) wrong.push(`${item.section} for ${a.sections[0]}: ${a.title}`);
  }
  const pct = (a, b) => Math.round((a / b) * 1000) / 10;
  const report = Object.fromEntries(
    Object.entries(stats).map(([k, t]) => [k, { n: t.n, coverage: pct(t.classified, t.n), precision: pct(t.right, t.classified) }]),
  );
  // Measured: all 84 % classified, 96 % of those right; 93 % classified where pages carry metadata. The
  // thresholds leave a margin for word-list edits, not for a broken classifier.
  check("at least 350 labelled stories", stats.all.n >= 350, stats.all.n);
  check("≥ 80 % of all stories classified", report.all.coverage >= 80, report);
  check("≥ 90 % where the page says something", report.readable.coverage >= 90, report);
  check("≥ 92 % of the sections are right", report.all.precision >= 92, wrong);
  check("≥ 90 % right on the holdout", report.holdout.precision >= 90, report);
  console.log("sections:", JSON.stringify(report));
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
  check("regional = configured + the user's", lists.regional.has("hz.de") && lists.regional.has("lokalblatt@mastodon.social"));
  check("satire = configured + learned", lists.satire.has("der-postillon.com") && lists.satire.has("witz@social.example"));

  // Lists changed after the story arrived: the next refresh applies them.
  const late = { outletDomain: "x.de", sharers: { 1: { acct: "lokalblatt@mastodon.social" } } };
  applyOutletLists(late, lists);
  check("a later mark gives an unlabelled story its region", late.section === "region");
  const labelled = { outletDomain: "x.de", section: "sport", sharers: late.sharers };
  applyOutletLists(labelled, lists);
  check("…and leaves a labelled one", labelled.section === "sport");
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
  check("regional and satire marks move", (await loadOutletLists(other)).regional.has("lokalblatt@mastodon.social") && (await new SatireSources(other).ids()).has("satireblatt.de"));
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

/**
 * Story supply: posts without a preview card, and the pool of the last day.
 * Runs against the compiled output in `public/dist` with the shipped
 * `public/config.json`; the network is a fake Mastodon instance plus fake news
 * sites, storage an in-memory backend behind the real facade.
 *
 * Covered: the article link of a post's HTML (mentions, hashtags, quotes,
 * hostile markup, several links, appeals) and its provisional headline — on
 * real posts of German outlets (`fixtures/supply/statuses.json`, public posts,
 * reduced); picture + link posts through the whole pipeline: enrichment, the
 * minimum when the page can't be read, one item for the same story posted with
 * and without a card, shortened links (own address, outlet and baseline; merged
 * into a story already there), consent pages, fediverse posts posing as
 * articles; link posts whose card never comes; how far back a cold load and a
 * refresh reach, step by step and within their request bounds; and popularity
 * when nearly every count is 0 or 1.
 *
 * Run: `npm test` (built first).
 */
import { readFileSync } from "node:fs";
import { MiniDOMParser } from "./minidom.mjs";

globalThis.DOMParser = MiniDOMParser;
const B = "../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
const json = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
globalThis.__APP_CONFIG__ = json("../public/config.json");
const { DEFAULT_CONFIG, loadConfig } = await import(`${B}/config/Config.js`);
const cfg = await loadConfig();
const { isOwnAdvert } = await import(`${B}/pipeline/stages/ownAdvert.js`);
const { articleLink, isPlea, statusText, hasPlainLink, looksLikeArticleUrl } = await import(`${B}/pipeline/statusLinks.js`);
const { canonicalUrl } = await import(`${B}/util/url.js`);
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);
const { SettingsStore } = await import(`${B}/app/SettingsStore.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { FeedRefresher } = await import(`${B}/app/FeedRefresher.js`);
const { StatsUpdater, staleness } = await import(`${B}/app/StatsUpdater.js`);
const { WallCacheStore } = await import(`${B}/app/WallCacheStore.js`);
const { PendingCardStore } = await import(`${B}/app/PendingCardStore.js`);
const { NewsPool } = await import(`${B}/app/NewsPool.js`);
const { runRefreshCycle, fillPool } = await import(`${B}/app/RefreshCycle.js`);
const { OutletBaselineStore, BaselineSnapshot } = await import(`${B}/pipeline/OutletBaselineStore.js`);
const { Ranker, byRank } = await import(`${B}/pipeline/stages/Ranker.js`);
const { isItemExpired } = await import(`${B}/util/age.js`);

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)}`);
}
const MIN = 60_000;
const HOUR = 60 * MIN;
const INSTANCE = "inst.example";

// ---- the link of a post ------------------------------------------------------

/** A mapped status (what `MastodonApi` returns) around a post body. */
const post = (content, over = {}) => ({
  id: "1", uri: "https://home.example/users/o/statuses/1", url: "https://home.example/@o/1",
  createdAt: new Date().toISOString(), favouritesCount: 0, reblogsCount: 0, card: null, content, hashtags: [], reblog: null, mediaAttachments: [],
  account: { id: "9", acct: "o@home.example", displayName: "O", url: "https://home.example/@o", followersCount: 0 },
  ...over,
});
const a = (href, attrs = "") => `<a href="${href}" ${attrs}>x</a>`;
const STORY = "https://news.de/politik/ein-langer-titel-123456";

{
  const cases = [
    ["plain link", `<p>Titel ${a(STORY)}</p>`, STORY],
    ["mention and hashtag links don't count", `${a("https://other.example/@b", 'class="u-url mention"')} ${a("https://home.example/tags/x", 'class="mention hashtag" rel="tag"')} ${a(STORY)}`, STORY],
    ["only mentions and hashtags", `${a("https://other.example/@b", 'class="u-url mention"')} ${a("https://x.example/y-z-1", 'rel="nofollow tag"')}`, null],
    ["the first of several links", `${a(STORY)} ${a("https://zweite.de/b-c-d")}`, STORY],
    ["a quoted post first", `<p class="quote-inline">RE: ${a("https://chaos.example/@someone/117845341543266935")}</p>${a(STORY)}`, STORY],
    ["only a quoted post", a("https://chaos.example/@someone/117845341543266935"), null],
    ["a post on Lemmy", a("https://lemmus.example/post/27939706"), null],
    ["a post under /users/", a("https://x.example/users/a/statuses/12"), null],
    ["the outlet's own server", a("https://home.example/about/foo-bar-baz"), null],
    ["…but not the website it belongs to", a("https://www.home.example/story/x-y-z"), "https://www.home.example/story/x-y-z"],
    ["a site's front page", a("https://news.de/"), null],
    ["social networks and stores", `${a("https://www.instagram.com/p/abc-def-1")} ${a("https://apps.apple.com/de/app/x-y-z/id1")}`, null],
    ["donation appeal", a("https://news.de/spenden"), null],
    ["a prize draw", a("https://news.de/Verlosung/!vn62"), null],
    ["an outlet's calendar", a("https://news.de/adventskalender"), null],
    ["shop", a("https://shop.example/shop/kalender/ein-kalender-2027/"), null],
    ["gift subscription", a("https://news.de/de/news-geschenkabo-jahresabo-monatsabo"), null],
    ["an article about donating is an article", a("https://news.de/inland/weihnachten-richtig-spenden-100.html"), "https://news.de/inland/weihnachten-richtig-spenden-100.html"],
    ["entities in the address", a("https://news.de/a-b-c?x=1&amp;y=2"), "https://news.de/a-b-c?x=1&y=2"],
    ["javascript:", `${a("javascript:alert(1)")}`, null],
    ["javascript: hidden behind entities", a("&#106;avascript:alert(1)"), null],
    ["data:", a("data:text/html,&lt;script&gt;"), null],
    ["userinfo posing as a host", a("https://www.tagesschau.de@evil.example/a-b-c"), null],
    ...["http://192.168.178.1/cgi/reboot-now-please?x=1", "http://127.0.0.1:8080/a-b-c", "http://2130706433/a-b-c", "http://0x7f.1/a-b-c", "http://[::1]/a-b-c", "http://router/a-b-c", "http://localhost/a-b-c", "http://fritz.box/a-b-c", "https://nas.local/a-b-c", "http://drucker.lan./a-b-c"].map((u) => [`an address in the home network: ${u}`, a(u), null]),
    ["…is passed over for the article", `${a("http://192.168.178.1/a-b-c")} ${a(STORY)}`, STORY],
    ["a look-alike letter shows as what it is", a("https://www.tagesschаu.de/inland/a-b-c-100.html"), "https://www.xn--tagesschu-7yh.de/inland/a-b-c-100.html"],
    ["another scheme", a("ftp://news.de/a-b-c"), null],
    ["a relative link", a("/politik/a-b-c"), null],
    ["not a URL", a("https://"), null],
    ["a link in a comment", `<!-- ${a(STORY)} -->`, null],
    ["a link in a script", `<script>"${a(STORY)}"</script>`, null],
    [">  inside an attribute", `<a title="a > b" href="${STORY}">x</a>`, STORY],
    ["single quotes, capitals", `<A HREF='${STORY}'>x</A>`, STORY],
    ["unquoted", `<a href=${STORY}>x</a>`, STORY],
    ["the first href wins, as in browsers", `<a href="${STORY}" href="https://evil.example/a-b-c">x</a>`, STORY],
    ["data-href is no href", `<a data-href="https://evil.example/a-b-c" href="${STORY}">x</a>`, STORY],
    ["an unclosed tag", `<a href="${STORY}`, null],
    ["an overlong address", a(`https://news.de/${"a-".repeat(2000)}`), null],
    ["empty", "", null],
  ];
  for (const [name, html, want] of cases) check(`link: ${name}`, articleLink(post(html)) === want, articleLink(post(html)));
  check("a plain link is one, a mention isn't", hasPlainLink(post(a(STORY))) && !hasPlainLink(post(a("https://o.example/@b", 'class="mention"'))));

  // Hostile sizes: bounded work, whatever the markup.
  const t0 = performance.now();
  for (const bomb of ["<a ".repeat(200_000), `<a href="`.repeat(100_000), "<!--".repeat(200_000), "<script>".repeat(100_000), "&".repeat(500_000)]) {
    articleLink(post(bomb));
    statusText(bomb);
  }
  check("hostile markup takes no time to speak of", performance.now() - t0 < 2000, performance.now() - t0);

  check("tracking parameters go", canonicalUrl("https://www.tagesschau.de/a.html?at_medium=mastodon&at_campaign=tagesschau.de") === "https://www.tagesschau.de/a.html");
  check("…of heise, der Standard, ZDF", canonicalUrl("https://h.de/a?wt_mc=sm.red&ref=mastodon&dmcid=Mastodon") === "https://h.de/a");
  check("other parameters stay", canonicalUrl("https://l.de/x?ModID=7&FID=2644.5.1&utm_source=x") === "https://l.de/x?ModID=7&FID=2644.5.1");
  check("article URLs", looksLikeArticleUrl("https://taz.de/!6238508/") && looksLikeArticleUrl("https://hz.de/a/b-c-d") && !looksLikeArticleUrl("https://hz.de/region") && !looksLikeArticleUrl("::"));
}

// ---- an outlet asks for money for itself ----------------------------------------
{
  const says = (text, over) => isPlea(post(`<p>${text}</p>`, over));
  for (const text of [
    "Solidarität ist das beste Mittel gegen Verzweiflung! Werde Teil von blatt zahl ich und hilf mit, dass alle Artikel frei bleiben.",
    "Immerhin keine roten Zahlen. 😉 Dank eurer Unterstützung bleibt blatt.de kostenlos.", "Wir haben keinen Millionär im Rücken. Spende jetzt:", "Unterstützen Sie unsere Arbeit!",
    "Noch kein Abo? Zeit, das zu ändern!", "Dir gefallen unsere Artikel? Schließ jetzt ein Abo ab.", "Werden Sie Mitglied und lesen Sie alles.", "They have one simple belief. Donate today", "Good reporting costs money. Please support our journalism.",
  ]) check(`a plea: ${text.slice(0, 50)}`, says(text));
  for (const text of [
    "Präsidentin: „Deutschland unterstützt uns seit dem ersten Tag“", "Der Minister sagte, das Land werde Teil von einem neuen Bündnis.", "Serbia wants to become a member of the European Union", "“Europe must support us”, the president said in Brussels",
    "Uns fehlen drei Milliarden Euro, sagt die Finanzministerin.", "Die Deutschen spenden so viel wie nie: 13 Milliarden Euro", "Wie ein Abo-Betrüger Tausende Kunden täuschte", "Hilfsorganisationen rufen zu Spenden für die Erdbebenopfer auf", "Union: Zahl der Mitglieder sinkt weiter", "The army says it will support our allies",
  ]) check(`news, and no plea: ${text.slice(0, 50)}`, !says(text));
  check("with an article behind it, it is that article's post", !says(`Spende jetzt: ${a(STORY)}`) && !says("Spende jetzt:", { card: { url: STORY } }) && says(`Spende jetzt: ${a("https://news.de/spenden")}`));
}

// ---- …on a page of its own ---------------------------------------------------------
{
  const says = (title, teaser = "", domain = "blatt.example", name = "Das Blatt") => isOwnAdvert(domain, name, { title, teaser });
  for (const [title, teaser, ...where] of [
    ["Blatt braucht deinen Support!", "Mach das nächste Jahr mit uns zu dem, in dem die Fakten lauter werden!"], ["Das Blatt braucht jetzt Ihre Unterstützung"], ["Blatt-Club: 900 Mitglieder im eigenen Netzwerk"], ["900 Mitglieder: ein Jahr Blatt-Community"],
    ["Recherchen verschenken: das neue Blatt-Geschenkabo"], ["Uns fehlen noch 205.000 Euro – jetzt wird es ernst"], ["Die Woche, in der uns rund 220.000 Euro fehlen"], ["Warum wir weitermachen", "Aber nun fehlt uns Geld. Das geht nur mit deiner Unterstützung."],
    ["Beratung braucht Zeit", "Aktuell brauchen wir dringend eure Unterstützung und verschicken darum diesen Brief."], ["Was unser Journalismus bewegt hat", "blatt.example spenden – bringt das was? Ein Dutzend Geschichten."], ["Give the gift of journalism", "We’re running a discount on gift subscriptions to 404 Media.", "404media.example", "404 Media"],
    ["Why we do this", "None of it is free. We need your support."], ["»Blatt« braucht eure Spenden"],
  ]) check(`an outlet's advert for itself: ${title}`, says(title, teaser, ...where));
  for (const [title, teaser, ...where] of [
    // Somebody else's appeal, members, money.
    ["Caritas braucht Ihre Unterstützung: so können Sie helfen"], ["Nach dem Erdbeben: Rotes Kreuz ruft zu Spenden auf", "Ihre Spende hilft den Menschen im Katastrophengebiet."], ["Alpenverein: 1,5 Millionen Mitglieder, so viele wie nie"], ["Fahrrad-Club zählt 900 Mitglieder"], ["Parteien: Die Union bekam 2.500.000 Euro an Spenden"],
    ["Streikkasse: Der Gewerkschaft fehlen 200.000 Euro"], ["Frauenhaus sucht Spenden", "Studierende starten eine Aktion, weil dem Haus 50.000 Euro fehlen."], ["Mohya braucht Unterstützung"], ["Bottrop sucht einen Stammzellenspender"],
    // Somebody else's words, also cut off.
    ["Tierheim am Ende: „Wir brauchen eure Spenden“"], ["Tafel vor dem Aus", "Die Leiterin sagt: „Wir brauchen dringend eure Unterstützung, sonst"], ["Clinic to close", "“We need your support”, its director told the crowd."], ["Bürgermeister: „Uns fehlen 200.000 Euro“"],
    // Yours and theirs; a word that is an outlet's name, too; a name inside another word.
    ["Rentenpläne: Merz und die SPD", "Das geht nur mit ihrer Unterstützung, sagt er über die Grünen."], ["Zeit spenden: wie Freiwillige helfen", "", "zeit.example", "Die Zeit"], ["Blutspenden: DRK befürchtet Engpass nach Weihnachten", "", "ndr.example", "NDR"], ["Kleeblatt-Club: 900 Mitglieder feiern"],
    ["Uns fehlen 30 Milliarden Euro, sagt die Ministerin"], ["Was uns 5.000 Euro Förderung gebracht haben"], ["Das Super-Like gibt es im Abo"],
    // Who carries others' words speaks for nobody.
    ["DRK: Wir brauchen Ihre Spenden", "", "presseportal.de", "Presseportal"],
  ]) check(`news, and no advert: ${title}`, !says(title, teaser, ...where));
  const { titlePatterns, patterns } = DEFAULT_CONFIG.pipeline.storyFlagger.ownAdvert;
  check("a name with signs in it is a name, no pattern", isOwnAdvert("a-b.example", "A+B (Bund)", { title: "A-B braucht deine Hilfe", teaser: "" }) && !isOwnAdvert("a-b.example", "A.*", { title: "Axx braucht deine Hilfe", teaser: "" }));
  check("no pattern names an outlet", [...titlePatterns, ...patterns].every((p) => !/taz|zeit|volksverpetzer|mimikama|netzpolitik|\.(?:de|org|com)/i.test(p)));
}

// ---- the headline of a post --------------------------------------------------

{
  const T = (html) => statusText(html);
  const cases = [
    ["headline, teaser, link", "<p>Bußgelder in Österreich steigen ab 2027</p><p>Wer mit dem Auto fährt, sollte aufpassen.</p><p><a href='https://x.de/1'>https://x.de/1</a></p>", "Bußgelder in Österreich steigen ab 2027", "Wer mit dem Auto fährt, sollte aufpassen."],
    ["place, then headline", "<p>Ladenburg<br />Was tut die Stadt fürs Klima?<br /><a href='https://x.de/1'>https://x.de/1</a></p>", "Ladenburg: Was tut die Stadt fürs Klima?", ""],
    ["subscription mark", "<p>(HZ+)Diese Verbesserungen für Radfahrer sollen kommen <a href='http://dlvr.it/x'>http://dlvr.it/x</a></p>", "Diese Verbesserungen für Radfahrer sollen kommen", ""],
    ["teaser first, headline last", "<p>In fast allen Ländern der Welt fallen die Geburtenraten.</p><p>👉 <a href='https://t.de/1'>https://t.de/1</a></p><p>Weltweiter Geburtenrückgang: Die Kinderlein kommen nicht</p>", "Weltweiter Geburtenrückgang: Die Kinderlein kommen nicht", "In fast allen Ländern der Welt fallen die Geburtenraten."],
    ["a sentence, when there is no headline", "<p>Die Zahl der Vögel nimmt weiter ab. Das zeigt eine neue Studie. <a href='https://t.de/1'>https://t.de/1</a></p>", "Die Zahl der Vögel nimmt weiter ab", "Das zeigt eine neue Studie."],
    ["dates and abbreviations end no sentence", "<p>Am 24. Dezember öffnen z. B. viele Märkte früher. Mehr dazu hier.</p>", "Am 24. Dezember öffnen z. B. viele Märkte früher", "Mehr dazu hier."],
    ["hashtags: inside a sentence words, at its end labels", "<p>Der #Maulwurf und die lange Nacht <a href='x'>#Tiere</a> #Winter</p>", "Der Maulwurf und die lange Nacht", ""],
    ["too short to be one", "<p>Danke!</p>", "", "Danke!"],
    ["nothing but a link", "<p><a href='https://x.de/1'>https://x.de/1</a></p>", "", ""],
    ["markup is text, never kept", "<p>Ein &lt;img src=x onerror=alert(1)&gt; im Titel steht hier</p>", "Ein <img src=x onerror=alert(1)> im Titel steht hier", ""],
  ];
  for (const [name, html, title, teaser] of cases) {
    const got = T(html);
    check(`headline: ${name}`, got.title === title && got.teaser === teaser, got);
  }
}

// ---- harness ------------------------------------------------------------------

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
    async list(t, prefix = "") {
      return [...m.keys()].filter((k) => k.startsWith(key(t, prefix))).map((k) => k.slice(t.length + 1));
    },
  };
}

const answer = (status, body, finalUrl = "") => {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return { finalUrl, status, ok: status >= 200 && status < 300, headers: {}, text: async () => text, json: async () => JSON.parse(text) };
};
const articlePage = (title, extra = "") =>
  `<html><head><meta property="og:type" content="article"><meta property="og:title" content="${title}">${extra}</head><body></body></html>`;

/** A raw status as the API sends it. */
function raw(id, { content = "", card = null, image = true, minutesAgo = 60, fav = 0, reblogs = 0, acct = "outlet@home.example" } = {}) {
  return {
    id: String(id), uri: `https://home.example/users/outlet/statuses/${id}`, url: `https://home.example/@outlet/${id}`,
    created_at: new Date(Date.now() - minutesAgo * MIN).toISOString(), content, favourites_count: fav, reblogs_count: reblogs,
    card: card && { type: "link", url: card, title: "Titel der Karte", description: "Text der Karte", image: "https://cdn.example/card.jpg", provider_name: "" },
    tags: [], reblog: null,
    media_attachments: image ? [{ type: "image", url: "https://media.example/full.jpg", preview_url: "https://media.example/small.jpg", remote_url: null }] : [],
    account: { id: "9", acct, display_name: "", url: "https://home.example/@outlet", followers_count: 0 },
  };
}

/** The refresh units over a scripted timeline and scripted news sites. */
async function world(timeline = []) {
  const w = { timeline, sites: new Map(), requests: { timeline: [], status: [], scrape: [] }, posted: [] };
  const backend = {
    async request(req) {
      const u = new URL(req.url);
      if (u.host !== INSTANCE) {
        w.requests.scrape.push(req.url);
        const site = w.sites.get(req.url);
        return site ? site(req) : answer(200, articlePage(`Seite ${u.pathname}`), req.url);
      }
      const one = u.pathname.match(/^\/api\/v1\/statuses\/(\d+)$/);
      if (one) {
        w.requests.status.push(one[1]);
        const s = w.timeline.find((x) => x.id === one[1]);
        return s ? answer(200, s) : answer(404, {});
      }
      w.requests.timeline.push(u);
      if (w.failTimelineAfter !== undefined && w.requests.timeline.length > w.failTimelineAfter) return answer(503, "down");
      const since = u.searchParams.get("since_id");
      const max = u.searchParams.get("max_id");
      const page = w.timeline
        .filter((s) => (!since || +s.id > +since) && (!max || +s.id < +max))
        .sort((x, y) => +y.id - +x.id)
        .slice(0, Number(u.searchParams.get("limit")));
      return answer(200, page);
    },
  };
  w.storage = new StorageFacade(memBackend());
  await w.storage.set("SECRET", "accessToken", "tok", 1);
  const net = new NetFacade(backend, w.storage, { apiConcurrency: 6, scrapeConcurrency: 12, scrapePerHost: 6, userAgent: "t", apiTimeoutMs: 5000, deadlineGraceMs: 100 });
  w.settings = new SettingsStore(w.storage);
  await w.settings.load();
  const topics = new TopicStore(w.storage);
  const platform = { net, storage: w.storage, locks: null, channel: () => null };
  w.deps = {
    refresher: new FeedRefresher(platform, w.settings, topics, INSTANCE),
    statsUpdater: new StatsUpdater(platform, topics, INSTANCE),
    wallCache: new WallCacheStore(w.storage),
    channel: { post: (m) => w.posted.push(m), subscribe: () => () => {} },
  };
  w.wall = new NewsPool([], () => false);
  /** The first load as a tab does it: recent stories, saved, committed. */
  w.cold = async () => {
    for await (const e of w.deps.refresher.stream({ delta: false })) if (e.type === "settled" && e.item) w.wall.appendItems([e.item]);
    await w.deps.wallCache.save(w.wall.currentItems);
    await w.deps.refresher.commitCursor();
  };
  w.fill = () => fillPool(w.deps, w.wall);
  w.refresh = () => runRefreshCycle(w.deps, w.wall);
  w.items = () => w.wall.currentItems;
  w.reset = () => (w.requests = { timeline: [], status: [], scrape: [] });
  return w;
}
const link = (href, text = "") => `<p>${text} <a href="${href}">${href}</a></p>`;

// ---- picture + link posts -----------------------------------------------------

{
  // Real posts of German outlets: who makes it, under which headline.
  const now = Date.now();
  const statuses = json("fixtures/supply/statuses.json").map((s, i) => ({ ...s, id: String(100 + i), created_at: new Date(now - (60 + i) * MIN).toISOString() }));
  const w = await world(statuses);
  const redirect = (from, to, body) => w.sites.set(from, () => answer(200, body, to));
  redirect("http://dlvr.it/TWrQ5r", "https://www.hz.de/lokales/giengen/diese-verbesserungen-fuer-radfahrer?utm_source=dlvr.it", articlePage("Diese Verbesserungen für Radfahrer in Giengen"));
  redirect("http://dlvr.it/TWrNPQ", "https://www.hz.de/sport/neunmeterturnier-bei-der-tsg-schnaitheim", articlePage("Jedermann-Neunmeterturnier in Schnaitheim"));
  await w.cold();
  const by = (needle) => w.items().find((i) => i.canonicalUrl.includes(needle));
  check("fixtures: 11 of 15 posts are stories", w.items().length === 11, w.items().map((i) => i.canonicalUrl));
  for (const [outlet, needle, section] of [["RNZ", "www.rnz.de/region/", "national"], ["HZ (short link)", "www.hz.de/lokales/giengen", "national"], ["HZ sport", "www.hz.de/sport/", "sports"], ["taz", "taz.de/!6238508", undefined], ["Ars Technica", "arstechnica.com/gadgets", "science"], ["EJZ", "www.ejz.de/blaulicht", "national"], ["SWR3", "www.swr3.de/aktuell/verkehr", "business"], ["nd", "nd-aktuell.de/artikel/1204799", undefined], ["t-online without its card", "t-online.de/nachrichten/ausland", "world"]]) {
    check(`fixtures: ${outlet} is there`, by(needle) !== undefined);
    check(`fixtures: ${outlet} in its section`, by(needle)?.section === section, by(needle)?.section);
  }
  check("fixtures: appeals, quotes and shops are not", !w.items().some((i) => /spenden|geschenkabo|shopillon|@/.test(i.canonicalUrl)));
  const hz = by("hz.de/lokales");
  check("short link: address, outlet and account are the paper's", hz.canonicalUrl === "https://www.hz.de/lokales/giengen/diese-verbesserungen-fuer-radfahrer" && hz.outletDomain === "hz.de" && Object.values(hz.sharers)[0].acct === "heidenheimer_zeitung@inst.example", hz);
  check("short link: (HZ+) marks it paywalled", hz.flags?.paywalled === true);
  check("no story keeps a shortener as its outlet", !w.items().some((i) => i.outletDomain === "dlvr.it"));
  const { u } = (await w.storage.get("CACHE", "outletBaselines", 3))["hz.de"];
  check("the baseline knows it under the paper too", u.length === 2 && !("dlvr.it" in (await w.storage.get("CACHE", "outletBaselines", 3))));
}

{
  const w = await world([
    raw(1, { content: link("https://a.de/x/eins-zwei-drei", "Die Überschrift aus dem Beitrag") }),
    raw(2, { content: link("https://b.de/x/vier-fuenf-sechs", "Eine Zeile, die wie ein Titel klingt") }),
    raw(3, { content: link("https://c.de/x/ohne-titel-hier", "Kurz.") }),
    raw(4, { content: link("https://d.de/gone/eins-zwei-drei", "Dieser Artikel wurde schon gelöscht") }),
    raw(5, { content: link("https://e.de/themen", "Eine Themenseite, die nicht antwortet") }),
    raw(6, { content: link("https://f.de/kein/artikel-seite-eins", "Diese Seite ist kein Artikel") }),
    raw(7, { content: link("https://pixel.example/i/foto-des-tages-1", "Ein Beitrag, der wie ein Artikel aussieht") }),
    raw(8, { card: "https://g.de/x/mit-einer-karte", image: false }),
    raw(9, { card: "https://h.at/story/300/mit-einer-karte", image: false }),
    raw(10, { content: link("http://dlvr.it/dead", "Ein Kurzlink, der nicht antwortet") }),
    raw(11, { content: `<p>Nur ein Bild vom schönen Wetter</p>` }),
  ]);
  const down = () => answer(503, "down");
  w.sites.set("https://a.de/x/eins-zwei-drei", () => answer(200, articlePage("Titel der Seite", '<meta property="og:image" content="https://a.de/bild.jpg"><meta property="og:description" content="Text der Seite">')));
  for (const u of ["https://b.de/x/vier-fuenf-sechs", "https://c.de/x/ohne-titel-hier", "https://e.de/themen", "https://g.de/x/mit-einer-karte", "http://dlvr.it/dead"]) w.sites.set(u, down);
  w.sites.set("https://d.de/gone/eins-zwei-drei", () => answer(404, "gone"));
  w.sites.set("https://f.de/kein/artikel-seite-eins", () => answer(200, "<html><head><title>Shop</title></head></html>"));
  w.sites.set("https://pixel.example/i/foto-des-tages-1", () => answer(200, articlePage("Foto", '<link rel="alternate" type="application/activity+json" href="x">')));
  w.sites.set("https://h.at/story/300/mit-einer-karte", () => answer(200, "<html><head><title>Zustimmung</title></head></html>", "https://h.at/consent/tcf/story/300/mit-einer-karte"));
  await w.cold();
  const by = (host) => w.items().find((i) => i.canonicalUrl.startsWith(`https://${host}/`));
  check("page read: its title, text and picture", by("a.de")?.title === "Titel der Seite" && by("a.de").description === "Text der Seite" && by("a.de").imageUrl === "https://a.de/bild.jpg", by("a.de"));
  check("page down: the post's headline and picture", by("b.de")?.title === "Eine Zeile, die wie ein Titel klingt" && by("b.de").imageUrl === "https://media.example/small.jpg", by("b.de"));
  check("page down, no headline: left out", !by("c.de"));
  check("page gone: left out", !by("d.de"));
  check("page down, not an article's address: left out", !by("e.de"));
  check("page is no article: pruned", !by("f.de"));
  check("a fediverse post posing as an article: pruned", !by("pixel.example"));
  check("a card post whose page is down stays, as before", by("g.de")?.title === "Titel der Karte");
  check("a consent page proves nothing: the card stays", by("h.at")?.title === "Titel der Karte");
  check("a dead short link has no outlet: left out", !w.items().some((i) => i.outletDomain === "dlvr.it"));
  check("a picture without a link is no story", w.items().length === 4, w.items().map((i) => i.canonicalUrl));
}

{
  // Preview cards that promise more than their page keeps.
  const titled = (id, url, title) => {
    const s = raw(id, { card: url, image: false });
    return { ...s, card: { ...s.card, title } };
  };
  const w = await world([
    titled(1, "https://film.example/film/ein-film-von-gestern", "Ein Film von gestern"),
    titled(2, "https://film.example/film/ein-film-von-heute", "Ein Film von heute"),
    titled(3, "https://gts.example/@berta/statuses/01ABC", "Berta (@berta@gts.example)"),
    titled(4, "https://zeitung.example/politik/ein-tag-im-parlament", "Ein Tag im Parlament (Teil 2)"),
  ]);
  w.sites.set("https://film.example/film/ein-film-von-gestern", () => answer(404, "gone"));
  w.sites.set("https://film.example/film/ein-film-von-heute", () => answer(503, "down"));
  w.sites.set("https://zeitung.example/politik/ein-tag-im-parlament", () => answer(200, '<html><head><meta property="og:type" content="news.article"></head></html>'));
  await w.cold();
  const titles = w.items().map((i) => i.title);
  check("a card whose page is gone: left out; one whose page is only down stays", !titles.includes("Ein Film von gestern") && titles.includes("Ein Film von heute"), titles);
  check("a card of somebody's post is no article, whatever its page says", !titles.some((t) => t.startsWith("Berta")) && !w.requests.scrape.some((u) => u.includes("gts.example")), titles);
  check("og:type news.article is an article", titles.includes("Ein Tag im Parlament (Teil 2)"), titles);
}

{
  // A card without a description: what the post itself adds, as a teaser.
  const bare = (id, content, over = {}) => {
    const s = raw(id, { content, card: `https://k${id}.de/x/mit-einer-karte`, image: false });
    return { ...s, card: { ...s.card, description: "" }, ...over };
  };
  const clip = (id, content) => ({
    ...raw(id, { content, image: false }),
    media_attachments: [{ type: "video", url: `https://media.example/${id}.mp4`, preview_url: "https://media.example/still.jpg", remote_url: null, meta: { original: { width: 640, height: 360, duration: 30 } } }],
  });
  const w = await world([
    bare(1, `<p>Lesenswert zum Thema Bahn.</p>${link("https://k1.de/x/mit-einer-karte?a=1")}<p><a class="hashtag" href="https://home.example/tags/bahn">#Bahn</a></p>`),
    bare(2, `<p>@anna @ben@social.example Das hier passt gut dazu</p>`),
    bare(3, `<p>@anna Daran musste ich bei deinem Beitrag denken</p>`, { in_reply_to_id: "77" }),
    clip(4, "<p></p>"),
    clip(5, "<p>Ein Zug fährt durch den Schnee</p>"),
    clip(6, "<p>Zusammen geht es besser, auch in diesem Winter! Werde Teil von Blatt zahl ich und hilf mit.</p>"),
  ]);
  for (const n of [1, 2, 3]) w.sites.set(`https://k${n}.de/x/mit-einer-karte`, () => answer(503, "down"));
  await w.cold();
  const teaser = (n) => w.items().find((i) => i.outletDomain === `k${n}.de`)?.description;
  check("a post as teaser: without its link and hashtags", teaser(1) === "Lesenswert zum Thema Bahn.", teaser(1));
  check("…and without the people it is addressed to", teaser(2) === "Das hier passt gut dazu", teaser(2));
  check("a reply is no teaser", teaser(3) === "", teaser(3));
  check("…one in which an outlet asks for support is told from the others", w.items().find((i) => i.canonicalUrl.endsWith("/6"))?.flags?.form === "plea" && w.items().find((i) => i.canonicalUrl.endsWith("/5"))?.flags?.form === undefined, w.items().map((i) => [i.canonicalUrl, i.flags]));
  const clips = w.items().filter((i) => i.kind === "video" && i.flags?.form !== "plea").map((i) => i.title);
  check("a clip without a word is no story: nothing to head it with", clips.join() === "Ein Zug fährt durch den Schnee", clips);
}

{
  // The page's own words count, or its account's; not those of somebody who shares it.
  const says = (id, url, title, description, over = {}) => ({ ...raw(id, { card: url, image: false, ...over }), card: { ...raw(id, { card: url }).card, title, description } });
  const w = await world([
    says(1, "https://blatt.example/politik/blatt-braucht-dich", "Blatt braucht deinen Support!", "Mach mit!"),
    says(2, "https://zeitung.example/lokales/tafel-braucht-spenden", "Die Tafel braucht Spenden", "Es fehlen 200.000 Euro.", { content: "<p>Wir brauchen eure Unterstützung! Das geht nur mit deiner Spende.</p>" }),
    raw(3, { content: `<p>Uns fehlen noch 5.000 Euro für den Garten</p>${link("https://zeitung.example/lokales/ein-garten-fuer-alle-1")}` }),
    says(4, "https://verlag.example/abo", "Abonnieren! | Verlag", "Die Übersicht"),
  ]);
  for (const u of ["https://blatt.example/politik/blatt-braucht-dich", "https://zeitung.example/lokales/tafel-braucht-spenden", "https://zeitung.example/lokales/ein-garten-fuer-alle-1"]) w.sites.set(u, () => answer(503, "down"));
  await w.cold();
  const formOf = (part) => w.items().find((i) => i.canonicalUrl.includes(part))?.flags?.form;
  check("a linked page on which an outlet asks for support is a plea", formOf("blatt-braucht-dich") === "plea", w.items().map((i) => [i.canonicalUrl, i.flags]));
  check("…what somebody writes who shares an article makes it none", w.items().length === 3 && formOf("tafel") !== "plea" && formOf("garten") !== "plea", w.items().map((i) => [i.title, i.flags]));
  check("…and a page that only sells subscriptions is no story", !w.items().some((i) => i.outletDomain === "verlag.example"));
}

// ---- the same story twice -----------------------------------------------------

{
  const story = "https://news.de/politik/ein-langer-titel";
  for (const [name, order] of [["link first", [20, 21]], ["card first", [21, 20]]]) {
    const w = await world([
      raw(order[0], { content: link(`${story}?utm_source=mastodon`, "Die Zeile aus dem Beitrag hier"), fav: 3 }),
      raw(order[1], { card: story, image: false, fav: 2, reblogs: 1, acct: "zwei@home.example" }),
    ]);
    w.sites.set(story, () => answer(503, "down"));
    w.sites.set(`${story}?utm_source=mastodon`, () => answer(503, "down"));
    await w.cold();
    const [item] = w.items();
    check(`same link with and without card (${name}): one story`, w.items().length === 1);
    check(`…with both posts' counts (${name})`, item.engagement.favourites === 5 && item.engagement.reblogs === 1 && Object.keys(item.sharers).length === 2);
    check(`…and the card's text (${name})`, item.title === "Titel der Karte" && item.description === "Text der Karte", item.title);
    check(`…and both accounts (${name})`, new Set(Object.values(item.sharers).map((s) => s.acct)).size === 2);
    check(`…fetched once (${name})`, w.requests.scrape.length === 1);
  }

  // Two short links and a card to one article.
  const w = await world([
    raw(30, { content: link("http://dlvr.it/aaa", "Erster Beitrag zu dieser Geschichte"), fav: 1 }),
    raw(31, { content: link("https://bit.ly/bbb", "Zweiter Beitrag zu dieser Geschichte"), fav: 2 }),
    raw(32, { card: story, image: false, fav: 4 }),
  ]);
  for (const u of ["http://dlvr.it/aaa", "https://bit.ly/bbb", story]) w.sites.set(u, () => answer(200, articlePage("Der Titel"), `${story}?utm_medium=x`));
  await w.cold();
  check("short links to a story in the same load join it", w.items().length === 1 && w.items()[0].canonicalUrl === story, w.items().map((i) => i.canonicalUrl));
  check("…with every count", w.items()[0].engagement.favourites === 7 && Object.keys(w.items()[0].sharers).length === 3, w.items()[0].engagement);

  // Later: the same post again (boosted) and a new short link to the same story.
  const boosted = { ...w.timeline[0], favourites_count: 9 };
  w.timeline.push({ ...raw(40, { image: false }), reblog: boosted });
  w.timeline.push(raw(41, { content: link("https://t1p.de/ccc", "Dritter Beitrag zu dieser Geschichte"), fav: 5 }));
  w.sites.set("https://t1p.de/ccc", () => answer(200, articlePage("Der Titel"), story));
  w.reset();
  await w.refresh();
  check("a known post with a short link isn't opened again", !w.requests.scrape.includes("http://dlvr.it/aaa"));
  check("no second tile", w.items().length === 1);
  const sharers = w.items()[0].sharers;
  check("the boost's fresh counts reach the story", sharers["30"].favourites === 9);
  check("a new short link's post joins it", sharers["41"]?.favourites === 5 && sharers["41"].acct === "outlet@home.example", sharers);
}

// ---- where a link leads ----------------------------------------------------------

{
  const baseline = async (w, domain) => (await w.storage.get("CACHE", "outletBaselines", 3))?.[domain]?.u ?? [];
  // The outlet's short form of its own address in a post, the long one in a card.
  const short = "https://taz.de/!6238508";
  const long = "https://taz.de/Klimaschutz-in-den-Staedten/!6238508";
  for (const [name, order] of [["link first", [20, 21]], ["card first", [21, 20]]]) {
    const w = await world([
      raw(order[0], { content: link(`${short}/`, "Klimaschutz in den Städten kommt voran"), fav: 3 }),
      raw(order[1], { card: `${long}/`, image: false, fav: 2, acct: "zwei@home.example" }),
    ]);
    for (const u of [short, long]) w.sites.set(u, () => answer(200, articlePage("Klimaschutz in den Städten"), `${long}/`));
    await w.cold();
    check(`short and long address of one article (${name}): one story`, w.items().length === 1 && w.items()[0].canonicalUrl === long, w.items().map((i) => i.canonicalUrl));
    check(`…with both posts (${name})`, w.items()[0].engagement.favourites === 5 && Object.keys(w.items()[0].sharers).length === 2);
  }
  // …or the card in a later refresh.
  const later = await world([raw(20, { content: link(`${short}/`, "Klimaschutz in den Städten kommt voran"), fav: 3 })]);
  later.sites.set(short, () => answer(200, articlePage("Klimaschutz in den Städten"), `${long}/`));
  await later.cold();
  check("the story goes by the address it was read at", later.items()[0]?.canonicalUrl === long, later.items().map((i) => i.canonicalUrl));
  check("…and counts once in its outlet's baseline", (await baseline(later, "taz.de")).join() === long, await baseline(later, "taz.de"));
  later.timeline.push(raw(40, { card: `${long}/`, image: false, fav: 1 }));
  await later.refresh();
  check("…so a later post with a card joins it", later.items().length === 1 && Object.keys(later.items()[0].sharers).length === 2);

  // What a redirect on the same site must not do.
  const url = "https://news.de/politik/ein-langer-titel";
  for (const [name, finalUrl] of [["to a page with a session in its query", `${url}?sid=8f3a`], ["to a landing page", "https://news.de/politik"]]) {
    const w = await world([raw(1, { content: link(url, "Eine Meldung mit einem langen Titel") })]);
    w.sites.set(url, () => answer(200, articlePage("Der Titel"), finalUrl));
    await w.cold();
    check(`a redirect ${name} leaves the address`, w.items()[0]?.canonicalUrl === url, w.items().map((i) => i.canonicalUrl));
  }

  // A redirect names the outlet: the site it ends at, never the one it starts from.
  const open = "https://tagesschau.de/weiter/zu-einer-anderen-seite";
  const w = await world([
    raw(1, { content: link(open, "Unglaubliche Meldung von der Tagesschau") }),
    raw(2, { content: link("https://t1p.de/abc", "Ein Router stellt sich als Nachricht vor") }),
    raw(3, { card: "https://dlvr.it/xyz", image: false }),
  ]);
  w.sites.set(open, () => answer(200, articlePage("Gewinne jetzt"), "https://betrug.example/gewinne/jetzt-sofort-hier"));
  w.sites.set("https://t1p.de/abc", () => answer(200, articlePage("FRITZ!Box"), "http://192.168.178.1/start/a-b-c"));
  w.sites.set("https://dlvr.it/xyz", () => answer(200, articlePage("Titel"), "https://www.hz.de/lokales/ein-langer-titel"));
  await w.cold();
  const outlets = w.items().map((i) => i.outletDomain).sort().join();
  check("an outlet's open redirect doesn't lend its name", outlets === "betrug.example,hz.de", outlets);
  check("…nor is it counted in that outlet's baseline", (await baseline(w, "tagesschau.de")).length === 0 && (await baseline(w, "betrug.example")).length === 1, await baseline(w, "tagesschau.de"));
  check("a link that ends in the home network is no story", !w.items().some((i) => i.title === "FRITZ!Box"));
  check("a short link in a card names the paper too", w.items().some((i) => i.canonicalUrl === "https://www.hz.de/lokales/ein-langer-titel"));

  const blocked = await world([raw(1, { card: "https://boulevard.example./a/b-c-d", image: false })]);
  await blocked.storage.set("PROFILE", "blockedOutlets", ["boulevard.example"], 1);
  await blocked.cold();
  check("a trailing dot doesn't get past a block", blocked.items().length === 0);
}

// ---- a link post whose card never comes ----------------------------------------

{
  const { maxAttempts, maxAgeMs } = cfg.refresh.pendingCards;
  const url = "https://news.de/x/karte-kommt-nie";
  const w = await world([raw(50, { card: "https://news.de/x/schon-lange-da", image: false }), raw(51, { content: link(url, "Eine Meldung ohne Vorschaukarte"), image: false, minutesAgo: 2 })]);
  await w.cold();
  check("a fresh post without a card waits for it", w.items().length === 1);
  for (let i = 1; i < maxAttempts; i++) {
    await w.refresh();
    check(`…through re-check ${i}`, w.items().length === 1);
  }
  await w.refresh();
  const item = w.items().find((i) => i.canonicalUrl === url);
  check("after the last re-check it is taken by its link", item !== undefined, w.items().map((i) => i.canonicalUrl));
  check("…once", w.requests.status.filter((id) => id === "51").length >= maxAttempts && w.items().length === 2);
  check("…and no longer re-checked as pending", (await new PendingCardStore(w.storage).due()).length === 0);

  // Seen again by a full fetch while its tombstone stands: taken at once.
  const again = await world(w.timeline);
  await again.storage.set("CACHE", "pendingCards", [{ id: "51", postedAt: Date.now() - 2 * MIN, attempts: maxAttempts }], 1);
  await again.cold();
  check("a rebuild doesn't lose it", again.items().some((i) => i.canonicalUrl === url));

  // Already too old for a card when first seen.
  const old = await world([raw(60, { content: link(url, "Eine Meldung ohne Vorschaukarte"), image: false, minutesAgo: maxAgeMs / MIN + 5 })]);
  await old.cold();
  check("an older post without a card isn't waited for", old.items().length === 1 && (await new PendingCardStore(old.storage).load()).length === 0);

  // The browser was closed while it waited: one last look, then taken.
  const closed = await world([raw(70, { card: "https://news.de/x/andere-meldung-1", image: false }), raw(71, { content: link(url, "Eine Meldung ohne Vorschaukarte"), image: false, minutesAgo: 600 })]);
  await closed.cold();
  await closed.deps.wallCache.save(closed.items().filter((i) => i.canonicalUrl !== url));
  closed.wall = new NewsPool(await closed.deps.wallCache.load(), () => false);
  await closed.storage.set("CACHE", "pendingCards", [{ id: "71", postedAt: Date.now() - 600 * MIN, attempts: 0 }], 1);
  await closed.refresh();
  check("a post that waited while the browser was closed is taken", closed.items().some((i) => i.canonicalUrl === url));
  check("…and forgotten", (await new PendingCardStore(closed.storage).load()).length === 0);
  await closed.refresh();
  check("no endless re-checks", closed.requests.status.filter((id) => id === "71").length <= 3);
}

// ---- how far back ---------------------------------------------------------------

/** `perHour` card posts an hour over `hours`, newest id highest. */
function feed(hours, perHour, startId = 10_000, from = 0) {
  const n = hours * perHour;
  return Array.from({ length: n }, (_, i) => raw(startId + n - i, { card: `https://o${i % 9}.de/x/meldung-nummer-${startId + n - i}`, image: false, minutesAgo: from * 60 + (i * 60) / perHour + 1 }));
}
const span = (w) => (Date.now() - Math.min(...w.items().map((i) => Date.parse(i.sourcePostCreatedAt)))) / HOUR;

{
  const { recentWindowMs, maxPages } = cfg.pipeline.timelineSource;
  const { pagesPerStep, maxPagesPerRun, maxRunMs } = cfg.refresh.poolBackfill;
  const limit = cfg.mastodon.timelinePageLimit;
  check("the pool covers 24 to 36 hours", cfg.feed.MIN_TIME_WINDOW_MS === 24 * HOUR && cfg.cache.maxItemAgeMs === 36 * HOUR);
  check("a run stops filling well before its deadline", maxRunMs + cfg.pipeline.metadataEnricher.fetchTimeoutMs < cfg.refresh.scheduler.taskTimeoutMs);

  const w = await world(feed(60, 12)); // 288 posts a day, two and a half days of them
  await w.cold();
  const recentPages = Math.ceil((recentWindowMs / HOUR) * 12 / limit);
  check("cold load: the recent window only", w.requests.timeline.length <= recentPages + 1 && span(w) < 8, { pages: w.requests.timeline.length, hours: span(w) });
  const first = w.items().length;
  w.reset();
  const added = await w.fill();
  check("then the rest of the day", span(w) >= 23.9 && span(w) < 30, span(w));
  check("…all of it", w.items().length === first + added && w.items().length >= 288, w.items().length);
  check("…within the page bound", w.requests.timeline.length <= maxPagesPerRun, w.requests.timeline.length);
  check("…without a request for a post twice", new Set(w.requests.scrape).size === w.requests.scrape.length);
  check("…in steps, each saved and posted", w.posted.length === Math.ceil(w.requests.timeline.length / pagesPerStep) && w.posted.every((m) => m.type === "older"));
  check("they are ordinary stories (no 'Load older' mark)", w.items().every((i) => i.backfilledAt === undefined));
  check("none is due to expire at once", w.items().every((i) => !isItemExpired(i)));
  check("saved wall = wall", (await w.deps.wallCache.load()).length === w.items().length);
  w.reset();
  check("a covered pool asks for nothing more", (await w.fill()) === 0 && w.requests.timeline.length === 0);

  // A refresh on a covered pool: one timeline page and the stats budget.
  w.timeline.push(raw(90_000, { card: "https://o1.de/x/ganz-neue-meldung", image: false, minutesAgo: 0 }));
  w.reset();
  const r = await w.refresh();
  check("a refresh adds the new story", r.newItems.length === 1 && r.backfilled === 0);
  check("a refresh on a full pool: one timeline request", w.requests.timeline.length === 1);
  check("…and at most the stats budget", w.requests.status.length <= cfg.refresh.statsUpdater.requestBudget, w.requests.status.length);

  // "Load older" goes on where the pool ends.
  w.reset();
  const older = await w.deps.refresher.loadOlder(w.items());
  check("Load older continues below the pool", older.newItems.length > 0 && older.newItems.every((i) => i.backfilledAt !== undefined && Date.now() - Date.parse(i.sourcePostCreatedAt) > 23 * HOUR));
  check("Load older keeps its own page bound", w.requests.timeline.length <= cfg.pipeline.timelineSource.olderPagesPerClick);
  check("maxPages still caps one fetch", maxPages >= recentPages);
}

{
  // A busy feed: more than one run may fetch. The next refresh goes on.
  const { maxPagesPerRun } = cfg.refresh.poolBackfill;
  const w = await world(feed(40, 40)); // 960 a day = 24 pages
  await w.cold();
  w.reset();
  await w.fill();
  check("busy feed: one run stops at its page bound", w.requests.timeline.length === maxPagesPerRun, w.requests.timeline.length);
  const reached = span(w);
  check("busy feed: not there yet", reached < 24);
  w.reset();
  await w.refresh();
  check("busy feed: the next refresh continues", span(w) > reached && w.requests.timeline.length <= 1 + maxPagesPerRun, { reached, now: span(w) });
}

{
  // The night: 10 hours without a refresh.
  const w = await world(feed(30, 12, 10_000, 10));
  await w.cold();
  await w.fill();
  const before = w.items().length;
  w.timeline.push(...feed(10, 12, 20_000));
  w.reset();
  const r = await w.refresh();
  check("in the morning: the recent stories first", r.newItems.length > 0 && r.newItems.length < 120, r.newItems.length);
  const posted = w.posted.filter((m) => m.type === "refreshed").at(-1);
  check("…posted before the rest", posted.newItems.length === r.newItems.length && w.posted.at(-1).type === "older");
  check("…then the whole night", w.items().filter((i) => /nummer-20\d\d\d$/.test(i.canonicalUrl)).length === 120, w.items().length - before);
  check("…and nothing already covered again", w.requests.timeline.every((u) => u.searchParams.get("since_id") !== null));
  w.reset();
  await w.refresh();
  check("the gap is closed", w.requests.timeline.length === 1);
}

{
  // The same night from the extension background: everything beyond the delta comes out of its small budget.
  const { requestBudget, backfillPages } = cfg.refresh.background;
  const w = await world(feed(30, 12, 10_000, 10));
  await w.cold();
  await w.fill();
  w.timeline.push(...feed(10, 40, 20_000));
  w.reset();
  const run = () => runRefreshCycle(w.deps, w.wall, { requestBudget, backfillPages });
  let r = await run();
  const delta = w.requests.timeline.filter((u) => !u.searchParams.has("max_id")).length;
  const recent = Math.ceil((cfg.pipeline.timelineSource.recentWindowMs / HOUR) * 40 / cfg.mastodon.timelinePageLimit) + 1;
  check("background: the night is continued in the same run", r.backfilled > 0 && delta === 1);
  check("background: …on at most its share of pages", w.requests.timeline.length <= recent + backfillPages, w.requests.timeline.length);
  check("background: pages and like counts share one budget", r.requests === requestBudget && w.requests.status.length === requestBudget - backfillPages, { spent: r.requests, status: w.requests.status.length });
  for (let i = 0; i < 4; i++) {
    w.reset();
    r = await run();
  }
  check("background: later runs complete the night", w.items().filter((i) => /nummer-20\d\d\d$/.test(i.canonicalUrl)).length === 400);
  check("background: covered again, the whole budget goes to like counts", w.requests.timeline.length === 1 && w.requests.status.length === requestBudget, w.requests.status.length);

  // Past the deadline while filling: the refresh stands, nothing more is written.
  w.timeline.push(...feed(10, 40, 30_000));
  const abort = new AbortController();
  const post = w.deps.channel.post;
  w.deps.channel.post = (m) => (post(m), m.type === "refreshed" && abort.abort());
  w.reset();
  let threw = false;
  await runRefreshCycle(w.deps, w.wall, { requestBudget, backfillPages, signal: abort.signal }).catch(() => (threw = true));
  check("background: a deadline during the filling keeps the refresh, not the rest", threw && w.posted.at(-1).type === "refreshed" && (await w.deps.wallCache.load()).some((i) => /nummer-30\d\d\d$/.test(i.canonicalUrl)));
}

{
  // Interrupted: what was saved stays, the next run goes on from there.
  const w = await world(feed(40, 12));
  await w.cold();
  w.reset();
  w.failTimelineAfter = 2;
  const added = await w.fill();
  check("a failing page ends the filling quietly", added > 0 && span(w) < 24);
  w.failTimelineAfter = undefined;
  w.reset();
  await w.fill();
  check("…and the next run completes it", span(w) >= 23.9 && new Set(w.items().map((i) => i.canonicalUrl)).size === w.items().length);

  // Abandoned (deadline, logout): nothing is written any more.
  const x = await world(feed(40, 12));
  await x.cold();
  const saved = (await x.deps.wallCache.load()).length;
  const abort = new AbortController();
  abort.abort();
  let threw = false;
  await fillPool(x.deps, x.wall, { signal: abort.signal }).catch(() => (threw = true));
  check("an abandoned run writes nothing", threw && (await x.deps.wallCache.load()).length === saved && x.posted.length === 0);
  let signedOut = false;
  await fillPool({ ...x.deps, stillSignedIn: async () => false }, x.wall).catch(() => (signedOut = true));
  check("signed out: nothing kept", signedOut && (await x.deps.wallCache.load()).length === saved);
}

{
  // Nothing in the last hours, news before that: found without a click.
  const w = await world(feed(6, 4, 10_000, 9));
  w.timeline.push(...Array.from({ length: 120 }, (_, i) => raw(50_000 + i, { content: "<p>Guten Morgen!</p>", image: false, minutesAgo: 241 - i * 2 })));
  await w.cold();
  check("quiet morning: the first load finds no story", w.items().length === 0);
  await w.fill();
  check("…the filling does", w.items().length === 24, w.items().length);

  // An account that follows no outlet: the empty stretch is searched once.
  const chat = await world(Array.from({ length: 400 }, (_, i) => raw(70_000 + i, { content: "<p>Hallo zusammen</p>", image: false, minutesAgo: 1 + (400 - i) * 4 })));
  await chat.cold();
  await chat.fill();
  chat.reset();
  await chat.refresh();
  await chat.refresh();
  check("no news at all: refreshes don't search the day again", chat.requests.timeline.length <= 6, chat.requests.timeline.length);

  // A short time span chosen in Settings is respected.
  const short = await world(feed(40, 12));
  await short.settings.setMinTimeWindowMs(1 * HOUR);
  await short.cold();
  short.reset();
  await short.fill();
  check("a one-hour span fills nothing further", short.requests.timeline.length === 0);
}

// ---- which counts are refreshed --------------------------------------------------

{
  const now = Date.now();
  const s = (ageMin, readAgoMin) => staleness(now - ageMin * MIN, now - readAgoMin * MIN, now);
  check("a young post's reading ages faster than an old one's", s(60, 50) > s(30 * 60, 300));
  check("among equals the older reading comes first", s(600, 60) > s(600, 50));
  check("everything has its turn", s(30 * 60, 29 * 60) > s(30 * 60, 60) && s(30 * 60, 29 * 60) > s(120, 60));
  check("a post read as it appeared is finite", Number.isFinite(s(10, 10)) && Number.isFinite(staleness(NaN, now, now)));
}

// ---- popularity when nearly every count is 0 or 1 ---------------------------------

{
  const ranker = new Ranker(cfg.ranking);
  const e = (favourites, reblogs = 0) => ({ favourites, reblogs });
  const x = (n, r = 0) => ranker.logEngagement(e(n, r));
  const snap = (buffers) => new BaselineSnapshot(Object.fromEntries(Object.entries(buffers).map(([d, v]) => [d, { u: v.map((_, i) => String(i)), x: v }])));
  const inside = (p) => Number.isFinite(p) && p > 0 && p < 1;

  const zeros = snap({ "a.de": Array(50).fill(0), "b.de": Array(50).fill(0) });
  check("all zero: a defined, neutral popularity", ranker.popularity(zeros, "a.de", e(0)) === 0.5);
  check("all zero: the first favourite stands out, moderately", ranker.popularity(zeros, "a.de", e(1)) > 0.5 && ranker.popularity(zeros, "a.de", e(1)) < 0.9);
  check("all zero: a viral post stays inside (0,1]", ranker.popularity(zeros, "a.de", e(5000, 5000)) <= 1 && Number.isFinite(ranker.popularity(zeros, "a.de", e(5000, 5000))));
  check("all zero: an unknown outlet is judged by the pool", ranker.popularity(zeros, "neu.de", e(0)) === 0.5);

  const sparse = snap({ "a.de": [...Array(45).fill(0), ...Array(5).fill(x(1))], "b.de": [0], "c.de": [x(1)] });
  const steps = [0, 1, 2, 5, 20].map((n) => ranker.popularity(sparse, "a.de", e(n)));
  check("mostly 0–1: every value inside (0,1)", steps.every(inside), steps);
  check("mostly 0–1: more engagement is more popular", steps.every((p, i) => i === 0 || p > steps[i - 1]), steps);
  check("mostly 0–1: a boost counts more than a favourite", ranker.popularity(sparse, "a.de", e(0, 1)) > ranker.popularity(sparse, "a.de", e(1, 0)));
  check("one sample: no variance, no division by zero", inside(ranker.popularity(snap({ "b.de": [0] }), "b.de", e(3))) && inside(ranker.popularity(snap({ "c.de": [x(1)] }), "c.de", e(0))));

  // The same stories seen from a large and a small server: the order holds.
  const large = [120, 80, 30, 9, 3, 1, 0].map((n) => ({ n, p: 0 }));
  const small = large.map(({ n }) => Math.floor(n / 25));
  const L = snap({ "a.de": large.map(({ n }) => x(n)) });
  const M = snap({ "a.de": small.map((n) => x(n)) });
  const pl = large.map(({ n }) => ranker.popularity(L, "a.de", e(n)));
  const ps = small.map((n) => ranker.popularity(M, "a.de", e(n)));
  check("small server: never in the opposite order", ps.every((p, i) => i === 0 || p <= ps[i - 1]) && pl.every((p, i) => i === 0 || p < pl[i - 1]));

  // Equal scores: newest first, always the same way.
  const item = (i) => ({ score: 0.5, sourcePostCreatedAt: new Date(1_700_000_000_000 + i * MIN).toISOString() });
  const sorted = [3, 1, 2].map(item).sort(byRank).map((i) => i.sourcePostCreatedAt);
  check("a wall of equal scores is ordered by recency", sorted.join() === [3, 2, 1].map((i) => item(i).sourcePostCreatedAt).join());

  // Through the real pipeline and updater with nothing but zeros.
  const w = await world(feed(3, 10));
  await w.cold();
  await w.refresh();
  await w.refresh();
  check("zeros end to end: scores are numbers", w.items().every((i) => Number.isFinite(i.score) && inside(i.popularity)));
  const base = await new OutletBaselineStore(w.storage).snapshot();
  check("zeros end to end: a flat baseline", base.pooled().mean === 0 && base.pooled().variance === 0);
}

// ---- report ------------------------------------------------------------------

if (failures.length) {
  console.error(`supply tests: ${failures.length} FAILED, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`supply tests: ${passed} checks passed`);

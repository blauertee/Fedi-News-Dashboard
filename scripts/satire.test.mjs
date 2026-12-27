/**
 * Invented news must never pass for real ones (docs/ARCHITECTURE.md, "Satire"): the shipped data and
 * the rules it is built by, who overrides whom, and what becomes of a satire outlet nobody has
 * marked — through the real pipeline and the real composer. Runs in Node against public/dist, no
 * network (`npm test` builds first).
 */
import { readFileSync } from "node:fs";
import { ownDomain, isDescribedAsSatire, satireFile, HOST_FROM } from "./dev/topics/satire.rules.mjs";
import { MiniDOMParser } from "./minidom.mjs";

const B = "../public/dist";
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
globalThis.__APP_CONFIG__ = JSON.parse(read("public/config.json"));
globalThis.__APP_TOPICS__ = read("public/topics/topics.txt");
const FILE = (globalThis.__APP_SATIRE__ = read("public/topics/satire.txt"));
globalThis.DOMParser = MiniDOMParser;
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 7;
const { loadConfig, getConfig } = await import(`${B}/config/Config.js`);
await loadConfig();
const { parseSatire, shippedSatire } = await import(`${B}/sources/satireData.js`);
const kindsOfSite = await import(`${B}/sources/sourceKind.js`);
const { normalizeOutletId, matchesOutlet } = await import(`${B}/pipeline/outletIdentity.js`);
const { SatireSources, loadOutletLists } = await import(`${B}/app/OutletListStore.js`);
const { applyOutletLists, isSatire } = await import(`${B}/pipeline/stages/StoryClassifier.js`);
const { flagStory } = await import(`${B}/pipeline/stages/StoryFlagger.js`);
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);
const { SettingsStore } = await import(`${B}/app/SettingsStore.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { FeedRefresher } = await import(`${B}/app/FeedRefresher.js`);
const { ProfileTransfer } = await import(`${B}/app/ProfileTransfer.js`);
const { loadStoryGate, recognisedOutlets } = await import(`${B}/app/loadStoryGate.js`);
const { SourceBook } = await import(`${B}/sources/SourceBook.js`);
const E = await import(`${B}/ui/editionLogic.js`);

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)?.slice(0, 400)}`);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const HOUR = 3_600_000;

function memStorage() {
  const m = new Map();
  const key = (t, k) => `${t}|${k}`;
  return new StorageFacade({
    get: async (t, k) => structuredClone(m.get(key(t, k)) ?? null),
    set: async (t, k, v) => void m.set(key(t, k), structuredClone(v)),
    delete: async (t, k) => void m.delete(key(t, k)),
    list: async (t, p = "") => [...m.keys()].filter((k) => k.startsWith(key(t, p))).map((k) => k.slice(t.length + 1)),
    replaceProfile: async (entries) => { for (const [k, v] of entries) m.set(key("PROFILE", k), structuredClone(v)); },
  });
}

// ---- the data --------------------------------------------------------------------------------

const entries = parseSatire(FILE);
const ids = await shippedSatire();
{
  check("the file is what the build script writes, byte for byte", satireFile(entries.map((e) => [e.wikidataId.slice(1), e.domains, e.accounts, e.name])) === FILE);
  check("…in the order of the numbers, each once", entries.every((e, i) => i === 0 || +e.wikidataId.slice(1) > +entries[i - 1].wikidataId.slice(1)));
  check("…with its source and licence", /Wikidata \(CC0\)/.test(FILE));
  check("every domain and account is written as the lists write them", [...ids].every((id) => normalizeOutletId(id) === id), [...ids].filter((id) => normalizeOutletId(id) !== id));
  check("a damaged file is an error, no half list", ["x\ty.example\t\tY", "1\t\t\tY", "1\ty.example\t\tY\tz"].every((line) => { try { parseSatire(line); return false; } catch { return true; } }));
  // Whom one meets. If one is missing after a new build, Wikidata has changed: look there before anything else.
  for (const id of ["der-postillon.com", "derpostillon@mastodon.social", "titanic-magazin.de", "dietagespresse.com", "theonion.com", "legorafi.fr", "lercio.it", "waterfordwhispersnews.com"]) check(`${id} is in it`, ids.has(id));

  const isIn = (domain) => matchesOutlet({ domain, accounts: [] }, ids);
  const { noNewsHosts, carrierHosts, hostingHosts } = getConfig().pipeline.sources;
  const hosts = [...Object.values(noNewsHosts).flat(), ...carrierHosts, ...hostingHosts, "gallica.bnf.fr", "retro.seals.ch", "digi.ub.uni-heidelberg.de", "uni-hd.de", "zdf.de", "ndr.de", "8m.com", "mediaset.it"];
  check("no host of many is satire", !hosts.some(isIn), hosts.filter(isIn));
  const articles = JSON.parse(read("scripts/fixtures/supply/articles.json"));
  const clusters = read("scripts/fixtures/cluster/headlines.json").match(/https?:\/\/[^/"]+/g) ?? [];
  const news = [...new Set([...articles.map((a) => a.url), ...clusters].map((u) => new URL(u).hostname.replace(/^www\./, "")))];
  check("no real outlet of the labelled stories is", news.length > 25 && !news.some(isIn), news.filter(isIn));
}

// ---- the rules it is built by ----------------------------------------------------------------------

{
  const kinds = { ...kindsOfSite, normalizeOutletId, hostingHosts: getConfig().pipeline.sources.hostingHosts };
  const own = (url, others = 0) => ownDomain(url, kinds, () => others);
  for (const [url, site] of [["https://www.der-postillon.com/", "der-postillon.com"], ["http://thedailymash.co.uk", "thedailymash.co.uk"], ["https://witz.example/de/", "witz.example"], ["https://witz.example/index.html", "witz.example"], ["https://witz.blogspot.com/", "witz.blogspot.com"]]) check(`its own: ${url}`, own(url).site === site, own(url));
  for (const url of ["https://gallica.bnf.fr/ark:/12148/cb344530789/date", "http://retro.seals.ch/digbib/vollist?UID=neb-001", "https://digi.ub.uni-heidelberg.de/diglit/sifflet", "https://www.zdf.de/comedy/heute-show", "https://t.me/witz", "https://blogspot.com/", "https://web.archive.org/", "https://www.youtube.com/", "nonsense"]) check(`never a whole host: ${url}`, own(url).site === undefined && own(url).why, own(url));
  check("a name below a host stands for itself only", own("http://anstalt.zdf.de/", 99).site === "anstalt.zdf.de");
  check("a domain that others publish on is a host", own("https://viele.example/", HOST_FROM).site === undefined && own("https://viele.example/", HOST_FROM - 1).site === "viele.example");
  for (const yes of ["Irish satire news website", "satirical South African tabloid founded 1993", "deutschsprachiges Satire-Onlinemagazin", "kanadische Satirezeitung", "satirical, online news source", "South African political satire program"]) check(`described as satire: ${yes}`, isDescribedAsSatire(yes));
  for (const no of ["Indian media watchdog that provides media critique, reportage and satirical commentary.", "deutsche Tageszeitung", "newspaper in Satiri", "former weblog satirizing RateMyProfessors.com"]) check(`not: ${no}`, !isDescribedAsSatire(no));
}

// ---- who overrides whom ---------------------------------------------------------------------------------

const story = (domain, accts = [], over = {}) => ({ outletDomain: domain, sharers: Object.fromEntries(accts.map((acct, i) => [String(i), { acct }])), ...over });
{
  const storage = memStorage();
  const sources = new SatireSources(storage);
  const says = async (item, book) => isSatire(item, await loadOutletLists(storage), book);
  check("nobody has said anything: the data knows the site, and the account", (await says(story("der-postillon.com"))) === true && (await says(story("social.example", ["derpostillon@mastodon.social"]))) === true);
  check("…and nothing of a newspaper", (await says(story("zeitung.example", ["zeitung@social.example"]))) === undefined);
  await sources.say(["zeitung.example"], []);
  check("marked by hand: satire", (await says(story("zeitung.example"))) === true);
  await sources.say([], ["der-postillon.com"]);
  check("\"no satire\" goes before the data, for the account's posts to the site, too", (await says(story("der-postillon.com", ["derpostillon@mastodon.social"]))) === false);
  check("…before the rubric of its page", flagStory({ url: "https://der-postillon.com/satire/x-y", title: "X", satireOutlet: false })?.satire === undefined && flagStory({ url: "https://der-postillon.com/satire/x-y", title: "X" })?.satire === true);
  check("…and before the catalogue", await (async () => {
    await storage.set("CACHE", "discover:wikidata:de:de", { at: 0, value: [{ acct: "derpostillon@mastodon.social", name: "Der Postillon", website: "https://www.der-postillon.com/", satire: true, kind: "outlet" }] }, 2);
    return (await says(story("der-postillon.com"))) === false;
  })());
  const file = await new ProfileTransfer(storage).exportFile();
  const other = memStorage();
  await new ProfileTransfer(other).apply(new ProfileTransfer(other).parse(file.text).plan);
  const moved = await loadOutletLists(other);
  check("both words move with the settings file", isSatire(story("der-postillon.com"), moved) === false && isSatire(story("zeitung.example"), moved) === true);
  await sources.say(["der-postillon.com"], ["zeitung.example"]);
  check("taken back, both ways", (await says(story("der-postillon.com"))) === true && (await says(story("zeitung.example"))) === false);

  // Stories that are here already.
  const lists = await loadOutletLists(storage);
  const joke = story("der-postillon.com", [], { flags: { opinion: true } }), real = story("zeitung.example", [], { flags: { satire: true } });
  applyOutletLists(joke, lists);
  applyOutletLists(real, lists);
  check("a story in the pool gets the mark, or loses it", joke.flags.satire === true && joke.flags.opinion === true && real.flags === undefined, [joke, real]);

  // Somebody's joke account passes on what a newspaper wrote.
  const at = Date.now(), book = SourceBook.empty(at);
  const post = (acct, displayName, site, i) => ({ account: { id: acct, acct, displayName, url: "", followersCount: 0, sites: [site] }, card: { url: `https://${site}/a/artikel-${i}` }, content: "", createdAt: new Date(at).toISOString(), hashtags: [], mediaAttachments: [] });
  for (let i = 0; i < 4; i++) { book.posted(post("bote@social.example", "Der Bote", "bote.example", i)); book.posted(post("lach@social.example", "Le Gorafi", "legorafi.fr", i)); }
  check("a newspaper's article stays one, whoever passes it on", (await says(story("bote.example", ["bote@social.example", "derpostillon@mastodon.social"]), book)) === undefined);
  check("an account that speaks for a satire site is one, also where the data has only the site", (await says(story("social.example", ["lach@social.example"]), book)) === true);
}

// ---- nobody has marked anything: from the timeline to the page ------------------------------------------------

{
  const NOW = Date.now();
  const storage = memStorage();
  await storage.set("SECRET", "accessToken", "x", 1);
  let id = 5000;
  /** `loved`: as satire is, more than anything else in the timeline. */
  const status = (acct, name, url, title, { ageH, loved = false }) => ({
    id: String(--id), uri: `https://x/${id}`, url: `https://home.example/@${acct}/${id}`, created_at: new Date(NOW - ageH * HOUR).toISOString(), content: `<p>${title}</p>`,
    favourites_count: loved ? 900 : 3, reblogs_count: loved ? 500 : 1, reblog: null, media_attachments: [], tags: [{ name: "politik" }], language: "de",
    account: { id: acct, acct, display_name: name, url: "", followers_count: 1000, note: "Ehrliche Nachrichten - unabhängig, schnell, seit 1845", fields: [{ value: `<a href="${new URL(url).origin}/" rel="me">x</a>` }] },
    card: { type: "link", url, title, description: "", image: "https://pictures.example/p.jpg", provider_name: "Blogger" },
  });
  const papers = ["Bote", "Kurier", "Tagblatt", "Rundblick", "Morgenpost", "Echo"];
  const rubrics = ["Politik/Inland", "Wirtschaft", "Kultur", "Wissen", "Politik/Ausland"];
  const posts = [];
  for (let i = 0; i < 30; i++) { const p = papers[i % 6].toLowerCase(); posts.push([0.6 + i * 0.3, status(`${p}@social.example`, papers[i % 6], `https://${p}.example/news/meldung-${i}-aus-der-stadt`, `Wort${i}a Wort${i}b Wort${i}c beschlossen`, { ageH: 0.6 + i * 0.3 })]); }
  const jokes = ["Regierung schafft Montage ab", "Bahn meldet pünktlichen Zug", "Forscher finden Ende des Regenbogens", "Kunde liest Geschäftsbedingungen", "Kunst entpuppt sich als Heizung"];
  jokes.forEach((title, i) => posts.push([0.2 + i * 0.5, status("derpostillon@mastodon.social", "Der Postillon 📯", `https://www.der-postillon.com/2026/12/meldung-${i}.html`, title, { ageH: 0.2 + i * 0.5, loved: true })]));
  posts.push([1, status("titanic@die-partei.social", "TITANIC", "https://www.titanic-magazin.de/news/kanzler-verloren-1234/", "Kanzler verloren gegangen", { ageH: 1, loved: true })]);
  posts.sort((a, b) => a[0] - b[0]);
  posts.forEach(([, s], i) => (s.id = String(9000 - i)));
  const timeline = posts.map(([, s]) => s);
  // Its pages say what a newspaper's say.
  const page = (url) => { const s = timeline.find((x) => x.card.url === url); if (!s) return null; const i = timeline.indexOf(s); return `<html lang="de"><head><script type="application/ld+json">${JSON.stringify({ "@type": "NewsArticle", headline: s.card.title, datePublished: s.created_at, articleSection: rubrics[i % 5], publisher: { "@type": "Organization", name: "Blogger" } })}</script></head><body></body></html>`; };
  const answer = (code, body, url) => ({ finalUrl: url, status: code, ok: code < 300, headers: {}, text: async () => body, json: async () => JSON.parse(body) });
  const net = new NetFacade({ async request({ url }) {
    const u = new URL(url);
    if (u.host !== "home.example") { const html = page(url); return html ? answer(200, html, url) : answer(503, "", url); }
    const max = u.searchParams.get("max_id");
    return answer(200, JSON.stringify(u.pathname.includes("/timelines/") ? timeline.filter((s) => !max || +s.id < +max).slice(0, 40) : []), url);
  } }, storage, { apiConcurrency: 4, scrapeConcurrency: 8, scrapePerHost: 4, userAgent: "x", apiTimeoutMs: 5000, deadlineGraceMs: 500 });
  const settings = new SettingsStore(storage);
  await settings.load();
  const refresher = new FeedRefresher({ net, storage }, settings, new TopicStore(storage), "home.example");
  const pool = [];
  for await (const e of refresher.stream({ delta: false })) if (e.type === "settled" && e.item) pool.push(e.item);
  const funny = (i) => /der-postillon\.com|titanic-magazin\.de/.test(i.canonicalUrl ?? i.leadUrl ?? i);
  check("the timeline is read: the papers' stories and six inventions", pool.length === 36 && pool.filter(funny).length === 6, pool.length);
  check("each invention is called satire, and nothing else is", pool.every((i) => (i.flags?.satire === true) === funny(i)), pool.filter((i) => (i.flags?.satire === true) !== funny(i)).map((i) => i.canonicalUrl));
  check("its site opens no door for strangers' stories either", ![...(await recognisedOutlets(storage))].some(funny));

  const gate = await loadStoryGate(storage);
  const ctx = { now: NOW, standingOf: (i) => gate.standingOf(i) };
  const composed = E.compose(pool, null, ctx);
  const where = (edition) => edition.blocks.flatMap((b) => [...b.stories, ...b.overflow, ...b.rest].filter(funny).map(() => b.kind));
  check("on the page they are under \"More news\" only", where(composed).length > 0 && where(composed).every((k) => k === "more"), where(composed));
  check("…no large picture, no overview", composed.lead !== null && !funny(composed.lead) && composed.blocks.every((b) => !b.lead || !funny(b.lead)));
  // The control: as it was without the data.
  const blind = E.compose(pool.map((i) => { const { flags: _, ...rest } = i; return rest; }), null, ctx);
  check("(control) unrecognised they would lead", funny(blind.lead ?? "") || where(blind).includes("briefing"), where(blind));

  // Whatever the pool is like.
  const only = E.compose(pool.filter(funny), null, ctx);
  check("nothing but satire: still no overview and no lead", only.lead === null && only.blocks.every((b) => b.kind === "more"), only.blocks.map((b) => b.kind));
  const few = E.compose([...pool.filter(funny), ...pool.filter((i) => !funny(i)).slice(0, 2)], null, ctx);
  check("two real stories beside it: none slips in to fill up", where(few).every((k) => k === "more") && !funny(few.lead ?? ""), where(few));
  const clip = pool.map((i) => (funny(i) ? { ...i, kind: "video", video: { kind: "file", src: "https://v.example/a.mp4", poster: null } } : i));
  check("its videos are not among the videos", where(E.compose(clip, null, ctx)).every((k) => k === "more"));
  const joke = pool.find(funny), [a, b] = pool.filter((i) => !funny(i));
  const cluster = () => [{ leadUrl: a.canonicalUrl, memberUrls: [joke.canonicalUrl, b.canonicalUrl] }];
  const trace = E.newTrace();
  const event = E.compose(pool, null, { ...ctx, cluster }, trace);
  const told = trace.stories.find((s) => s.story.leadUrl === a.canonicalUrl);
  check("a joke about an event is none of its reports: no \"Also in …\", no coverage", same(told.story.memberUrls, [b.canonicalUrl]) && told.by.importance.terms.find((t) => t.key === "coverage").with.count.count === 2, told.story);
  check("…and stands for itself", event.blocks.flatMap((x) => [...x.stories, ...x.overflow, ...x.rest]).some((s) => s.leadUrl === joke.canonicalUrl) || trace.omitted.has(joke.canonicalUrl));
  check("an update of nothing but jokes is none", E.qualifyingCount(pool, { ...composed, known: composed.known.filter((k) => !new Set(E.compose(pool.filter(funny), null, ctx).known).has(k)) }, ctx) === 0);
}

// ---- marked after the stories had come -----------------------------------------------------------

{
  // Another tab, or the pool as it was saved before: nobody has told these stories of the mark.
  const { EditionDesk } = await import(`${B}/app/EditionDesk.js`);
  const { EditionStore } = await import(`${B}/app/EditionStore.js`);
  const { NewsPool } = await import(`${B}/app/NewsPool.js`);
  const { PageGate } = await import(`${B}/app/loadStoryGate.js`);
  const { StoryLanguageStore } = await import(`${B}/app/StoryLanguageStore.js`);
  const saved = (over) => Array.from({ length: 12 }, (_, i) => {
    const outletDomain = i < 3 ? "scherzblatt.example" : `blatt${i % 5}.example`;
    return { canonicalUrl: `https://${outletDomain}/a-${i}`, postUrl: null, sharers: { [`p${i}`]: { favourites: 1, reblogs: 0, at: 0, acct: `red@${outletDomain}`, followed: true } }, sourcePostCreatedAt: new Date(Date.now() - i * HOUR / 4).toISOString(), kind: "article", title: `Wort${i}a Wort${i}b Wort${i}c`, description: "", imageUrl: "https://p.example/p.jpg", outletDomain, tags: [], topics: [], engagement: { favourites: 1, reblogs: 0 }, popularity: 0.9 - i / 20, score: 0.9 - i / 20, interestSignal: 0, gatingTopic: null, read: false, section: "world", filed: { section: "world" }, lang: "de", claim: "news", ...(i < 3 ? over : {}) };
  });
  const storage = memStorage(), sources = new SatireSources(storage);
  const compose = (items) => new EditionDesk({ storage, pool: new NewsPool(items), editions: new EditionStore(memStorage()), history: { list: async () => [] }, steering: { load: async () => {}, excludes: () => false }, languages: new StoryLanguageStore(storage), sources: new PageGate(storage) }).compose(null);
  const jokes = ({ page }) => page.blocks.flatMap((b) => b.stories.filter((s) => s.outletDomain === "scherzblatt.example").map((s) => `${b.kind}${s.flags?.satire ? " satire" : ""}`));
  const before = jokes(await compose(saved({})));
  check("(control) unmarked they are on the overview", before.includes("briefing"), before);
  await sources.say(["scherzblatt.example"], []);
  const marked = jokes(await compose(saved({})));
  check("marked: the next edition knows, whichever tab makes it and before any refresh", marked.length > 0 && marked.every((x) => x === "more satire"), marked);
  await sources.say([], ["scherzblatt.example"]);
  const none = jokes(await compose(saved({ flags: { satire: true } })));
  check("the mark taken off: the same", none.includes("briefing") && none.every((x) => !x.includes("satire")), none);
}

console.log(failures.length === 0 ? `satire tests: ${passed} checks passed` : `satire tests: ${failures.length} FAILED, ${passed} passed`);
for (const f of failures) console.log(`  ✗ ${f}`);
process.exit(failures.length === 0 ? 0 : 1);

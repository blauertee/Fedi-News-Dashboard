/**
 * What the browser checks of the front page share: a made-up news pool that fills
 * every kind of view, a fake Mastodon server, a page clock that can be set, and
 * the script that seeds a signed-in profile through the dev debug hook.
 */
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

export const INSTANCE = "social.invalid";
export const HOUR = 3_600_000;
export const MINUTE = 60_000;
/** A topic tree as learning leaves it: two topics set by hand, some learned, most of them just seen. */
export const TOPICS = Object.fromEntries([
  ["Wissenschaft", 1, true], ["Promis", -1, true], ["Raumfahrt", 0.7], ["Klimawandel", 0.45], ["Kommunalpolitik", 0.3], ["Fußball-Bundesliga", -0.35], ["Künstliche Intelligenz", 0.25], ["Museum", 0.2],
  ["Bundestagswahl", 0], ["Verkehr", 0], ["Gesundheitspolitik und Pflegeversicherung", 0], ["Theater", 0], ["Wetter", 0], ["Börse", 0],
].map(([label, interest, locked = false], i) => [label.toLowerCase(), { id: label.toLowerCase(), label, parents: [], children: [], df: 40 - i, interest, locked }]));

/** Storage revisions the seeds write with (src/app/*Store.ts, platform/storage/keys.ts). */
export const REV = { wallItems: 17, weather: 3, lastFetchAt: 1, edition: 9, pastEditions: 8, editionExplanations: 8, lastSeenAt: 1, readHistory: 1, dismissed: 2, olderCursor: 3, progressiveKnobs: 2, hashtagFollow: 1, hashtagEvidence: 1, hashtagPool: 2, sourceBook: 3, cooccurrence: 4 };

const SECTIONS = ["national", "world", "region", "business", "science", "culture", "sports"];
/** The region the made-up user lives in, and what is known of its places. */
export const REGION = { place: "Alpbach", name: "Tirol", country: "DE", id: 2763586 };
const REGION_AT = 1_000_000;
export const regionPlaces = (now) => ({ subject: String(REGION.id), value: { region: 42880, names: [["Tirol", 42880, 0], ["Alpbach", 660585, 0]] }, fetchedAt: REGION_AT, triedAt: now, failed: false });
/** What a story says of its section (`NewsItem.filed`, `near`), so that it ends up under `section`. */
export const filedUnder = (section) => (section === "region" ? { near: { stamp: `${REGION.id}@${REGION_AT}`, by: "title", place: "Alpbach", sure: true } } : { near: { stamp: `${REGION.id}@${REGION_AT}` }, ...(section ? { filed: { section } } : {}) });
const OUTLETS = ["Morgenblatt", "Radio Nord", "Weltspiegel", "Stadtanzeiger", "Tagblatt", "Funkhaus", "Rundschau", "Abendpost", "Wochenschau", "Landbote"];
const SYLLABLES = ["bra", "kel", "mo", "tis", "lun", "ger", "fa", "rod", "wen", "ski", "pal", "dor", "him", "zec", "vul"];
/** The `k`-th made-up name belonging to story `i`: every story has its own, so none are taken for the same event. */
export function name(i, k) {
  let n = Number(i) * 7 + k * 1009 + 31;
  let out = "";
  for (let s = 0; s < 4; s++, n = Math.floor(n / 15)) out += SYLLABLES[(n + s * 4) % 15];
  return out[0].toUpperCase() + out.slice(1);
}
const WORDS = ["Bahnhof", "Brücke", "Museum", "Haushalt", "Hafen", "Wetter", "Theater", "Schule", "Forschung", "Markt", "Verkehr", "Energie"];

/** One item. Headlines and teasers are all different, so nothing is grouped by accident. */
export function item(i, over = {}, now = Date.now()) {
  const { ageMin = 5 + i * 7, ...rest } = over;
  const o = i % OUTLETS.length;
  const outletDomain = `outlet${o}.example`;
  const section = "section" in rest ? rest.section : SECTIONS[i % SECTIONS.length];
  return {
    canonicalUrl: `https://${outletDomain}/story-${i}`,
    postUrl: `https://${INSTANCE}/@o${o}/${5000 + i}`,
    sharers: { [String(5000 + i)]: { favourites: i % 7, reblogs: 1, at: now, acct: `o${o}@${INSTANCE}`, followed: true } },
    sourcePostCreatedAt: new Date(now - ageMin * MINUTE).toISOString(),
    kind: "article",
    title: `Meldung ${i}: ${WORDS[i % WORDS.length]} in ${name(i, 0)} wird nach ${name(i, 1)} verlegt`,
    description: `${name(i, 2)} und ${name(i, 3)} haben sich geeinigt. Was das für ${name(i, 4)} bedeutet, steht erst im Frühjahr fest.`,
    imageUrl: `https://pictures.example/${i}.png`,
    outletDomain,
    outletName: OUTLETS[o],
    tags: [], topics: [`topic${i % 5}`],
    engagement: { favourites: i % 7, reblogs: 1 },
    popularity: 0.9 - (i % 40) / 60, score: 0.9 - (i % 40) / 60,
    interestSignal: 0, gatingTopic: null, read: false,
    claim: "news",
    ...rest,
    section,
    ...filedUnder(section),
  };
}

/** A pool for a full edition: every section, four videos, a few stories without a section, one event in three outlets. */
export function pool(count = 60, now = Date.now()) {
  const items = Array.from({ length: count }, (_, i) => item(i, i % 13 === 12 ? { section: undefined } : {}, now));
  for (const [k, i] of [3, 10, 18, 26].entries()) {
    if (!items[i]) continue;
    Object.assign(items[i], { kind: "video", video: { kind: "file", src: `https://pictures.example/clip${i}.mp4`, poster: null, width: 640, height: 360, durationSec: 60 + 75 * k, provider: "", rule: "file" } });
  }
  const event = ["Schwerer Sturm reißt Leuchtturm auf Helgoland um", "Sturm auf Helgoland: Leuchtturm umgerissen", "Leuchtturm von Helgoland im Sturm umgerissen"];
  const teaser = "Ein schwerer Sturm hat in der Nacht den alten Leuchtturm auf Helgoland umgerissen. Verletzt wurde niemand.";
  event.forEach((title, k) => {
    if (items[k + 1]) Object.assign(items[k + 1], { title, description: teaser, section: "national", ...filedUnder("national"), popularity: 0.95, score: 0.95 });
  });
  return items;
}

/**
 * A pool with as many tabs as there can be: six subjects, home, the world and the region; two more subjects with fewer stories;
 * some without any; videos. `more`: that many further stories of home news, for a long rest behind its line.
 */
export function manyTabs(now = Date.now(), more = 0) {
  const subjects = ["business", "technology", "science", "health", "culture", "sports"];
  const kinds = ["national", "world", "region", ...subjects, "national", "world", ...subjects, "Religion", undefined];
  const { video } = pool(4, now)[3];
  return [
    ...Array.from({ length: 150 }, (_, i) => item(i, { section: kinds[i % kinds.length], outletDomain: `outlet${i % 25}.example`, ageMin: 5 + i * 2, ...(i % 40 === 7 ? { kind: "video", video } : {}) }, now)),
    ...Array.from({ length: more }, (_, k) => item(150 + k, { section: "national", outletDomain: `outlet${k % 25}.example`, ageMin: 310 + k * 3 }, now)),
  ];
}

/** What makes a page's data a newsroom's (src/sources/pageClaim.ts); it came out with the first of `posts` that links it. */
function published(url, posts) {
  const post = posts.findLast((s) => (s.reblog ?? s).card?.url === url);
  return { datePublished: post?.created_at ?? "2026-12-25T09:00:00Z", publisher: { "@type": "Organization", name: "Paper" } };
}
const freshTitle = (id) => `Fresh story ${id}: ${name(id, 0)} moves to ${name(id, 1)}`;

/** A raw post as the server sends it, linking an article on news.example. */
export function rawStatus(id, minutesAgo, now = Date.now()) {
  return {
    id: String(id), uri: `https://${INSTANCE}/s/${id}`, url: `https://${INSTANCE}/@a/${id}`,
    created_at: new Date(now - minutesAgo * MINUTE).toISOString(), content: "<p>post</p>", favourites_count: 3, reblogs_count: 1,
    card: { type: "link", url: `https://news${id % 9}.example/s/${id}`, title: freshTitle(id), description: `${name(id, 2)} and ${name(id, 3)} have agreed on ${name(id, 4)}.`, image: `https://pictures.example/${id}.png`, provider_name: `Paper ${id % 9}` },
    tags: [{ name: "politics" }], reblog: null, media_attachments: [],
    account: { id: "1", acct: "a", display_name: "", url: "", followers_count: 0 },
  };
}

const SENTENCES = {
  de: [
    (a, b) => [`Stadtrat in ${a} beschließt neuen Haushalt für die Schulen`, `Nach langer Beratung haben sich die Parteien geeinigt. Was das für ${b} bedeutet, steht erst im Frühjahr fest.`],
    (a, b) => [`Forscher aus ${a} finden Spuren einer alten Siedlung`, `Die Mauern liegen nur einen Meter unter der Erde. In ${b} sollen sie im Sommer gezeigt werden.`],
    (a, b) => [`Warum die Brücke bei ${a} noch immer gesperrt ist`, `Seit einem Jahr wird gebaut, und niemand weiß, wann der Verkehr nach ${b} wieder rollt.`],
  ],
  en: [
    (a, b) => [`City council in ${a} approves a new budget for schools`, `After a long debate the parties have reached an agreement. What it means for ${b} will only be known in spring.`],
    (a, b) => [`Researchers from ${a} find traces of an old settlement`, `The walls are just one metre below the ground. They will be shown in ${b} next summer.`],
  ],
  fr: [(a, b) => [`Le conseil municipal de ${a} adopte un nouveau budget pour les écoles`, `Après de longues discussions, les partis se sont mis d’accord. Les conséquences pour ${b} seront connues au printemps.`]],
};
/** Headline and teaser of story `id` on `${lang}.press.example`: real sentences around made-up names. */
export const sentences = (lang, id) => SENTENCES[lang][id % SENTENCES[lang].length](name(id, 0), name(id, 1));

/** A raw post linking such a story; `boost`: shared by somebody who writes German, as the timeline has it then. */
export function pressStatus(lang, id, minutesAgo, { boost = false, now = Date.now(), ...over } = {}) {
  const s = rawStatus(id, minutesAgo, now);
  const [title, description] = sentences(lang, id);
  Object.assign(s, { language: lang, card: { ...s.card, url: `https://o${id % 7}.${lang}.press.example/s/${id}`, title, description, provider_name: `${{ de: "Bote", en: "Gazette", fr: "Journal" }[lang]} ${id % 7}`, language: lang }, ...over });
  // The timeline is ordered by the entry's id, which is the boost's own.
  return boost ? { ...s, uri: `https://${INSTANCE}/b/${id}`, card: null, content: "", language: "de", reblog: { ...s, id: String(id + 100_000) } } : s;
}

/** A plain grey PNG, wide enough to count as a picture (`ui.story.minPictureWidthPx`). */
function picture(width = 320, height = 180) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8; // bits per pixel, grey
  const rows = Buffer.alloc((width + 1) * height, 0xb8);
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}
function crc(data) {
  let c = ~0;
  for (const b of data) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}
const PICTURE = picture();

/** Two seconds of silence as a WAV file: every browser plays it in a `<video>`, which is all the player's logic needs. */
function clip(seconds = 2, rate = 8000) {
  const data = Buffer.alloc(seconds * rate, 0x80);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // mono
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate, 28);
  head.writeUInt16LE(1, 32);
  head.writeUInt16LE(8, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]).toString("base64");
}
const CLIP = clip();

/** What is stored about followed hashtags once it is switched on for the account "1" (src/hashtags/state.ts). */
export const hashtagState = (more = {}) => ({ enabled: true, accountId: "1", signedOut: false, tags: [], manual: [], cooldown: {}, never: [], topics: {}, notice: null, nextEvalAt: 0, lastFollowAt: 0, problem: null, orphans: [], ...more });
export const managedTag = (name, now, more = {}) => ({ tag: name.toLowerCase(), name, since: now - 30 * 24 * HOUR, reason: { shown: 15, opened: 12, days: 21 }, status: "following", storiesPerDay: 1, weak: 0, ...more });

/**
 * Weeks of reading by somebody who cares about `topic`, the topic counts of their
 * sources, which write it as #`tag`, and what is known about the outlets they bring:
 * { key: [value, revision] }.
 */
export function weeksOfReading({ topic, tag, now, days = 60 }) {
  const DAY = 24 * HOUR;
  const log = [];
  for (let d = days; d > 0; d--) {
    for (let i = 0; i < 20; i++) {
      const zone = i === 0 ? "lead" : i < 7 ? "top" : i === 7 || i === 14 ? "sectionLead" : "row";
      const loved = i === 9 && d % 2 === 0;
      const at = now - d * DAY + i * 1000;
      const open = loved ? d % 6 !== 0 : (d * 7 + i * 3) % 23 === 0;
      log.push({ id: `${d}-${i}`, at, zone, outlet: `outlet${(d + i) % 10}.example`, topics: [loved ? topic : `topic${(d * 5 + i) % 60}`], ...(open ? { opened: at + 500 } : {}) });
    }
  }
  const counts = { n: 1000, df: { [topic]: 12 }, outlets: {}, languages: {}, by: { [topic]: { "outlet1.example": 5, "outlet2.example": 4, "outlet3.example": 3 } }, spelled: { [topic]: { [topic]: 12 } }, hashtags: { [topic]: { [tag]: 9 } }, day: Math.floor(now / DAY) };
  for (let i = 0; i < 60; i++) Object.assign(counts.df, { [`topic${i}`]: 10 });
  const today = Math.floor(now / DAY);
  const site = { at: now, news: 3, article: 0, page: 0, stories: 3, by: { a: today, b: today }, days: [today - 1, today], sections: {} };
  return {
    hashtagEvidence: [log, REV.hashtagEvidence],
    cooccurrence: [counts, REV.cooccurrence],
    hashtagPool: [{ rubrics: {}, perDay: 60 }, REV.hashtagPool],
    sourceBook: [{ sites: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`news${i}.example`, site])), accounts: {} }, REV.sourceBook],
  };
}

/**
 * A fake server: `timeline` (raw posts) with since/max/limit paging, article pages
 * for `news*.example` and `*.press.example` (`pressStatus`), a picture for every `pictures.example` address (404 for those
 * in `broken`). Hashtags: `followed` (names) is what the account follows, `tagPosts` what
 * a tag's timeline has; everybody but account 1 is a stranger. `forecast`: what Open-Meteo
 * answers. `regionNames`: places of the region at Wikidata, beside its own village. `unreachable`: so many more timeline requests get no answer at all, as from a
 * computer without a network. `settings` changes the page's config.json. `set()` changes
 * all this while a check runs; `delayMs` makes it slow.
 */
export function server(opts = {}) {
  const state = { timeline: [], apiStatus: 200, headers: {}, delayMs: 0, broken: [], lists: [], following: 24, followed: [], tagPosts: [], forecast: null, unreachable: 0, settings: null, wikidataStatus: 200, regionNames: [], ...opts };
  const requests = [];
  const posts = [];
  /** Article pages opened on `*.press.example`. */
  const articles = [];
  /** Asked about the user's region: "search", "places". */
  const regionAsked = [];
  const route = async (req) => {
    const u = new URL(req.url);
    if (u.host === "pictures.example") {
      if (state.broken.includes(u.pathname)) return { status: 404, body: "" };
      if (u.pathname.endsWith(".mp4")) return { status: 200, headers: { "Content-Type": "audio/wav" }, body64: CLIP };
      return { status: 200, headers: { "Content-Type": "image/png" }, body64: PICTURE };
    }
    if (/^news\d\.example$/.test(u.host)) {
      const id = u.pathname.split("/").pop();
      const section = { 0: "Politik/Ausland", 1: "Wirtschaft", 2: "Sport" }[id % 3];
      const ld = { "@context": "https://schema.org", "@type": "NewsArticle", headline: freshTitle(id), ...published(req.url, [...state.timeline, ...state.tagPosts]), articleSection: section, keywords: "politics" };
      return { status: 200, headers: { "Content-Type": "text/html" }, body: `<html><head><title>${freshTitle(id)}</title><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body></body></html>` };
    }
    if (u.host === "api.open-meteo.com" && state.forecast) return { status: 200, body: state.forecast };
    // The region: a village by its name, and what Wikidata has on the region's places.
    if (u.host === "geocoding-api.open-meteo.com") {
      regionAsked.push("search");
      return { status: 200, body: { results: [{ name: REGION.place, feature_code: "PPLA3", country_code: REGION.country, admin1: REGION.name, admin1_id: REGION.id, admin3: "Bezirk Kufstein", country: "Österreich", latitude: 47.4, longitude: 11.9 }] } };
    }
    if (u.host === "query.wikidata.org") {
      regionAsked.push("places");
      if (state.wikidataStatus !== 200) return { status: state.wikidataStatus, body: "" };
      const row = (q, name) => `<http://www.wikidata.org/entity/Q${q}>\t"${name}"@de`;
      const asked = new URLSearchParams(req.postData ?? "").get("query") ?? "";
      const text = /VALUES/.test(asked) ? "?name\t?d\n" : /P1566/.test(asked) ? `?r\t?name\n${row(42880, REGION.name)}\n` : `?p\t?name\n${row(660585, REGION.place)}\n${state.regionNames.map((n, i) => row(900000 + i, n)).join("\n")}\n`;
      return { status: 200, headers: { "Content-Type": "text/tab-separated-values" }, body: text };
    }
    if (state.settings && u.pathname.endsWith("/config.json")) {
      const config = JSON.parse(readFileSync(new URL("../../public/config.json", import.meta.url), "utf8"));
      state.settings(config);
      return { status: 200, body: config };
    }
    const press = /^o\d\.(de|en|fr)\.press\.example$/.exec(u.host);
    if (press) {
      articles.push(req.url);
      const id = Number(u.pathname.split("/").pop());
      const [title, teaser] = sentences(press[1], id);
      const ld = { "@context": "https://schema.org", "@type": "NewsArticle", headline: title, description: teaser, ...published(req.url, state.timeline), inLanguage: press[1], articleSection: ["Politik/Ausland", "Wirtschaft", "Sport", "Kultur"][id % 4] };
      return { status: 200, headers: { "Content-Type": "text/html" }, body: `<html lang="${press[1]}"><head><title>${title}</title><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body></body></html>` };
    }
    if (u.host !== INSTANCE) return u.hostname === "localhost" ? null : { status: 503, body: "" };
    requests.push(req.url);
    if (req.method === "POST") posts.push(u.pathname);
    if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
    if (state.apiStatus !== 200) return { status: state.apiStatus, body: { error: "stubbed" }, headers: state.headers };
    if (u.pathname === "/api/v1/accounts/verify_credentials") return { status: 200, body: { id: "1", acct: "sam", display_name: "Sam", url: "", followers_count: 0, following_count: state.following } };
    if (u.pathname === "/api/v1/apps") return { status: 200, body: { client_id: "client", client_secret: "secret" } };
    // Signed in and agreed in no time: straight back with a code.
    if (u.pathname === "/oauth/authorize") return { status: 302, body: "", headers: { Location: `${u.searchParams.get("redirect_uri")}?code=abc&state=${u.searchParams.get("state")}` } };
    if (u.pathname === "/oauth/token") return { status: 200, body: { access_token: "x", scope: "read" } };
    if (u.pathname === "/api/v1/lists") return { status: 200, body: state.lists };
    const tag = /^\/api\/v1\/tags\/([^/]+)(?:\/(follow|unfollow))?$/.exec(u.pathname);
    const describe = (name) => ({ id: "9", name, url: "", following: state.followed.includes(name), history: Array.from({ length: 7 }, (_, i) => ({ day: String(i), uses: "5", accounts: "3" })) });
    if (tag) {
      const name = decodeURIComponent(tag[1]);
      if (tag[2]) state.followed = [...state.followed.filter((t) => t !== name), ...(tag[2] === "follow" ? [name] : [])];
      return { status: 200, body: describe(name) };
    }
    if (u.pathname === "/api/v1/followed_tags") return { status: 200, body: state.followed.map(describe) };
    if (u.pathname.startsWith("/api/v1/timelines/tag/")) return { status: 200, body: state.tagPosts };
    if (u.pathname === "/api/v1/accounts/relationships") return { status: 200, body: u.searchParams.getAll("id[]").map((id) => ({ id, following: id === "1", requested: false })) };
    if (u.pathname === "/api/v1/timelines/home") {
      if (state.unreachable > 0) {
        state.unreachable--;
        return { fail: "NameNotResolved" };
      }
      const since = u.searchParams.get("since_id");
      const max = u.searchParams.get("max_id");
      const limit = Number(u.searchParams.get("limit") || 40);
      const out = state.timeline.filter((s) => (!since || +s.id > +since) && (!max || +s.id < +max)).sort((a, b) => +b.id - +a.id).slice(0, limit);
      return { status: 200, body: out };
    }
    return { status: 404, body: { error: "not stubbed" } };
  };
  return { route, requests, posts, articles, regionAsked, state, set: (next) => Object.assign(state, next) };
}

/**
 * Page script: the page's clock starts at `now` and runs on across reloads — going
 * back even a moment would put the stored edition into the future. Setting
 * `localStorage.clock` makes the next page start at that time.
 */
export function clockScript(now) {
  return `(() => {
    const Real = Date;
    let base = ${now};
    try {
      base = Number(localStorage.getItem("clock")) || Number(localStorage.getItem("clockWas")) || base;
      localStorage.removeItem("clock");
    } catch {}
    let shift = base - Real.now();
    globalThis.__later = (ms) => void (shift += ms); // time passes with the page open
    globalThis.Date = class extends Real {
      constructor(...a) { a.length ? super(...a) : super(Real.now() + shift); }
      static now() { return Real.now() + shift; }
    };
    addEventListener("pagehide", () => { try { localStorage.setItem("clockWas", Real.now() + shift); } catch {} });
  })()`;
}

/** Page script: sign in, and store `cache` / `profile` entries ({ key: [value, revision] }). */
export function seedScript({ items = null, lastFetchAt = null, cache = {}, profile = {}, region = true } = {}) {
  const entries = { ...(region ? { regionPlaces: [regionPlaces(lastFetchAt ?? Date.now()), 1] } : {}), ...cache };
  const settings = { ...(region ? { homeRegion: [REGION, 1] } : {}), ...profile };
  if (items) entries.wallItems = [items, REV.wallItems];
  if (lastFetchAt !== null) entries.lastFetchAt = [lastFetchAt, REV.lastFetchAt];
  return `(async () => {
    const s = window.__fedi.storage;
    await s.set("SECRET", "instance", ${JSON.stringify(INSTANCE)}, 1);
    await s.set("SECRET", "accessToken", "x", 1);
    await s.set("SECRET", "tokenScopes", ["read", "write:follows", "write:lists"], 1);
    for (const [k, [v, rev]] of Object.entries(${JSON.stringify(entries)})) await s.set("CACHE", k, v, rev);
    for (const [k, [v, rev]] of Object.entries(${JSON.stringify(settings)})) await s.set("PROFILE", k, v, rev);
    return "seeded";
  })()`;
}

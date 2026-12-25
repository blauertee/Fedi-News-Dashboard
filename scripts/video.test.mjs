/**
 * Inline-video tests (work package 6), against the compiled output in
 * `public/dist` like the other suites (`npm test` builds first), no
 * dependencies. Node has no `DOMParser`, so oEmbed snippets are read through
 * the small test tokenizer in `video.fixtures.mjs`; the browser check
 * (`scripts/dev/verify-video.mjs`) runs the same tables through the real one.
 *
 * Covered: every allowlisted provider's card / page data → the expected
 * rebuilt player URL or file; hostile input (javascript:/data:/http: URLs,
 * hosts off the allowlist, srcdoc, look-alike hosts, credentials and ports,
 * iframes hidden in scripts/comments/attributes, extra attributes) → refused
 * or reduced to the rebuilt URL; YouTube id validation; duration parsing; the
 * play-time re-check; classification (`ContentFilter`) including the fixed
 * host matching; the wall filter; the Mastodon field mapping.
 */
import { readFileSync } from "node:fs";
import { resolverCases, youtubeIdCases, classifyCases, fakeParser } from "./video.fixtures.mjs";

const B = "../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;

const { loadConfig, getConfig } = await import(`${B}/config/Config.js`);
// The shipped config.json, exactly as the app loads it (not just the in-code defaults).
globalThis.__APP_CONFIG__ = JSON.parse(readFileSync(new URL("../public/config.json", import.meta.url), "utf8"));
await loadConfig();
delete globalThis.__APP_CONFIG__;

const V = await import(`${B}/pipeline/VideoResolver.js`);
const { ContentFilter } = await import(`${B}/pipeline/stages/ContentFilter.js`);
const W = await import(`${B}/ui/wallLogic.js`);
const { hostMatches } = await import(`${B}/util/url.js`);

let passed = 0;
const failures = [];
function check(name, cond, detail = "") {
  if (cond) passed++;
  else failures.push(detail ? `${name} — ${detail}` : name);
}

// ---- config sanity ---------------------------------------------------------------

const rules = getConfig().pipeline.videoResolver.embedRules;
check("config.json carries the embed allowlist", rules.length >= 6);
for (const rule of rules) {
  check(`rule ${rule.id}: template is https`, rule.embed.startsWith("https://"));
  check(`rule ${rule.id}: "*" only with requires`, !rule.hosts.includes("*") || Boolean(rule.requires));
  for (const p of rule.patterns) {
    let ok = true;
    try {
      new RegExp(p);
    } catch {
      ok = false;
    }
    check(`rule ${rule.id}: pattern compiles and is anchored: ${p}`, ok && p.startsWith("^") && p.endsWith("$"));
  }
  if (rule.refererFilter) {
    const host = new URL(rule.embed.replace("{host}", "x.example").replace(/\{\d\}/g, "x")).host;
    check(`rule ${rule.id}: referer filter targets its own player host`, rule.refererFilter.includes(host));
  }
}
const yt = rules.find((r) => r.id === "youtube");
check("YouTube always plays from the youtube-nocookie host", yt.embed.startsWith("https://www.youtube-nocookie.com/embed/"));
check("YouTube needs the Referer rule (Error 153 otherwise)", yt.refererFilter === "|https://www.youtube-nocookie.com/embed/");
check("PeerTube embeds turn P2P off", rules.find((r) => r.id === "peertube").addParams.p2p === "0");

// ---- resolver: providers + hostile input -------------------------------------------

for (const c of resolverCases) {
  const got = V.resolveVideo(c.sources, fakeParser);
  if (c.expect === null) {
    check(c.name, got === null, `got ${JSON.stringify(got)}`);
    continue;
  }
  if (!got) {
    check(c.name, false, "got null");
    continue;
  }
  const wrong = Object.entries(c.expect).filter(([k, v]) => got[k] !== v);
  check(c.name, wrong.length === 0, wrong.map(([k, v]) => `${k}: want ${JSON.stringify(v)}, got ${JSON.stringify(got[k])}`).join("; "));
  // Whatever was accepted is an https URL on a host the rule names.
  const u = new URL(got.src);
  check(`${c.name}: https`, u.protocol === "https:");
  if (got.kind === "iframe") {
    const rule = rules.find((r) => r.id === got.rule);
    const playerHost = rule && new URL(rule.embed.replace("{host}", u.hostname).replace(/\{\d\}/g, "x")).hostname;
    check(`${c.name}: player host is the rule's own`, playerHost === u.hostname, u.hostname);
    check(`${c.name}: nothing but the rebuilt URL`, !/[<>"'\s]/.test(got.src) && !got.src.includes("onload"));
  }
}

// ---- YouTube id validation -----------------------------------------------------------

for (const [id, ok] of youtubeIdCases) {
  const m = V.matchEmbed(`https://www.youtube.com/embed/${id}`, { peertube: false });
  check(`YouTube id ${JSON.stringify(id)} ${ok ? "accepted" : "refused"}`, Boolean(m) === ok, JSON.stringify(m?.src));
  const w = V.matchEmbed(`https://www.youtube.com/watch?v=${id}`, { peertube: false });
  check(`YouTube watch?v=${JSON.stringify(id)} ${ok ? "accepted" : "refused"}`, Boolean(w) === ok);
}

// ---- iframe extraction --------------------------------------------------------------

check("iframeSrcOf without a parser finds nothing (never regex-parses HTML)", V.iframeSrcOf('<iframe src="https://www.youtube.com/embed/aaaaaaaaaaa"></iframe>') === null);
check("iframeSrcOf ignores non-strings", V.iframeSrcOf(null, fakeParser) === null && V.iframeSrcOf(42, fakeParser) === null);
check("iframeSrcOf refuses absurdly long snippets", V.iframeSrcOf(`<iframe src="https://www.youtube.com/embed/aaaaaaaaaaa"></iframe>${" ".repeat(20000)}`, fakeParser) === null);
check("a URL over the length cap is refused", V.matchEmbed(`https://www.youtube.com/embed/aaaaaaaaaaa?x=${"a".repeat(3000)}`, { peertube: false }) === null);

// ---- durations ----------------------------------------------------------------------

for (const [input, want] of [
  ["PT4M37S", 277],
  ["PT8419S", 8419],
  ["PT1H2M3S", 3723],
  ["P1DT2H", 93600],
  ["PT30S", 30],
  ["PT1.5S", 1.5],
  ["7511", 7511],
  [138.4, 138.4],
  ["P", 0],
  ["PT", 0],
  ["4:37", 0],
  ["", 0],
  [null, 0],
  [-5, 0],
  [Infinity, 0],
]) {
  check(`parseDuration(${JSON.stringify(input)}) = ${want}`, V.parseDuration(input) === want, String(V.parseDuration(input)));
}

// ---- play-time re-check ---------------------------------------------------------------

const ytVideo = V.resolveVideo(resolverCases[0].sources, fakeParser);
const again = V.revalidate(ytVideo);
check("revalidate: a stored YouTube video is rebuilt identically", again?.src === ytVideo.src && again.rule.id === "youtube");
check("revalidate: a tampered player URL is refused", V.revalidate({ ...ytVideo, src: "https://evil.example/embed/aaaaaaaaaaa" }) === null);
check("revalidate: a src accepted by a different rule is refused", V.revalidate({ ...ytVideo, rule: "vimeo" }) === null);
check("revalidate: a PeerTube URL only as PeerTube", V.revalidate({ ...ytVideo, rule: "peertube", src: "https://evil.example/videos/embed/abcdefghij" })?.rule.id === "peertube");
check("revalidate: an any-host URL stored under another rule is refused", V.revalidate({ ...ytVideo, rule: "youtube", src: "https://evil.example/videos/embed/abcdefghij" }) === null);
check("revalidate: a file must stay https", V.revalidate({ kind: "file", src: "javascript:alert(1)", rule: "file" }) === null);
check("revalidate: an https file passes", V.revalidate({ kind: "file", src: "https://files.example/x.mp4", rule: "file" })?.rule === null);

// ---- targets: which players can play where -------------------------------------------

const { PageEmbedSupport, NativeEmbedSupport } = await import(`${B}/platform/video/EmbedSupport.js`);
const vimeo = rules.find((r) => r.id === "vimeo");
check("dev page (http origin): YouTube can play", new PageEmbedSupport(true).canEmbed(yt));
check("file:// page (no origin to send): YouTube is not offered", !new PageEmbedSupport(false).canEmbed(yt));
check("file:// page: players without a Referer need still are", new PageEmbedSupport(false).canEmbed(vimeo));
check("file:// page: prepare refuses what can't play", (await new PageEmbedSupport(false).prepare(yt)) === false);
check("Android: no provider iframes at all", !new NativeEmbedSupport().canEmbed(vimeo) && (await new NativeEmbedSupport().prepare(vimeo)) === false);
check("ARD Mediathek is marked as admitting web parents only", rules.find((r) => r.id === "ardmediathek").webParentsOnly === true);

// ---- classification -------------------------------------------------------------------

const filter = new ContentFilter();
const baseStatus = {
  id: "1",
  uri: "u",
  url: "https://social.example/@a/1",
  createdAt: new Date().toISOString(),
  favouritesCount: 0,
  reblogsCount: 0,
  card: null,
  content: "",
  hashtags: [],
  reblog: null,
  mediaAttachments: [],
  account: { id: "1", acct: "a", displayName: "", url: "", followersCount: 0 },
};
for (const c of classifyCases) {
  const got = filter.classify({ ...baseStatus, ...c.status });
  check(`classify: ${c.name}`, got === c.expect, `got ${got}`);
}

// ---- the pipeline: what is fetched for a video before play ----------------------------

{
  const { Pipeline } = await import(`${B}/pipeline/Pipeline.js`);
  const run = async (status, meta = { tags: ["generic"], contentKind: "video", title: "From the page", imageUrl: "https://i.host.example/x.jpg" }) => {
    const fetched = [];
    const pipeline = new Pipeline({
      source: { async *fetch() { yield status; } },
      dedup: { add: (s) => s.card?.url ?? s.url, engagementFor: () => ({ favourites: 0, reblogs: 0 }) },
      filter: new ContentFilter(),
      enricher: { enrich: async (u) => (fetched.push(u), meta) },
      tagger: { normalize: (t) => t, tag: async (t) => t, flush: async () => {} },
      ranker: { logEngagement: () => 0, popularity: () => 0.5, applyScore: () => {} },
      baselines: { record: async () => ({}) },
      hierarchy: { recompute: async () => {} },
      topicScorer: { snapshot: async () => ({}) },
      blockedOutlets: { getBlocked: async () => new Set() },
    });
    let item = null;
    for await (const e of pipeline.run()) if (e.type === "settled") item = e.item;
    return { item, fetched };
  };
  const IMG = "https://files.social.example/card.jpg";
  const vcard = (url, extra = {}) => ({ type: "video", url, title: "Card title", description: "", image: IMG, providerName: "", html: "", embedUrl: "", width: 0, height: 0, ...extra });
  const base = { ...baseStatus, hashtags: ["politics"] };
  const youtube = await run({ ...base, card: vcard("https://www.youtube.com/watch?v=dQw4w9WgXcQ") });
  check("pipeline: a YouTube video never contacts YouTube before play", youtube.fetched.length === 0, youtube.fetched.join());
  check("pipeline: …shows the instance's picture and the card's title", youtube.item?.imageUrl === IMG && youtube.item.title === "Card title");
  check("pipeline: …and keeps the post's hashtags as topics", youtube.item?.topics.join() === "politics" && youtube.item.video?.rule === "youtube");
  const peertube = await run({ ...base, card: vcard("https://tube.example/w/abcdefgh", { providerName: "PeerTube" }) });
  check("pipeline: another video keeps the instance's picture over the host's", peertube.fetched.length === 1 && peertube.item?.imageUrl === IMG);
  const article = await run({ ...base, card: { ...vcard("https://news.example/a"), type: "link" } }, { tags: [], contentKind: "article", imageUrl: "https://news.example/big.jpg" });
  check("pipeline: an article still takes its page's picture", article.item?.imageUrl === "https://news.example/big.jpg");
}

check("hostMatches: subdomain", hostMatches("https://m.youtube.com/x", ["youtube.com"]));
check("hostMatches: no suffix-string match", !hostMatches("https://notyoutube.com/x", ["youtube.com"]));
check("hostMatches: no trailing look-alike", !hostMatches("https://youtube.com.evil.tld/x", ["youtube.com"]));
check("hostMatches: garbage is false", !hostMatches("not a url", ["youtube.com"]));

// ---- wall filter --------------------------------------------------------------------

const art = { kind: "article" };
const artWithVideo = { kind: "article", video: { kind: "file" } };
const vid = { kind: "video" };
const playable = { kind: "video", video: { kind: "iframe" } };
check("filter all shows everything", [art, artWithVideo, vid, playable].every((i) => W.passesFilter(i, "all")));
check("filter articles: articles (with or without a clip)", W.passesFilter(art, "articles") && W.passesFilter(artWithVideo, "articles"));
check("filter articles hides video tiles", !W.passesFilter(vid, "articles") && !W.passesFilter(playable, "articles"));
check("filter videos: video tiles and articles with a playable clip", W.passesFilter(vid, "videos") && W.passesFilter(playable, "videos") && W.passesFilter(artWithVideo, "videos"));
check("filter videos hides plain articles", !W.passesFilter(art, "videos"));
check("asWallFilter accepts the three values", W.WALL_FILTERS.every((f) => W.asWallFilter(f) === f));
check("asWallFilter falls back on garbage", W.asWallFilter("everything") === "all" && W.asWallFilter(null, "videos") === "videos");
check("config default filter is valid", W.asWallFilter(getConfig().ui.wallFilter.defaultFilter, null) !== null);

// Show more under a filter: only items the filter shows are revealed, best first.
const items = [];
for (let i = 0; i < 30; i++) {
  items.push({ canonicalUrl: `u${i}`, kind: i % 3 === 0 ? "video" : "article", score: 1 - i / 100, popularity: 0.5, ...(i % 3 === 0 ? { video: {} } : {}) });
}
const shown = new Set(["u0", "u3"]);
const offWall = (i) => !W.passesFilter(i, "videos");
const reserve = W.reserveOf(items, (u) => shown.has(u), offWall);
check("videos filter: the reserve holds only videos", reserve.every((i) => i.kind === "video"));
check("videos filter: the reserve skips what's shown", !reserve.some((i) => shown.has(i.canonicalUrl)));
const plan = W.planShowMore(2, 2, reserve, 3);
check("videos filter: show more appends the next 3 videos in rank order", plan.append.map((i) => i.canonicalUrl).join() === "u6,u9,u12");
check("videos filter: no new-story count for filtered-out items", W.newTopUrls(items, (u) => shown.has(u), new Set(["u1", "u2"]), 10, offWall).length === 0);

// ---- Mastodon mapping ------------------------------------------------------------------

const { MastodonApi } = await import(`${B}/mastodon/MastodonApi.js`);
const raw = JSON.parse(readFileSync(new URL("./video.status.json", import.meta.url), "utf8"));
const api = new MastodonApi(
  { api: async () => ({ ok: true, status: 200, json: async () => raw }), rateLimits: { blockedUntil: () => 0 } },
  "mastodon.social",
);
const [cardStatus, mediaStatus] = await api.timeline({ kind: "home" });
check("card html is mapped", cardStatus.card.html.includes("https://www.youtube.com/embed/Hq6NFgMi37w"));
check("card width/height are mapped", cardStatus.card.width === 200 && cardStatus.card.height === 113);
check("card embed_url is mapped (empty → '')", cardStatus.card.embedUrl === "");
const media = mediaStatus.mediaAttachments[0];
check("media preview_url is mapped", media.previewUrl.endsWith("/small/bdd248f0123b8bc0.png"));
check("media remote_url is mapped", media.remoteUrl === null);
check("media meta.original size + duration are mapped", media.width === 1080 && media.height === 1920 && media.durationSec === 37.266667);
const v = V.resolveVideo({ pageUrl: mediaStatus.url, attachments: mediaStatus.mediaAttachments });
check("a mapped native video resolves to its mp4 with the preview as poster", v?.kind === "file" && v.poster === media.previewUrl);

// ---- report ----------------------------------------------------------------------------

if (failures.length) {
  for (const f of failures) console.log(`  FAIL ${f}`);
  console.log(`video tests: ${passed} passed, ${failures.length} FAILED`);
  process.exit(1);
}
console.log(`video tests: ${passed} checks passed`);

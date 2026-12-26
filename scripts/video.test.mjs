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
import { isDeepStrictEqual } from "node:util";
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
  const m = V.matchEmbed(`https://www.youtube.com/embed/${id}`, { peertube: null });
  check(`YouTube id ${JSON.stringify(id)} ${ok ? "accepted" : "refused"}`, Boolean(m) === ok, JSON.stringify(m?.src));
  const w = V.matchEmbed(`https://www.youtube.com/watch?v=${id}`, { peertube: null });
  check(`YouTube watch?v=${JSON.stringify(id)} ${ok ? "accepted" : "refused"}`, Boolean(w) === ok);
}

// ---- iframe extraction --------------------------------------------------------------

check("iframeSrcOf without a parser finds nothing (never regex-parses HTML)", V.iframeSrcOf('<iframe src="https://www.youtube.com/embed/aaaaaaaaaaa"></iframe>') === null);
check("iframeSrcOf ignores non-strings", V.iframeSrcOf(null, fakeParser) === null && V.iframeSrcOf(42, fakeParser) === null);
check("iframeSrcOf refuses absurdly long snippets", V.iframeSrcOf(`<iframe src="https://www.youtube.com/embed/aaaaaaaaaaa"></iframe>${" ".repeat(20000)}`, fakeParser) === null);
check("a URL over the length cap is refused", V.matchEmbed(`https://www.youtube.com/embed/aaaaaaaaaaa?x=${"a".repeat(3000)}`, { peertube: null }) === null);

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

const shortLink = V.resolveVideo({ pageUrl: "https://youtu.be/zgWVsSY8yRk" }, fakeParser);
check("revalidate: a youtu.be link's player still passes", V.revalidate(shortLink)?.src === shortLink.src && Boolean(V.revalidate(shortLink).rule.refererFilter));
check("revalidate: a rule no longer in config is refused", V.revalidate({ ...ytVideo, rule: "gone" }) === null);
for (const c of resolverCases.filter((x) => x.expect)) {
  const got = V.resolveVideo(c.sources, fakeParser);
  check(`revalidate accepts what the resolver produced: ${c.name}`, V.revalidate(got)?.src === got.src, JSON.stringify(got));
}

// ---- another place to play from, should the file be gone ---------------------------------

{
  const attachment = (over) => ({ type: "video", url: "https://files.example/copy.mp4", previewUrl: null, remoteUrl: "https://origin.example/clip.mp4", width: 640, height: 360, durationSec: 9, ...over });
  const card = resolverCases[0].sources.card;
  const player = { kind: "iframe", src: ytVideo.src, provider: "YouTube", rule: "youtube" };
  const of = (sources) => V.resolveVideo({ pageUrl: "https://news.example/story", ...sources }, fakeParser);
  const order = (video) => V.playableSources(video).map((s) => s.src);

  const both = of({ card, attachments: [attachment()] });
  check("a file remembers the original and the first player", isDeepStrictEqual(both.fallbacks, [{ kind: "file", src: "https://origin.example/clip.mp4", provider: "", rule: "file" }, player]), JSON.stringify(both.fallbacks));
  check("…to be tried in that order", order(both).join() === ["https://files.example/copy.mp4", "https://origin.example/clip.mp4", ytVideo.src].join(), order(both).join());
  check("…each with its rule and its provider's name", V.playableSources(both).map((s) => `${s.rule?.id ?? "file"}:${s.provider}`).join() === "file:,file:,youtube:YouTube");
  const page = { embeds: [], files: [{ url: "https://cdn.example/a.mp4" }], width: 0, height: 0, durationSec: 0 };
  check("a page's own file has the player of its card", isDeepStrictEqual(of({ card, page }).fallbacks, [player]));
  for (const bad of ["http://origin.example/clip.mp4", "javascript:alert(1)", "https://u:p@origin.example/clip.mp4", "https://origin.example:8443/clip.mp4", "", null, 42]) {
    check(`a bad original is left out: ${bad}`, isDeepStrictEqual(of({ card, attachments: [attachment({ remoteUrl: bad })] }).fallbacks, [player]));
  }
  check("the same address twice is one", !("fallbacks" in of({ attachments: [attachment({ remoteUrl: "https://files.example/copy.mp4" })] })));
  check("a player has none: it can't tell that it failed", !("fallbacks" in ytVideo));
  const tampered = { ...both, fallbacks: [{ ...player, src: "https://evil.example/embed/aaaaaaaaaaa" }, { kind: "file", src: "javascript:alert(1)", provider: "", rule: "file" }, { ...player, rule: "gone" }, player] };
  check("before it loads every source is checked again", order(tampered).join() === [both.src, ytVideo.src].join(), order(tampered).join());
  check("a file that is no longer allowed leaves the player", order({ ...both, src: "http://files.example/copy.mp4", fallbacks: [player] }).join() === ytVideo.src);
}

// ---- breaking the allowlist: hosts, URL tricks, template injection ---------------------

const ID = "dQw4w9WgXcQ";
for (const [name, url] of [
  ["look-alike suffix", `https://www.youtube.com.evil.example/embed/${ID}`],
  ["look-alike prefix", `https://evil-www.youtube.com/embed/${ID}`],
  ["any other subdomain", `https://x.youtube.com/embed/${ID}`],
  ["trailing dot", `https://www.youtube.com./embed/${ID}`],
  ["Cyrillic о (punycode)", `https://www.y\u043eutube.com/embed/${ID}`],
  ["punycode as text", `https://www.xn--yutube-wqf.com/embed/${ID}`],
  ["userinfo host confusion", `https://www.youtube.com@evil.example/embed/${ID}`],
  ["userinfo on the real host", `https://evil@www.youtube.com/embed/${ID}`],
  ["backslash host confusion", `https://evil.example\\@www.youtube.com/embed/${ID}`],
  ["port", `https://www.youtube.com:8443/embed/${ID}`],
  ["http", `http://www.youtube.com/embed/${ID}`],
  ["javascript:", `javascript:location='https://www.youtube.com/embed/${ID}'`],
  ["data:", `data:text/html,https://www.youtube.com/embed/${ID}`],
  ["blob:", `blob:https://www.youtube.com/embed/${ID}`],
  ["view-source:", `view-source:https://www.youtube.com/embed/${ID}`],
  ["moz-extension:", `moz-extension://www.youtube.com/embed/${ID}`],
  ["filesystem:", `filesystem:https://www.youtube.com/embed/${ID}`],
  ["percent-encoded slash in the id", "https://www.youtube.com/embed/..%2F..%2Fabcde"],
  ["double-encoded traversal", "https://www.youtube.com/embed/%252e%252e%252f"],
  ["traversal to another page", `https://www.youtube.com/embed/../redirect?q=${ID}`],
  ["extra path", `https://www.youtube.com/embed/${ID}/../../logout`],
  ["matrix parameter", `https://www.youtube.com/embed/${ID};x=1`],
  ["encoded query in the id", `https://www.youtube.com/embed/${ID}%3Flist`],
  ["relative URL", `/embed/${ID}`],
  ["ARTE traversal", "https://www.arte.tv/embeds/de/../../123456-000-A"],
  ["tagesschau traversal", "https://www.tagesschau.de/a/%2e%2e/b/video-1~player.html%23"],
]) {
  const m = V.matchEmbed(url, { peertube: null });
  check(`allowlist refuses: ${name}`, m === null, m?.src);
}
for (const [name, url, want] of [
  ["mixed-case scheme and host", `HTTPS://WWW.YouTube.COM/embed/${ID}`, `https://www.youtube-nocookie.com/embed/${ID}?autoplay=1&rel=0`],
  ["protocol-relative", `//www.youtube.com/embed/${ID}`, `https://www.youtube-nocookie.com/embed/${ID}?autoplay=1&rel=0`],
  ["default port", `https://www.youtube.com:443/embed/${ID}`, `https://www.youtube-nocookie.com/embed/${ID}?autoplay=1&rel=0`],
  ["own autoplay, origin, api and fragment dropped", `https://www.youtube.com/embed/${ID}?autoplay=0&enablejsapi=1&origin=https://evil.example&playlist=x&rel=1#evil`, `https://www.youtube-nocookie.com/embed/${ID}?autoplay=1&rel=0`],
  ["a kept parameter can't inject others", `https://www.youtube.com/embed/${ID}?start=1%26origin%3Devil`, `https://www.youtube-nocookie.com/embed/${ID}?autoplay=1&rel=0`],
]) {
  const m = V.matchEmbed(url, { peertube: null });
  check(`allowlist rebuilds: ${name}`, m?.src === want, m?.src);
}

// The "PeerTube on any host" rule: the provider name is the site's own claim.
const peerCard = (cardUrl, playerUrl) => ({
  type: "video", url: cardUrl, title: "t", description: "", image: null, providerName: "PeerTube",
  html: `<iframe src="${playerUrl}"></iframe>`, embedUrl: "", width: 0, height: 0,
});
const peer = (cardUrl, playerUrl) => V.resolveVideo({ pageUrl: cardUrl, card: peerCard(cardUrl, playerUrl) }, fakeParser);
check("PeerTube: the card's own host may be framed", peer("https://tube.example/w/abcdefgh", "https://tube.example/videos/embed/abcdefgh")?.src === "https://tube.example/videos/embed/abcdefgh?autoplay=1&p2p=0");
check("PeerTube: a card can't vouch for another host", peer("https://news.example/story", "https://evil.example/videos/embed/abcdefgh") === null);
for (const host of ["192.168.1.1", "[::1]", "localhost", "0x7f000001", "tube.example.", "tube.example:8443"]) {
  check(`PeerTube: ${host} is never framed`, peer(`https://${host}/w/abcdefgh`, `https://${host}/videos/embed/abcdefgh`) === null);
}
check("PeerTube: page metadata can't smuggle in a third host", V.resolveVideo({
  pageUrl: "https://tube.example/x", card: { ...peerCard("https://tube.example/x", ""), html: "" },
  page: { embeds: [{ url: "https://evil.example/videos/embed/abcdefgh" }], files: [], width: 0, height: 0, durationSec: 0 },
}, fakeParser) === null);
const vp = getConfig().ui.videoPlayer;
check("a player on an unvetted host gets no pop-ups, forms, modals or top navigation", vp.anyHostIframeSandbox.split(" ").sort().join() === "allow-same-origin,allow-scripts");
check("no player may navigate the page away or prompt", !/top-navigation|modals|downloads|forms|pointer-lock/.test(vp.iframeSandbox));
check("no player gets a device permission", !/camera|microphone|geolocation|display-capture|clipboard|\*/.test(vp.iframeAllow + vp.anyHostIframeAllow));

// Files: what <video> may load.
for (const [name, url, type, ok] of [
  ["http file", "http://files.example/x.mp4", "", false],
  ["data: file", "data:video/mp4;base64,AAAA", "video/mp4", false],
  ["blob: file", "blob:https://files.example/x.mp4", "video/mp4", false],
  ["extension only in the query", "https://files.example/x?y=.mp4", "", false],
  ["HLS declared as HLS", "https://files.example/x.m3u8", "application/x-mpegURL", false],
  ["credentials", "https://a:b@files.example/x.mp4", "", false],
  ["mp4 with a signed query", "https://files.example/x.MP4?sig=1", "", true],
]) check(`file: ${name} ${ok ? "accepted" : "refused"}`, V.isVideoFile(url, type) === ok);

// ---- targets: which players can play where -------------------------------------------

const { PageEmbedSupport, NativeEmbedSupport } = await import(`${B}/platform/video/EmbedSupport.js`);
const vimeo = rules.find((r) => r.id === "vimeo");
check("dev page (http origin): YouTube can play", new PageEmbedSupport(true).canEmbed(yt));
check("file:// page (no origin to send): YouTube is not offered", !new PageEmbedSupport(false).canEmbed(yt));
check("file:// page: players without a Referer need still are", new PageEmbedSupport(false).canEmbed(vimeo));
check("file:// page: prepare refuses what can't play", (await new PageEmbedSupport(false).prepare(yt)) === false);
check("Android: no provider iframes at all", !new NativeEmbedSupport().canEmbed(vimeo) && (await new NativeEmbedSupport().prepare(vimeo)) === false);
check("ARD Mediathek is marked as admitting web parents only", rules.find((r) => r.id === "ardmediathek").webParentsOnly === true);

// The extension: one rule, for exactly this tab's own YouTube frame, gone afterwards.
{
  const { ExtensionEmbedSupport } = await import(`${B}/platform/video/EmbedSupport.js`);
  const sessionRules = new Map();
  let access = true;
  const asked = [];
  const had = { chrome: globalThis.chrome, location: globalThis.location };
  globalThis.location = { protocol: "chrome-extension:", hostname: "abcdefghijklmnop" };
  const fakeTab = (id) => ({
    runtime: { id: "x" },
    tabs: { getCurrent: async () => ({ id }) },
    permissions: { contains: async (p) => (asked.push(...p.origins), access) },
    declarativeNetRequest: {
      updateSessionRules: async ({ removeRuleIds = [], addRules = [] }) => {
        for (const r of removeRuleIds) sessionRules.delete(r);
        for (const r of addRules) {
          if (sessionRules.has(r.id)) throw new Error("duplicate rule id");
          sessionRules.set(r.id, r);
        }
      },
    },
  });
  globalThis.chrome = fakeTab(0);
  const one = new ExtensionEmbedSupport();
  check("extension: nothing is installed for a player that needs no Referer", (await one.prepare(vimeo)) && sessionRules.size === 0);
  check("extension: YouTube gets its rule", (await one.prepare(yt)) && sessionRules.size === 1);
  const cond = [...sessionRules.values()][0].condition;
  check("extension: …only for sub-frames of this tab", cond.tabIds.join() === "0" && cond.resourceTypes.join() === "sub_frame");
  check("extension: …that this extension's own page embeds", cond.initiatorDomains.join() === "abcdefghijklmnop");
  check("extension: …asking for access to the player's host only", asked.join() === "https://www.youtube-nocookie.com/*", asked.join());
  globalThis.chrome = fakeTab(7);
  const two = new ExtensionEmbedSupport();
  await two.prepare(yt);
  check("extension: a second dashboard tab has its own rule", sessionRules.size === 2);
  await two.release();
  check("extension: closing one tab's player leaves the other's rule", sessionRules.size === 1 && sessionRules.has(1));
  globalThis.chrome = fakeTab(0);
  // "Next video": release and prepare without waiting in between.
  void one.release();
  check("extension: next video re-installs the rule", (await one.prepare(yt)) && sessionRules.size === 1);
  await one.release();
  await one.release();
  check("extension: released, nothing left", sessionRules.size === 0);
  access = false;
  check("extension: website access withdrawn → not prepared, no rule", !(await one.prepare(yt)) && sessionRules.size === 0);
  globalThis.chrome = { ...fakeTab(3), declarativeNetRequest: undefined };
  check("extension: without declarativeNetRequest YouTube isn't offered", !new ExtensionEmbedSupport().canEmbed(yt));
  if (had.chrome === undefined) delete globalThis.chrome;
  else globalThis.chrome = had.chrome;
  if (had.location === undefined) delete globalThis.location;
  else globalThis.location = had.location;
}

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
      dedup: { add: (s, link) => s.card?.url ?? link ?? s.url, engagementFor: () => ({ favourites: 0, reblogs: 0 }) },
      filter: new ContentFilter(),
      enricher: { enrich: async (u) => (fetched.push(u), { meta: { ldSections: [], breadcrumb: [], metaSections: [], ldTypes: [], pageTypes: [], isDated: true, hasMetaDate: true, ...meta }, finalUrl: u }) },
      tagger: { prepare: async () => {}, normalize: (t) => t, tag: async (t) => t, flush: async () => {} },
      ranker: { logEngagement: () => 0, popularity: () => 0.5, applyScore: () => {} },
      baselines: { record: async () => ({}) },
      hierarchy: { recompute: async () => {} },
      topicScorer: { snapshot: async () => ({}) },
      blockedOutlets: { getBlocked: async () => new Set() },
      outletLists: async () => ({ satire: new Set(["funny@social.example"]), notSatire: new Set() }),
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
  const withFile = await run({ ...base, card: vcard("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), mediaAttachments: [{ type: "video", url: "https://files.example/x.mp4", previewUrl: null, remoteUrl: null, width: 0, height: 0, durationSec: 0 }] });
  check("pipeline: …nor when its post brings a file as well", withFile.fetched.length === 0 && withFile.item?.video?.kind === "file" && withFile.item.video.fallbacks?.[0]?.rule === "youtube", JSON.stringify(withFile));
  check("pipeline: …shows the instance's picture and the card's title", youtube.item?.imageUrl === IMG && youtube.item.title === "Card title");
  check("pipeline: …and keeps the post's hashtags as topics", youtube.item?.topics.join() === "politics" && youtube.item.video?.rule === "youtube");
  check("pipeline: …its outlet is still looked up", (await run({ ...base, account: { ...base.account, acct: "funny@social.example" }, card: vcard("https://www.youtube.com/watch?v=dQw4w9WgXcQ") })).item?.flags?.satire === true);
  // Picture + link, no card: the same rule, going by the post's own words.
  const pictureOf = (text) => ({
    ...base,
    content: `<p>${text}</p><p><a href="https://www.youtube.com/watch?v=dQw4w9WgXcQ">youtube.com/watch</a></p>`,
    mediaAttachments: [{ type: "image", url: IMG, previewUrl: IMG, remoteUrl: null, width: 0, height: 0, durationSec: 0 }],
  });
  const bare = await run(pictureOf("Warum der Rhein gerade so wenig Wasser führt"));
  check("pipeline: a YouTube link without a card contacts nobody either", bare.fetched.length === 0 && bare.item?.video?.rule === "youtube" && bare.item.title === "Warum der Rhein gerade so wenig Wasser führt", JSON.stringify(bare));
  check("pipeline: …and without a headline in the post there is no story", (await run(pictureOf("Neu!"))).item === null);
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

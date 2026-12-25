/**
 * Fixtures for the video resolver, shared by the node suite
 * (`scripts/video.test.mjs`, with a small test-only HTML tokenizer standing in
 * for `DOMParser`) and the browser check (`scripts/dev/verify-video.mjs`, which
 * runs the same tables through the real `DOMParser`). The card snippets and
 * page heads are trimmed copies of what the real services sent in December
 * 2026 (Mastodon cards from mastodon.social, pages from the providers).
 */

const ytCard = (id, url, w = 200, h = 113) => ({
  type: "video",
  url,
  title: "A video",
  description: "",
  image: `https://files.mastodon.social/cache/preview_cards/images/${id}.jpg`,
  providerName: "YouTube",
  html: `<iframe width="${w}" height="${h}" src="https://www.youtube.com/embed/${id}?feature=oembed" frameborder="0" allowfullscreen="" sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms"></iframe>`,
  embedUrl: "",
  width: w,
  height: h,
});

/** A card whose oEmbed html is `html` (provider YouTube unless given). */
const htmlCard = (html, providerName = "YouTube", url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ") => ({
  type: "video",
  url,
  title: "t",
  description: "",
  image: null,
  providerName,
  html,
  embedUrl: "",
  width: 0,
  height: 0,
});

const linkCard = (url, providerName = "") => ({
  type: "link",
  url,
  title: "t",
  description: "",
  image: null,
  providerName,
  html: "",
  embedUrl: "",
  width: 0,
  height: 0,
});

const NOCOOKIE = (id, extra = "") => `https://www.youtube-nocookie.com/embed/${id}?${extra}autoplay=1&rel=0`;

/**
 * Resolver cases: `sources` for `resolveVideo`, and the expected result —
 * `null`, or the fields of the `VideoInfo` that must match.
 */
export const resolverCases = [
  // ---- providers ---------------------------------------------------------------
  {
    name: "YouTube video card (oEmbed iframe) → youtube-nocookie player",
    sources: { pageUrl: "https://youtu.be/Hq6NFgMi37w", card: ytCard("Hq6NFgMi37w", "https://youtu.be/Hq6NFgMi37w") },
    expect: { kind: "iframe", rule: "youtube", provider: "YouTube", src: NOCOOKIE("Hq6NFgMi37w"), width: 200, height: 113 },
  },
  {
    name: "YouTube Shorts card keeps its portrait size",
    sources: {
      pageUrl: "https://www.youtube.com/shorts/efW-Hzgadck",
      card: ytCard("efW-Hzgadck", "https://www.youtube.com/shorts/efW-Hzgadck", 113, 200),
    },
    expect: { kind: "iframe", src: NOCOOKIE("efW-Hzgadck"), width: 113, height: 200 },
  },
  {
    name: "YouTube watch link without oEmbed → rewritten from the URL",
    sources: { pageUrl: "https://www.youtube.com/watch?v=zgWVsSY8yRk&list=PL1", card: linkCard("https://www.youtube.com/watch?v=zgWVsSY8yRk&list=PL1") },
    expect: { kind: "iframe", rule: "youtube", src: NOCOOKIE("zgWVsSY8yRk") },
  },
  {
    name: "youtu.be link keeps `start`, drops tracking (`si`)",
    sources: { pageUrl: "https://youtu.be/zgWVsSY8yRk?si=abc&start=42" },
    expect: { kind: "iframe", rule: "youtu.be", src: NOCOOKIE("zgWVsSY8yRk", "start=42&") },
  },
  {
    name: "m.youtube.com watch link",
    sources: { pageUrl: "https://m.youtube.com/watch?feature=share&v=zgWVsSY8yRk" },
    expect: { kind: "iframe", src: NOCOOKIE("zgWVsSY8yRk") },
  },
  {
    name: "Vimeo card → player.vimeo.com, Mastodon's app_id dropped",
    sources: {
      pageUrl: "https://vimeo.com/1119211110",
      card: htmlCard(
        '<iframe src="https://player.vimeo.com/video/1119211110?app_id=122963" width="426" height="240" frameborder="0" sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms"></iframe>',
        "Vimeo",
        "https://vimeo.com/1119211110",
      ),
    },
    expect: { kind: "iframe", rule: "vimeo", provider: "Vimeo", src: "https://player.vimeo.com/video/1119211110?autoplay=1&dnt=1" },
  },
  {
    name: "Vimeo unlisted video keeps its `h` hash",
    sources: {
      pageUrl: "https://vimeo.com/1119211110",
      page: { embeds: [{ url: "https://player.vimeo.com/video/1119211110?h=7e5e4d4243" }], files: [], width: 1280, height: 720, durationSec: 0 },
    },
    expect: { kind: "iframe", src: "https://player.vimeo.com/video/1119211110?h=7e5e4d4243&autoplay=1&dnt=1", width: 1280, height: 720 },
  },
  {
    name: "Vimeo showcase (not a single video) → open on site",
    sources: {
      pageUrl: "https://vimeo.com/showcase/1989918?video=17820093",
      card: htmlCard('<iframe src="https://vimeo.com/showcase/1989918/embed2" width="640" height="368"></iframe>', "Vimeo", "https://vimeo.com/showcase/1989918?video=17820093"),
    },
    expect: null,
  },
  {
    name: "PeerTube card (provider PeerTube) → the instance's embed, P2P off",
    sources: {
      pageUrl: "https://peertube.magdowski.de/w/i8G2EEPjKjdQUumQ3fnThz?start=1h8m24s",
      card: htmlCard(
        '<iframe width="560" height="315" src="https://peertube.magdowski.de/videos/embed/i8G2EEPjKjdQUumQ3fnThz?start=1h8m24s" sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms"></iframe>',
        "PeerTube",
        "https://peertube.magdowski.de/w/i8G2EEPjKjdQUumQ3fnThz?start=1h8m24s",
      ),
    },
    expect: {
      kind: "iframe",
      rule: "peertube",
      provider: "PeerTube",
      src: "https://peertube.magdowski.de/videos/embed/i8G2EEPjKjdQUumQ3fnThz?start=1h8m24s&autoplay=1&p2p=0",
    },
  },
  {
    name: "PeerTube watch URL with a UUID (card says PeerTube)",
    sources: {
      pageUrl: "https://cuddly.tube/videos/watch/7772651e-b2c2-4107-a58d-7e53cbe4415f",
      card: { ...linkCard("https://cuddly.tube/videos/watch/7772651e-b2c2-4107-a58d-7e53cbe4415f", "PeerTube"), type: "video" },
    },
    expect: { kind: "iframe", src: "https://cuddly.tube/videos/embed/7772651e-b2c2-4107-a58d-7e53cbe4415f?autoplay=1&p2p=0" },
  },
  {
    name: "a /videos/embed/ URL on any host is NOT accepted without a PeerTube card",
    sources: {
      pageUrl: "https://evil.example/videos/embed/i8G2EEPjKjdQUumQ3fnThz",
      card: htmlCard('<iframe src="https://evil.example/videos/embed/i8G2EEPjKjdQUumQ3fnThz"></iframe>', "Evil Tube", "https://evil.example/w/x"),
    },
    expect: null,
  },
  {
    name: "PeerTube page: HLS contentUrl refused, embedUrl used",
    sources: {
      pageUrl: "https://peertube.magdowski.de/w/7wfRfe4eL8yVyXayq9yxpZ",
      card: { ...linkCard("https://peertube.magdowski.de/w/7wfRfe4eL8yVyXayq9yxpZ", "PeerTube"), type: "video" },
      page: {
        embeds: [{ url: "https://peertube.magdowski.de/videos/embed/7wfRfe4eL8yVyXayq9yxpZ" }],
        files: [{ url: "https://peertube.magdowski.de/media/streaming-playlists/hls/34d0/93d3-master.m3u8" }],
        width: 560,
        height: 315,
        durationSec: 6487,
      },
    },
    expect: { kind: "iframe", rule: "peertube", durationSec: 6487 },
  },
  {
    name: "ARTE card → arte.tv/embeds with autoplay",
    sources: {
      pageUrl: "https://www.arte.tv/de/videos/135157-000-A/haendel-der-messias",
      card: htmlCard(
        '<iframe src="https://www.arte.tv/embeds/de/135157-000-A" width="1280" height="720" allowfullscreen="allowfullscreen" scrolling="no" frameborder="0"></iframe>',
        "ARTE",
        "https://www.arte.tv/de/videos/135157-000-A/haendel-der-messias/",
      ),
    },
    expect: { kind: "iframe", rule: "arte", provider: "ARTE", src: "https://www.arte.tv/embeds/de/135157-000-A?autoplay=true" },
  },
  {
    name: "tagesschau article with an embedded clip → its mp4 (a file beats a player)",
    sources: {
      pageUrl: "https://www.tagesschau.de/ausland/amerika/iss-astronauten-ausseneinsatz-100.html",
      card: linkCard("https://www.tagesschau.de/ausland/amerika/iss-astronauten-ausseneinsatz-100.html", "tagesschau.de"),
      outlet: "tagesschau.de",
      page: {
        embeds: [],
        files: [{ url: "https://tagesschau-progressive.ard-mcdn.de/video/2026/1225/TV-20261225-1533-2500.webxxl.h264.mp4" }],
        width: 0,
        height: 0,
        durationSec: 30,
      },
    },
    expect: {
      kind: "file",
      rule: "file",
      provider: "tagesschau.de",
      src: "https://tagesschau-progressive.ard-mcdn.de/video/2026/1225/TV-20261225-1533-2500.webxxl.h264.mp4",
      durationSec: 30,
    },
  },
  {
    name: "tagesschau video page: mp4 preferred over its ~player.html",
    sources: {
      pageUrl: "https://www.tagesschau.de/video/video-1706050.html",
      page: {
        embeds: [{ url: "https://www.tagesschau.de/video/video-1706050~player.html", type: "text/html", width: 1280, height: 720 }],
        files: [{ url: "https://tagesschau-progressive.ard-mcdn.de/video/2026/1223/TV-20261223-1152-3500.webxxl.h264.mp4" }],
        width: 1280,
        height: 720,
        durationSec: 277,
      },
    },
    expect: { kind: "file", width: 1280, height: 720, durationSec: 277 },
  },
  {
    name: "tagesschau video link without page data → its own player page",
    sources: { pageUrl: "https://www.tagesschau.de/video/video-1706050.html", card: linkCard("https://www.tagesschau.de/video/video-1706050.html") },
    expect: { kind: "iframe", rule: "tagesschau", src: "https://www.tagesschau.de/video/video-1706050~player.html" },
  },
  {
    name: "ARD Mediathek link → /embed/<id>",
    sources: {
      pageUrl: "https://www.ardmediathek.de/video/y-kollektiv/y-history-arbeit/hr/YjcxYjkzMGYtNWE5OC00MmY3LTg0YjctNGI4NzRmOTQ0YzY1",
    },
    expect: { kind: "iframe", rule: "ardmediathek", src: "https://www.ardmediathek.de/embed/YjcxYjkzMGYtNWE5OC00MmY3LTg0YjctNGI4NzRmOTQ0YzY1" },
  },
  {
    name: "native Mastodon video → the attachment, its preview as poster",
    sources: {
      pageUrl: "https://mastodon.social/@a/1",
      attachments: [
        {
          type: "video",
          url: "https://files.mastodon.social/media_attachments/files/117/843/322/092/852/085/original/c84808fb5cfed88a.mp4",
          previewUrl: "https://files.mastodon.social/media_attachments/files/117/843/322/092/852/085/small/c84808fb5cfed88a.png",
          remoteUrl: null,
          width: 640,
          height: 360,
          durationSec: 168.019592,
        },
      ],
    },
    expect: {
      kind: "file",
      rule: "file",
      poster: "https://files.mastodon.social/media_attachments/files/117/843/322/092/852/085/small/c84808fb5cfed88a.png",
      width: 640,
      height: 360,
      durationSec: 168.019592,
    },
  },
  {
    name: "gifv → a muted loop, no duration",
    sources: {
      pageUrl: "https://mastodon.social/@a/2",
      attachments: [{ type: "gifv", url: "https://files.example/x.mp4", previewUrl: null, remoteUrl: null, width: 0, height: 0, durationSec: 3 }],
    },
    expect: { kind: "file", loop: true, durationSec: 0 },
  },
  {
    name: "image attachments only → nothing to play",
    sources: {
      pageUrl: "https://mastodon.social/@a/3",
      attachments: [{ type: "image", url: "https://files.example/x.png", previewUrl: null, remoteUrl: null, width: 0, height: 0, durationSec: 0 }],
    },
    expect: null,
  },
  {
    name: "Dailymotion (player refuses here, not on the allowlist) → open on site",
    sources: { pageUrl: "https://dai.ly/xc4b7qy", card: linkCard("https://dai.ly/xc4b7qy") },
    expect: null,
  },
  {
    name: "a plain news article → nothing to play",
    sources: { pageUrl: "https://news.example/story", card: linkCard("https://news.example/story") },
    expect: null,
  },

  // ---- hostile input ------------------------------------------------------------
  {
    name: "javascript: src → refused",
    sources: { pageUrl: "https://news.example/x", card: htmlCard('<iframe src="javascript:alert(document.domain)"></iframe>') },
    expect: { kind: "iframe", src: NOCOOKIE("dQw4w9WgXcQ") }, // only the card's own watch URL survives
  },
  {
    name: "javascript: src and no other usable URL → nothing",
    sources: {
      pageUrl: "https://news.example/x",
      card: htmlCard('<iframe src="javascript:alert(1)"></iframe>', "YouTube", "https://news.example/x"),
    },
    expect: null,
  },
  {
    name: "a host not on the allowlist → refused",
    sources: { pageUrl: "https://news.example/x", card: htmlCard('<iframe src="https://evil.example/embed/dQw4w9WgXcQ"></iframe>', "YouTube", "https://news.example/x") },
    expect: null,
  },
  {
    name: "srcdoc only → refused (srcdoc is never used)",
    sources: {
      pageUrl: "https://news.example/x",
      card: htmlCard('<iframe srcdoc="<script>alert(1)</script>"></iframe>', "YouTube", "https://news.example/x"),
    },
    expect: null,
  },
  {
    name: "srcdoc next to an allowlisted src → only the rebuilt src is used",
    sources: {
      pageUrl: "https://news.example/x",
      card: htmlCard('<iframe srcdoc="<script>alert(1)</script>" src="https://www.youtube.com/embed/aaaaaaaaaaa"></iframe>', "YouTube", "https://news.example/x"),
    },
    expect: { kind: "iframe", src: NOCOOKIE("aaaaaaaaaaa") },
  },
  {
    name: "http (not https) src → refused",
    sources: { pageUrl: "https://news.example/x", card: htmlCard('<iframe src="http://www.youtube.com/embed/aaaaaaaaaaa"></iframe>', "YouTube", "https://news.example/x") },
    expect: null,
  },
  {
    name: "protocol-relative src is read as https",
    sources: { pageUrl: "https://news.example/x", card: htmlCard('<iframe src="//www.youtube.com/embed/aaaaaaaaaaa"></iframe>', "YouTube", "https://news.example/x") },
    expect: { kind: "iframe", src: NOCOOKIE("aaaaaaaaaaa") },
  },
  ...[
    "https://www.youtube-nocookie.com.evil.tld/embed/aaaaaaaaaaa",
    "https://youtube.com.evil.tld/embed/aaaaaaaaaaa",
    "https://evilyoutube.com/embed/aaaaaaaaaaa",
    "https://www.youtube.com.evil.tld/watch?v=aaaaaaaaaaa",
    "https://player.vimeo.com.evil.tld/video/123",
    "https://www.arte.tv.evil.tld/embeds/de/135157-000-A",
    "https://www.youtube.com@evil.tld/embed/aaaaaaaaaaa",
    "https://www.youtube.com:8443/embed/aaaaaaaaaaa",
    "https://xn--yutube-wqf.com/embed/aaaaaaaaaaa",
  ].map((src) => ({
    name: `look-alike host refused: ${src}`,
    sources: { pageUrl: "https://news.example/x", card: htmlCard(`<iframe src="${src}"></iframe>`, "YouTube", "https://news.example/x") },
    expect: null,
  })),
  {
    name: "extra attributes on the provider iframe are ignored (only src is read)",
    sources: {
      pageUrl: "https://news.example/x",
      card: htmlCard(
        '<iframe onload="alert(1)" style="position:fixed;inset:0" allow="camera; microphone" src="https://www.youtube.com/embed/aaaaaaaaaaa?autoplay=0&amp;mute=0&amp;origin=https://evil.tld" name="x"></iframe>',
        "YouTube",
        "https://news.example/x",
      ),
    },
    expect: { kind: "iframe", src: NOCOOKIE("aaaaaaaaaaa") },
  },
  {
    name: "an iframe only inside a <script> is not an iframe",
    sources: {
      pageUrl: "https://news.example/x",
      card: htmlCard(`<script>document.write('<iframe src="https://www.youtube.com/embed/aaaaaaaaaaa">')</script>`, "YouTube", "https://news.example/x"),
    },
    expect: null,
  },
  {
    name: "an iframe only inside a comment is not an iframe",
    sources: {
      pageUrl: "https://news.example/x",
      card: htmlCard('<!-- <iframe src="https://www.youtube.com/embed/aaaaaaaaaaa"></iframe> --><div></div>', "YouTube", "https://news.example/x"),
    },
    expect: null,
  },
  {
    name: "an iframe only inside an attribute value is not an iframe",
    sources: {
      pageUrl: "https://news.example/x",
      card: htmlCard(`<div title='<iframe src="https://www.youtube.com/embed/aaaaaaaaaaa">'></div>`, "YouTube", "https://news.example/x"),
    },
    expect: null,
  },
  {
    name: "a card that isn't a video card: its html is never read",
    sources: {
      pageUrl: "https://news.example/x",
      card: { ...htmlCard('<iframe src="https://www.youtube.com/embed/aaaaaaaaaaa"></iframe>', "YouTube", "https://news.example/x"), type: "rich" },
    },
    expect: null,
  },
  {
    name: "PeerTube rule refuses an IP-literal host",
    sources: {
      pageUrl: "https://127.0.0.1/w/i8G2EEPjKjdQUumQ3fnThz",
      card: htmlCard('<iframe src="https://127.0.0.1/videos/embed/i8G2EEPjKjdQUumQ3fnThz"></iframe>', "PeerTube", "https://127.0.0.1/w/i8G2EEPjKjdQUumQ3fnThz"),
    },
    expect: null,
  },
  {
    name: "page files: javascript:, data:, http:, HLS and HTML pages are not files",
    sources: {
      pageUrl: "https://news.example/x",
      page: {
        embeds: [],
        files: [
          { url: "javascript:alert(1)//.mp4" },
          { url: "data:video/mp4;base64,AAAA" },
          { url: "http://cdn.example/clip.mp4" },
          { url: "https://cdn.example/master.m3u8" },
          { url: "https://www.arte.tv/de/videos/135157-000-A/haendel-der-messias/" },
          { url: "https://cdn.example/clip.mp4.html" },
        ],
        width: 0,
        height: 0,
        durationSec: 0,
      },
    },
    expect: null,
  },
  {
    name: "a page file is accepted by its declared type",
    sources: {
      pageUrl: "https://news.example/x",
      page: { embeds: [], files: [{ url: "https://cdn.example/stream?id=4", type: "video/mp4; codecs=avc1" }], width: 0, height: 0, durationSec: 0 },
    },
    expect: { kind: "file", src: "https://cdn.example/stream?id=4" },
  },
  {
    name: "an attachment that isn't https is not played",
    sources: {
      pageUrl: "https://mastodon.social/@a/4",
      attachments: [{ type: "video", url: "http://files.example/x.mp4", previewUrl: null, remoteUrl: null, width: 0, height: 0, durationSec: 0 }],
    },
    expect: null,
  },
];

/** YouTube id validation: the id must be exactly 11 of [A-Za-z0-9_-]. */
export const youtubeIdCases = [
  ["dQw4w9WgXcQ", true],
  ["a-b_c-d_e-f", true],
  ["dQw4w9WgXc", false], // 10
  ["dQw4w9WgXcQQ", false], // 12
  ["dQw4w9WgXc$", false],
  ["dQw4w9WgXc%22", false],
  ["dQw4w9WgXcQ/../../evil", false],
  ["dQw4w9WgXcQ%2F..", false],
  ["", false],
];

/** Classification by `ContentFilter.classify`: a status shape → expected kind. */
export const classifyCases = [
  { name: "video card → video", status: { card: ytCard("dQw4w9WgXcQ", "https://www.youtube.com/watch?v=dQw4w9WgXcQ") }, expect: "video" },
  { name: "photo card → dropped", status: { card: { ...linkCard("https://img.example/p"), type: "photo" } }, expect: null },
  { name: "link card to a news site → article", status: { card: linkCard("https://news.example/story") }, expect: "article" },
  { name: "link card to a YouTube page (no oEmbed) → video", status: { card: linkCard("https://www.youtube.com/watch?v=dQw4w9WgXcQ") }, expect: "video" },
  { name: "link card to dai.ly → video", status: { card: linkCard("https://dai.ly/xc4b7qy") }, expect: "video" },
  { name: "link card to m.youtube.com → video", status: { card: linkCard("https://m.youtube.com/watch?v=dQw4w9WgXcQ") }, expect: "video" },
  {
    name: "a news URL merely containing 'peertube' → article (no substring match)",
    status: { card: linkCard("https://news.example/peertube-is-growing") },
    expect: "article",
  },
  {
    name: "a look-alike host 'notyoutube.com' → article",
    status: { card: linkCard("https://notyoutube.com/watch?v=dQw4w9WgXcQ") },
    expect: "article",
  },
  {
    name: "no card, 'youtube.com' only in the query → nothing",
    status: { url: "https://social.example/@a/1?ref=youtube.com" },
    expect: null,
  },
  {
    name: "native video attachment, no card → video",
    status: { mediaAttachments: [{ type: "video", url: "https://files.example/x.mp4" }] },
    expect: "video",
  },
  {
    name: "link card + attached clip (taz) → the article",
    status: { card: linkCard("https://taz.de/story"), mediaAttachments: [{ type: "video", url: "https://files.example/x.mp4" }] },
    expect: "article",
  },
];

/**
 * Page heads (trimmed from the real pages) for the browser check: parsed with
 * the real `DOMParser` → `MetadataEnricher.parsePage` → `resolveVideo`.
 */
export const pageCases = [
  {
    name: "tagesschau article with a clip: stays an article, offers the mp4",
    pageUrl: "https://www.tagesschau.de/ausland/amerika/iss-astronauten-ausseneinsatz-100.html",
    html: `<html><head><meta property="og:type" content="article"/><meta property="og:title" content="ISS-Astronauten"/>
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"NewsArticle","headline":"ISS-Astronauten im Außeneinsatz","articleSection":"Ausland","video":{"@type":"VideoObject","name":"Außeneinsatz","contentUrl" : "https://tagesschau-progressive.ard-mcdn.de/video/2026/1225/TV-20261225-1533-2500.webxxl.h264.mp4","duration" : "PT30S","thumbnailUrl":"https://images.tagesschau.de/x.jpg"}}]}</script></head><body></body></html>`,
    expectKind: "article",
    expect: { kind: "file", durationSec: 30 },
  },
  {
    name: "tagesschau video page: a video, its mp4",
    pageUrl: "https://www.tagesschau.de/video/video-1706050.html",
    html: `<html><head><meta property="og:type" content="video.other"/>
<meta property="og:video" content="https://www.tagesschau.de/video/video-1706050~player.html"/><meta property="og:video:secure_url" content="https://www.tagesschau.de/video/video-1706050~player.html"/>
<meta property="og:video:height" content="720"/><meta property="og:video:width" content="1280"/><meta property="og:video:type" content="text/html"/>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"VideoObject","name":"Weihnachtssingen","contentUrl" : "https://tagesschau-progressive.ard-mcdn.de/video/2026/1223/TV-20261223-1152-3500.webxxl.h264.mp4","duration" : "PT4M37S"}</script></head><body></body></html>`,
    expectKind: "video",
    expect: { kind: "file", width: 1280, height: 720, durationSec: 277 },
  },
  {
    name: "ARTE page: og:video player, JSON-LD duration",
    pageUrl: "https://www.arte.tv/de/videos/135157-000-A/haendel-der-messias/",
    html: `<html><head><meta property="og:video" content="https://www.arte.tv/embeds/de/135157-000-A"/><meta property="og:video:secure_url" content="https://www.arte.tv/embeds/de/135157-000-A"/>
<meta property="og:video:type" content="text/html"/><meta property="og:video:width" content="1280"/><meta property="og:video:height" content="720"/><meta property="og:type" content="video.other"/>
<meta name="twitter:player" content="https://www.arte.tv/embeds/de/135157-000-A"/>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"VideoObject","embedUrl":"https://www.arte.tv/embeds/de/135157-000-A","contentUrl":"https://www.arte.tv/de/videos/135157-000-A/haendel-der-messias/","duration":"PT8419S"}</script></head><body></body></html>`,
    expectKind: "video",
    expect: { kind: "iframe", rule: "arte", src: "https://www.arte.tv/embeds/de/135157-000-A?autoplay=true", width: 1280, height: 720, durationSec: 8419 },
  },
  {
    name: "Vimeo page: og:video:url keeps the unlisted hash",
    pageUrl: "https://vimeo.com/1119211110",
    html: `<html><head><meta name="twitter:player" content="https://player.vimeo.com/video/1119211110?h=7e5e4d4243"><meta property="og:type" content="video.other">
<meta property="og:video:url" content="https://player.vimeo.com/video/1119211110?h=7e5e4d4243"><meta property="og:video:type" content="text/html"><meta property="og:video:width" content="1280"><meta property="og:video:height" content="720"></head><body></body></html>`,
    expectKind: "video",
    expect: { kind: "iframe", rule: "vimeo", src: "https://player.vimeo.com/video/1119211110?h=7e5e4d4243&autoplay=1&dnt=1" },
  },
  {
    name: "ARD Mediathek page: og:type video, URL-derived embed",
    pageUrl: "https://www.ardmediathek.de/video/Y3JpZDovL3N3ci5kZS9hZXgvbzIyODg0Mzg",
    html: `<html><head><meta property="og:type" content="video.other" /><meta property="og:title" content="Ist das Leben nicht schön?" /></head><body></body></html>`,
    expectKind: "video",
    expect: { kind: "iframe", rule: "ardmediathek", src: "https://www.ardmediathek.de/embed/Y3JpZDovL3N3ci5kZS9hZXgvbzIyODg0Mzg" },
  },
  {
    name: "ZDF show page: a video page, but nothing playable (logos are not videos)",
    pageUrl: "https://www.zdf.de/nachrichten/heute-journal",
    html: `<html><head><meta property="og:type" content="video.other"/>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"NewsMediaOrganization","logo":{"@type":"ImageObject","contentUrl":"https://www.zdf.de/_next/static/media/zdf.17a41w98rm34d.png"}}</script></head><body></body></html>`,
    expectKind: "video",
    expect: null,
  },
  {
    name: "a plain news article stays an article without a video",
    pageUrl: "https://news.example/story",
    html: `<html><head><meta property="og:type" content="article"/><script type="application/ld+json">{"@type":"NewsArticle","headline":"x"}</script></head><body></body></html>`,
    expectKind: "article",
    expect: null,
  },
];

/**
 * A minimal HTML tokenizer standing in for `DOMParser` in node: it walks tags in
 * order, honours quoted attribute values, skips comments and the raw text of
 * script/style/textarea/title/xmp/noscript, and finds the first `<iframe>` —
 * enough to model what the browser parser does with these fixtures (the browser
 * check runs the same cases through the real one).
 */
export function fakeParser(html) {
  const RAW = new Set(["script", "style", "textarea", "title", "xmp", "noscript", "iframe", "noembed", "noframes"]);
  let i = 0;
  const elements = [];
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    const m = /^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(html.slice(lt));
    if (!m) {
      i = lt + 1;
      continue;
    }
    const name = m[1].toLowerCase();
    let j = lt + m[0].length;
    const attrs = new Map();
    for (;;) {
      while (j < html.length && /[\s/]/.test(html[j])) j++;
      if (j >= html.length || html[j] === ">") break;
      const an = /^[^\s/>=]+/.exec(html.slice(j));
      if (!an) {
        j++;
        continue;
      }
      j += an[0].length;
      let value = "";
      while (/\s/.test(html[j] ?? "")) j++;
      if (html[j] === "=") {
        j++;
        while (/\s/.test(html[j] ?? "")) j++;
        const q = html[j];
        if (q === '"' || q === "'") {
          const end = html.indexOf(q, j + 1);
          value = html.slice(j + 1, end < 0 ? html.length : end);
          j = end < 0 ? html.length : end + 1;
        } else {
          const uv = /^[^\s>]*/.exec(html.slice(j))[0];
          value = uv;
          j += uv.length;
        }
      }
      const key = an[0].toLowerCase();
      if (!attrs.has(key)) attrs.set(key, value.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'"));
    }
    elements.push({ name, getAttribute: (n) => (attrs.has(n) ? attrs.get(n) : null) });
    i = j + 1;
    if (RAW.has(name)) {
      const close = html.toLowerCase().indexOf(`</${name}`, i);
      i = close < 0 ? html.length : close;
    }
  }
  return {
    querySelector: (sel) => elements.find((e) => e.name === sel) ?? null,
  };
}

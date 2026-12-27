/**
 * The seeded news the video checks run against (scripts/dev/verify-video.mjs in
 * Chrome, scripts/dev/verify-firefox.mjs --video in Firefox): one item per
 * provider, with the real URLs those services served in December 2026 — so
 * the "play" checks need the network, everything before play does not.
 *
 * Every poster is a Mastodon-cached card image or attachment preview (on
 * files.mastodon.social), never a video host: the page must not contact a
 * video host before the user presses play.
 */

import { item } from "./front-page.fixtures.mjs";

const MS = "https://files.mastodon.social";
const POST = (path) => `https://mastodon.social/${path}`;

/** Hosts that belong to the video providers (requests to them = a player loading). */
export const VIDEO_HOSTS = [
  "youtube-nocookie.com",
  "youtube.com",
  "ytimg.com",
  "googlevideo.com",
  "vimeo.com",
  "vimeocdn.com",
  "peertube.magdowski.de",
  "arte.tv",
  "ardmediathek.de",
  "ard-mcdn.de",
  "tagesschau.de",
];

/** The playable items, by key — `seedItems()` puts them first, in this order. */
export const VIDEOS = {
  youtube: {
    canonicalUrl: "https://www.youtube.com/watch?v=zgWVsSY8yRk",
    postUrl: POST("@pasci_lei/117841383357339701"),
    kind: "video",
    title: "ARD Tagesschau Intros History since 1952",
    outletDomain: "youtube.com",
    imageUrl: `${MS}/cache/preview_cards/images/219/894/518/original/3f63d6a3b58f208f.jpg`,
    video: {
      kind: "iframe",
      src: "https://www.youtube-nocookie.com/embed/zgWVsSY8yRk?autoplay=1&rel=0",
      poster: `${MS}/cache/preview_cards/images/219/894/518/original/3f63d6a3b58f208f.jpg`,
      width: 200,
      height: 113,
      durationSec: 0,
      provider: "YouTube",
      rule: "youtube",
    },
  },
  peertube: {
    canonicalUrl: "https://peertube.magdowski.de/w/7wfRfe4eL8yVyXayq9yxpZ",
    postUrl: POST("@someone/117800000000000001"),
    kind: "video",
    title: "Netzwerksimulation mit QSPICE – DC, AC, Ortskurve, transient",
    outletDomain: "peertube.magdowski.de",
    imageUrl: `${MS}/cache/preview_cards/images/219/802/300/original/9dca302dc80bca7a.jpg`,
    video: {
      kind: "iframe",
      src: "https://peertube.magdowski.de/videos/embed/7wfRfe4eL8yVyXayq9yxpZ?autoplay=1&p2p=0",
      poster: `${MS}/cache/preview_cards/images/219/802/300/original/9dca302dc80bca7a.jpg`,
      width: 560,
      height: 315,
      durationSec: 6487,
      provider: "PeerTube",
      rule: "peertube",
    },
  },
  vimeo: {
    canonicalUrl: "https://vimeo.com/1119211110",
    postUrl: POST("@someone/117800000000000002"),
    kind: "video",
    title: "Een donkere spiegel / A dark mirror (Graindelavoix, 2025)",
    outletDomain: "vimeo.com",
    imageUrl: `${MS}/cache/preview_cards/images/217/578/669/original/e04b6d30b370f9d8.jpeg`,
    video: {
      kind: "iframe",
      src: "https://player.vimeo.com/video/1119211110?autoplay=1&dnt=1",
      poster: `${MS}/cache/preview_cards/images/217/578/669/original/e04b6d30b370f9d8.jpeg`,
      width: 426,
      height: 240,
      durationSec: 0,
      provider: "Vimeo",
      rule: "vimeo",
    },
  },
  native: {
    canonicalUrl: POST("@cupure/117847599047528258"),
    postUrl: POST("@cupure/117847599047528258"),
    kind: "video",
    title: "The day's top 7 news stories — December 25, 2026.",
    outletDomain: "mastodon.social",
    imageUrl: `${MS}/media_attachments/files/117/847/598/662/141/485/small/bdd248f0123b8bc0.png`,
    video: {
      kind: "file",
      src: `${MS}/media_attachments/files/117/847/598/662/141/485/original/bdd248f0123b8bc0.mp4`,
      poster: `${MS}/media_attachments/files/117/847/598/662/141/485/small/bdd248f0123b8bc0.png`,
      width: 1080,
      height: 1920,
      durationSec: 37.266667,
      provider: "",
      rule: "file",
    },
  },
  tagesschau: {
    canonicalUrl: "https://www.tagesschau.de/video/video-1706050.html",
    postUrl: POST("@someone/117800000000000003"),
    kind: "video",
    title: "Oliver Mayer, WDR, zum großen ARD-Weihnachtssingen in sechs Stadien",
    outletDomain: "tagesschau.de",
    imageUrl: `${MS}/cache/preview_cards/images/219/755/892/original/fda318621c89dfec.jpg`,
    video: {
      kind: "file",
      src: "https://tagesschau-progressive.ard-mcdn.de/video/2026/1223/TV-20261223-1152-3500.webxxl.h264.mp4",
      poster: `${MS}/cache/preview_cards/images/219/755/892/original/fda318621c89dfec.jpg`,
      width: 1280,
      height: 720,
      durationSec: 277,
      provider: "tagesschau.de",
      rule: "file",
    },
  },
  arte: {
    canonicalUrl: "https://www.arte.tv/de/videos/135157-000-A/haendel-der-messias",
    postUrl: POST("@ford____prefect/117847496506422102"),
    kind: "video",
    title: "Händel: Der Messias – Klaas Stok & NDR Vokalensemble",
    outletDomain: "arte.tv",
    imageUrl: `${MS}/cache/preview_cards/images/217/482/149/original/81097984c5edc770.jpg`,
    video: {
      kind: "iframe",
      src: "https://www.arte.tv/embeds/de/135157-000-A?autoplay=true",
      poster: `${MS}/cache/preview_cards/images/217/482/149/original/81097984c5edc770.jpg`,
      width: 1280,
      height: 720,
      durationSec: 8419,
      provider: "ARTE",
      rule: "arte",
    },
  },
  ard: {
    canonicalUrl: "https://www.ardmediathek.de/video/Y3JpZDovL3N3ci5kZS9hZXgvbzIyODg0Mzg",
    postUrl: POST("@someone/117800000000000004"),
    kind: "video",
    title: "Ist das Leben nicht schön?",
    outletDomain: "ardmediathek.de",
    imageUrl: null,
    video: {
      kind: "iframe",
      src: "https://www.ardmediathek.de/embed/Y3JpZDovL3N3ci5kZS9hZXgvbzIyODg0Mzg",
      poster: null,
      width: 0,
      height: 0,
      durationSec: 7511,
      provider: "ARD Mediathek",
      rule: "ardmediathek",
    },
  },
  article: {
    canonicalUrl: "https://www.tagesschau.de/ausland/amerika/iss-astronauten-ausseneinsatz-100.html",
    postUrl: "https://chaos.social/@raumfahrttutnot/117846272793611007",
    kind: "article",
    title: "Astronauten im Außeneinsatz zur Reparatur der ISS",
    outletDomain: "tagesschau.de",
    imageUrl: `${MS}/cache/preview_cards/images/219/973/514/original/8d97403079a75a4c.jpg`,
    video: {
      kind: "file",
      src: "https://tagesschau-progressive.ard-mcdn.de/video/2026/1225/TV-20261225-1533-2500.webxxl.h264.mp4",
      poster: `${MS}/cache/preview_cards/images/219/973/514/original/8d97403079a75a4c.jpg`,
      width: 0,
      height: 0,
      durationSec: 30,
      provider: "tagesschau.de",
      rule: "file",
    },
  },
};

/** What makes the account that posts them all an outlet's own (`sourceBook`): only newsrooms' videos are shown. */
export function seedSources(instance) {
  const at = Date.now();
  const today = Math.floor(at / 86_400_000);
  const site = { at, news: 3, article: 0, page: 0, stories: 3, by: { a: today }, days: [today], sections: {} };
  return { sites: { "videos.example": site }, accounts: { [`videos@${instance}`]: { at, links: 3, to: { "videos.example": { n: 3, articles: 3, days: [today], byName: true, inProfile: true } } } } };
}

/**
 * All of them: the playable items above (in that rank order), a video nothing
 * can play (Dailymotion — opens on the site), and articles that matter more, so
 * that the top of the page is theirs.
 * `instance` is the fake instance's host.
 */
export function seedItems(instance, articles = 14) {
  const now = Date.now();
  const base = (i) => ({
    sharers: { [String(9000 + i)]: { favourites: 5, reblogs: 1, at: now, acct: `videos@${instance}`, followed: true } },
    claim: "news",
    sourcePostCreatedAt: new Date(now - i * 60_000).toISOString(),
    description: "A short description of the story that appears beneath the headline.",
    tags: ["news"],
    topics: ["politics"], // "news" is none: a rubric
    engagement: { favourites: 5, reblogs: 1 },
    popularity: 0,
    score: 1 - i / 100,
    interestSignal: 0,
    gatingTopic: null,
    read: false,
  });
  const items = Object.values(VIDEOS).map((v, i) => ({ ...base(i), ...v }));
  let i = items.length;
  items.push({
    ...base(i++),
    canonicalUrl: "https://dai.ly/xc4b7qy",
    postUrl: `https://${instance}/@n/8999`,
    kind: "video",
    title: "A Dailymotion video (no player here: opens on the site)",
    outletDomain: "dai.ly",
    imageUrl: null,
  });
  // One has a picture: otherwise a video would be the only fresh story that can lead the overview.
  for (let k = 0; k < articles; k++) items.push({ ...item(k, { ageMin: 1 }, now), imageUrl: k === 0 ? `${MS}/cache/preview_cards/images/1/original/article.jpg` : null, popularity: 1 });
  return items;
}

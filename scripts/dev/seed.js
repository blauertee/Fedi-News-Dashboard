/*
 * Page-side seed for scripts/dev/shot.mjs (SEED=scripts/dev/seed.js): plants a
 * fake logged-in session and 24 cached stories through the dev debug
 * hook (`window.__fedi`, localhost only), so the front page renders without a real
 * instance. The fetch that follows fails against `social.invalid`, which is
 * expected; the page stays up.
 *
 * Mix: every 3rd item is untagged, every 5th a video, item 2 is "loved",
 * item 3 "suppressed", item 4 carries a hostile image URL (must not inject
 * CSS), others a plain http(s) image that simply fails to load.
 *
 * Keys/revisions mirror WallCacheStore, OAuthClient and storage/keys.ts — bump
 * them here if those change (AGENTS.md Rule 4), or the seed is discarded.
 */
(async () => {
  const s = window.__fedi.storage;
  const now = new Date().toISOString();
  const image = (i) =>
    i === 4 ? "https://img.example/x.png'),url(https://evil.example/" : i % 2 ? "https://img.example/" + i + ".png" : null;
  // A word of its own for every story, or they would be taken for one event.
  const WORDS = "Harbour Bridge Theatre Forest Railway Market Museum Budget Glacier Library Airport Festival Orchard Tunnel Lighthouse Stadium Quarry Castle Hospital Vineyard Reservoir Observatory Shipyard Monastery".split(" ");
  const mk = (i, kind, topics, title) => ({
    canonicalUrl: "https://news.example/a" + i,
    postUrl: "https://social.example/@n/" + i,
    sharers: { [String(i)]: { favourites: i, reblogs: 1, at: Date.now(), followed: true } },
    claim: "news",
    sourcePostCreatedAt: now,
    kind,
    title,
    description:
      "Story " + i + " in two sentences. They stand under the headline of the larger story.",
    imageUrl: image(i),
    outletDomain: "news.example",
    tags: topics,
    topics,
    engagement: { favourites: i, reblogs: 1 },
    popularity: (i % 10) / 10,
    score: 1 - i / 30,
    interestSignal: i === 2 ? 0.5 : i === 3 ? -0.5 : 0,
    gatingTopic: i === 3 ? "sports" : null,
    read: false,
  });
  const items = [];
  for (let i = 0; i < 24; i++) {
    const topics = i % 3 === 0 ? [] : ["politics", "climateChange"];
    const title = "Headline " + i + ": " + WORDS[i] + " makes the news today";
    items.push(mk(i, i % 5 === 0 ? "video" : "article", topics, title));
  }
  await s.set("SECRET", "instance", "social.invalid", 1);
  await s.set("SECRET", "accessToken", "x", 1);
  await s.set("CACHE", "wallItems", items, 10); // REV.wallItems of front-page.fixtures.mjs
  await s.set("CACHE", "lastFetchAt", Date.now(), 1);
  return "seeded";
})();

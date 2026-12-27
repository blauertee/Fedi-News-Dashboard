/**
 * Same story: which items `src/pipeline/StoryClusterer.ts` takes for one event.
 * Runs in Node against the compiled output in public/dist (`npm test` builds
 * first), with the shipped public/config.json, on hand-labelled real headlines
 * (scripts/fixtures/cluster/headlines.json).
 *
 * A wrong merge hides a story, a missed one repeats a headline. So: no wrong
 * merge at all on the labelled headlines, none on made-up look-alikes (two
 * events of one day worded the same, which two weeks of real news hold few of;
 * fixtures/cluster/lookalikes.json), and a floor on what is found.
 *
 * Run: `npm test` (or `tsc && node scripts/cluster.test.mjs`).
 */
import { readFileSync } from "node:fs";

const B = "../public/dist";
const configFile = JSON.parse(readFileSync(new URL("../public/config.json", import.meta.url), "utf8"));
globalThis.__APP_CONFIG__ = structuredClone(configFile);
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
const { loadConfig, getConfig, DEFAULT_CONFIG } = await import(`${B}/config/Config.js`);
await loadConfig();
const { clusterStories, sameStory, storyMatcher, storyMatcherInSlices, why } = await import(`${B}/pipeline/StoryClusterer.js`);
const { inSlices } = await import(`${B}/util/breath.js`);
const { outletRank } = await import(`${B}/pipeline/outletIdentity.js`);
const { compose, visibleStories } = await import(`${B}/ui/editionLogic.js`);

let passed = 0;
const failures = [];
function check(name, cond, detail = "") {
  if (cond) passed++;
  else failures.push(detail === "" ? name : `${name} — ${detail}`);
}

const HOUR = 3_600_000;
const K = getConfig().pipeline.storyClusterer;
const NOW = Date.parse("2026-12-22T18:00:00Z");

/** Deterministic PRNG so property tests are reproducible. */
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
function shuffled(list, rand) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

let made = 0;
function item(title, description = "", over = {}) {
  const { ageH = 1, ...rest } = over;
  const id = ++made;
  const outletDomain = rest.outletDomain ?? `o${id}.example`;
  return {
    canonicalUrl: `https://${outletDomain}/${id}`,
    postUrl: null,
    sharers: { [`s${id}`]: { favourites: 1, reblogs: 0, at: 0 } },
    sourcePostCreatedAt: new Date(NOW - ageH * HOUR).toISOString(),
    kind: "article",
    title,
    description,
    imageUrl: "https://i.example/p.jpg",
    outletDomain,
    tags: [],
    topics: [],
    engagement: { favourites: 1, reblogs: 0 },
    popularity: 0.5,
    score: 0.5,
    interestSignal: 0,
    gatingTopic: null,
    read: false,
    ...rest,
  };
}
const urls = (story) => [story.leadUrl, ...story.memberUrls];
const together = (stories, a, b) => stories.some((s) => urls(s).includes(a.canonicalUrl) && urls(s).includes(b.canonicalUrl));

// ---- the labelled headlines -----------------------------------------------------

const F = JSON.parse(readFileSync(new URL("./fixtures/cluster/headlines.json", import.meta.url), "utf8"));
const news = F.items.map((i) =>
  item(i.title, i.teaser ?? "", {
    canonicalUrl: i.url,
    outletDomain: i.outlet,
    tags: i.tags ?? [],
    sourcePostCreatedAt: i.at,
  }),
);
const at = news.map((i) => Date.parse(i.sourcePostCreatedAt));
const storyOf = new Map(Object.entries(F.stories).flatMap(([name, members]) => members.map((m) => [m, name])));
const key = (a, b) => `${Math.min(a, b)}-${Math.max(a, b)}`;
const different = new Set(F.different.map(([a, b]) => key(a, b)));
const related = new Set(F.related.flatMap((m) => m.flatMap((a) => m.map((b) => key(a, b)))));

/** What the labels say about two items: "same", "different", or null if they don't. */
function label(a, b) {
  if (different.has(key(a, b))) return "different";
  const [x, y] = [storyOf.get(a), storyOf.get(b)];
  if (!x || !y) return null;
  if (x === y) return "same";
  return related.has(key(a, b)) ? null : "different";
}

{
  // Pools as the page has them: the last 36 hours, every half a day, of someone
  // who follows everything, a dozen German outlets, a handful, or a mix of both
  // languages. Which words are rare depends on the pool, so all have to hold.
  const follows = {
    everything: null,
    "12 German outlets": ["tagesschau.de", "zdfheute.de", "deutschlandfunk.de", "spiegel.de", "zeit.de", "taz.de", "br.de", "t-online.de", "dw.com", "heise.de", "ksta.de", "faz.net"],
    "4 German outlets": ["tagesschau.de", "zdfheute.de", "deutschlandfunk.de", "br.de"],
    "mixed languages": ["tagesschau.de", "spiegel.de", "derstandard.at", "watson.ch", "bbc.co.uk", "dw.com", "france24.com", "cbsnews.com", "aljazeera.com", "npr.org", "nytimes.com"],
  };
  const judged = { same: new Set(), different: new Set() };
  const hard = new Set();
  const wrong = new Set();
  let pairs = 0;
  let found = 0;
  let repeats = 0;
  let left = 0;
  let clusters = 0;
  for (const outlets of Object.values(follows)) {
    for (let end = Math.min(...at) + 12 * HOUR; end < Math.max(...at) + 12 * HOUR; end += 12 * HOUR) {
      const pool = news.flatMap((i, n) =>
        at[n] <= end && at[n] > end - 36 * HOUR && (!outlets || outlets.includes(i.outletDomain)) ? [n] : [],
      );
      const matcher = storyMatcher(pool.map((n) => news[n]));
      const stories = matcher.cluster(pool.map((n) => news[n]));
      const groupOf = new Map(stories.flatMap((s, g) => urls(s).map((u) => [u, g])));
      clusters += stories.filter((s) => s.memberUrls.length > 0).length;
      for (const a of pool) {
        for (const b of pool) {
          if (a >= b) continue;
          const says = label(a, b);
          if (!says) continue;
          const one = groupOf.get(news[a].canonicalUrl) === groupOf.get(news[b].canonicalUrl);
          if (says === "same" && Math.abs(at[a] - at[b]) <= K.windowMs) {
            judged.same.add(key(a, b));
            pairs++;
            if (one) found++;
          }
          if (says === "different") {
            judged.different.add(key(a, b));
            if (different.has(key(a, b))) hard.add(key(a, b));
            if (one || matcher.sameStory(news[a], news[b])) wrong.add(`${news[a].title} // ${news[b].title}`);
          }
        }
      }
      // What the reader sees: how often a story is still on the page again.
      const events = new Map();
      for (const n of pool) {
        const name = storyOf.get(n);
        if (name) events.set(name, [...(events.get(name) ?? []), groupOf.get(news[n].canonicalUrl)]);
      }
      for (const groups of events.values()) {
        repeats += groups.length - 1;
        left += new Set(groups).size - 1;
      }
    }
  }
  const recall = found / pairs;
  console.log(
    `  labelled: ${judged.same.size} same-story pairs, ${hard.size} hard negatives (${judged.different.size} different pairs in all); ` +
      `wrong merges ${wrong.size}, recall ${recall.toFixed(3)}, repeated headlines removed ${(1 - left / repeats).toFixed(3)}, ${clusters} stories`,
  );
  check("labels: enough same-story pairs", judged.same.size >= 60, judged.same.size);
  check("labels: enough hard negatives", hard.size >= 150, hard.size);
  check("precision 1.0: no two different events are ever one story", wrong.size === 0, [...wrong].join("\n      "));
  // Today 0.449 and 0.505. The floors leave a little room for a stricter setting,
  // but not for one that hardly finds anything.
  check("recall holds", recall >= 0.42, recall.toFixed(3));
  check("nearly half of the repeated headlines go", 1 - left / repeats >= 0.47, (1 - left / repeats).toFixed(3));
}

// ---- look-alikes: the same kind of event twice on one day -------------------------

{
  const { tuned, checked, unseen } = JSON.parse(readFileSync(new URL("./fixtures/cluster/lookalikes.json", import.meta.url), "utf8"));
  const newest = Math.max(...at);
  const recent = news.filter((_, n) => at[n] > newest - 36 * HOUR);
  const few = recent.filter((i) => ["tagesschau.de", "zdfheute.de", "deutschlandfunk.de", "br.de"].includes(i.outletDomain));
  for (const [set, pairs] of Object.entries({ tuned, checked, unseen })) {
    const merged = new Set();
    for (const pool of [recent, few]) {
      for (const { kind, a, b } of pairs) {
        const x = item(...a, { sourcePostCreatedAt: new Date(newest - 3 * HOUR).toISOString() });
        const y = item(...b, { sourcePostCreatedAt: new Date(newest - HOUR).toISOString() });
        if (storyMatcher([...pool, x, y]).sameStory(x, y)) merged.add(kind);
      }
    }
    check(`look-alikes (${set}): ${pairs.length} pairs, none one story`, pairs.length >= 30 && merged.size === 0, [...merged].join(", "));
  }
}

// ---- properties -----------------------------------------------------------------

const pool = news.filter((_, n) => at[n] > Date.parse("2026-12-24T09:00:00Z"));
{
  const expected = JSON.stringify(clusterStories(pool));
  const rand = rng(7);
  for (let run = 0; run < 8; run++) {
    check("same stories whatever the order of the items", JSON.stringify(clusterStories(shuffled(pool, rand))) === expected);
  }
  const twice = [...pool, ...pool.slice(0, 40).map((i) => ({ ...i }))];
  check("an address listed twice changes nothing", JSON.stringify(clusterStories(shuffled(twice, rand))) === expected);

  const stories = clusterStories(pool);
  const all = stories.flatMap(urls);
  check("every item is in exactly one story", all.length === pool.length && new Set(all).size === pool.length);
  check("the pool does have stories by several outlets", stories.filter((s) => s.memberUrls.length > 1).length > 10);

  const matcher = storyMatcher(pool);
  const byUrl = new Map(pool.map((i) => [i.canonicalUrl, i]));
  const members = stories.map((s) => urls(s).map((u) => byUrl.get(u)));
  check(
    "sameStory agrees with the stories",
    members.every((m) => m.every((a) => m.every((b) => matcher.sameStory(a, b) && matcher.sameStory(b, a)))),
  );
  check(
    "an outlet is in a story once, near-copies aside",
    members.every((m) =>
      m.every((a) => m.every((b) => a === b || a.outletDomain !== b.outletDomain || matcher.why(a, b).cosine >= K.sameOutletThreshold)),
    ),
  );
  const half = pool.filter((_, n) => n % 2 === 0);
  const some = matcher.cluster([...half, item("Not in the pool")]);
  check("cluster() answers for the items it is asked about", some.flatMap(urls).length === half.length + 1);

  const frozen = pool.map((i) => Object.freeze({ ...i, tags: Object.freeze([...i.tags]) }));
  check("the items aren't touched", JSON.stringify(clusterStories(Object.freeze(frozen))) === expected);
}
{
  // The two-item form is `clusterStories` on just the two.
  const rand = rng(3);
  const sample = shuffled(F.different, rand).slice(0, 60).concat(
    shuffled(Object.values(F.stories), rand).slice(0, 60).map((m) => [m[0], m[1]]),
  );
  check(
    "sameStory(a, b) is clusterStories([a, b])",
    sample.every(([a, b]) => sameStory(news[a], news[b]) === (clusterStories([news[a], news[b]]).length === 1)),
  );
}

// ---- the rules --------------------------------------------------------------------

const FLOOD = ["Mindestens 115 Tote bei Überschwemmungen in Kinshasa", "Nach heftigen Regenfällen sind in der kongolesischen Hauptstadt Kinshasa mindestens 115 Menschen ums Leben gekommen. Die Behörden suchen weiter nach Vermissten."];
const FLOOD_2 = ["DR Kongo: Mindestens 115 Tote nach schwerem Regen in Kinshasa", "Überschwemmungen und Erdrutsche haben in Kongos Hauptstadt Kinshasa 115 Menschen getötet. Die Regierung rief Staatstrauer aus, die Behörden suchen Vermisste."];
{
  const a = item(...FLOOD);
  const b = item(...FLOOD_2, { ageH: 9 });
  check("two outlets, one event", sameStory(a, b) && clusterStories([a, b]).length === 1);
  const w = why(a, b);
  check("why: the words and the score", w.same && w.mismatch === null && w.score >= w.threshold && w.sharedTitle.includes("kinshasa") && w.languages.join() === "de,de", JSON.stringify(w));

  const late = item(...FLOOD_2, { ageH: 1 + K.windowMs / HOUR + 1 });
  check("too far apart in time", why(a, late).mismatch === "window" && !sameStory(a, late));
  const undated = item(...FLOOD_2, { sourcePostCreatedAt: "soon" });
  check("an unreadable date is never the same time", !sameStory(a, undated));
}
{
  // Same names, same numbers, another language.
  const de = item("Finnland: Marschflugkörper aus Russland über Oulu abgeschossen", "Das finnische Militär hat über Oulu einen russischen Marschflugkörper vom Typ Kalibr abgeschossen, sagt Präsident Stubb.");
  const en = item("Finland: Kalibr missile shot down over Oulu, says Stubb", "The Finnish military has shot down a Russian Kalibr cruise missile over Oulu, says President Alexander Stubb.");
  const en2 = item("Finland shoots down Russian Kalibr missile over Oulu", "President Alexander Stubb says the military shot down the cruise missile, a Kalibr, after it had entered from Russia.");
  const stories = clusterStories([de, en, en2]);
  check("languages are never mixed", !together(stories, de, en) && why(de, en).mismatch === "language", JSON.stringify(why(de, en)));
  check("English works like German", together(stories, en, en2), JSON.stringify(why(en, en2)));
  check("unless it is the same address", sameStory(de, { ...en, canonicalUrl: de.canonicalUrl }) && clusterStories([de, { ...en, canonicalUrl: de.canonicalUrl }]).length === 1);
  const unknown = [item("Macron, Merz, Tusk", ""), item("Macron, Merz, Tusk", "")];
  check("an unknown language stays alone", clusterStories(unknown).length === 2 && why(...unknown).mismatch === "language");
}
{
  const outletDomain = "o.example";
  const first = item(...FLOOD, { outletDomain, ageH: 10 });
  const followUp = item(...FLOOD_2, { outletDomain, ageH: 2 });
  const copy = item(FLOOD[0], FLOOD[1].replace("heftigen", "schweren"), { outletDomain, ageH: 8 });
  check("an outlet's follow-up is another story", !sameStory(first, followUp) && sameStory({ ...first, outletDomain: "other.example" }, followUp));
  check("an outlet's near-copy isn't", sameStory(first, copy), JSON.stringify(why(first, copy)));
  const other = item(...FLOOD_2, { ageH: 5 });
  const stories = clusterStories([first, followUp, other]);
  check("another outlet doesn't bring an outlet's two articles together", !together(stories, first, followUp) && stories.length === 2);
  const later = 10 + K.sameOutletWindowMs / HOUR + 1;
  check("what an outlet writes much the same the next day stays apart", !sameStory(first, item(FLOOD[0], FLOOD[1].replace("heftigen", "schweren"), { outletDomain, ageH: later })));
  check("…a line it repeats every day, too", !sameStory(item("Das Wetter morgen", "So wird es in den Regionen.", { outletDomain }), item("Das Wetter morgen", "So wird es in den Regionen.", { outletDomain, ageH: later })));
}
{
  // What "elsewhere" goes by.
  const quake = (place, more = "") => item(`Erdbeben erschüttert Küste von ${place}`, `Ein Beben der Stärke 6,1 hat am Morgen die Küste erschüttert, Berichte über Schäden gibt es nicht. ${more}`);
  check("each names another place: two events", why(quake("Chile"), quake("Japan")).mismatch === "elsewhere");
  check("…unless one of them mentions the other's", why(quake("Chile"), quake("Valparaíso", "Das liegt in Chile.")).mismatch === null, JSON.stringify(why(quake("Chile"), quake("Valparaíso", "Das liegt in Chile."))));
  const fire = (dateline, town) => item(`${dateline}: Zwei Tote bei Brand in Mehrfamilienhaus`, `In ${town} sind bei einem Wohnungsbrand zwei Menschen gestorben. Die Ursache ist noch unklar.`);
  check("a dateline is a place", why(fire("Duisburg", "Duisburg"), fire("Essen", "Essen")).mismatch === "elsewhere");
  check("a kicker isn't", sameStory(fire("Unglück", "Duisburg"), fire("Feuerwehreinsatz", "Duisburg")));
  const toll = (n) => item(`Mindestens ${n} Tote bei Überschwemmungen in Kinshasa`, FLOOD[1]);
  check("a rising death toll is one event", sameStory(toll(115), toll(142)));
  check("groups keep them apart too", (() => {
    const both = item("Erdbeben erschüttern Küsten von Chile und Japan", "Zwei Beben haben am Morgen die Küsten erschüttert, Berichte über Schäden gibt es nicht.");
    const [chile, japan] = [quake("Chile"), quake("Japan")];
    return !together(clusterStories([chile, japan, both]), chile, japan);
  })());
}
{
  // An article under two addresses: a page that is kept up to date gets a new one, and both are linked.
  const twice = (title, text, over = {}, second = {}) => {
    const [a, b] = [item(title, text, { outletDomain: "blatt.example", ...over }), item(title, text, { outletDomain: "blatt.example", ...over, ...second })];
    const m = storyMatcher([a, b]);
    return { stories: m.cluster([a, b]).length, same: m.sameStory(a, b) && m.alike(a, b) };
  };
  const evening = "Clint Eastwood ist gestorben, ein früherer Präsident kritisiert den Kanzler. Und: ein Streit um Abfindungen. Das ist die Lage am Dienstagabend.";
  const one = ({ stories, same }) => stories === 1 && same;
  check("one address after another: an issue of a recurring format is there once", one(twice("Die Lage am Abend: Hollywoods letzter Titan", evening)));
  check("…a live ticker, too, whatever its address was at noon", one(twice("Wahl im Liveticker: Landtag stimmt für den Antrag der Regierung", "Alle Entwicklungen der Sitzung.", {}, { ageH: 9 })));
  check("…in a language the matcher doesn't know", one(twice("Il giocatore di basket ha detto di aver sofferto", "Ne ha parlato in un video pubblicato online")));
  check("…a day and a half later", one(twice("Kein Verbrenner-Aus ab 2035: Warum sich Tankstellen verändern", "Der Verkauf von Benzin geht zurück, die Pächter suchen neue Geschäfte.", {}, { ageH: 34 })));
  check("two issues of a format are two", twice("Tagesschau in 100 Sekunden", "Die wichtigsten Nachrichten des Tages.", {}, { ageH: 13 }).stories === 2);
  check("…also with a time in the headline", twice("tagesschau 20:00 Uhr", "Die Nachrichten der ARD.", {}, { ageH: 25 }).stories === 2);
  check("the headline alone is not enough", twice("Guten Morgen, Musterland: Der Nachrichtenüberblick", "Streit im Bundesrat, Schnee im Süden.", {}, { ageH: 24, description: "Neue Preise bei der Bahn, Glatteis im Norden." }).stories === 2);
  check("…nor are headline and no teaser", twice("Der Morgen im ganzen Land heute", "", {}, { ageH: 24 }).stories === 2);
  check("another outlet with the same agency text is another report, and goes by the usual rules", storyMatcher([item("Die Lage am Abend: Hollywoods letzter Titan", evening), item("Die Lage am Abend: Hollywoods letzter Titan", evening)]).cluster([]).length === 0 && twice("Die Lage am Abend: Hollywoods letzter Titan", evening, {}, { outletDomain: "anzeiger.example" }).stories === 2);

  const formats = [
    "tagesschau in 100 Sekunden",
    "tagesschau 20:00 Uhr, 22.12.2026",
    "Liveblog zum Hochwasser: Pegel der Elbe steigen weiter an",
    "+++ Newsblog zum Hochwasser: Pegel der Elbe steigen weiter an +++",
    "Russland-Ukraine-Krieg im News-Ticker vom 21. bis 27. Dezember",
    "Die Lage am Abend: Die Pegel der Elbe steigen weiter an",
    "Kommentar: Die Pegel der Elbe steigen weiter an",
    "11KM: der tagesschau-Podcast über die Pegel der Elbe",
    "Wetter in Deutschland: Die Pegel der Elbe steigen weiter an",
    "Quiz of the Year 2026: How well do you know the river Elbe?",
    "Dax schließt im Minus: Die Pegel der Elbe steigen weiter an",
    "Morning briefing: the river Elbe is still rising in Germany",
  ];
  const teaser = "Die Nachrichten des Tages: In Dresden und in Magdeburg steigen die Pegel der Elbe weiter, die Deiche halten noch.";
  for (const title of formats) {
    check(`a recurring format stays alone: ${title}`, clusterStories([item(title, teaser), item(title, teaser)]).length === 2);
  }
  const story = "Hochwasser: Pegel der Elbe steigen weiter an";
  check("while a story of those words doesn't", clusterStories([item(story, teaser), item(story, teaser)]).length === 1);
}
{
  const klopp = item("Bundestrainer über Selbstoptimierung: Jürgen Klopp rät zur Zahnpflege", "Jürgen Klopp spricht über seine Zähne und darüber, was er an sich machen ließ.");
  const team = item("Jürgen Klopp über das DFB-Team: »Wir sind kein Traumlos mehr«", "Der Bundestrainer Jürgen Klopp hat vor der Auslosung über die Chancen der Mannschaft gesprochen.");
  const w = why(klopp, team);
  check("a name is one fact, and not enough", !w.same && w.facts.title === 1 && w.sharedTitle.length === 2, JSON.stringify(w));

  const veto = item("Trump legt Veto gegen Gesetz zur Epstein-Aufarbeitung ein", "Der US-Präsident Trump blockiert das Gesetz zur Aufarbeitung des Epstein-Skandals mit seinem Veto.");
  const senate = item("US-Senat überstimmt Trumps Veto gegen Gesetz zur Epstein-Aufarbeitung", "Das Gesetz zur Aufarbeitung des Epstein-Skandals kommt gegen das Veto von US-Präsident Trump.");
  check("a turn of events is a new story", why(veto, senate).mismatch === "turn" && !sameStory(veto, senate));
  const house = item("Kongress überstimmt Trumps Veto gegen das Epstein-Gesetz", "Der US-Senat stimmte für das Gesetz zur Aufarbeitung des Epstein-Skandals, trotz Trumps Veto.");
  check("reported by two, it is one", sameStory(senate, house), JSON.stringify(why(senate, house)));

  const tags = ["hochwasser", "kinshasa", "kongo", "regen", "katastrophe", "afrika", "klima", "wetter"];
  const stuffed = [
    item("Was das Klima mit den Städten macht", "Die Forscher haben sich die Folgen für viele Orte angesehen.", { tags }),
    item("Regierung sucht nach Geld für den Wiederaufbau", "Der Minister will in der Sitzung nicht über die Schulden sprechen.", { tags }),
  ];
  check("shared tags alone are not enough", !sameStory(...stuffed), JSON.stringify(why(...stuffed)));
}
{
  const many = Array.from({ length: K.maxSize + 3 }, (_, n) => item(...FLOOD, { ageH: 1 + n / 10 }));
  const sizes = clusterStories(many).map((s) => urls(s).length);
  check("no story is larger than maxSize", Math.max(...sizes) === K.maxSize && sizes.reduce((a, b) => a + b) === many.length, sizes.join());
}
{
  const plain = item(...FLOOD, { popularity: 0.9, imageUrl: null });
  const flagged = item(...FLOOD_2, { popularity: 0.8, flags: { paywalled: true } });
  const best = item(...FLOOD, { popularity: 0.4, outletDomain: "best.example", ageH: 3 });
  const again = item(...FLOOD, { popularity: 0.3, outletDomain: "best.example", ageH: 2 });
  const [story] = clusterStories([plain, flagged, best, again]);
  check("the lead has a picture and isn't flagged", story.leadUrl === best.canonicalUrl);
  // The user's main sources ("Leitquellen") come before picture and popularity.
  const lead = (items, ...main) => clusterStories(items, { leadRank: outletRank(main) });
  const all = [plain, flagged, best, again];
  const [preferred] = lead(all, plain.outletDomain);
  check("a main source leads, even without a picture", preferred.leadUrl === plain.canonicalUrl);
  check("…and the same articles are in the story", [...urls(preferred)].sort().join() === [...urls(story)].sort().join());
  check("…the more preferred of two", lead(all, "best.example", plain.outletDomain)[0].leadUrl === best.canonicalUrl);
  check("…also when the list names its account", lead([{ ...plain, sharers: { 1: { favourites: 0, reblogs: 0, at: 0, acct: "zeitung@news.example" } } }, best], "zeitung@news.example")[0].leadUrl === plain.canonicalUrl);
  check("…but not with an article for subscribers only", lead(all, flagged.outletDomain)[0].leadUrl === best.canonicalUrl);
  check("a main source that has nothing on it changes nothing", JSON.stringify(lead(all, "other.example")) === JSON.stringify([story]));
  check("…in any order of the pool", JSON.stringify(lead(shuffled(all, rng(4)), plain.outletDomain)) === JSON.stringify([preferred]));
  check("on the page the main source's article is shown", (() => {
    const { cluster, sameStory: same } = storyMatcher(all, { leadRank: outletRank([plain.outletDomain]) });
    return visibleStories(compose(all, null, { now: NOW, cluster, sameStory: same })).some((s) => s.leadUrl === plain.canonicalUrl);
  })());
  check("another article of its outlet comes last", story.memberUrls.length === 3 && story.memberUrls[2] === again.canonicalUrl);
}
{
  check("nothing in, nothing out", clusterStories([]).length === 0);
  const bare = [item("", ""), item("", ""), item("2026", ""), item("🎄🎄", "🎄")];
  check("items without words stay alone", clusterStories(bare).length === bare.length);
}

// ---- cost -------------------------------------------------------------------------

{
  const items = [...news].sort((a, b) => (a.sourcePostCreatedAt < b.sourcePostCreatedAt ? 1 : -1)).slice(0, 500);
  const times = Array.from({ length: 25 }, () => {
    const started = performance.now();
    storyMatcher(items).cluster(items);
    return performance.now() - started;
  }).sort((a, b) => a - b);
  console.log(`  500 items: ${times[0].toFixed(1)} ms (best), ${times[12].toFixed(1)} ms (median), ${times[24].toFixed(1)} ms (worst)`);
  // The best run says what it costs; the others what else the machine was doing.
  // The aim is 30 ms; the bound is for slow machines and only catches a change of scale.
  check("500 items are quick", times[0] < 150, `${times[0].toFixed(1)} ms`);
}

// ---- on the page --------------------------------------------------------------------

{
  const end = Date.parse("2026-12-24T19:00:00Z");
  const sections = ["world", "national", "business", "science", "culture"];
  const page = news
    .filter((_, n) => at[n] <= end && at[n] > end - 24 * HOUR)
    .map((i, n) => ({ ...i, section: sections[n % sections.length], popularity: 0.3 + (n % 7) / 20 }));
  const event = F.stories["meta"].map((n) => news[n].canonicalUrl).filter((u) => page.some((i) => i.canonicalUrl === u));
  const placed = (edition) => edition.blocks.flatMap((b) => [...b.stories, ...b.overflow, ...b.rest]);

  const plain = compose(page, null, { now: end });
  const before = placed(plain).filter((s) => event.includes(s.leadUrl)).length;

  const { cluster, sameStory: same } = storyMatcher(page);
  const edition = compose(page, null, { now: end, cluster, sameStory: same });
  const after = placed(edition).filter((s) => urls(s).some((u) => event.includes(u)));
  check("without a clusterer an event is on the page several times", before >= 3, before);
  check("with it, exactly once", after.length === 1, JSON.stringify(after));
  check("with the other outlets attached", event.every((u) => urls(after[0]).includes(u)) && new Set(event).size >= 3, JSON.stringify(after));

  const all = placed(edition).flatMap(urls);
  check("no article is on the page twice", new Set(all).size === all.length);
  const top = edition.blocks.find((b) => b.kind === "briefing").stories;
  const byUrl = new Map(page.map((i) => [i.canonicalUrl, i]));
  check(
    "no two stories of the top block are the same one",
    top.every((s, i) => top.slice(i + 1).every((t) => urls(s).every((a) => urls(t).every((b) => !same(byUrl.get(a), byUrl.get(b)))))),
  );
  check("the page is still full", visibleStories(edition).length >= 20, visibleStories(edition).length);
  check("and the same for any order of the pool", JSON.stringify(compose(shuffled(page, rng(5)), null, { now: end, ...storyMatcher(shuffled(page, rng(6))) })) === JSON.stringify(edition));

  const read = page.map((i) => (i.canonicalUrl === event[0] ? { ...i, read: true } : i));
  const later = compose(read, null, { now: end, cluster, sameStory: same });
  check("an event read about at one outlet is read", !placed(later).some((s) => urls(s).some((u) => event.includes(u))));
}

// In slices, for a page being looked at: the same stories, with pauses.
{
  const items = news.slice(0, 300);
  const sliced = await storyMatcherInSlices(items, {}, { ...getConfig().pipeline.storyClusterer, sliceMs: 0 });
  check("matched in slices: the same stories", JSON.stringify(sliced.cluster(items)) === JSON.stringify(storyMatcher(items).cluster(items)));
  let pauses = 0;
  const steps = (function* () { for (let i = 0; i < 5; i++) yield; return "done"; })();
  const Real = globalThis.MessageChannel;
  globalThis.MessageChannel = class extends Real { constructor() { super(); pauses++; } };
  check("slices: a pause after each when there is no time, and the result", (await inSlices(steps, 0)) === "done" && pauses === 5, pauses);
  globalThis.MessageChannel = Real;
}

check(
  "config.json and DEFAULT_CONFIG agree on pipeline.storyClusterer",
  JSON.stringify(configFile.pipeline.storyClusterer) === JSON.stringify(DEFAULT_CONFIG.pipeline.storyClusterer),
);

console.log(`cluster: ${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}

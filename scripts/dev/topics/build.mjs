/**
 * Builds `public/topics/topics.txt`, the topic dictionary the app ships
 * (docs/TOPICS.md, "The dictionary").
 *
 *   npx tsc
 *   node scripts/dev/topics/collect.mjs --cache=<folder>   # a week of public posts + page metadata
 *   node scripts/dev/topics/resolve.mjs --cache=<folder>   # what Wikipedia makes of their tags
 *   node scripts/dev/topics/build.mjs   --cache=<folder> [--audit] [--why=eu,ki]
 *
 * Which concepts: those the collected news tags lead to, the IPTC Media Topics,
 * the countries and the German, Austrian and Swiss states. Which spellings:
 * article titles > redirects and what most readers choose on a disambiguation
 * page > Wikidata labels > aliases, and none that another article claims.
 * Broader topics: IPTC's hierarchy, a few plain rules for people, places and
 * organisations, else the shortest Wikidata path to an IPTC subject.
 *
 * Which of them can be read out of a headline (docs/TOPICS.md §10): `-` after the
 * kind and `~` before a spelling say no, `+` lines hold the countries' adjectives.
 *
 * Sources and licences: Wikidata (CC0), Wikipedia titles, redirects and
 * clickstream (CC BY-SA 4.0 / CC0), IPTC Media Topics (CC BY 4.0).
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync, createWriteStream } from "node:fs";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { createGunzip, gzipSync } from "node:zlib";
import { CACHE, ROOT, UA, app, bare, has, readJson, sha, sleep, sparql, writeJson } from "./lib.mjs";
import { ADJECTIVES, BRANCH, GENERAL, NAMES, NOT_IN_TEXT, OPEN, PARENTS, SAME, SHORT_IDS } from "./curated.mjs";

const { foldKey, tagText, unwrap, umlautKey, shorterForms, isJunk } = await app("topics/tagText");
const { EntityIndex, KIND_LETTERS } = await app("topics/EntityIndex");
const LANGS = ["de", "en"];
const OTHER = ["fr", "es", "it"];
const MONTH = "2026-11"; // of the clickstream dump
const MAX_KEYS = 8; // spellings kept per concept and language beyond its names and the ones seen in the news
const MAX_REDIRECTS = 4; // … of which known from a German redirect alone
const HOT = 4; // stories a concept needs to serve as another's broader topic
const TELLING_MIN = 3; // headlines of news of a country a general word must stand in to tell it …
const TELLING_LEAD = 3; // … and how many times those filed under a subject

// ---- sources ----------------------------------------------------------------

/** IPTC Media Topics: code → { parent, de, en, qid }. */
async function iptcTopics() {
  if (!has("iptc-topics.json")) {
    const res = await fetch("https://cv.iptc.org/newscodes/mediatopic?format=jsonld&lang=x-all", { headers: { "User-Agent": UA } });
    const code = (u) => u.split("/").pop();
    const rows = (await res.json()).conceptSet.filter((c) => !c.retired).map((c) => {
      const up = [].concat(c.broader ?? [])[0];
      const qid = /entity\/(Q\d+)/.exec(JSON.stringify([c.exactMatch, c.closeMatch]))?.[1] ?? "";
      return [code(c.uri), up ? code(up.uri ?? up) : "", c.prefLabel.de, c.prefLabel["en-GB"], qid, c.prefLabel.fr, c.prefLabel.es];
    });
    writeJson("iptc-topics.json", rows);
  }
  return new Map(readJson("iptc-topics.json").map(([code, parent, de, en, qid, fr, es]) => [code, { code, parent, de, en, qid, fr, es }]));
}

/** Where readers go from a disambiguation page: title → { n, top: [[title, clicks], …] }. */
async function clicksFromDisambiguation(lang) {
  const f = `wd/disclick-${lang}.json`;
  if (!has(f)) {
    const pages = new Set((await disambiguations(lang)).filter((t) => t.length <= 40).map((t) => t.replace(/ /g, "_")));
    const res = await fetch(`https://dumps.wikimedia.org/other/clickstream/${MONTH}/clickstream-${lang}wiki-${MONTH}.tsv.gz`, { headers: { "User-Agent": UA } });
    const flat = (s) => Buffer.from(s).toString(); // don't let a slice keep the whole line alive
    const out = {};
    for await (const line of createInterface({ input: Readable.fromWeb(res.body).pipe(createGunzip()) })) {
      const [from, to, type, n] = line.split("\t");
      if (type === "link" && pages.has(from)) (out[flat(from).replace(/_/g, " ")] ??= []).push([flat(to).replace(/_/g, " "), +n]);
    }
    for (const [k, v] of Object.entries(out)) out[k] = { n: v.reduce((a, x) => a + x[1], 0), top: v.sort((a, b) => b[1] - a[1]).slice(0, 3) };
    writeJson(f, out);
  }
  return readJson(f);
}

const disambiguations = async (lang) =>
  (await sparql(`disamb-${lang}`, `SELECT ?i ?t WHERE { ?i wdt:P31 wd:Q4167410 . ?a schema:about ?i . ?a schema:isPartOf <https://${lang}.wikipedia.org/> . ?a schema:name ?t }`)).map((r) => r[1]);

/** Titles of the well-known articles, with their sitelink counts: what a spelling may already belong to. */
const knownTitles = (lang) =>
  sparql(`titles20-${lang}`, `SELECT ?i ?t ?s WHERE { ?i wikibase:sitelinks ?s . FILTER(?s >= 20) ?a schema:about ?i . ?a schema:isPartOf <https://${lang}.wikipedia.org/> . ?a schema:name ?t }`);

/** Redirects to the given titles, as [redirect, title]. German: Wikimedia's dumps; English: DBpedia (the English page table is 2.4 GB). */
async function redirects(lang, titles) {
  const f = `${CACHE}wd/redirects-whole-${lang}.tsv`;
  if (!existsSync(f) && lang === "de") {
    const names = [...new Set((await knownTitles("de")).map((r) => r[1]))];
    const index = new Map(names.map((t, i) => [t, i]));
    const un = (s) => s.replace(/\\(.)/g, "$1").replace(/_/g, " ");
    const rows = async (table, fn) => {
      const res = await fetch(`https://dumps.wikimedia.org/dewiki/latest/dewiki-latest-${table}.sql.gz`, { headers: { "User-Agent": UA } });
      let rest = "";
      const dec = new TextDecoder();
      for await (const part of Readable.fromWeb(res.body).pipe(createGunzip())) {
        const text = rest + dec.decode(part, { stream: true });
        const re = /\((\d+),(-?\d+),'((?:[^'\\]|\\.)*)'(?:,(?:'(?:[^'\\]|\\.)*'|NULL),'((?:[^'\\]|\\.)*)'\))?/g;
        let last = 0;
        for (let m = re.exec(text); m; m = re.exec(text)) {
          last = re.lastIndex;
          if (m[2] === "0" && !(table === "redirect" && m[4])) fn(+m[1], m[3]); // m[4]: only to a section of it
        }
        rest = Buffer.from(text.slice(Math.max(last, text.length - 2000))).toString();
      }
    };
    const target = new Map();
    await rows("redirect", (id, t) => index.has(un(t)) && target.set(id, index.get(un(t))));
    const out = createWriteStream(f);
    await rows("page", (id, t) => target.has(id) && out.write(`${un(t)}\t${names[target.get(id)]}\n`));
    await new Promise((r) => out.end(r));
  } else if (!existsSync(f)) {
    const T = titles.filter((t) => !/[<>"{}|\\^`]/.test(t));
    const all = [];
    for (let i = 0; i < T.length; i += 800) {
      const values = T.slice(i, i + 800).map((t) => `<http://dbpedia.org/resource/${t.replace(/ /g, "_")}>`).join(" ");
      const text = (c) => decodeURIComponent(c.replace(/^<http:\/\/dbpedia\.org\/resource\/|>$/g, "").replace(/%(?![0-9A-Fa-f]{2})/g, "%25")).replace(/_/g, " ");
      all.push(...(await sparql(`dbr-${lang}-${i}`, `SELECT ?r ?t WHERE { VALUES ?t { ${values} } ?r <http://dbpedia.org/ontology/wikiPageRedirects> ?t }`, "dbpedia")).map((r) => r.map(text).join("\t")));
      await sleep(1000);
    }
    writeFileSync(f, all.join("\n"));
  }
  const rows = readFileSync(f, "utf8").split("\n").map((l) => l.split("\t"));
  // The bulk list must say what the live API said about the same words, or something is badly off.
  const bulk = new Map(rows);
  const live = Object.entries(readJson("wd/wp-resolve.json")).filter(([k, r]) => k.startsWith(lang) && r?.r && !r.f && !r.d && bulk.has(k.slice(3)));
  const agree = live.filter(([k, r]) => bulk.get(k.slice(3)) === r.t).length;
  console.log(`redirects ${lang}: ${rows.length}, ${agree} of ${live.length} agree with the live API`);
  if (agree < 0.95 * live.length) throw new Error(`${f} disagrees with Wikipedia; delete it and try again`);
  return rows;
}

/** Classes that are (transitively) a kind of `root`. */
const closure = async (name, root) =>
  new Set((await sparql(`closure-${name}`, `SELECT DISTINCT ?c WHERE { ?c wdt:P279* wd:${root} . ?x wdt:P31 ?c . ?x wikibase:sitelinks ?s . FILTER(?s >= 20) }`)).map((r) => r[0]));

// ---- which concepts ---------------------------------------------------------

const iptc = await iptcTopics();
const clicks = { de: await clicksFromDisambiguation("de"), en: await clicksFromDisambiguation("en") };
/** The article most readers of a disambiguation page want, if they agree. */
function dominant(lang, title) {
  const d = [title, `${title} (Begriffsklärung)`, `${title} (disambiguation)`].map((t) => clicks[lang]?.[t]).find(Boolean);
  if (!d || d.n < 20) return null;
  const [a, b] = d.top;
  return a[1] / d.n >= 0.5 && (!b || a[1] >= 2 * b[1]) ? a[0] : null;
}

// --until=2026-12-22T12:00 builds from the earlier stories only, to test on the later ones; --out=<file> keeps that apart.
const option = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const corpus = readJson("corpus.json").filter((i) => !option("until") || i.at < option("until"));
const resolved = readJson("wd/wp-resolve.json"); // "de|Tag" → { t: title, q, d: disambiguation, f: section }
const titleOf = (t) => {
  const s = unwrap(tagText(t)).replace(/[#<>[\]|{}_\u0000-\u001f�]/g, " ").replace(/\s+/g, " ").trim();
  return s && s[0].toUpperCase() + s.slice(1);
};
const uses = new Map(); // `${lang}|${tag}` → stories
for (const item of corpus) for (const t of new Set(item.tags)) uses.set(`${item.lang}|${t}`, (uses.get(`${item.lang}|${t}`) ?? 0) + 1);

const wanted = new Map(); // qid → stories
const want = (q, n) => wanted.set(q, (wanted.get(q) ?? 0) + n);
const meanings = { de: new Set(), en: new Set() };
for (const [k, n] of uses) {
  const [lang, tag] = [k.slice(0, 2), k.slice(3)];
  const hit = resolved[`${lang}|${titleOf(tag)}`];
  if (!hit) continue;
  if (hit.d) {
    const t = dominant(lang, bare(hit.t));
    if (t) meanings[lang].add(t);
  } else if (hit.q && !hit.f) want(hit.q, n);
}
for (const l of LANGS) {
  const values = [...meanings[l]].map((t) => `${JSON.stringify(t)}@${l}`).join(" ");
  for (const [q] of await sparql(`dom-${l}`, `SELECT ?i ?t WHERE { VALUES ?t { ${values} } ?a schema:name ?t . ?a schema:isPartOf <https://${l}.wikipedia.org/> . ?a schema:about ?i }`)) want(q, 5);
}
for (const c of iptc.values()) if (c.qid) want(c.qid, 0);
for (const [q] of await sparql("countries", "SELECT ?i WHERE { ?i wdt:P31 wd:Q3624078 . ?i wikibase:sitelinks ?s . FILTER(?s>100) }")) want(q, 0);
for (const [q] of await sparql("states", "SELECT ?i WHERE { VALUES ?c { wd:Q1221156 wd:Q261543 wd:Q23058 wd:Q5107 } ?i wdt:P31 ?c . ?i wikibase:sitelinks ?s . FILTER(?s>50) }")) want(q, 0);
for (const q of [...Object.keys(SHORT_IDS), ...Object.values(SAME), ...Object.keys(NAMES).filter((k) => /^Q\d+$/.test(k))]) want(q, 0);
const titlesInNames = Object.keys(NAMES).filter((k) => !/^Q\d+$/.test(k));
const byTitleInNames = new Map((await sparql(`names-${sha(titlesInNames.join())}`, `SELECT ?i ?t WHERE { VALUES ?t { ${titlesInNames.map((t) => `${JSON.stringify(t)}@de`).join(" ")} } ?a schema:name ?t . ?a schema:isPartOf <https://de.wikipedia.org/> . ?a schema:about ?i }`)).map(([q, t]) => [t, q]));
const names = new Map(Object.entries(NAMES).flatMap(([k, words]) => {
  const q = /^Q\d+$/.test(k) ? k : byTitleInNames.get(k);
  if (!q) console.log("curated names for an unknown article:", k);
  return q ? [[SAME[q] ?? q, words]] : [];
}));
for (const q of names.keys()) want(q, 0);

// ---- what is known about them -------------------------------------------------

const ids = [...wanted.keys()].sort();
const values = `VALUES ?i { ${ids.map((q) => `wd:${q}`).join(" ")} }`;
// A new selection gets new files; the cache of an older one is no use.
const stamp = sha(ids.join());
const about = (name, pattern) => sparql(`x${stamp}-${name}`, `SELECT ?i ?o WHERE { ${values} ${pattern} }`);
const E = new Map(ids.map((qid) => [qid, { qid, uses: 0, sitelinks: 0, label: {}, title: {}, alias: { de: [], en: [] }, prop: {} }]));
for (const [q, n] of await about("s", "?i wikibase:sitelinks ?o")) E.get(q).sitelinks = +n;
for (const l of [...LANGS, ...OTHER]) for (const [q, t] of await about(`lab-${l}`, `?i rdfs:label ?o . FILTER(LANG(?o)="${l}")`)) E.get(q).label[l] = t;
for (const [q, t] of await about("lab-mul", `?i rdfs:label ?o . FILTER(LANG(?o)="mul")`)) for (const l of LANGS) E.get(q).label[l] ??= t;
for (const l of LANGS) {
  for (const [q, t] of await about(`alt-${l}`, `?i skos:altLabel ?o . FILTER(LANG(?o)="${l}")`)) E.get(q).alias[l].push(t);
  for (const [q, t] of await about(`title-${l}`, `?a schema:about ?i . ?a schema:isPartOf <https://${l}.wikipedia.org/> . ?a schema:name ?o`)) E.get(q).title[l] = t;
}
for (const p of ["P31", "P17", "P131", "P30", "P641", "P106", "P5429"]) for (const [q, o] of await about(p, `?i wdt:${p} ?o`)) (E.get(q).prop[p] ??= []).push(o);
const located = new Map((await sparql("p-P131", "SELECT ?i ?o WHERE { ?i wikibase:sitelinks ?s . FILTER(?s >= 20) ?i wdt:P131 ?o }")).map(([a, b]) => [a, b]));

// ---- spellings ----------------------------------------------------------------

const plain = (t) => t.length <= 40 && !/^\.|[():/|;,]/.test(t) && /^[\p{Script=Latin}\d\s.&'’+–-]+$/u.test(t) && /\p{L}/u.test(t);
const map = { de: new Map(), en: new Map() }; // key → qid
const picks = {};
const severalWords = { de: new Set(), en: new Set() }; // keys of spellings with more than one word
const open = { de: new Set(), en: new Set() }; // keys known to be ambiguous
const redirectOnly = { de: new Set(), en: new Set() }; // known from a redirect alone: often a typo or a foreign name
const target = (q) => SAME[q] ?? q;
for (const l of LANGS) {
  const byTitle = new Map([...E.values()].filter((e) => e.title[l]).map((e) => [e.title[l], e]));
  const cand = new Map(); // key → { rank, e, tie }
  const put = (text, rank, e) => {
    const k = foldKey(text);
    if (/[\s-]/.test(text)) severalWords[l].add(k);
    if (!plain(text) || k.length < (rank >= 4 ? 2 : 3)) return;
    // Three letters are too few to be generous with: "Grü" must not answer for "GRU".
    if (k.length <= 3 && k !== text.toLowerCase().replace(/[.\s-]/g, "")) return;
    const c = cand.get(k);
    if (!c || rank > c.rank || (rank === c.rank && c.e !== e && e.sitelinks >= 2 * c.e.sitelinks)) cand.set(k, { rank, e, text, tie: false });
    else if (rank === c.rank && c.e !== e && c.e.sitelinks < 2 * e.sitelinks) c.tie = true;
  };
  for (const e of E.values()) {
    if (e.title[l] && bare(e.title[l]) === e.title[l]) put(e.title[l], 5, e);
    if (e.label[l]) put(e.label[l], 3, e);
    for (const a of e.alias[l]) put(a, 2, e);
  }
  const named = new Set(cand.keys());
  for (const [from, to] of await redirects(l, [...byTitle.keys()])) {
    if (!byTitle.has(to) || !plain(from)) continue;
    put(from, 4, byTitle.get(to));
    if (!named.has(foldKey(from))) redirectOnly[l].add(foldKey(from));
  }

  const taken = new Map(); // key → how well known the article is
  for (const [q, t, s] of await knownTitles(l)) if (!E.has(q) && bare(t) === t && plain(t)) taken.set(foldKey(t), Math.max(taken.get(foldKey(t)) ?? 0, +s));
  // A page plainly called "KI" says the word has no main meaning; "Trump (Begriffsklärung)" says that "Trump" has one.
  const ambiguous = new Map();
  const hinted = new Set();
  for (const t of await disambiguations(l)) bare(t) === t ? ambiguous.set(foldKey(t), t) : hinted.add(foldKey(bare(t)));
  const shouted = (t) => t === t.toUpperCase();
  // "Eü" is no reason to doubt "EU"; and a page nobody opens says nothing about what people mean.
  const visited = (t) => (clicks[l][t]?.n ?? 0) >= 20;
  const sections = new Set(Object.entries(resolved).filter(([k, r]) => r?.f && k.startsWith(l)).map(([k]) => foldKey(k.slice(3))));
  for (const w of (option("why") ?? "").split(",").filter(Boolean)) {
    const c = cand.get(w);
    console.log(`${l}:${w}`, c && `rank ${c.rank} ${c.e.qid} ${c.e.label.de} (${c.e.sitelinks})${c.tie ? " TIE" : ""}`, "| page:", ambiguous.get(w), JSON.stringify(clicks[l][ambiguous.get(w)]?.top), "| hinted:", hinted.has(w), "| taken:", taken.has(w));
  }
  for (const [k, c] of cand) {
    if (c.rank === 4 && sections.has(k)) continue;
    if (ambiguous.has(k) && c.rank >= 4 && ambiguous.get(k).toLowerCase() !== c.text.toLowerCase()) ambiguous.delete(k);
    if (ambiguous.has(k)) {
      const e = byTitle.get(dominant(l, ambiguous.get(k)) ?? "");
      if (e) map[l].set(k, e.qid);
      // The article "Ice" doesn't settle what the capitals "ICE" mean.
      else if (c.rank === 5 && !(k.length <= 4 && shouted(ambiguous.get(k)))) map[l].set(k, c.e.qid);
      else if (visited(ambiguous.get(k)) || c.rank >= 4) open[l].add(k);
    } else if (c.tie || (c.rank < 4 && hinted.has(k)) || (c.rank < 4 && taken.has(k)) || (c.rank === 4 && (taken.get(k) ?? 0) * 3 > c.e.sitelinks)) open[l].add(k);
    else map[l].set(k, c.e.qid);
  }
  for (const [k, t] of ambiguous) {
    if (map[l].has(k) || k.length < 2) continue;
    const e = byTitle.get(dominant(l, t) ?? "");
    if (e) map[l].set(k, e.qid);
    else if (visited(t)) open[l].add(k);
  }
  // Ambiguous here, but the other language's meaning is among the ones readers pick: then that is allowed to answer.
  picks[l] = new Map([...ambiguous].map(([k, t]) => [k, new Set((clicks[l][t]?.top ?? []).map(([x]) => byTitle.get(x)?.qid).filter(Boolean).map(target))]));
  for (const k of taken.keys()) if (!map[l].has(k)) open[l].add(k);
  for (const [k, q] of map[l]) map[l].set(k, target(q));
}
const other = new Map();
for (const e of E.values()) {
  if (!(e.sitelinks >= 60 || [...iptc.values()].some((c) => c.qid === e.qid))) continue;
  for (const l of OTHER) if (e.label[l] && plain(e.label[l])) other.set(foldKey(e.label[l]), other.has(foldKey(e.label[l])) && other.get(foldKey(e.label[l])) !== target(e.qid) ? null : target(e.qid));
}
for (const l of LANGS) {
  const o = l === "de" ? "en" : "de";
  for (const k of [...open[l]]) if (map[o].has(k) && picks[l].get(k)?.has(map[o].get(k))) open[l].delete(k);
}
for (const [q, words] of names) {
  for (const w of words) {
    const [l, text] = [w.slice(0, 2), w.slice(3)];
    if (LANGS.includes(l)) (map[l].set(foldKey(text), target(q)), open[l].delete(foldKey(text)));
    else other.set(foldKey(text), target(q));
  }
}
for (const w of OPEN) {
  const l = w.slice(0, 2);
  if (LANGS.includes(l)) (map[l].delete(foldKey(w.slice(3))), open[l].add(foldKey(w.slice(3))));
  else other.delete(foldKey(w.slice(3)));
}
const lookUp = (tag, lang) => {
  for (const k of [foldKey(tagText(tag)), foldKey(unwrap(tagText(tag)))]) {
    const own = map[lang]?.get(k);
    if (own) return own;
    if (open[lang]?.has(k)) return null;
    if (!LANGS.includes(lang) && other.get(k)) return other.get(k);
    const q = map.de.get(k) ?? map.en.get(k) ?? map[lang]?.get(umlautKey(k) ?? "") ?? shorterForms(k, lang).map((s) => map[lang]?.get(s)).find(Boolean);
    if (q) return q;
  }
  return null;
};

// ---- names: the way news sites write it, if they agree -------------------------

for (const e of E.values()) e.uses = 0;
const spelled = new Map(); // qid → lang → spelling → n
for (const [k, n] of uses) {
  const [l, tag] = [k.slice(0, 2), k.slice(3)];
  const q = lookUp(tag, l);
  if (!q) continue;
  E.get(q).uses += n;
  const text = unwrap(tagText(tag));
  if (!LANGS.includes(l) || !/^\p{Lu}/u.test(text) || /\d{3}/.test(text)) continue;
  const s = spelled.get(q) ?? spelled.set(q, { de: {}, en: {} }).get(q);
  s[l][text] = (s[l][text] ?? 0) + n;
}
const upper = (s) => s && s[0].toUpperCase() + s.slice(1);
for (const e of E.values()) {
  e.name = {};
  for (const l of LANGS) {
    const top = Object.entries(spelled.get(e.qid)?.[l] ?? {}).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    const n = top.reduce((a, x) => a + x[1], 0);
    e.name[l] = top[0] && top[0][1] >= 3 && top[0][1] >= 0.4 * n ? top[0][0] : upper(bare(e.title[l] ?? e.label[l] ?? ""));
  }
  if (SHORT_IDS[e.qid]) e.name = { de: SHORT_IDS[e.qid][1], en: SHORT_IDS[e.qid][2] };
}
// The id is the German article's title (else the English one's): readable, unique, and the same whichever language led here.
const idOf = (e) => SHORT_IDS[e.qid]?.[0] ?? upper(e.title.de ?? e.title.en ?? e.label.de ?? e.label.en ?? "");

// ---- kinds and broader topics ---------------------------------------------------

const CLASS = {};
for (const [n, q] of Object.entries({ country: "Q6256", adminUnit: "Q56061", settlement: "Q486972", geo: "Q618123", geoRegion: "Q82794", org: "Q43229", event: "Q1190554", work: "Q17537576", sport: "Q31629", disease: "Q12136", team: "Q12973014", party: "Q7278", business: "Q4830453", broadcaster: "Q15265344", newspaper: "Q11032", building: "Q41176", facility: "Q13226383", vehicleModel: "Q3231690", fictional: "Q14897293", war: "Q198", election: "Q40231", discipline: "Q11862829", software: "Q7397", website: "Q35127", game: "Q7889", film: "Q11424", tv: "Q5398426", book: "Q571", periodical: "Q1002697", agency: "Q327333", ministry: "Q192350", newsAgency: "Q192283" })) CLASS[n] = await closure(n, q);
const isA = (e, ...names) => (e.prop.P31 ?? []).some((c) => names.some((n) => CLASS[n].has(c)));
function kindOf(e) {
  if (e.prop.P31?.includes("Q5")) return "person";
  if (isA(e, "country") || (e.prop.P30 && isA(e, "adminUnit", "geoRegion", "geo"))) return "country";
  if (isA(e, "team", "party", "business", "broadcaster", "newspaper", "periodical")) return "org";
  if (isA(e, "adminUnit", "settlement")) return "place";
  if (isA(e, "fictional", "film", "tv", "game", "book")) return "work";
  if (isA(e, "software", "website", "vehicleModel")) return "product";
  if (isA(e, "sport", "disease", "discipline")) return "subject";
  if (isA(e, "org")) return "org";
  if ((e.prop.P17 || e.prop.P131) && isA(e, "geo", "geoRegion", "building", "facility")) return "place";
  if (isA(e, "election", "war", "event") && (e.prop.P17 || /\d{4}/.test(e.label.de ?? ""))) return "event";
  return "subject";
}
for (const e of E.values()) e.kind = kindOf(e);

const rootIds = new Set(Object.values(BRANCH).filter(Boolean));
/** Too abstract to file anything under. */
const SKIP = new Set(["Q546113", "Q4830453", "Q105985", "Q3958441", "Q18810687", "Q8425", "Q361306"]);
const codeOf = new Map([...iptc.values()].filter((c) => c.qid).map((c) => [c.qid, c.code]));
for (const [q, c] of await sparql("p-P5429", "SELECT ?i ?o WHERE { ?i wikibase:sitelinks ?s . FILTER(?s >= 20) ?i wdt:P5429 ?o }")) {
  const k = c.replace(/^.*[:/]/, ""); // "medtop:20000805", "mediatopic/20000805"
  if (!codeOf.has(q) && iptc.has(k)) codeOf.set(q, k);
}
const chain = (code) => {
  const out = [];
  for (let c = iptc.get(code); c; c = iptc.get(c.parent)) out.push(c);
  return out;
};
/** The root a subject is under; "" if its branch is none, undefined for no subject at all. */
const branch = (code) => chain(code).map((c) => BRANCH[c.code]).find((b) => b !== undefined);
/**
 * The nearest broader IPTC subject people really tag with, else its branch. As a qid or a root id. A subject that belongs elsewhere by
 * hand takes along what is below it: debts and monopolies go with economics to business, not to the sciences.
 */
function upFrom(code, self) {
  for (const c of chain(code)) {
    if (BRANCH[c.code] !== undefined) return BRANCH[c.code] || null;
    const known = c.qid && c.qid !== self ? E.get(target(c.qid)) : undefined;
    if (known && known.uses < HOT && rootIds.has(hand.get(idOf(known)))) return hand.get(idOf(known));
    if (c.qid && c.qid !== self && !SKIP.has(c.qid) && (E.get(target(c.qid))?.uses ?? 0) >= HOT) return SHORT_IDS[target(c.qid)]?.[0] ?? target(c.qid);
  }
  return null;
}
const PATHS = { sub1: "wdt:P279", part1: "wdt:P361", field1: "wdt:P101", studied: "wdt:P2579", facet1: "wdt:P1269", inst1: "wdt:P31", sub2: "wdt:P279/wdt:P279", part2: "wdt:P361/wdt:P279", inst2: "wdt:P31/wdt:P279" };
const subjects = `VALUES ?a { ${[...codeOf.keys()].sort().map((q) => `wd:${q}`).join(" ")} }`;
const path = {};
for (const [n, p] of Object.entries({ ...PATHS, sport1: "wdt:P641", occField: "wdt:P106/wdt:P425", ind1: "wdt:P452" })) {
  path[n] = new Map();
  for (const [q, a] of await sparql(`x${stamp}-path-${n}`, `SELECT DISTINCT ?i ?a WHERE { ${values} ?i ${p} ?a . ${subjects} }`)) if (q !== a) (path[n].get(q) ?? path[n].set(q, []).get(q)).push(a);
}
const OCCUPATION = { Q82955: "politics", Q193391: "politics", Q372436: "politics", Q43845: "business", Q131524: "business", Q188094: "business", Q806798: "business", Q1930187: "culture", Q33999: "culture", Q177220: "culture", Q639669: "culture", Q36180: "culture", Q2526255: "culture", Q947873: "culture", Q245068: "culture", Q901: "science", Q169470: "science", Q593644: "science", Q864503: "science", Q189290: "conflict", Q47064: "conflict", Q42603: "Religion", Q2259532: "Religion", Q250867: "Religion", Q611644: "Religion", Q25393460: "Religion", Q1234713: "Religion" };

const byId = new Map();
const claim = (e) => (SHORT_IDS[e.qid] ? 8 : 0) + (e.title.de ? 4 : 0) + (e.title.en ? 2 : 0) + (names.has(e.qid) ? 1 : 0);
for (const e of E.values()) {
  const had = byId.get(idOf(e));
  if (!SAME[e.qid] && (!had || claim(e) > claim(had) || (claim(e) === claim(had) && e.sitelinks > had.sitelinks))) byId.set(idOf(e), e);
}
const hand = new Map(Object.entries(PARENTS).flatMap(([p, list]) => list.map((id) => [id, p || null])));
function parentOf(e) {
  if (rootIds.has(idOf(e))) return [null, "root"];
  if (hand.has(idOf(e))) return [hand.get(idOf(e)), "hand"];
  const P = e.prop;
  const occupations = P.P106 ?? [];
  const sport = () => {
    const q = path.sport1.get(e.qid)?.[0];
    return !q ? (P.P641 ? "sports" : null) : (E.get(q)?.uses ?? 0) >= HOT ? q : upFrom(codeOf.get(q), e.qid);
  };
  if (codeOf.has(e.qid)) {
    const c = codeOf.get(e.qid);
    const up = BRANCH[c] || upFrom(iptc.get(c).parent, e.qid);
    if (up || branch(c) === "") return [up, "iptc"]; // under no root: the IPTC knows it, so nobody else is asked
  }
  if (e.kind === "person") {
    if (occupations.includes("Q82955")) return ["politics", "occupation"];
    if (P.P641) return [sport(), "sport"];
    const most = (list) => {
      const count = (x) => list.filter((y) => y === x).length;
      return [...new Set(list)].sort((a, b) => count(b) - count(a)).map((x) => [x, count(x)])[0] ?? [null, 0];
    };
    // What most of their occupations are, of equals the first one named.
    const [known] = most(occupations.map((o) => OCCUPATION[o]).filter(Boolean));
    if (known) return [known, "occupation"];
    // Else the field of the others, if it is that of more than half of them: Jesus, a healer and a preacher, is no matter of health.
    // Homeopathy and holistic medicine, two subjects under one, are one field.
    const fields = new Map((path.occField.get(e.qid) ?? []).map((q) => codeOf.get(q)).map((c) => [iptc.get(c).parent || c, branch(c)]));
    const [field, n] = most([...fields.values()].filter(Boolean));
    return [2 * n > occupations.length ? field : null, "field"];
  }
  if (e.kind === "place") {
    // Listed under two countries: Crimea and the Donbas are Ukraine's (UN resolution 68/262).
    if (P.P17?.length > 1 && P.P17.includes("Q212")) return ["Q212", "country"];
    const seen = new Set([e.qid]);
    for (let at = P.P131?.[0]; at && !seen.has(at) && seen.size < 7; at = located.get(at)) {
      if (["place", "country"].includes(E.get(at)?.kind)) return [at, "located in"];
      seen.add(at);
    }
    return [P.P17?.find((q) => E.has(q) && q !== e.qid) ?? null, "country"];
  }
  if (e.kind === "country") return [null, "country"];
  if (e.kind === "org") {
    if (isA(e, "party")) return ["politics", "party"];
    if (P.P641 || isA(e, "team")) return [sport() ?? "sports", "sport"];
    // An outlet's name among the tags mostly says who reported it: "NDR Info" makes a lack of doctors no matter of culture.
    if (isA(e, "broadcaster", "newspaper", "periodical", "newsAgency")) return [null, "outlet"];
    if (isA(e, "agency", "ministry")) return [(path.field1.get(e.qid) ?? []).map((q) => upFrom(codeOf.get(q), e.qid)).find(Boolean) ?? "politics", "agency"];
    const industry = (path.ind1.get(e.qid) ?? []).map((q) => upFrom(codeOf.get(q), e.qid)).find(Boolean);
    if (industry || isA(e, "business")) return [industry ?? "business", "industry"];
  }
  if (e.kind === "event") {
    if (P.P641) return [sport() ?? "sports", "sport"];
    if (isA(e, "war")) return ["conflict", "war"];
    if (isA(e, "election")) return ["politics", "election"];
  }
  if (e.kind === "work") return ["culture", "work"];
  if (e.kind === "product") return ["technology", "product"];
  const depth = (q) => chain(codeOf.get(q)).length;
  for (const n of Object.keys(PATHS)) {
    const near = (path[n].get(e.qid) ?? []).sort((a, b) => depth(b) - depth(a) || (a < b ? -1 : 1));
    for (const q of near) {
      const t = target(q);
      const up = !SKIP.has(q) && t !== e.qid && (E.get(t)?.uses ?? 0) >= HOT ? (SHORT_IDS[t]?.[0] ?? t) : upFrom(codeOf.get(q), e.qid);
      if (up) return [up, n];
    }
  }
  return [null, ""];
}
const parent = new Map();
for (const e of E.values()) {
  const [p, why] = parentOf(e);
  const id = p === null || !/^Q\d+$/.test(p) ? p : idOf(E.get(target(p)));
  parent.set(idOf(e), { id: id === idOf(e) ? null : id, why });
}
for (const id of [...parent.keys()].sort()) {
  const seen = new Set([id]);
  for (let at = parent.get(id).id; at; at = parent.get(at)?.id) {
    if (seen.has(at)) {
      parent.set(id, { id: null, why: "cycle" });
      break;
    }
    seen.add(at);
  }
}

// ---- what is worth shipping ------------------------------------------------------

const isIptc = new Set([...iptc.values()].map((c) => c.qid));
const needed = new Set();
const keep = (e) => {
  for (let id = idOf(e); id && !needed.has(id); id = parent.get(id)?.id) needed.add(id);
};
for (const e of E.values()) {
  if (SAME[e.qid] || !idOf(e) || byId.get(idOf(e)) !== e || isJunk(bare(idOf(e))) || idOf(e).includes("\t")) continue;
  // An obscure place, firm or film that shares a common word's spelling does more harm than good.
  const obscure = ["place", "org", "work", "product"].includes(e.kind) && e.sitelinks < 8 && e.uses < 3;
  if (SHORT_IDS[e.qid] || names.has(e.qid) || isIptc.has(e.qid) || (e.kind === "country" && e.sitelinks > 100) || (e.uses >= 1 && !obscure)) keep(e);
}
const shipped = [...needed].map((id) => byId.get(id)).filter(Boolean).sort((a, b) => (idOf(a) < idOf(b) ? -1 : 1));
const shippedQ = new Set(shipped.map((e) => e.qid));
const usedKeys = new Set([...uses.keys()].flatMap((k) => [foldKey(tagText(k.slice(3))), foldKey(unwrap(tagText(k.slice(3))))]));

// In a text, a subject's spelling must be its name or a hand-made one, or one that news sites tag with, or several words: "warmer" leads to heating, but not in a headline.
// "Politics" and "society" say too little as well: all that have a short id. "Weather" and "religion" say something.
const general = new Set([...GENERAL, ...Object.values(SHORT_IDS).map(([id]) => id)]);
for (const id of [...general, ...Object.keys(ADJECTIVES)]) if (!needed.has(id)) console.log("curated for headlines, but no topic:", id);
const untold = new Set(NOT_IN_TEXT.map((w) => w.slice(0, 3) + foldKey(w.slice(3))));
const callsIt = (e, l, k) =>
  [idOf(e), e.name.de, e.name.en].some((n) => n && foldKey(bare(n)) === k) || (names.get(e.qid) ?? []).some((w) => w.startsWith(l) && foldKey(w.slice(3)) === k);
const doubtful = (e, l, k) => untold.has(`${l}:${k}`) || (e.kind === "subject" && !severalWords[l].has(k) && !usedKeys.has(k) && !callsIt(e, l, k));

const keysOf = new Map(shipped.map((e) => [e.qid, { de: [], en: [], other: [] }]));
for (const l of LANGS) for (const [k, q] of map[l]) if (shippedQ.has(q)) keysOf.get(q)[l].push(k);
for (const [k, q] of other) if (q && shippedQ.has(q)) keysOf.get(q).other.push(k);
const lines = [];
for (const e of shipped) {
  const keys = keysOf.get(e.qid);
  const must = new Set([e.name.de, e.name.en, e.title.de, e.title.en, e.label.de, e.label.en, ...(names.get(e.qid) ?? []).map((w) => w.slice(3))].filter(Boolean).flatMap((t) => [foldKey(t), foldKey(bare(t))]));
  for (const l of LANGS) {
    const all = new Set(keys[l]);
    // A spelling the lookup derives anyway (plural, ae for ä) needs no entry; of the rest the short ones are the ones people tag with.
    const derived = (k) => (umlautKey(k) && all.has(umlautKey(k))) || shorterForms(k, l).some((s) => all.has(s));
    const sure = keys[l].filter((k) => must.has(k) || usedKeys.has(k));
    const spare = keys[l].filter((k) => !must.has(k) && !usedKeys.has(k) && !derived(k) && k.length <= 26).sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
    const redirected = l === "de" ? spare.filter((k) => redirectOnly.de.has(k) && k.length <= 18).slice(0, MAX_REDIRECTS) : [];
    const rest = spare.filter((k) => !redirectOnly[l].has(k)).slice(0, MAX_KEYS - redirected.length);
    keys[l] = [...new Set([...sure, ...rest, ...redirected])].sort();
  }
  for (const l of LANGS) keys[l] = keys[l].map((k) => (doubtful(e, l, k) ? `~${k}` : k));
  const both = keys.de.filter((k) => keys.en.includes(k));
  const only = (l) => keys[l].filter((k) => !both.includes(k)).join(",");
  const letter = Object.entries(KIND_LETTERS).find(([, k]) => k === (e.kind === "country" ? "place" : e.kind))[0];
  lines.push([idOf(e), e.qid.slice(1), general.has(idOf(e)) ? `${letter}-` : letter, parent.get(idOf(e)).id ?? "", e.name.de, e.name.en === e.name.de ? "" : e.name.en, both.join(","), only("de"), only("en"), keys.other.filter((k) => !LANGS.every((l) => keys[l].includes(k) || keys[l].includes(`~${k}`))).sort().join(",")].join("\t").replace(/\t+$/, ""));
}
for (const l of LANGS) {
  const words = Object.entries(ADJECTIVES).flatMap(([id, list]) => list.split(" ").filter((w) => w.startsWith(`${l}:`)).map((w) => `${foldKey(w.slice(3))}=${id}`));
  lines.push(`+\t${l}\t${words.sort().join(",")}`);
}
// "Ambiguous" matters only where another language, or a shorter form, would otherwise answer.
const answers = Object.fromEntries(LANGS.map((l) => [l, new Set([...keysOf.values()].flatMap((k) => k[l].map((x) => x.replace("~", ""))))]));
for (const l of LANGS) {
  const o = l === "de" ? "en" : "de";
  const list = [...open[l]].filter((k) => k.length <= 26 && !answers[l].has(k) && (answers[o].has(k) || shorterForms(k, l).some((s) => answers[l].has(s)) || answers[l].has(umlautKey(k) ?? "")));
  lines.push(`!\t${l}\t${list.sort().join(",")}`);
}
// Too general for a topic, but leaving no doubt that it is news of a country: "Gericht", "Regierung". Newsrooms say which: of the week's
// stories whose headline names it, hardly any are filed under a subject of their own ("Winter" is, in all sorts of rubrics).
{
  const { classifySection, foldLabel, pathLabels } = await app("pipeline/stages/SectionClassifier");
  const { namesIn } = await app("topics/TopicSpotter");
  const { TOPIC_ROOTS } = await app("domain/taxonomy");
  const { getConfig } = await app("config/Config");
  const index = EntityIndex.parse(lines.join("\n"));
  const { newsLabels, politicsLabels } = getConfig().pipeline.sectionClassifier;
  const plain = new Set([...newsLabels, ...politicsLabels]);
  const top = (id) => (parent.get(id)?.id && parent.get(id).id !== id ? top(parent.get(id).id) : id);
  const isNewsRoot = (id) => TOPIC_ROOTS.some((r) => r.byCountry && r.id === top(id));
  const said = new Map(); // id → [as news of a country, as a subject]
  for (const i of corpus) {
    const labels = [i.section, ...pathLabels(i.url ?? "")].filter(Boolean);
    const filed = labels.some((l) => plain.has(foldLabel(l))) ? "news" : classifySection({ url: i.url ?? "", metaSections: i.section ? [i.section] : [], language: i.pageLang })?.section;
    if (!filed || !i.title) continue;
    for (const id of namesIn(index, i.title, i.pageLang).filter((x) => general.has(x) && isNewsRoot(x))) (said.get(id) ?? said.set(id, [0, 0]).get(id))[["news", "national", "world"].includes(filed) ? 0 : 1]++;
  }
  if (process.argv.includes("--audit")) console.log("GENERAL WORDS, STORIES AS NEWS OF A COUNTRY : UNDER A SUBJECT\n" + [...said].sort((a, b) => b[1][0] - a[1][0]).map(([id, n]) => `${id} ${n.join(":")}`).join(" | "));
  const telling = [...said].filter(([, [news, subject]]) => news >= TELLING_MIN && news >= TELLING_LEAD * subject).map(([id]) => id).sort();
  console.log(`${telling.length} general words that tell news of a country: ${telling.map((id) => `${id} ${said.get(id).join(":")}`).join(", ")}`);
  for (let i = 0; i < lines.length; i++) {
    const f = lines[i].split("\t");
    if (telling.includes(f[0])) lines[i] = [f[0], f[1], f[2].replace("-", "+"), ...f.slice(3)].join("\t");
  }
}
const head = `# Topic dictionary, built ${new Date().toISOString().slice(0, 10)} by scripts/dev/topics/build.mjs - do not edit (curated.mjs is the place).
# Sources: Wikidata (CC0); Wikipedia titles and redirects (CC BY-SA 4.0, en/de.wikipedia.org); IPTC Media Topics (CC BY 4.0, iptc.org). This file: CC BY-SA 4.0.
# id, Wikidata number, kind (-: too general to be read out of a text; +: that, but it tells news of a country), broader, German name, English name, keys (~: not in a text): both languages, German, English, others`;
const text = `${head}\n${lines.join("\n")}\n`;
mkdirSync(new URL("public/topics/", ROOT), { recursive: true });
writeFileSync(option("out") ?? new URL("public/topics/topics.txt", ROOT), text);
const index = EntityIndex.parse(text);
console.log(`${option("out") ?? "public/topics/topics.txt"}: ${index.size} topics, ${(Buffer.byteLength(text) / 1024) | 0} KB, ${(gzipSync(text, { level: 9 }).length / 1024) | 0} KB compressed`);
for (const id of hand.keys()) if (!byId.has(id)) console.log("curated parent for an unknown topic:", id);

if (process.argv.includes("--audit")) {
  const show = (e) => `${idOf(e)}${e.name.de !== bare(idOf(e)) ? `="${e.name.de}"` : ""}`;
  const seen = new Map();
  for (const [k, n] of uses) {
    const l = k.slice(0, 2);
    const e = index.find(k.slice(3), l);
    const key = `${l}:${foldKey(unwrap(tagText(k.slice(3))))}`;
    const s = seen.get(key) ?? seen.set(key, { tag: k.slice(3), l, n: 0, e }).get(key);
    s.n += n;
  }
  const rows = [...seen.values()].filter((s) => s.n >= 3).sort((a, b) => b.n - a.n);
  console.log("\nFOUND UNDER ANOTHER NAME\n" + rows.filter((s) => s.e && foldKey(bare(s.e.id)) !== foldKey(s.tag) && foldKey(s.e.names.de ?? s.e.names.en) !== foldKey(s.tag)).map((s) => `${s.l === "de" ? "" : `${s.l}:`}${s.tag}→${s.e.names.de ?? s.e.names.en}`).join(" | "));
  console.log("\nUNKNOWN\n" + rows.filter((s) => !s.e && !isJunk(tagText(s.tag))).map((s) => `${s.l === "de" ? "" : `${s.l}:`}${s.tag}(${s.n})`).join(" | "));
  // Some of these are two meanings ("Office"), some one topic under two numbers: those belong into SAME.
  const inDe = new Map([...keysOf].flatMap(([q, k]) => k.de.map((key) => [key.replace("~", ""), q])));
  const split = [...keysOf].flatMap(([q, k]) => k.en.map((x) => x.replace("~", "")).filter((key) => inDe.has(key) && inDe.get(key) !== q).map((key) => `${key}: ${idOf(E.get(inDe.get(key)))} / ${idOf(E.get(q))}`));
  console.log("\nONE THING IN GERMAN, ANOTHER IN ENGLISH\n" + split.sort().join(" | "));
  // Read out of headlines often, hardly ever a tag there: some of these belong into GENERAL or NOT_IN_TEXT.
  if (corpus.some((i) => i.title)) {
    const { TopicLinker } = await app("topics/TopicLinker");
    const { languageOfStory } = await app("pipeline/storyLanguage");
    const spoken = (i) => languageOfStory({ title: i.title, description: i.teaser ?? "", url: i.url ?? "", page: i.pageLang ? [i.pageLang] : [] }).lang;
    const linker = new TopicLinker(index);
    const met = new Map();
    for (const i of corpus) {
      const own = linker.linkAll(i.tags, { language: i.pageLang, outlet: i.outlet }).map((l) => l.id);
      if (own.length < 4 || !i.title) continue;
      for (const { id, spelling } of linker.inText({ title: i.title, teaser: i.teaser ?? "", language: spoken(i) }, { outlet: i.outlet })) {
        const m = met.get(id) ?? met.set(id, { n: 0, tagged: 0, as: new Set() }).get(id);
        m.n++;
        m.as.add(spelling);
        if (own.includes(id)) m.tagged++;
      }
    }
    const rare = [...met].filter(([, m]) => m.n >= 4 && m.tagged < 0.1 * m.n).sort((a, b) => b[1].n - a[1].n);
    console.log("\nIN HEADLINES, HARDLY EVER TAGGED\n" + rare.map(([id, m]) => `${id} ${m.tagged}/${m.n} (${[...m.as].slice(0, 3).join(", ")})`).join(" | "));
  }
  // A fixed random sample of the broader topics no hand chose, to judge the rules by.
  let seed = 7;
  const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const ruled = shipped.filter((e) => parent.get(idOf(e)).id && parent.get(idOf(e)).why !== "hand").map((e) => [random(), e]).sort((a, b) => a[0] - b[0]);
  console.log(`\nBROADER TOPICS BY RULE (200 of ${ruled.length})\n` + ruled.slice(0, 200).map(([, e], i) => `${i + 1}. ${idOf(e)} < ${parent.get(idOf(e)).id} [${parent.get(idOf(e)).why}]`).join("\n"));
  const under = new Map();
  for (const e of shipped.filter((x) => x.uses >= 3)) {
    const p = parent.get(idOf(e));
    (under.get(p.id) ?? under.set(p.id, []).get(p.id)).push(`${show(e)}[${p.why}]`);
  }
  for (const [p, list] of [...under].sort((a, b) => b[1].length - a[1].length)) console.log(`\n${p ?? "(no broader topic)"}: ${list.join(", ")}`);
}

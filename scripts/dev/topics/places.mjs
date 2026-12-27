/**
 * Which country a place, a person, an institution belongs to: adds the `=` and `@` lines to
 * `public/topics/topics.txt` (docs/TOPICS.md §11). The last step after build.mjs; running it
 * again replaces its own lines and nothing else.
 *
 *   npx tsc && node scripts/dev/topics/places.mjs --cache=/some/folder
 *
 * No name is chosen by hand. From Wikidata (CC0): the countries (whatever has an ISO 3166-1
 * code), their first-level units (an ISO 3166-2 code) and their towns from MIN_PEOPLE on, and to
 * which country the dictionary's own concepts belong (P17; for people P27). A name counts in a
 * language if the Wikipedia of that language has the place under this plain title: its editors
 * have decided then that the word mainly means the place ("Reading" doesn't, "Dresden" does).
 *
 *   =  AT  numbers of the dictionary's concepts that belong to Austria (`*`: to no single country —
 *          continents, world regions, organisations of many countries; `RU+UA`: to both; `!`: it is the country itself)
 *   @  AT  spellings in German  spellings in English   (of places the dictionary doesn't have)
 *   &  AT  the same for its parties and those who govern it
 *   %  de  words for a country's people and what is theirs, without their endings (`deutsch=DE`)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { NOT_IN_TEXT } from "./curated.mjs";
import { app, bare, ROOT, sha, sparql } from "./lib.mjs";

/** Towns with fewer people are in hardly any headline from abroad. */
const MIN_PEOPLE = 100_000;
/** How widely known a unit or town must be (Wikipedias that have it). */
const MIN_KNOWN = 60;
/** Parties are known less widely, and matter at home. */
const MIN_KNOWN_PARTY = 15;
/** "Of many countries": this many are its members, or lie in it. */
const MANY = 6;
/** Up to this many countries share a place (the Crimea), and it still says something. */
const FEW = 2;
/** Shorter stems of a people's name are too much like other words ("Ire"). */
const MIN_STEM = 5;
/** Of two places of one name the one this many times better known has it; else neither. */
const CLEARLY = 2;

const { EntityIndex } = await app("topics/EntityIndex");
const { foldKey } = await app("topics/tagText");
const { demonymStem } = await app("topics/placeNames");
const FILE = new URL("public/topics/topics.txt", ROOT);
const text = readFileSync(FILE, "utf8").split("\n").filter((l) => l && !/^[@=%&]\t/.test(l)).join("\n");
const index = EntityIndex.parse(text);
const entities = [...index.entities()];
const ids = `VALUES ?i { ${entities.map((e) => `wd:${e.qid}`).sort().join(" ")} }`;
const stamp = sha(ids);
const iso = /^[A-Z]{2}$/;

// ---- countries -------------------------------------------------------------------

const countries = new Map(); // qid → code. An item that ended (the GDR) has none.
for (const [q, code] of await sparql("iso-countries", `SELECT ?i ?c WHERE { ?i wdt:P297 ?c . FILTER NOT EXISTS { ?i wdt:P576 ?end } }`)) if (iso.test(code)) countries.set(q, code);

// ---- what the dictionary knows ------------------------------------------------------

const belongs = new Map(); // qid → set of codes
const add = (q, code) => code && (belongs.get(q) ?? belongs.set(q, new Set()).get(q)).add(code);
for (const e of entities) add(e.qid, countries.get(e.qid));
const kindOf = new Map(entities.map((e) => [e.qid, e.kind]));
for (const [prop, right] of [["P17", (k) => k !== "person"], ["P27", (k) => k === "person"]]) {
  for (const [q, c] of await sparql(`x${stamp}-in-${prop}`, `SELECT ?i ?o WHERE { ${ids} ?i wdt:${prop} ?o }`)) if (right(kindOf.get(q)) && !countries.has(q)) add(q, countries.get(c));
}
for (const [q, code] of await sparql(`x${stamp}-units`, `SELECT ?i ?o WHERE { ${ids} ?i wdt:P300 ?o }`)) if (!countries.has(q)) belongs.set(q, new Set([code.slice(0, 2)]));
// Continents, "the Middle East", the UN: many countries lie in it, or are its members.
const wide = new Set();
for (const p of ["wdt:P30", "wdt:P361", "wdt:P463", "wdt:P706", "^wdt:P527"]) {
  for (const [q, n] of await sparql(`x${stamp}-wide-${p.replace(/\W/g, "")}`, `SELECT ?i (COUNT(DISTINCT ?c) AS ?n) WHERE { ${ids} ?c wdt:P297 ?code . ?c ${p} ?i } GROUP BY ?i`)) if (+n >= MANY) wide.add(q);
}

// Nor does the seat of what several countries run together say whose it is: the European Central Bank isn't Germany's.
for (const [q, n] of await sparql(`x${stamp}-governs`, `SELECT ?i (COUNT(DISTINCT ?c) AS ?n) WHERE { ${ids} ?i wdt:P1001|wdt:P2541 ?area . ?c wdt:P297 ?code . ?c wdt:P463|wdt:P361|wdt:P30 ?area } GROUP BY ?i`)) if (+n >= MANY && kindOf.get(q) === "org") wide.add(q);

const own = new Map();
for (const e of entities) {
  const codes = belongs.get(e.qid);
  const code = wide.has(e.qid) && !countries.has(e.qid) ? "*" : codes && codes.size <= FEW ? [...codes].sort().join("+") : null;
  if (code) (own.get(code) ?? own.set(code, []).get(code)).push(`${countries.has(e.qid) ? "!" : ""}${e.qid.slice(1)}`);
}

// ---- places it doesn't know -----------------------------------------------------------

const titled = (l) => `?a schema:about ?i . ?a schema:isPartOf <https://${l}.wikipedia.org/> . ?a schema:name ?t`;
/**
 * "SPÖ", "EVP": a party's letters. One called "Heimat" would claim every home, also if it writes itself HEIMAT; and nobody means a party by
 * what is another word in a headline ("Rep. Raskin").
 */
const isWord = (t) => t === t.toUpperCase() && t.length > 4;
const untold = new Set(NOT_IN_TEXT.map((w) => foldKey(w.slice(3))));
const isShort = (t) => /^\p{L}{2,7}$/u.test(t) && (t.match(/\p{Lu}/gu) ?? []).length >= 2 && !isWord(t) && !untold.has(foldKey(t));
const places = { de: new Map(), en: new Map() }; // key → { code, known }
const politics = { de: new Map(), en: new Map() };
function put(l, title, code, known, places) {
  if (bare(title) !== title || /[,/]/.test(title) || !iso.test(code)) return;
  const key = foldKey(title);
  if (key.length < 3) return;
  const had = places[l].get(key);
  if (!had) places[l].set(key, { code, known });
  else if (had.code !== code) {
    if (known >= CLEARLY * had.known) places[l].set(key, { code, known });
    else if (had.known < CLEARLY * known) had.code = null;
  }
}
const both = `?i wikibase:sitelinks ?s . FILTER(?s >= ${MIN_KNOWN})`;
for (const l of ["de", "en"]) {
  for (const [, t, code, s] of await sparql(`titles${MIN_KNOWN}-countries-${l}`, `SELECT ?i ?t ?c ?s WHERE { ?i wdt:P297 ?c . ${both} ${titled(l)} }`)) put(l, t, code, +s * 10, places);
  for (const [, t, code, s] of await sparql(`titles${MIN_KNOWN}-units-${l}`, `SELECT ?i ?t ?c ?s WHERE { ?i wdt:P300 ?c . ${both} ${titled(l)} FILTER NOT EXISTS { ?i wdt:P576 ?end } }`)) put(l, t, code.slice(0, 2), +s, places);
  for (const [, t, code, s] of await sparql(`titles${MIN_KNOWN}-towns-${MIN_PEOPLE}-${l}`, `SELECT DISTINCT ?i ?t ?c ?s WHERE { ?i wdt:P1082 ?n . FILTER(?n >= ${MIN_PEOPLE}) ${both} ?i wdt:P31/wdt:P279* wd:Q486972 . ?i wdt:P17 ?country . ?country wdt:P297 ?c . ${titled(l)} }`)) put(l, t, code, +s, places);
  // Parties as they are called and abbreviated, and the heads of state and government of today.
  const inOffice = "FILTER NOT EXISTS { ?i wdt:P576 ?end }";
  for (const [, t, code, s] of await sparql(`parties-${l}`, `SELECT DISTINCT ?i ?t ?c ?s WHERE { ?i wdt:P31/wdt:P279* wd:Q7278 . ?i wdt:P17 ?country . ?country wdt:P297 ?c . ?i wikibase:sitelinks ?s . FILTER(?s >= ${MIN_KNOWN_PARTY}) ${inOffice} { ?i rdfs:label ?t } UNION { ?i skos:altLabel ?t } UNION { ?i wdt:P1813 ?t } FILTER(LANG(?t) IN ("${l}", "mul")) }`)) if (isShort(t)) put(l, t, code, +s, politics);
  for (const [, t, code, s] of await sparql(`party-titles-${l}`, `SELECT DISTINCT ?i ?t ?c ?s WHERE { ?i wdt:P31/wdt:P279* wd:Q7278 . ?i wdt:P17 ?country . ?country wdt:P297 ?c . ?i wikibase:sitelinks ?s . FILTER(?s >= ${MIN_KNOWN_PARTY}) ${inOffice} ${titled(l)} }`)) if (/\s/.test(t)) put(l, t, code, +s, politics);
  for (const [, t, code, s] of await sparql(`heads-${l}`, `SELECT DISTINCT ?i ?t ?c ?s WHERE { ?country wdt:P297 ?c . { ?country wdt:P35 ?i } UNION { ?country wdt:P6 ?i } ?i wikibase:sitelinks ?s . ${titled(l)} }`)) put(l, t, code, +s, politics);
}
/** Country → the spellings the dictionary doesn't answer itself, or knows to be ambiguous. */
function further(names, taken = () => false) {
  const out = new Map();
  for (const l of ["de", "en"]) {
    for (const [key, { code }] of names[l]) {
      if (!code || index.inText(key, l) !== undefined || index.find(key, l) || taken(l, key)) continue;
      (out.get(code) ?? out.set(code, { de: [], en: [] }).get(code))[l].push(key);
    }
  }
  return out;
}
const more = further(places);
const parties = further(politics, (l, key) => places[l].has(key));

// ---- "deutsche", "Austrian" ------------------------------------------------------------

const people = { de: new Map(), en: new Map() };
for (const l of ["de", "en"]) {
  for (const [q, word] of await sparql(`demonyms-${l}`, `SELECT ?i ?w WHERE { ?i wdt:P297 ?c . ?i wdt:P1549 ?w . FILTER(LANG(?w) = "${l}") }`)) {
    const key = demonymStem(foldKey(word), l);
    const code = countries.get(q);
    if (!code || /\s/.test(word.trim()) || key.length < MIN_STEM) continue;
    people[l].set(key, people[l].has(key) && people[l].get(key) !== code ? null : code);
  }
}

// ---- written -----------------------------------------------------------------------------

const lines = [
  ...[...own].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([code, list]) => `=\t${code}\t${list.sort((a, b) => a.replace("!", "") - b.replace("!", "")).join(",")}`),
  ...[["@", more], ["&", parties]].flatMap(([sign, names]) => [...names].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([code, { de, en }]) => {
    const same = de.filter((k) => en.includes(k));
    const only = (list) => list.filter((k) => !same.includes(k)).sort().join(",");
    return `${sign}\t${code}\t${same.sort().join(",")}\t${only(de)}\t${only(en)}`.replace(/\t+$/, "");
  })),
  ...Object.entries(people).map(([l, words]) => `%\t${l}\t${[...words].filter(([, code]) => code).map((pair) => pair.join("=")).sort().join(",")}`),
];
const out = `${text}\n${lines.join("\n")}\n`;
writeFileSync(FILE, out);
const count = (o) => Object.values(o).reduce((n, l) => n + l.length, 0);
console.log(`${own.size} countries for ${[...own.values()].reduce((n, l) => n + l.length, 0)} concepts (${own.get("*")?.length} of many countries), ${more.size} countries with ${[...more.values()].reduce((n, l) => n + count(l), 0)} more spellings; ${(Buffer.byteLength(out) / 1024) | 0} KB, ${(gzipSync(out, { level: 9 }).length / 1024) | 0} KB compressed (before: ${(gzipSync(text, { level: 9 }).length / 1024) | 0})`);
console.log("of many countries:", entities.filter((e) => own.get("*")?.includes(e.qid.slice(1))).map((e) => e.id).join(", "));
console.log("places of no country:", entities.filter((e) => e.kind === "place" && ![...own.values()].some((l) => l.some((q) => q.replace("!", "") === e.qid.slice(1)))).map((e) => e.id).join(", "));

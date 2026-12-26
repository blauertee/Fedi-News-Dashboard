/**
 * Which outlets are satire: builds `public/topics/satire.txt` (docs/TOPICS.md §12) from
 * Wikidata (CC0). A step of the dictionary's build, but a file of its own.
 *
 *   npx tsc && node scripts/dev/topics/satire.mjs --cache=/some/folder [--list]
 *
 * No outlet is chosen by hand, neither to be in nor to be left out. An entry counts if it is
 * something that publishes — a periodical, a news medium, a website, a programme, a podcast — and *is*
 * satire, rather than having some: by its class (P31); by most of its genres (P136); or by what
 * Wikidata's editors describe it as in English or German ("Irish satire news website", not "reportage
 * and satirical commentary"), which is all that several well-known ones have. Of such an entry the file has
 *
 *  - its accounts in the fediverse (P4033), unless they are another entry's too;
 *  - its website's domain (P856), if that is its own (`ownDomain`): the magazine a library has scanned
 *    has its "website" there, and a show is a page of its broadcaster's. A whole host never becomes
 *    satire because one page of it is.
 *
 * What has ended by Wikidata stays: The Onion has, its printed edition being meant.
 *
 * `--list` prints what was left out, and why. One line an entry: number, domains, accounts, name.
 */
import { writeFileSync } from "node:fs";
import { app, ROOT, sha, sparql } from "./lib.mjs";
import { hostOf, isDescribedAsSatire, ownDomain, satireFile } from "./satire.rules.mjs";

/** News satire, satirical newspaper, magazine, website — and whatever is below them. */
const SATIRE_CLASSES = ["Q2943864", "Q19046104", "Q111914189", "Q122754119"];
/** Satire as a genre, and everything below it, those classes included. */
const SATIRE_GENRES = ["Q128758", ...SATIRE_CLASSES];
/** What publishes: periodical, newspaper, news medium, website; television and radio programme, podcast. */
const OUTLETS = ["Q1002697", "Q11032", "Q1193236", "Q35127", "Q15416", "Q1555508", "Q24634210"];
/** Learned journals are periodicals, and "Satire" is what some are about. */
const NO_OUTLETS = ["Q737498", "Q5633421"];
const LANGUAGES = ["en", "de"];
const BATCH = 4000;

const { siteOf, isCarrier, isHosted, noNewsKind } = await app("sources/sourceKind");
const { normalizeOutletId } = await app("pipeline/outletIdentity");
const { getConfig } = await app("config/Config");

const ids = (list) => list.map((q) => `wd:${q}`).join(" ");
const below = (name, roots) => sparql(name, `SELECT DISTINCT ?c WHERE { VALUES ?r { ${ids(roots)} } ?c wdt:P279* ?r }`).then((rows) => new Set(rows.map(([c]) => c)));
/** One query for thousands of items, in parts. */
async function about(name, items, body, columns = "?i ?o") {
  const rows = [];
  for (let n = 0; n < items.length; n += BATCH) {
    const values = ids(items.slice(n, n + BATCH));
    rows.push(...(await sparql(`satire-${name}-${sha(values)}`, `SELECT DISTINCT ${columns} WHERE { VALUES ?i { ${values} } ${body} }`)));
  }
  return rows;
}

// ---- everything that publishes and can be reached ------------------------------------------

const reachable = "{ ?i wdt:P856 ?w } UNION { ?i wdt:P4033 ?w }";
const journals = await below("satire-journals", NO_OUTLETS);
const satireClasses = await below("satire-classes", SATIRE_CLASSES);
const satireGenres = await below("satire-genres", SATIRE_GENRES);
const all = new Map(); // item → classes
for (const root of OUTLETS) {
  for (const [i, c] of await sparql(`satire-reachable-${root}`, `SELECT DISTINCT ?i ?c WHERE { ?c wdt:P279* wd:${root} . ?i wdt:P31 ?c . ${reachable} }`)) (all.get(i) ?? all.set(i, new Set()).get(i)).add(c);
}
for (const [i, c] of await sparql("satire-reachable-by-class", `SELECT DISTINCT ?i ?c WHERE { VALUES ?r { ${ids(SATIRE_CLASSES)} } ?c wdt:P279* ?r . ?i wdt:P31 ?c . ${reachable} }`)) (all.get(i) ?? all.set(i, new Set()).get(i)).add(c);
const items = [...all].filter(([, classes]) => ![...classes].some((c) => journals.has(c))).map(([i]) => i).sort();

// ---- which of them are satire -----------------------------------------------------------------

/** item → what says so */
const satire = new Map();
const mark = (i, why) => (satire.get(i) ?? satire.set(i, new Set()).get(i)).add(why);
for (const i of items) if ([...all.get(i)].some((c) => satireClasses.has(c))) mark(i, "class");
const known = new Set(items);
const withGenre = [...new Set((await sparql("satire-by-genre", `SELECT DISTINCT ?i ?g WHERE { VALUES ?r { ${ids(SATIRE_GENRES)} } ?g wdt:P279* ?r . ?i wdt:P136 ?g . ${reachable} }`)).map(([i]) => i))].filter((i) => known.has(i)).sort();
const genres = Map.groupBy(await about("genres", withGenre, "?i wdt:P136 ?o"), ([i]) => i);
for (const [i, list] of genres) if (2 * list.filter(([, g]) => satireGenres.has(g)).length > list.length) mark(i, "genre");
for (const l of LANGUAGES) for (const [i, d] of await about(`described-${l}`, items, `?i schema:description ?o . FILTER(LANG(?o) = "${l}")`)) if (isDescribedAsSatire(d)) mark(i, "description");
const found = [...satire.keys()].sort((a, b) => a.slice(1) - b.slice(1));

const names = new Map();
for (const l of ["en", "mul", "de"]) for (const [i, n] of await about(`name-${l}`, found, `?i rdfs:label ?o . FILTER(LANG(?o) = "${l}")`)) if (!names.has(i)) names.set(i, n);
const websites = Map.groupBy(await about("website", found, "?i wdt:P856 ?o"), ([i]) => i);
const accounts = Map.groupBy(await about("account", found, "?i wdt:P4033 ?o"), ([i]) => i);

// ---- whose the domains and accounts are ----------------------------------------------------------

const plain = (url) => url.replace(/^<|>$/g, "");
const others = new Map(); // site → entries that publish something, aren't satire and have a website there
const sites = [...new Set(found.flatMap((i) => (websites.get(i) ?? []).map(([, w]) => siteOf(hostOf(plain(w)))).filter(Boolean)))].sort();
for (let n = 0; n < sites.length; n += 60) {
  const part = sites.slice(n, n + 60).map((s) => s.replace(/[.\\]/g, "[.]"));
  for (const [i, w] of await sparql(`satire-neighbours-${sha(part.join())}`, `SELECT DISTINCT ?i ?w WHERE { ?i wdt:P856 ?w . FILTER(REGEX(STR(?w), "^https?://([^/]*[.])?(${part.join("|")})([:/]|$)")) }`)) {
    const site = siteOf(hostOf(plain(w)));
    if (known.has(i) && !satire.has(i)) (others.get(site) ?? others.set(site, new Set()).get(site)).add(i);
  }
}
const shared = new Set((await sparql("satire-accounts-shared", "SELECT ?o (COUNT(DISTINCT ?i) AS ?n) WHERE { ?i wdt:P4033 ?o } GROUP BY ?o HAVING (COUNT(DISTINCT ?i) > 1)")).map(([a]) => normalizeOutletId(a)));

const kinds = { siteOf, isCarrier, isHosted, noNewsKind, normalizeOutletId, hostingHosts: getConfig().pipeline.sources.hostingHosts };

const left = [];
const rows = [];
for (const i of found) {
  const own = (websites.get(i) ?? []).map(([, w]) => ({ w, ...ownDomain(plain(w), kinds, (site) => others.get(site)?.size ?? 0) }));
  for (const { w, why } of own) if (why) left.push([i, `${w}: ${why}`]);
  const domains = [...new Set(own.flatMap(({ site }) => site ?? []))].sort();
  const accts = [...new Set((accounts.get(i) ?? []).flatMap(([, a]) => normalizeOutletId(a) ?? []))].filter((a) => a.includes("@") && !shared.has(a)).sort();
  if (domains.length + accts.length > 0) rows.push([i.slice(1), domains, accts, names.get(i) ?? ""]);
}

// ---- written -----------------------------------------------------------------------------------------

const text = satireFile(rows);
writeFileSync(new URL("public/topics/satire.txt", ROOT), text);
const by = (why) => found.filter((i) => satire.get(i).has(why)).length;
const only = found.filter((i) => satire.get(i).size === 1 && satire.get(i).has("description")).length;
console.log(`${items.length} things that publish and can be reached; ${found.length} are satire (${by("class")} by class, ${by("genre")} by genre, ${by("description")} by description, ${only} by that alone). ${rows.length} entries: ${rows.reduce((n, r) => n + r[1].length, 0)} domains, ${rows.reduce((n, r) => n + r[2].length, 0)} accounts; ${Buffer.byteLength(text)} bytes`);
if (process.argv.includes("--list")) for (const [i, why] of left) console.log(`left out: ${i} ${names.get(i) ?? ""} | ${why}`);

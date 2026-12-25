#!/usr/bin/env node
/**
 * Maintenance helper for Discover (not part of the app or of `npm test`):
 * derive the list of Wikidata *direct* instance-of classes that count as news
 * media, for `discovery.wikidata.classes` in public/config.json.
 *
 * Why a list in config instead of a live subclass walk: the app's query has to
 * answer in a few seconds on a busy public endpoint, and the `wdt:P279*` walk
 * up from every candidate's classes costs 10–25 s on WDQS (measured
 * 2026-12-25), while matching `wdt:P31` against a fixed list costs ~1–2 s. So
 * the walk runs here, once, by hand, and its result is pasted into config.
 *
 * What it does: for every account-bearing (P4033) item whose language (P407)
 * or — lacking one — country (P17) matches one of the configured languages,
 * collect the direct P31 classes, then ask which of those are subclasses
 * (P279*) of the category roots below. Prints a JSON object
 * `{ "<class QID>": "<category>" }` (most specific category wins) plus a
 * commented table for review.
 *
 * Usage: node scripts/dev/wikidata-classes.mjs [config.json]
 * Read-only; sends a handful of queries to query.wikidata.org.
 */
import { readFileSync } from "node:fs";

const configPath = process.argv[2] ?? new URL("../../public/config.json", import.meta.url);
const config = JSON.parse(readFileSync(configPath, "utf8"));
const disc = config.discovery;
const ENDPOINT = disc.wikidata.endpoint;
const UA = config.app.userAgent;

/**
 * Category roots, most specific first: a class under several roots gets the
 * first one listed. `exclude` roots mark classes that are not news even though
 * they sit under a news root (academic journals are periodicals).
 */
const ROOTS = [
  ["exclude", ["Q737498", "Q5633421", "Q1371849"]], // academic journal, scientific journal, preprint server
  ["publicBroadcaster", ["Q1126006", "Q26398"]], // public broadcaster, public broadcasting
  ["agency", ["Q192283"]], // news agency
  ["podcast", ["Q24634210"]], // podcast
  ["broadcast", ["Q15265344", "Q14350", "Q1616075", "Q2001305", "Q15416"]], // broadcaster, radio/TV station, TV channel, TV programme
  ["online", ["Q1153191", "Q17232649"]], // online newspaper, news website
  ["press", ["Q11032", "Q41298", "Q1002697"]], // newspaper, magazine, periodical
  ["online", ["Q1193236", "Q95155801", "Q166003"]], // news media (catch-all, mostly web outlets), fact-checking organisation, news ticker
];

async function sparql(query, attempt = 0) {
  const t0 = Date.now();
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      Accept: "application/sparql-results+json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": UA,
    },
    body: new URLSearchParams({ query }),
  });
  const text = await res.text();
  // WDQS meters query time per client; a 429 says how long to wait.
  if ((res.status === 429 || res.status >= 500) && attempt < 5) {
    const wait = (Number(res.headers.get("retry-after")) || 30) * 1000;
    process.stderr.write(`  HTTP ${res.status}; waiting ${wait / 1000} s\n`);
    await new Promise((r) => setTimeout(r, wait));
    return sparql(query, attempt + 1);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  process.stderr.write(`  ${Date.now() - t0} ms\n`);
  return JSON.parse(text).results.bindings;
}

const qid = (uri) => uri.replace("http://www.wikidata.org/entity/", "");
const wd = (ids) => ids.map((id) => `wd:${id}`).join(", ");

const classCount = new Map();
for (const [tag, scope] of Object.entries(disc.wikidata.languages)) {
  process.stderr.write(`items for ${tag}\n`);
  const rows = await sparql(`SELECT DISTINCT ?item ?class WHERE {
    hint:Query hint:optimizer "None" .
    ?item wdt:P4033 [] .
    OPTIONAL { ?item wdt:P407 ?lang . }
    OPTIONAL { ?item wdt:P17 ?country . }
    FILTER(?lang IN (${wd([scope.language])}) || (!BOUND(?lang) && ?country IN (${wd(Object.values(scope.countries))})))
    ?item wdt:P31 ?class .
  }`);
  for (const r of rows) {
    const c = qid(r.class.value);
    classCount.set(c, (classCount.get(c) ?? 0) + 1);
  }
}

const allRoots = ROOTS.flatMap(([, ids]) => ids);
const classes = [...classCount.keys()];
const category = new Map();
for (let i = 0; i < classes.length; i += 150) {
  process.stderr.write(`classifying ${i}..${i + 150} of ${classes.length}\n`);
  const rows = await sparql(`SELECT ?class ?root WHERE {
    VALUES ?class { ${classes.slice(i, i + 150).map((c) => `wd:${c}`).join(" ")} }
    VALUES ?root { ${allRoots.map((c) => `wd:${c}`).join(" ")} }
    ?class wdt:P279* ?root .
  }`);
  const roots = new Map();
  for (const r of rows) {
    const c = qid(r.class.value);
    (roots.get(c) ?? roots.set(c, new Set()).get(c)).add(qid(r.root.value));
  }
  for (const [c, rs] of roots) {
    const hit = ROOTS.find(([, ids]) => ids.some((id) => rs.has(id)));
    if (hit && hit[0] !== "exclude") category.set(c, hit[0]);
  }
}

const picked = [...category.keys()].sort((a, b) => classCount.get(b) - classCount.get(a));
const labels = new Map();
if (picked.length) {
  const rows = await sparql(`SELECT ?class ?label WHERE {
    VALUES ?class { ${picked.map((c) => `wd:${c}`).join(" ")} }
    ?class rdfs:label ?label . FILTER(LANG(?label) = "en")
  }`);
  for (const r of rows) labels.set(qid(r.class.value), r.label.value);
}
for (const c of picked) {
  process.stderr.write(`${c.padEnd(11)} ${String(classCount.get(c)).padStart(4)}  ${category.get(c).padEnd(18)} ${labels.get(c) ?? ""}\n`);
}
console.log(JSON.stringify(Object.fromEntries(picked.map((c) => [c, category.get(c)])), null, 2));

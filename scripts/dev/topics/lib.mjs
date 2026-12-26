/**
 * Shared by the topic-dictionary scripts (docs/TOPICS.md, "The dictionary"):
 * the cache folder, polite requests, the public SPARQL mirror, and the same
 * text folding the app uses.
 *
 * Every download is kept in `--cache=<folder>` and never repeated. Nothing in
 * the requests says who runs them; set TOPIC_BUILD_UA to a User-Agent with your
 * own contact address to be let through faster (Wikimedia allows an
 * unidentified client 10 requests a minute, an identified one 200).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

export const ROOT = new URL("../../../", import.meta.url);
const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
export const CACHE = `${arg("cache", new URL(".topic-cache", ROOT).pathname).replace(/\/$/, "")}/`;
for (const d of ["", "api", "pages", "robots", "wd"]) mkdirSync(CACHE + d, { recursive: true });

export const UA = process.env.TOPIC_BUILD_UA ?? "topic-dictionary-build/1 (node)";
export const PACE_MS = process.env.TOPIC_BUILD_UA ? 400 : 6800;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const sha = (s) => createHash("sha1").update(s).digest("hex").slice(0, 16);
export const has = (f) => existsSync(CACHE + f);
export const readJson = (f) => JSON.parse(readFileSync(CACHE + f, "utf8"));
export const writeJson = (f, v) => writeFileSync(CACHE + f, JSON.stringify(v));

/** The app's compiled modules (run `npx tsc` first), with the shipped config. */
export async function app(path) {
  if (!globalThis.__APP_CONFIG__) {
    globalThis.__APP_CONFIG__ = JSON.parse(readFileSync(new URL("public/config.json", ROOT), "utf8"));
    const { log } = await import(new URL("public/dist/util/log.js", ROOT));
    log.settings.minLevel = 6;
    await (await import(new URL("public/dist/config/Config.js", ROOT))).loadConfig();
  }
  return import(new URL(`public/dist/${path}.js`, ROOT));
}

const PREFIXES = `PREFIX wikibase: <http://wikiba.se/ontology#> PREFIX wd: <http://www.wikidata.org/entity/> PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> PREFIX skos: <http://www.w3.org/2004/02/skos/core#> PREFIX schema: <http://schema.org/>
`;

/** Rows of a query to QLever's public Wikidata (or DBpedia) endpoint, cached under `name`. */
export async function sparql(name, query, dataset = "wikidata") {
  const f = `${CACHE}wd/${name}.tsv`;
  for (let tries = 0; !existsSync(f); tries++) {
    const res = await fetch(`https://qlever.dev/api/${dataset}`, {
      method: "POST",
      headers: { "User-Agent": UA, "Content-Type": "application/sparql-query", Accept: "text/tab-separated-values" },
      body: PREFIXES + query,
    }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }));
    const body = await res.text().catch((e) => ((res.failed = true), String(e)));
    if (res.ok && !res.failed) writeFileSync(f, body);
    else if (tries >= 5) throw new Error(`${name}: ${res.status} ${body.slice(0, 300)}`);
    else await sleep(20_000); // its budget is query time per minute
    await sleep(800);
  }
  return readFileSync(f, "utf8").trimEnd().split("\n").slice(1).map((l) => l.split("\t").map(cell));
}
function cell(c) {
  const id = /^<http:\/\/www\.wikidata\.org\/entity\/(Q\d+)>$/.exec(c);
  if (id) return id[1];
  const text = /^"([\s\S]*)"(?:@[\w-]+|\^\^<.*>)?$/.exec(c);
  return text ? text[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\") : c;
}

/** "Bundesrat (Deutschland)" → "Bundesrat". */
export const bare = (title) => title.replace(/\s*\([^)]*\)$/, "");

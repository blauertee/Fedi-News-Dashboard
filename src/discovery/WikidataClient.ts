import type { NetFacade } from "../platform/net/NetFacade.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { HttpError, RateLimitedError, AppError } from "../platform/net/NetErrors.js";
import {
  getConfig,
  type DiscoverCategory,
  type DiscoverLanguageScope,
  type DiscoveryConfig,
} from "../config/Config.js";
import { acctKey, acctDomain, parseAcct } from "../mastodon/acct.js";
import { httpUrl, isPublicHost, stripBidiControls } from "../util/url.js";
import { TtlCache } from "./TtlCache.js";
import type { CandidateProvider, OutletCandidate } from "./types.js";
import { createLogger } from "../util/log.js";

const log = createLogger("wikidata");

/** CACHE revision of a language's candidate list (`OutletCandidate[]`). */
const CANDIDATES_REV = 2;
/** CACHE revision of whose accounts a set of servers hosts (`Record<acctKey, "outlet" | "person">`). */
const KINDS_REV = 1;

/** Categories in the order one wins when an outlet's classes name several. */
const CATEGORY_PRIORITY: DiscoverCategory[] = ["publicBroadcaster", "agency", "broadcast", "press", "online"];

/** Wikidata's class of people. */
const HUMAN = "Q5";

/** One row of the SPARQL JSON result (`results.bindings[]`). */
type Binding = Record<string, { value: string } | undefined>;

/** Where a language's candidate list is stored: one for each language of the interface, as the names differ. */
const CANDIDATES_PREFIX = "discover:wikidata:";
const candidatesKey = (language: string, uiLanguage: string): string => `${CANDIDATES_PREFIX}${language}:${uiLanguage}`;

/** What earlier searches found for a language (or for any), however long ago — from storage only, nothing is asked for. */
export async function cachedOutlets(storage: StorageFacade, language?: string): Promise<OutletCandidate[]> {
  const prefix = language === undefined ? CANDIDATES_PREFIX : candidatesKey(language, "");
  // Reading a key with another revision would clear it: none but these, whatever a backend lists.
  const keys = (await storage.list("CACHE", prefix)).filter((key) => key.startsWith(prefix));
  const lists = await Promise.all(keys.map((key) => new TtlCache<OutletCandidate[]>(storage, key, CANDIDATES_REV).getStale()));
  return lists.flatMap((list) => list ?? []);
}

/** Whose account an address is, by `acctKey` (addresses Wikidata doesn't know are absent). */
export type KnownKinds = Record<string, "outlet" | "person">;

/**
 * Discover's primary source: news outlets whose Wikidata item carries a
 * **Mastodon address** (P4033). One SPARQL query per outlet language returns
 * every item that has an address, is of a news-media class
 * (`discovery.wikidata.classes`, matched on P31) and is in that language
 * (P407) — or, stating no language, from one of its countries (P17; public
 * broadcasters mostly omit P407) — with its label, description, website, logo
 * and sitelink count, and whether it is satire. The address is
 * community-maintained data, so no homepage sweep is needed to find it — and
 * anyone can edit it, so nothing is ever followed because of it alone (see
 * README "Source discovery").
 *
 * The query runs with the optimizer off, in the order written: it starts from
 * the ~11k items that have an address and filters those, instead of starting
 * from "everything in Germany" (which times out). Results are cached per
 * language for `cacheTtlMs`; when Wikidata can't answer, an older list is
 * better than none. After a 429 nothing is sent until the time it named.
 */
export class WikidataClient implements CandidateProvider {
  readonly id = "wikidata" as const;
  /** Epoch ms before which Wikidata asked not to be called again. */
  private pausedUntil = 0;

  constructor(
    private readonly net: NetFacade,
    private readonly storage: StorageFacade,
  ) {}

  async candidates(language: string, uiLanguage: string): Promise<OutletCandidate[]> {
    const cfg = getConfig().discovery.wikidata;
    const scope = cfg.languages[language];
    if (!scope) return [];
    const cache = new TtlCache<OutletCandidate[]>(
      this.storage,
      candidatesKey(language, uiLanguage),
      CANDIDATES_REV,
    );
    const cached = await cache.get(cfg.cacheTtlMs);
    if (cached) {
      log.debug("candidates from cache", { language, count: cached.length });
      return cached;
    }

    try {
      const rows = await this.query(buildQuery(scope, uiLanguage));
      const candidates = parseBindings(rows, language, scope, cfg);
      log.info("candidates from wikidata", { language, rows: rows.length, candidates: candidates.length });
      // An empty answer is more likely a hiccup than the truth: ask again next time.
      if (candidates.length > 0) await cache.set(candidates);
      return candidates;
    } catch (err) {
      const stale = await cache.getStale();
      if (!stale) throw err;
      log.warn("wikidata unavailable; using the older list", { language, err: String(err) });
      return stale;
    }
  }

  /**
   * Whose accounts the ones on `hosts` are: Wikidata items carrying an address
   * there, split into people (P31 = human) and everything else. Used for
   * servers that host a publisher's staff next to its outlets. One small query,
   * cached like the candidates.
   */
  async accountKinds(hosts: string[]): Promise<KnownKinds> {
    if (hosts.length === 0) return {};
    const { cacheTtlMs } = getConfig().discovery.wikidata;
    const cache = new TtlCache<KnownKinds>(this.storage, `discover:kinds:${[...hosts].sort().join(",")}`, KINDS_REV);
    const cached = await cache.get(cacheTtlMs);
    if (cached) return cached;
    try {
      const kinds = parseKinds(await this.query(buildKindsQuery(hosts)));
      await cache.set(kinds);
      return kinds;
    } catch (err) {
      const stale = await cache.getStale();
      if (!stale) throw err;
      return stale;
    }
  }

  /** Run one SPARQL query; its result rows. */
  private async query(query: string): Promise<Binding[]> {
    const cfg = getConfig().discovery.wikidata;
    const host = new URL(cfg.endpoint).host;
    if (this.pausedUntil > Date.now()) throw new RateLimitedError(host, this.pausedUntil);
    const url = `${cfg.endpoint}?${new URLSearchParams({ query, format: "json" }).toString()}`;
    const ua = getConfig().app.userAgent;
    const res = await this.net.scrape({
      url,
      responseType: "json",
      timeoutMs: cfg.timeoutMs,
      // Browsers may drop `User-Agent`; Wikimedia reads `Api-User-Agent` instead.
      headers: { Accept: "application/sparql-results+json", "Api-User-Agent": ua },
    });
    if (res.status === 429) {
      this.pausedUntil = retryAfter(res.headers["retry-after"], Date.now());
      throw new RateLimitedError(host, this.pausedUntil);
    }
    if (!res.ok) throw new HttpError(`wikidata query failed: HTTP ${res.status}`, res.status);
    let body: { results?: { bindings?: Binding[] } };
    try {
      body = await res.json();
    } catch (err) {
      throw new AppError(`wikidata answered with something other than JSON: ${String(err)}`, "server");
    }
    return body.results?.bindings ?? [];
  }
}

/** `Retry-After` (seconds or a date) as epoch ms; the usual backoff when it's missing. */
function retryAfter(value: string | undefined, now: number): number {
  const { defaultBackoffMs } = getConfig().net.rateLimit;
  const seconds = Number(value || NaN);
  if (Number.isFinite(seconds)) return now + seconds * 1000;
  const date = Date.parse(value ?? "");
  return date > now ? date : now + defaultBackoffMs;
}

/** The SPARQL text for one outlet language, labels in `uiLanguage` (then English, then "mul"). */
export function buildQuery(scope: DiscoverLanguageScope, uiLanguage: string): string {
  const cfg = getConfig().discovery.wikidata;
  const wd = (ids: string[]): string => ids.map((id) => `wd:${id}`).join(", ");
  const ui = /^[a-z]{2,3}$/.test(uiLanguage) ? uiLanguage : "en";
  // Excluded classes are asked for too, and the parser drops an item that has
  // one. "Human" must not be among them: matching a class with millions of
  // items made the query five times slower.
  const classes = wd([...new Set([...Object.keys(cfg.classes), ...cfg.satireClasses, ...cfg.excludedClasses])]);
  return `SELECT ?item ?acct ?sitelinks
 (GROUP_CONCAT(DISTINCT STRAFTER(STR(?class), "entity/"); separator=" ") AS ?classes)
 (GROUP_CONCAT(DISTINCT STRAFTER(STR(?country), "entity/"); separator=" ") AS ?countries)
 (COUNT(DISTINCT ?anyLang) AS ?languages) (SAMPLE(?s) AS ?satire)
 (SAMPLE(?site) AS ?website) (SAMPLE(?logo) AS ?logoFile)
 (SAMPLE(?l1) AS ?label) (SAMPLE(?l2) AS ?labelEn) (SAMPLE(?l3) AS ?labelMul)
 (SAMPLE(?d1) AS ?description) (SAMPLE(?d2) AS ?descriptionEn) WHERE {
  hint:Query hint:optimizer "None" .
  ?item wdt:P4033 ?acct .
  OPTIONAL { ?item wdt:P407 ?lang . }
  OPTIONAL { ?item wdt:P17 ?country . }
  FILTER(?lang = wd:${scope.language} || (!BOUND(?lang) && ?country IN (${wd(Object.values(scope.countries))})))
  { ?item wdt:P31 ?class . FILTER(?class IN (${classes})) }
  UNION { ?item wdt:P101 ?class . FILTER(?class IN (${wd(Object.keys(cfg.fieldsOfWork))}))
    FILTER NOT EXISTS { ?item wdt:P31 wd:${HUMAN} } }
  ?item wikibase:sitelinks ?sitelinks .
  OPTIONAL { ?item wdt:P407 ?anyLang . }
  OPTIONAL { ?item wdt:P136 ?s . FILTER(?s IN (${wd(cfg.satireClasses)})) }
  OPTIONAL { ?item wdt:P856 ?site . }
  OPTIONAL { ?item wdt:P154 ?logo . }
  OPTIONAL { ?item rdfs:label ?l1 . FILTER(LANG(?l1) = "${ui}") }
  OPTIONAL { ?item rdfs:label ?l2 . FILTER(LANG(?l2) = "en") }
  OPTIONAL { ?item rdfs:label ?l3 . FILTER(LANG(?l3) = "mul") }
  OPTIONAL { ?item schema:description ?d1 . FILTER(LANG(?d1) = "${ui}") }
  OPTIONAL { ?item schema:description ?d2 . FILTER(LANG(?d2) = "en") }
} GROUP BY ?item ?acct ?sitelinks LIMIT ${Math.max(1, Math.floor(cfg.maxCandidates))}`;
}

/** The SPARQL text for `accountKinds`. */
export function buildKindsQuery(hosts: string[]): string {
  const here = hosts
    .filter((h) => /^[a-z0-9.-]+$/i.test(h))
    .map((h) => `STRENDS(LCASE(?acct), "@${h.toLowerCase()}")`)
    .join(" || ");
  return `SELECT ?acct ?human WHERE {
  hint:Query hint:optimizer "None" .
  ?item wdt:P4033 ?acct .
  FILTER(${here})
  OPTIONAL { ?item wdt:P31 ?human . FILTER(?human = wd:${HUMAN}) }
}`;
}

/** An address on both a person's and an outlet's item counts as the person's. */
export function parseKinds(rows: Binding[]): KnownKinds {
  const kinds: KnownKinds = {};
  for (const row of rows) {
    const acct = parseAcct(row["acct"]?.value ?? "");
    if (!acct) continue;
    const key = acctKey(acct);
    if (row["human"]) kinds[key] = "person";
    else kinds[key] ??= "outlet";
  }
  return kinds;
}

/**
 * Turn SPARQL rows into candidates: one per address (the best-known item wins
 * when two items share an address, e.g. a broadcaster and its TV channel),
 * addresses normalised. Dropped: malformed addresses and ones not on the public
 * internet, unknown or excluded classes, and outlets published in several
 * languages whose country isn't one of this language's (Le Monde states
 * English for its English edition, but its account posts in French).
 */
export function parseBindings(
  rows: Binding[],
  language: string,
  scope: DiscoverLanguageScope,
  cfg: Pick<
    DiscoveryConfig["wikidata"],
    "classes" | "fieldsOfWork" | "satireClasses" | "excludedClasses" | "logoWidthPx"
  >,
): OutletCandidate[] {
  const hostSuffixes = getConfig().discovery.privateHostSuffixes;
  const isoByQid = new Map(Object.entries(scope.countries).map(([iso, qid]) => [qid, iso]));
  const byAcct = new Map<string, OutletCandidate>();
  for (const row of rows) {
    const acct = parseAcct(row["acct"]?.value ?? "");
    if (!acct || !isPublicHost(acctDomain(acct), hostSuffixes)) continue;
    const classIds = words(row["classes"]?.value);
    if (classIds.some((c) => cfg.excludedClasses.includes(c))) continue;
    const satire = !!row["satire"] || classIds.some((c) => cfg.satireClasses.includes(c));
    const categories = new Set(
      classIds.map((c) => cfg.classes[c] ?? cfg.fieldsOfWork[c]).filter((c): c is DiscoverCategory => !!c),
    );
    if (categories.size === 0 && !satire) continue;
    const allCountries = words(row["countries"]?.value);
    const countries = allCountries.map((q) => isoByQid.get(q)).filter((c): c is string => !!c);
    if (Number(row["languages"]?.value ?? 1) > 1 && allCountries.length > 0 && countries.length === 0) continue;
    const item = (row["item"]?.value ?? "").replace(/^.*\/entity\//, "");
    const sitelinks = Number(row["sitelinks"]?.value ?? 0) || 0;
    const candidate: OutletCandidate = {
      acct,
      name: text(row["label"] ?? row["labelEn"] ?? row["labelMul"]) || acct.split("@")[0]!,
      description: text(row["description"] ?? row["descriptionEn"]),
      language,
      countries,
      kind: "outlet",
      satire,
      category: CATEGORY_PRIORITY.find((c) => categories.has(c)) ?? null,
      website: httpUrl(row["website"]?.value ?? ""),
      logo: logoUrl(row["logoFile"]?.value, cfg.logoWidthPx),
      sitelinks,
      wikidataId: /^Q\d+$/.test(item) ? item : null,
      sources: ["wikidata"],
    };
    const key = acct.toLowerCase();
    const prev = byAcct.get(key);
    if (!prev || prev.sitelinks < sitelinks) byAcct.set(key, candidate);
  }
  return [...byAcct.values()].sort((a, b) => b.sitelinks - a.sitelinks);
}

/** A Commons `Special:FilePath` URL as a small raster thumbnail over https. */
function logoUrl(raw: string | undefined, widthPx: number): string | null {
  const url = httpUrl(raw ?? "");
  if (!url) return null;
  const https = url.replace(/^http:\/\//, "https://");
  return `${https}${https.includes("?") ? "&" : "?"}width=${widthPx}`;
}

function text(value: { value: string } | undefined): string {
  return stripBidiControls(value?.value ?? "").trim();
}

function words(s: string | undefined): string[] {
  return (s ?? "").split(/\s+/).filter(Boolean);
}

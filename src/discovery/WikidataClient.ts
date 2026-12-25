import type { NetFacade } from "../platform/net/NetFacade.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { HttpError, RateLimitedError, AppError } from "../platform/net/NetErrors.js";
import { getConfig, type DiscoverCategory, type DiscoverLanguageScope } from "../config/Config.js";
import { parseAcct } from "../mastodon/acct.js";
import { httpUrl } from "../util/url.js";
import { TtlCache } from "./TtlCache.js";
import type { CandidateProvider, OutletCandidate } from "./types.js";
import { createLogger } from "../util/log.js";

const log = createLogger("wikidata");

/** CACHE revision of a language's candidate list (`OutletCandidate[]`). */
const CANDIDATES_REV = 1;

/** Categories in the order one wins when an outlet's classes name several. */
const CATEGORY_PRIORITY: DiscoverCategory[] = ["publicBroadcaster", "agency", "broadcast", "press", "online"];

/** One row of the SPARQL JSON result (`results.bindings[]`). */
type Binding = Record<string, { value: string } | undefined>;

/**
 * Discover's primary source: news outlets whose Wikidata item carries a
 * **Mastodon address** (P4033). One SPARQL query per outlet language returns
 * every item that has an address, is of a news-media class
 * (`discovery.wikidata.classes`, matched on P31) and is in that language
 * (P407) — or, stating no language, from one of its countries (P17; public
 * broadcasters mostly omit P407) — with its label, description, website, logo
 * and sitelink count. The address is community-maintained data with
 * references, so no homepage sweep is needed to find it (see README "Source
 * discovery").
 *
 * The query runs with the optimizer off, in the order written: it starts from
 * the ~11k items that have an address and filters those, instead of starting
 * from "everything in Germany" (which times out). Results are cached per
 * language for `cacheTtlMs`.
 */
export class WikidataClient implements CandidateProvider {
  readonly id = "wikidata" as const;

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
      `discover:wikidata:${language}:${uiLanguage}`,
      CANDIDATES_REV,
    );
    const cached = await cache.get(cfg.cacheTtlMs);
    if (cached) {
      log.debug("candidates from cache", { language, count: cached.length });
      return cached;
    }

    const url = `${cfg.endpoint}?${new URLSearchParams({
      query: buildQuery(scope, uiLanguage),
      format: "json",
    }).toString()}`;
    const ua = getConfig().app.userAgent;
    const res = await this.net.scrape({
      url,
      responseType: "json",
      timeoutMs: cfg.timeoutMs,
      // Browsers may drop `User-Agent`; Wikimedia reads `Api-User-Agent` instead.
      headers: { Accept: "application/sparql-results+json", "Api-User-Agent": ua },
    });
    if (res.status === 429) {
      const wait = Number(res.headers["retry-after"]);
      throw new RateLimitedError(new URL(cfg.endpoint).host, Date.now() + (Number.isFinite(wait) ? wait * 1000 : 60_000));
    }
    if (!res.ok) throw new HttpError(`wikidata query failed: HTTP ${res.status}`, res.status);
    let body: { results?: { bindings?: Binding[] } };
    try {
      body = await res.json();
    } catch (err) {
      throw new AppError(`wikidata answered with something other than JSON: ${String(err)}`, "server");
    }
    const candidates = parseBindings(body.results?.bindings ?? [], language, scope, cfg.classes, cfg.logoWidthPx);
    log.info("candidates from wikidata", { language, rows: body.results?.bindings?.length ?? 0, candidates: candidates.length });
    await cache.set(candidates);
    return candidates;
  }
}

/** The SPARQL text for one outlet language, labels in `uiLanguage` (then English, then "mul"). */
export function buildQuery(scope: DiscoverLanguageScope, uiLanguage: string): string {
  const cfg = getConfig().discovery.wikidata;
  const wd = (ids: string[]): string => ids.map((id) => `wd:${id}`).join(", ");
  const ui = /^[a-z]{2,3}$/.test(uiLanguage) ? uiLanguage : "en";
  return `SELECT ?item ?acct ?sitelinks
 (GROUP_CONCAT(DISTINCT STRAFTER(STR(?class), "entity/"); separator=" ") AS ?classes)
 (GROUP_CONCAT(DISTINCT STRAFTER(STR(?country), "entity/"); separator=" ") AS ?countries)
 (SAMPLE(?site) AS ?website) (SAMPLE(?logo) AS ?logoFile)
 (SAMPLE(?l1) AS ?label) (SAMPLE(?l2) AS ?labelEn) (SAMPLE(?l3) AS ?labelMul)
 (SAMPLE(?d1) AS ?description) (SAMPLE(?d2) AS ?descriptionEn) WHERE {
  hint:Query hint:optimizer "None" .
  ?item wdt:P4033 ?acct .
  OPTIONAL { ?item wdt:P407 ?lang . }
  OPTIONAL { ?item wdt:P17 ?country . }
  FILTER(?lang = wd:${scope.language} || (!BOUND(?lang) && ?country IN (${wd(Object.values(scope.countries))})))
  ?item wdt:P31 ?class .
  FILTER(?class IN (${wd(Object.keys(cfg.classes))}))
  ?item wikibase:sitelinks ?sitelinks .
  OPTIONAL { ?item wdt:P856 ?site . }
  OPTIONAL { ?item wdt:P154 ?logo . }
  OPTIONAL { ?item rdfs:label ?l1 . FILTER(LANG(?l1) = "${ui}") }
  OPTIONAL { ?item rdfs:label ?l2 . FILTER(LANG(?l2) = "en") }
  OPTIONAL { ?item rdfs:label ?l3 . FILTER(LANG(?l3) = "mul") }
  OPTIONAL { ?item schema:description ?d1 . FILTER(LANG(?d1) = "${ui}") }
  OPTIONAL { ?item schema:description ?d2 . FILTER(LANG(?d2) = "en") }
} GROUP BY ?item ?acct ?sitelinks LIMIT ${Math.max(1, Math.floor(cfg.maxCandidates))}`;
}

/**
 * Turn SPARQL rows into candidates: one per address (the best-known item wins
 * when two items share an address, e.g. a broadcaster and its TV channel),
 * addresses normalised, unknown classes and malformed addresses dropped.
 */
export function parseBindings(
  rows: Binding[],
  language: string,
  scope: DiscoverLanguageScope,
  classes: Record<string, DiscoverCategory>,
  logoWidthPx: number,
): OutletCandidate[] {
  const isoByQid = new Map(Object.entries(scope.countries).map(([iso, qid]) => [qid, iso]));
  const byAcct = new Map<string, OutletCandidate>();
  for (const row of rows) {
    const acct = parseAcct(row["acct"]?.value ?? "");
    if (!acct) continue;
    const classIds = words(row["classes"]?.value);
    const categories = new Set(classIds.map((c) => classes[c]).filter((c): c is DiscoverCategory => !!c));
    if (categories.size === 0) continue;
    const item = (row["item"]?.value ?? "").replace(/^.*\/entity\//, "");
    const sitelinks = Number(row["sitelinks"]?.value ?? 0) || 0;
    const candidate: OutletCandidate = {
      acct,
      name: (row["label"] ?? row["labelEn"] ?? row["labelMul"])?.value.trim() || acct.split("@")[0]!,
      description: (row["description"] ?? row["descriptionEn"])?.value.trim() ?? "",
      language,
      countries: words(row["countries"]?.value)
        .map((q) => isoByQid.get(q))
        .filter((c): c is string => !!c),
      category: CATEGORY_PRIORITY.find((c) => categories.has(c)) ?? null,
      website: httpUrl(row["website"]?.value ?? ""),
      logo: logoUrl(row["logoFile"]?.value, logoWidthPx),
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

function words(s: string | undefined): string[] {
  return (s ?? "").split(/\s+/).filter(Boolean);
}

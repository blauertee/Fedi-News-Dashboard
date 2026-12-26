import type { NetFacade } from "../platform/net/NetFacade.js";
import { AppError, HttpError } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import type { Gazetteer } from "./region.js";

/** One row of an answer: item numbers, plain numbers, and texts with their language. */
type Cell = { text: string; raw: string };

/**
 * Fetches the names of all places in a region from Wikidata (CC0): towns, villages, districts
 * — whatever lies in it, directly or not (P131), has a number of inhabitants (P1082) and an
 * article in some Wikipedias. Three small questions instead of one large one: which item the
 * region is, what is in it, which of those names mean something else as well (a surname, a
 * word with a disambiguation page, a place outside the region).
 *
 * All it tells Wikidata is the number of the region, never the town. The query service gives up
 * after a minute and sometimes answers with half a result and "200 OK"; so every row is
 * checked, and an answer with anything else in it counts as none.
 */
export class GazetteerClient {
  constructor(private readonly net: NetFacade) {}

  async fetch(regionId: number): Promise<Gazetteer> {
    const { minSitelinks, maxPlaces, languages, namesPerRequest, attempts, doubtfulClasses } = getConfig().region.gazetteer;
    const langs = languages.map((l) => `"${l}"`).join(", ");
    const own = await this.ask(`SELECT DISTINCT ?r ?name WHERE {
 ?r wdt:P1566 "${Math.floor(regionId)}" . { ?r rdfs:label ?name } UNION { ?r skos:altLabel ?name } FILTER(LANG(?name) IN (${langs}))
}`, ["item", "text"]);
    if (own.length === 0) throw new AppError(`wikidata knows no region ${regionId}`, "notFound");
    const region = Number(own[0]![0]!.text);
    const placesIn = (located: string, tries: number): Promise<Cell[][]> =>
      this.ask(`SELECT ?p ?name WHERE {
 hint:Query hint:optimizer "None" .
 { SELECT DISTINCT ?p ?s WHERE {
  hint:SubQuery hint:optimizer "None" .
  ${located} ?p wdt:P1082 ?n .
  ?p wikibase:sitelinks ?s . FILTER(?s >= ${minSitelinks})
 } ORDER BY DESC(?s) LIMIT ${maxPlaces} }
 ?p rdfs:label ?name . FILTER(LANG(?name) IN (${langs}))
}`, ["item", "text"], tries);
    // Everything located in it, however far down. In a large region that can take the service too
    // long; then by its official subdivisions (P150), nearly as complete and quicker.
    const rows = await placesIn(`?p wdt:P131+ wd:Q${region} .`, 1).catch((err) => {
      if (err instanceof HttpError && err.status < 500) throw err;
      return placesIn(`{ SELECT DISTINCT ?u WHERE { wd:Q${region} wdt:P150* ?u } } ?p wdt:P131 ?u .`, attempts);
    });
    const names = [...new Set(rows.map((r) => r[1]!.raw))];
    const within = new Set(rows.map((r) => r[0]!.text));
    const doubtful = new Set<string>();
    for (let i = 0; i < names.length; i += namesPerRequest) {
      const answer = await this.ask(`SELECT DISTINCT ?name ?d WHERE {
 hint:Query hint:optimizer "None" .
 VALUES ?name { ${names.slice(i, i + namesPerRequest).join(" ")} }
 ?d rdfs:label ?name .
 { ?d wdt:P31 ?c . FILTER(?c IN (${doubtfulClasses.map((q) => `wd:${q}`).join(", ")})) } UNION { ?d wdt:P1082 ?n }
}`, ["text", "item"]);
      for (const [name, item] of answer) if (!within.has(item!.text)) doubtful.add(name!.text);
    }
    const seen = new Set<string>();
    const all: Gazetteer["names"] = [...own.map((r) => [r[1]!.text, region, 0] as const), ...rows.map((r) => [r[1]!.text, Number(r[0]!.text), doubtful.has(r[1]!.text) ? 1 : 0] as const)].flatMap(
      ([name, item, d]) => (seen.has(`${name}|${item}`) ? [] : (seen.add(`${name}|${item}`), [[name, item, d as 0 | 1]])),
    );
    return { region, names: all };
  }

  /** The rows of one query, tried again after a pause if the service was just busy. */
  private async ask(query: string, columns: readonly ("item" | "text")[], attempts = getConfig().region.gazetteer.attempts): Promise<Cell[][]> {
    const { endpoint, timeoutMs, maxBytes, retryAfterMs } = getConfig().region.gazetteer;
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await this.net.scrape({
          url: endpoint,
          method: "POST",
          body: new URLSearchParams({ query }).toString(),
          headers: {
            Accept: "text/tab-separated-values",
            "Content-Type": "application/x-www-form-urlencoded",
            "Api-User-Agent": getConfig().app.userAgent,
          },
          timeoutMs,
          maxBytes,
        });
        if (!res.ok) throw new HttpError(`wikidata: HTTP ${res.status}`, res.status);
        return parseRows(await res.text(), columns);
      } catch (err) {
        // "Too many requests" is no matter of seconds.
        if (attempt >= attempts || (err instanceof HttpError && err.status < 500)) throw err;
        await new Promise((resolve) => setTimeout(resolve, retryAfterMs));
      }
    }
  }
}

/** Tab-separated SPARQL results. Anything that isn't a proper row — an error the service wrote into its answer — spoils it all. */
export function parseRows(body: string, columns: readonly ("item" | "text")[]): Cell[][] {
  const [head, ...lines] = body.replace(/\r/g, "").split("\n").filter(Boolean);
  if (!head?.startsWith("?")) throw new AppError("wikidata answered with something other than a table", "server");
  return lines.map((line) => {
    const cells = line.split("\t");
    if (cells.length !== columns.length) throw new AppError("wikidata's answer breaks off", "server");
    return cells.map((raw, i) => {
      const match = (columns[i] === "item" ? /^<http:\/\/www\.wikidata\.org\/entity\/Q(\d+)>$/ : /^"((?:[^"\\]|\\.)*)"(?:@[\w-]+)?$/).exec(raw);
      if (!match) throw new AppError("wikidata's answer breaks off", "server");
      return { raw, text: match[1]!.replace(/\\(.)/g, "$1") };
    });
  });
}

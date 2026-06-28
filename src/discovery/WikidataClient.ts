import type { NetFacade } from "../platform/net/NetFacade.js";

export interface NewsDomain {
  outletLabel: string;
  domain: string;
}

/**
 * One SPARQL query to the public Wikidata endpoint returns every newspaper /
 * news agency / online outlet with an official website matching the chosen
 * language(s). Cheap (~one request); keep the query lean for the ~60s timeout.
 */
export class WikidataClient {
  private static readonly ENDPOINT = "https://query.wikidata.org/sparql";

  constructor(private readonly net: NetFacade) {}

  /** `languageQids` e.g. ["Q188"] (de), ["Q1860"] (en). */
  async newsDomains(_languageQids: string[]): Promise<NewsDomain[]> {
    void this.net;
    void WikidataClient.ENDPOINT;
    throw new Error("WikidataClient.newsDomains not implemented (Phase 1F)");
  }

  private buildQuery(_languageQids: string[]): string {
    throw new Error("WikidataClient.buildQuery not implemented (Phase 1F)");
  }
}

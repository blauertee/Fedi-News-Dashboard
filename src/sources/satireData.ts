import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("satire");

/** One outlet of the file, by its number in Wikidata. */
export interface SatireEntry {
  wikidataId: string;
  /** Domains that are its own, without `www.`. */
  domains: string[];
  /** Its accounts, `user@instance` in lower case. */
  accounts: string[];
  name: string;
}

/**
 * The shipped data about satire outlets (`public/topics/satire.txt`, built from Wikidata by
 * scripts/dev/topics/satire.mjs; docs/TOPICS.md §12). A line that isn't one of the file's is an
 * error of the build, not something to be guessed at.
 */
export function parseSatire(text: string): SatireEntry[] {
  return text
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const [number = "", domains = "", accounts = "", name = "", ...rest] = line.split("\t");
      const ids = (cell: string): string[] => cell.split(",").filter(Boolean);
      if (!/^\d+$/.test(number) || rest.length > 0 || ids(domains).length + ids(accounts).length === 0) throw new Error(`satire data: not an entry: ${line.slice(0, 60)}`);
      return { wikidataId: `Q${number}`, domains: ids(domains), accounts: ids(accounts), name };
    });
}

let shipped: Promise<ReadonlySet<string>> | null = null;

/**
 * Every domain and account of that data, as outlet ids (`pipeline/outletIdentity`). Read from the
 * packaged file once per page, and never from anywhere else; without it the other signs still count.
 */
export function shippedSatire(): Promise<ReadonlySet<string>> {
  shipped ??= load().catch((err) => {
    log.warn("the satire data can't be read", String(err));
    shipped = null;
    return new Set<string>();
  });
  return shipped;
}

async function load(): Promise<ReadonlySet<string>> {
  // The single-file build has it in the page.
  const injected = (globalThis as Record<string, unknown>)["__APP_SATIRE__"];
  let text: string;
  if (typeof injected === "string") text = injected;
  else {
    const res = await fetch(getConfig().pipeline.outlets.satireUrl);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    text = await res.text();
  }
  return new Set(parseSatire(text).flatMap((e) => [...e.domains, ...e.accounts]));
}

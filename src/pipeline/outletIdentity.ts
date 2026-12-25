import type { NewsItem } from "../domain/models.js";
import { parseAcct } from "../mastodon/acct.js";

/**
 * Who published a story, in the two forms the outlet lists use: the account that
 * posted it (`user@instance`) and the website the article is on. Lists of
 * outlets — the user's main sources, regional outlets, satire — hold such ids,
 * and `matchesOutlet` is the one way to compare an item with a list.
 */
export interface OutletIdentity {
  /** The article's host without `www.` (`NewsItem.outletDomain`). */
  domain: string;
  /** The accounts that posted it, `user@instance`, lower case. */
  accounts: string[];
}

export function outletIdentity(item: Pick<NewsItem, "outletDomain" | "sharers">): OutletIdentity {
  return {
    domain: item.outletDomain.toLowerCase(),
    accounts: [...new Set(Object.values(item.sharers).flatMap((s) => s.acct || []))],
  };
}

/**
 * An outlet id as the lists store it: `user@instance` for an address or profile
 * URL, else a bare host for a domain or website URL — lower case, without
 * `www.`. Null for anything else.
 */
export function normalizeOutletId(raw: string): string | null {
  const acct = parseAcct(raw);
  if (acct) return acct.toLowerCase();
  const text = raw.trim().toLowerCase();
  let host = text;
  if (/^https?:\/\//.test(text)) {
    try {
      host = new URL(text).hostname;
    } catch {
      return null;
    }
  }
  host = host.replace(/^www\./, "").replace(/\.$/, "");
  return /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(host) ? host : null;
}

/**
 * Whether an outlet is on a list of ids: one of its accounts is, or its domain
 * or a parent of it (`tagesschau.de` covers `sport.tagesschau.de`, never
 * `nottagesschau.de`).
 */
export function matchesOutlet(outlet: OutletIdentity, ids: { has(id: string): boolean }): boolean {
  return matchedOutletId(outlet, ids) !== null;
}

/** The id that matched — accounts first, then the most specific domain — or null. */
export function matchedOutletId(outlet: OutletIdentity, ids: { has(id: string): boolean }): string | null {
  return idsOf(outlet).find((id) => ids.has(id)) ?? null;
}

/**
 * How far up a list of outlets, most preferred first, an item's outlet stands:
 * 0 for the first, the list's length for one that isn't on it. For the user's
 * main sources (`primarySources(storage).list()` in app/OutletListStore).
 */
export function outletRank(list: readonly string[]): (item: Pick<NewsItem, "outletDomain" | "sharers">) => number {
  const places = new Map(list.map((id, i) => [id, i]));
  return (item) => Math.min(list.length, ...idsOf(outletIdentity(item)).map((id) => places.get(id) ?? list.length));
}

/** Every id a list may name an outlet by: its accounts, its domain and that domain's parents. */
function idsOf(outlet: OutletIdentity): string[] {
  const labels = outlet.domain.split(".");
  const domains = labels.slice(0, -1).map((_, i) => labels.slice(i).join("."));
  return [...outlet.accounts, ...domains];
}

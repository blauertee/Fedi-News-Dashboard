import type { NoNewsKind, SourcesConfig } from "../config/sourcesConfig.js";
import { getConfig } from "../config/Config.js";
import { hostMatches, registrableDomain } from "../util/url.js";

/**
 * What kind of site an address belongs to, by host and address alone. Pure; the
 * tables are `pipeline.sources` — kinds of site that publish no news of their own,
 * never a list of outlets, good or bad.
 */

/** The tables as they are asked, for every story several times: worked out once per config object. */
interface Tables {
  from: SourcesConfig;
  kindOf: Map<string, NoNewsKind>;
  addresses: [NoNewsKind, RegExp][];
  carriers: Set<string>;
  hosting: Set<string>;
}
let tables: Tables | null = null;

function tablesNow(): Tables {
  const from = getConfig().pipeline.sources;
  if (tables?.from === from) return tables;
  const entries = <T>(of: Partial<Record<NoNewsKind, T>>): [NoNewsKind, T][] => Object.entries(of) as [NoNewsKind, T][];
  return (tables = {
    from,
    kindOf: new Map(entries(from.noNewsHosts).flatMap(([kind, hosts]) => hosts.map((h) => [h.toLowerCase(), kind] as const))),
    addresses: entries(from.noNewsAddresses).map(([kind, pattern]) => [kind, new RegExp(pattern, "i")]),
    carriers: new Set(from.carrierHosts.map((h) => h.toLowerCase())),
    hosting: new Set(from.hostingHosts.map((h) => h.toLowerCase())),
  });
}

/** What `of` says about the host or the nearest domain it belongs to (`hostMatches`, for a table). */
function nearest<T>(host: string, of: (domain: string) => T | undefined): T | undefined {
  for (let domain = host.toLowerCase(); ; domain = domain.slice(domain.indexOf(".") + 1)) {
    const found = of(domain);
    if (found !== undefined || !domain.includes(".")) return found;
  }
}

const isIn = (host: string, table: ReadonlySet<string>): boolean => nearest(host, (d) => table.has(d) || undefined) === true;

/** Whose site a host is: `sport.tagesschau.de` → `tagesschau.de`; on a hosting service each name is its own. */
export function siteOf(domain: string): string {
  const host = domain.toLowerCase().replace(/^www\./, "");
  return isHosted(host) ? host : registrableDomain(host);
}

/** Why nothing at this address is ever a news story, or null. */
export function noNewsKind(url: string): NoNewsKind | null {
  const { kindOf, addresses } = tablesNow();
  let parts: URL;
  try {
    parts = new URL(url);
  } catch {
    return null;
  }
  const { hostname, pathname } = parts;
  const byHost = nearest(hostname, (d) => kindOf.get(d));
  if (byHost) return byHost;
  const address = `${hostname.replace(/^www\./, "")}${pathname}`;
  return addresses.find(([, pattern]) => pattern.test(address))?.[0] ?? null;
}

/**
 * The article an archived copy was made of, if its address says so
 * (`archive.is/20261225/https://…`): that is the story, and its outlet the outlet.
 * Any other address comes back as it is.
 */
export function originalOf(url: string): string {
  const { noNewsHosts, archivedOriginalPattern } = getConfig().pipeline.sources;
  if (!hostMatches(url, noNewsHosts.archive)) return url;
  const original = new RegExp(archivedOriginalPattern, "i").exec(url)?.[1];
  return original && !hostMatches(original, noNewsHosts.archive) ? original : url;
}

/** Carries what others publish (a video platform, a link collector): never a newsroom itself. */
export function isCarrier(domain: string): boolean {
  return isIn(domain, tablesNow().carriers);
}

/** Somebody's site on a hosting service: what its pages declare is the service's template. */
export function isHosted(domain: string): boolean {
  return isIn(domain, tablesNow().hosting);
}

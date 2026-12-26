import type { NoNewsKind } from "../config/sourcesConfig.js";
import { getConfig } from "../config/Config.js";
import { hostMatches, registrableDomain } from "../util/url.js";

/**
 * What kind of site an address belongs to, by host and address alone. Pure; the
 * tables are `pipeline.sources` — kinds of site that publish no news of their own,
 * never a list of outlets, good or bad.
 */

/** Whose site a host is: `sport.tagesschau.de` → `tagesschau.de`; on a hosting service each name is its own. */
export function siteOf(domain: string): string {
  const host = domain.toLowerCase().replace(/^www\./, "");
  return isHosted(host) ? host : registrableDomain(host);
}

/** Why nothing at this address is ever a news story, or null. */
export function noNewsKind(url: string): NoNewsKind | null {
  const { noNewsHosts, noNewsAddresses } = getConfig().pipeline.sources;
  for (const [kind, hosts] of Object.entries(noNewsHosts) as [NoNewsKind, string[]][]) {
    if (hostMatches(url, hosts)) return kind;
  }
  let address: string;
  try {
    const { hostname, pathname } = new URL(url);
    address = `${hostname.replace(/^www\./, "")}${pathname}`;
  } catch {
    return null;
  }
  for (const [kind, pattern] of Object.entries(noNewsAddresses) as [NoNewsKind, string][]) {
    if (new RegExp(pattern, "i").test(address)) return kind;
  }
  return null;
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
  return hostMatches(`https://${domain}/`, getConfig().pipeline.sources.carrierHosts);
}

/** Somebody's site on a hosting service: what its pages declare is the service's template. */
export function isHosted(domain: string): boolean {
  return hostMatches(`https://${domain}/`, getConfig().pipeline.sources.hostingHosts);
}

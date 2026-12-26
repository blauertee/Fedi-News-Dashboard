import type { NewsItem } from "../domain/models.js";
import { getConfig } from "../config/Config.js";
import { stripBidiControls } from "../util/url.js";

/** Second-level registries under which outlets register: `bbc.co.uk` is "BBC", not "Co". */
const REGISTRY = /\.(?:co|com|org|net|gov|ac|gv|or)\.[a-z]{2}$/;
/** A company, not a name: "TAZ Verlags- und Vertriebs GmbH". */
const COMPANY = /\b(?:gmbh|ag|kg|e\.\s?v\.|ltd|inc|llc|verlag\w*|verlags-)(?![\p{L}\p{N}])/iu;
const HOST = /^(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}$/u;

/**
 * What an outlet calls itself, from the provider name of a post's preview card
 * (its page's `og:site_name`). Many write their address there: "tagesschau.de"
 * is "tagesschau". For a post that is itself the story, its account's display name
 * serves the same purpose. A slogan or a name that is no name ("…", an essay) gives null.
 */
export function outletNameFrom(provider: string): string | null {
  const { outletNameMaxChars } = getConfig().ui.story;
  // Display names carry custom emoji (":verified:") and pictographs.
  const plain = stripBidiControls(provider).replace(/:\w+:/g, "").replace(/\p{Extended_Pictographic}/gu, "");
  const [first = ""] = plain.split(/\s[|–—·-]\s/);
  const name = first.replace(/\s+/g, " ").trim();
  if (!/\p{L}/u.test(name) || name.length > outletNameMaxChars || COMPANY.test(name)) return null;
  return HOST.test(name) ? mainLabel(name) : name;
}

/** A name for a website nobody named: `spiegel.de` → "Spiegel", `faz.net` → "FAZ". */
export function nameOfDomain(domain: string): string {
  const label = mainLabel(domain.toLowerCase());
  return label.length <= 3 ? label.toUpperCase() : label.charAt(0).toUpperCase() + label.slice(1);
}

/** A host and the domains above it: `sport.tagesschau.de`, `tagesschau.de`. */
function parentsOf(domain: string): string[] {
  const labels = domain.toLowerCase().split(".");
  return labels.slice(0, -1).map((_, i) => labels.slice(i).join("."));
}

/** The part of a host name people say: without subdomain and ending. */
function mainLabel(host: string): string {
  const bare = REGISTRY.test(host.toLowerCase()) ? host.replace(/\.[^.]+\.[^.]+$/, "") : host.replace(/\.[^.]+$/, "");
  return bare.split(".").at(-1) || host;
}

/**
 * The name to show for each item of `pool`: the configured one
 * (`pipeline.outlets.names`), else what most of its website's items call it (a post
 * without a preview card names no outlet), else one made from the address — so an
 * outlet has one name on the page.
 */
export function outletNames(pool: readonly NewsItem[]): (item: Pick<NewsItem, "outletDomain">) => string {
  const counts = new Map<string, Map<string, number>>();
  for (const { outletDomain, outletName } of pool) {
    if (!outletName) continue;
    const names = counts.get(outletDomain) ?? new Map<string, number>();
    names.set(outletName, (names.get(outletName) ?? 0) + 1);
    counts.set(outletDomain, names);
  }
  const { names } = getConfig().pipeline.outlets;
  return ({ outletDomain }) => {
    const listed = parentsOf(outletDomain).map((d) => names[d]).find((n) => n !== undefined);
    if (listed) return listed;
    const [best] = [...(counts.get(outletDomain) ?? [])].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    return best?.[0] ?? nameOfDomain(outletDomain);
  };
}

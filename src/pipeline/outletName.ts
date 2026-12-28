import type { NewsItem } from "../domain/models.js";
import { getConfig } from "../config/Config.js";
import { foldKey } from "../topics/tagText.js";
import { canonicalUrl, hostMatches, SECOND_LEVEL_REGISTRY, stripBidiControls, stripEmptyBrackets } from "../util/url.js";

/** A company, not a name: "TAZ Verlags- und Vertriebs GmbH". */
const COMPANY = /\b(?:gmbh|ag|kg|e\.\s?v\.|ltd|inc|llc|verlag\w*|verlags-)(?![\p{L}\p{N}])/iu;
const HOST = /^(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}$/u;

/** What is said about an outlet's name, by whom. */
export interface NameSources {
  /** Its page: `og:site_name`, then the publisher in its JSON-LD. */
  page?: readonly string[];
  /** The provider name of the preview card, which is what the user's server found on that page. */
  card?: string | undefined;
  /** The display names of those who posted the story. */
  accounts?: readonly string[];
}

/**
 * What an outlet goes by: the first of these that is a name and fits its address. No list says
 * it, and all of them are wrong at times: a CMS puts "Blogger", a programme ("Die Nachrichten") or
 * the company there, and many outlets just their address again. So a name that fits goes before
 * the address, and that before a name that has nothing to do with it. An account counts only if
 * it is called exactly like the site: that is how the outlet itself writes "taz" and "NDR".
 */
export function outletNameOf(domain: string, { page = [], card = "", accounts = [] }: NameSources): string | null {
  const label = foldKey(mainLabel(domain));
  const named = [...page, card].flatMap((raw) => {
    const name = shortened(raw, label);
    const tidy = outletNameFrom(name);
    return tidy === null || isPlatform(tidy, domain) ? [] : [{ name: tidy, rank: isAddress(name) ? 2 : name.trim() === mainLabel(domain) ? 1 : fitsAddress(tidy, domain) ? 0 : 3 }];
  });
  // Who calls their account "netzpolitik.org" means it: the ending is part of the name.
  const own = accounts.flatMap((raw) => (raw.trim().toLowerCase() === domain ? raw.trim() : (outletNameFrom(shortened(raw, label)) ?? []))).filter((n) => n.toLowerCase() === domain || keysOf(n).includes(label));
  const [best] = [...named].sort((a, b) => a.rank - b.rank);
  return best?.rank === 0 ? best.name : (own[0] ?? best?.name ?? null);
}

/** Whether a name has to do with an address: "Die Zeit" with zeit.de, "Kölner Stadt-Anzeiger" with ksta.de; "Die Nachrichten" not with deutschlandfunk.de. */
export function fitsAddress(name: string, domain: string): boolean {
  const label = foldKey(mainLabel(domain));
  const { abbreviationMaxChars } = getConfig().pipeline.outlets;
  return keysOf(name).some((key) => key.includes(label) || (key.length > 1 && label.startsWith(key)) || (key.length > 2 && label.includes(key))) || (label.length <= abbreviationMaxChars && isAbbreviation(label, name));
}

/** Whether the letters of `label` stand in `name` in this order, from the beginning of a word on. */
function isAbbreviation(label: string, name: string): boolean {
  return name.split(/[^\p{L}\p{N}]+/u).some((_, i, words) => {
    const text = foldKey(words.slice(i).join(""));
    let at = 0;
    for (const c of text) {
      if (c === label[at]) at++;
      else if (at === 0) return false;
    }
    return at === label.length;
  });
}

/** A name as a key; German umlauts also written out, as addresses have them. */
function keysOf(name: string): string[] {
  return [foldKey(name), foldKey(name.replace(/ä/gi, "ae").replace(/ö/gi, "oe").replace(/ü/gi, "ue"))];
}

/** What the software or the platform puts there: "Blogger", "WordPress". */
function isPlatform(name: string, domain: string): boolean {
  const { hostingHosts, carrierHosts } = getConfig().pipeline.sources;
  const hosts = [...hostingHosts, ...carrierHosts];
  const key = foldKey(name);
  // YouTube itself is called so, under either of its addresses.
  return !hosts.includes(domain) && hosts.some((h) => foldKey(mainLabel(h)) === key && !hostMatches(`https://${domain}/`, [h]));
}

/** Without what is in brackets, unless that is the address; without "News" or "Nachrichten" if the address is what is left. */
function shortened(raw: string, label: string): string {
  const [, before, inside] = /^(.*?)\s*\(([^()]+)\)\s*$/.exec(raw) ?? [];
  if (inside && foldKey(inside) === label) return inside;
  const name = before || raw;
  const words = name.trim().split(/\s+/);
  const { genericNames } = getConfig().pipeline.outlets;
  return words.length > 1 && genericNames.includes(foldKey(words.at(-1)!)) && keysOf(words.slice(0, -1).join(" ")).includes(label) ? words.slice(0, -1).join(" ") : name;
}

const isAddress = (name: string): boolean => HOST.test(name.trim());

/**
 * A provider's or an account's name, tidied. Many write their address there: "tagesschau.de"
 * is "tagesschau". For a post that is itself the story, its account's display name is
 * the outlet's. A slogan or a name that is no name ("…", an essay) gives null.
 */
export function outletNameFrom(provider: string): string | null {
  const { outletNameMaxChars } = getConfig().ui.story;
  const { genericNames } = getConfig().pipeline.outlets;
  // Display names carry custom emoji (":verified:"), pictographs and flags, some in brackets ("franceinfo [🤖]").
  const plain = stripEmptyBrackets(stripBidiControls(provider).replace(/:\w+:/g, "").replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\u{fe0f}\u{200d}]/gu, ""));
  // "Startseite | NDR", "NDR - Nachrichten".
  const parts = plain.split(/\s[|–—·-]\s/).map((p) => p.replace(/\s+/g, " ").trim());
  const name = parts.find((p) => !genericNames.includes(foldKey(p))) ?? "";
  // The page is in Latin letters; an address is easier to read there than a name in others.
  if (!/\p{Script=Latin}/u.test(name) || name.length > outletNameMaxChars || COMPANY.test(name)) return null;
  return HOST.test(name) ? (name === name.toLowerCase() && mainLabel(name).length <= 3 ? nameOfDomain(name) : mainLabel(name)) : name;
}

/** A name for a website nobody named: `spiegel.de` → "Spiegel", `faz.net` → "FAZ". */
export function nameOfDomain(domain: string): string {
  const label = mainLabel(domain.toLowerCase());
  return label.length <= 3 ? label.toUpperCase() : label.charAt(0).toUpperCase() + label.slice(1);
}

/** The part of a host name people say: without subdomain and ending. */
export function mainLabel(host: string): string {
  const bare = SECOND_LEVEL_REGISTRY.test(host.toLowerCase()) ? host.replace(/\.[^.]+\.[^.]+$/, "") : host.replace(/\.[^.]+$/, "");
  return bare.split(".").at(-1) || host;
}

/** What naming an item takes: its website, and what tells a post that is itself the story. */
type NamedItem = Pick<NewsItem, "outletDomain"> & Partial<Pick<NewsItem, "outletName" | "canonicalUrl" | "postUrl">>;

function isOwnPost({ canonicalUrl: url, postUrl }: NamedItem): boolean {
  return url !== undefined && !!postUrl && canonicalUrl(postUrl) === url;
}

/**
 * The name to show for each item of `pool`: what most of its website's items call it (a post
 * without a preview card and whose page couldn't be read names no outlet), names that fit the
 * address before all others; else one made from the address — so an outlet has one name on the page. A post that is itself the story goes by its own
 * account's name: its "website" is a server, where everybody else is somebody else.
 */
export function outletNames(pool: readonly NewsItem[]): (item: NamedItem) => string {
  const counts = new Map<string, Map<string, number>>();
  for (const item of pool) {
    const { outletDomain, outletName } = item;
    if (!outletName || isOwnPost(item)) continue;
    const names = counts.get(outletDomain) ?? new Map<string, number>();
    names.set(outletName, (names.get(outletName) ?? 0) + 1);
    counts.set(outletDomain, names);
  }
  const chosen = new Map([...counts].map(([domain, names]) => {
    const [best] = [...names]
      .map(([name, count]) => ({ name, count, fits: Number(fitsAddress(name, domain)) }))
      .sort((a, b) => b.fits - a.fits || b.count - a.count || (a.name < b.name ? -1 : 1));
    return [domain, best!.name] as const;
  }));
  return (item) => (isOwnPost(item) ? item.outletName : chosen.get(item.outletDomain)) ?? nameOfDomain(item.outletDomain);
}

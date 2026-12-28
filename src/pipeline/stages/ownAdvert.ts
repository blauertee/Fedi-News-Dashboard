import { getConfig } from "../../config/Config.js";
import { isCarrier } from "../../sources/sourceKind.js";
import { fitsAddress, mainLabel } from "../outletName.js";

/** What a site says about one of its pages, in its own words: the page or its preview card, not somebody who shared it. */
export interface OwnWords {
  title: string;
  teaser: string;
}

/** A passage in quotation marks: somebody else's words. One the teaser's end cut off counts, too. */
const QUOTE = /[„“”"»«][^„“”"»«]*(?:[„“”"»«]|$)/gu;

/**
 * Whether a page is its outlet's advert for itself — asks the reader to support the outlet, or tells of its
 * own members or how much money it lacks — by headline and teaser (`storyFlagger.ownAdvert`). The page
 * speaks for the site it is on, so "we need your donation" there is the outlet's own plea; what stands in
 * quotation marks somebody else said, and a site that carries what others publish speaks for nobody. A report on
 * another organisation's appeal or members names that one, and is news.
 */
export function isOwnAdvert(domain: string, name: string | undefined, { title, teaser }: OwnWords): boolean {
  if (isCarrier(domain)) return false;
  const { titlePatterns, patterns } = getConfig().pipeline.storyFlagger.ownAdvert;
  const outlet = [...new Set([mainLabel(domain), ...(name && fitsAddress(name, domain) ? [name] : [])])].map(anyCase).join("|");
  const says = (sources: string[], text: string): boolean =>
    sources.some((p) => new RegExp(p.replaceAll("{outlet}", `(?<![\\p{L}\\p{N}])(?:${outlet})`).replaceAll("{address}", `(?<![\\p{L}\\p{N}.])${anyCase(domain)}`), "u").test(text));
  const headline = unquoted(title);
  return says(titlePatterns, headline) || says(patterns, headline) || says(patterns, unquoted(teaser));
}

function unquoted(text: string): string {
  const { quotedNameMaxWords } = getConfig().pipeline.storyFlagger.ownAdvert;
  return text.replace(QUOTE, (q) => (q.trim().split(/\s+/).length <= quotedNameMaxWords ? q.replace(/[„“”"»«]/gu, "") : " … "));
}

/** A name as a pattern: in capitals or not, its words apart by a space or a hyphen. (The patterns themselves tell "Ihre", yours, from "ihre", theirs.) */
function anyCase(name: string): string {
  return [...name.trim()].map((c) => {
    if (/\s/.test(c)) return "[\\s-]?";
    const [low, up] = [c.toLowerCase(), c.toUpperCase()];
    return low !== up && up.length === 1 ? `[${low}${up}]` : c.replace(/[\^$\\.*+?()[\]{}|/]/, "\\$&");
  }).join("");
}

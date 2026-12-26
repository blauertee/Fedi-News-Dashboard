/**
 * The rules of satire.mjs that need no network, and the shape of the file it writes — apart, so
 * that `scripts/satire.test.mjs` can hold them (docs/TOPICS.md §12).
 */

/** "British satirical website", "satirical South African tabloid", "kanadische Satirezeitung": the word belongs to what it is. */
const DESCRIBED = new RegExp(
  "satir\\p{L}*[\\s,-]*(?:[\\p{L}-]+\\s+){0,3}?[\\p{L}-]*(?:" +
    "website|site|newspaper|paper|magazine|weekly|monthly|periodical|publication|journal|tabloid|outlet|source|organi[sz]ation|agency|show|program(?:me)?|podcast|webzine|blog|portal|encyclopa?edia|wiki|" +
    "zeitung|zeitschrift|magazin|blatt|seite|sendung|plattform|enzyklopädie)\\b", "iu");
export const isDescribedAsSatire = (description) => DESCRIBED.test(description);

/** With this many others that publish something on a domain it is a host. Up to two are the outlet's own podcast, or a second entry about it. */
export const HOST_FROM = 3;

export const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };
/** Nothing but the domain, or its page in one language. */
const isFront = (url) => { try { return /^\/(?:(?:index|home|default)[\w.]*|[a-z]{2}(?:[-_][a-z]{2})?)?\/?$/i.test(new URL(url).pathname); } catch { return false; } };

/**
 * The domain of a website if it is the entry's own; else why it isn't. A name below somebody's
 * domain ("anstalt.zdf.de") stands for itself only and is never widened to that domain.
 * `kinds`: the app's own functions (`sources/sourceKind`) and its hosting services; `others`: how many entries that aren't satire publish on a site.
 */
export function ownDomain(url, { siteOf, isCarrier, isHosted, noNewsKind, normalizeOutletId, hostingHosts }, others) {
  const host = hostOf(url);
  const site = siteOf(host);
  if (!normalizeOutletId(site)) return { why: "no public domain" };
  // The bare platform; a name of its own on one is a site of its own.
  if (isCarrier(host) || noNewsKind(`https://${host}/`) !== null || hostingHosts.includes(host)) return { why: "a platform, an archive" };
  if (!isHosted(host) && !isFront(url)) return { why: "a page on a website" };
  if (host !== site) return { site: host };
  const n = others(site);
  return n >= HOST_FROM ? { why: `shared with ${n} others that publish something` } : { site };
}

/** The file: `rows` of number, domains, accounts, name, in the order of the numbers. What `sources/satireData.parseSatire` reads. */
export function satireFile(rows) {
  const line = ([number, domains, accounts, name]) => [number, domains.join(","), accounts.join(","), name.replace(/\s+/g, " ").trim()].join("\t");
  return `# Satire outlets, built by scripts/dev/topics/satire.mjs (docs/TOPICS.md §12) - do not edit: correct Wikidata, and build again.
# Source: Wikidata (CC0). In here is what publishes and is satire by Wikidata's class, genre or description.
# Wikidata number, domains, fediverse accounts, name
${[...rows].sort((a, b) => a[0] - b[0]).map(line).join("\n")}
`;
}

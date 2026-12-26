import type { Account, MastodonStatus, PageClaim, SectionId } from "../domain/models.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { SiteFacts } from "./standing.js";
import { isCarrier, noNewsKind, siteOf } from "./sourceKind.js";
import { isFediversePath, plainLink } from "../pipeline/statusLinks.js";
import { isFollowed } from "../pipeline/sharers.js";
import { mainLabel } from "../pipeline/outletName.js";
import { foldKey } from "../topics/tagText.js";
import { dayOf } from "../util/days.js";
import { hash } from "../util/hash.js";
import { domainOf, hostMatches } from "../util/url.js";
import { getConfig } from "../config/Config.js";

const KEY = "sourceBook";
/** Bump when the SourceNotes shape changes (see AGENTS.md). */
const REVISION = 1;

/** What the followed accounts have shown about one site. Counts fade; see `faded`. */
interface SiteNotes {
  /** When the counts were last brought up to date (epoch ms). */
  at: number;
  news: number;
  article: number;
  page: number;
  stories: number;
  /** Who brought it: a short hash of the account → the last day. Enough to count them. */
  by: Record<string, number>;
  /** The days it was brought on, latest last. */
  days: number[];
  /** Stories per section, of those whose page or address said where they belong. */
  sections: Partial<Record<SectionId, number>>;
}

/** Where a followed account's own links lead, as far as its profile names the site. */
interface AccountNotes {
  at: number;
  links: number;
  to: Record<string, number>;
}

export interface SourceNotes {
  sites: Record<string, SiteNotes>;
  accounts: Record<string, AccountNotes>;
}

const EMPTY_SITE: Omit<SiteNotes, "at"> = { news: 0, article: 0, page: 0, stories: 0, by: {}, days: [], sections: {} };

/**
 * The evidence behind `standing`: which followed accounts brought which sites when, what
 * the sites' pages declared, and which accounts speak for a site of their own.
 *
 * It describes whom one account follows, so it lives in CACHE: never in a saved settings
 * file, gone with the sign-in, rebuilt by reading the news. A pipeline run opens it once,
 * notes each post and page it sees and closes it; what a run has noted counts at once.
 * Stories only a followed hashtag brought are never noted — the app must not learn to
 * trust a site from what it let in itself.
 */
export class SourceBook {
  private changed = false;
  /** Followed accounts that speak for a site; worked out anew after a change. */
  private voices: Map<string, string> | null = null;

  private constructor(
    private readonly storage: StorageFacade | null,
    private readonly notes: SourceNotes,
    private readonly now: number,
  ) {}

  static async open(storage: StorageFacade, now = Date.now()): Promise<SourceBook> {
    return new SourceBook(storage, (await storage.get<SourceNotes>("CACHE", KEY, REVISION)) ?? { sites: {}, accounts: {} }, now);
  }

  /** One that remembers nothing beyond its own use. */
  static empty(now = Date.now()): SourceBook {
    return new SourceBook(null, { sites: {}, accounts: {} }, now);
  }

  /** Any post of the timeline: where a followed account's links lead, to stories or not. */
  posted(status: MastodonStatus): void {
    const url = isFollowed(status) ? (status.card?.url ?? plainLink(status)) : null;
    if (url) this.noteLink(status, url);
  }

  /** A post in the timeline that links to the story at `url`; `isNew`: one nobody had brought before. */
  brought(status: MastodonStatus, url: string, isNew: boolean): void {
    if (status.viaTag) return;
    const domain = domainOf(url);
    if (noNewsKind(url) !== null || isCarrier(domain)) return;
    const site = this.site(siteOf(domain));
    const { maxPerEntry } = getConfig().pipeline.sources.book;
    const day = dayOf(this.now);
    if (isNew) site.stories += 1;
    site.by[hash((status.boostedBy ?? status.account).acct)] = day;
    site.by = latest(site.by, maxPerEntry, (d) => d);
    if (site.days.at(-1) !== day) site.days = [...site.days, day].slice(-maxPerEntry);
  }

  /** What a page of the site declared itself to be. */
  read(url: string, claim: PageClaim): void {
    this.site(siteOf(domainOf(url)))[claim] += 1;
  }

  /** A story of the site had a section of its own. */
  classified(url: string, section: SectionId): void {
    const { sections } = this.site(siteOf(domainOf(url)));
    sections[section] = (sections[section] ?? 0) + 1;
  }

  /**
   * The section nearly all of a site's stories are in, for one that names none — or
   * undefined: half of what netzpolitik.org writes is politics, and a wrong section is
   * worse than none.
   */
  usualSection(domain: string): SectionId | undefined {
    const { usualSectionMinStories, usualSectionShare } = getConfig().pipeline.sources.standing;
    const counts = Object.entries(this.notes.sites[siteOf(domain)]?.sections ?? {}) as [SectionId, number][];
    const total = counts.reduce((sum, [, n]) => sum + n, 0);
    const [top] = counts.sort((a, b) => b[1] - a[1]);
    return top && total >= usualSectionMinStories && top[1] / total >= usualSectionShare ? top[0] : undefined;
  }

  facts(site: string): SiteFacts | undefined {
    const s = this.notes.sites[site];
    const hasVoice = [...this.allVoices().values()].includes(site);
    if (!s) return hasVoice ? { claims: { news: 0, article: 0, page: 0 }, hasVoice, accounts: 0, days: 0, stories: 0 } : undefined;
    const since = dayOf(this.now - getConfig().pipeline.sources.book.keepMs);
    return {
      claims: { news: s.news, article: s.article, page: s.page },
      hasVoice,
      accounts: Object.values(s.by).filter((day) => day >= since).length,
      days: s.days.filter((day) => day >= since).length,
      stories: s.stories,
    };
  }

  /**
   * The site a followed account speaks for: its profile links to it, the account goes by
   * the site's name, and most of what it links to lies there. (A journalist's profile may
   * link to the paper, and their posts to little else; but they go by their own name.)
   */
  voiceOf(acct: string): string | null {
    return this.allVoices().get(acct) ?? null;
  }

  private allVoices(): Map<string, string> {
    if (this.voices) return this.voices;
    const { voiceMinShare, voiceMinLinks } = getConfig().pipeline.sources.standing;
    this.voices = new Map();
    for (const [acct, { to, links }] of Object.entries(this.notes.accounts)) {
      const [best] = Object.entries(to).sort((x, y) => y[1] - x[1]);
      if (best && best[1] >= voiceMinLinks && best[1] / links >= voiceMinShare) this.voices.set(acct, best[0]);
    }
    return this.voices;
  }

  /** Every site something is known about. */
  sites(): string[] {
    return Object.keys(this.notes.sites);
  }

  /** Store what was noted. */
  async close(): Promise<void> {
    if (!this.changed || !this.storage) return;
    const { maxSites, maxAccounts } = getConfig().pipeline.sources.book;
    this.notes.sites = latest(this.notes.sites, maxSites, (s) => s.at);
    this.notes.accounts = latest(this.notes.accounts, maxAccounts, (a) => a.at);
    await this.storage.set("CACHE", KEY, this.notes, REVISION);
    this.changed = false;
  }

  private noteLink({ account }: MastodonStatus, url: string): void {
    const home = siteOf(account.acct.split("@")[1] ?? "");
    const site = siteOf(domainOf(url));
    // Links to posts and people here and there are conversation, and a short link doesn't say where it leads.
    if (site === home || isFediversePath(url) || hostMatches(url, getConfig().url.shortenerHosts)) return;
    const own = new Set((account.sites ?? []).map(siteOf).filter((s) => s !== home && goesByNameOf(account, s) && !isCarrier(s) && noNewsKind(`https://${s}/`) === null));
    const known = this.notes.accounts[account.acct];
    if (own.size === 0 && !known) return;
    const a = known ? this.faded(known, ["links"]) : { at: this.now, links: 0, to: {} as Record<string, number> };
    a.links += 1;
    for (const s of Object.keys(a.to)) if (!own.has(s)) delete a.to[s];
    if (own.has(site)) a.to[site] = (a.to[site] ?? 0) + 1;
    this.notes.accounts[account.acct] = a;
    this.voices = null;
    this.changed = true;
  }

  private site(name: string): SiteNotes {
    const known = this.notes.sites[name];
    const s = known ? this.faded(known, ["news", "article", "page", "stories"]) : { ...structuredClone(EMPTY_SITE), at: this.now };
    this.changed = true;
    return (this.notes.sites[name] = s);
  }

  /** The entry with its counts as old as they are by now. */
  private faded<K extends string, T extends { at: number } & Record<K, number>>(entry: T, counts: readonly K[]): T {
    const age = this.now - entry.at;
    if (age <= 0) return entry;
    const factor = 2 ** (-age / getConfig().pipeline.sources.book.halfLifeMs);
    const out = { ...entry, at: this.now };
    for (const key of counts) (out as Record<K, number>)[key] = entry[key] * factor;
    const less = (of: Record<string, number>): Record<string, number> => Object.fromEntries(Object.entries(of).map(([k, n]) => [k, n * factor]));
    const parts = out as { to?: Record<string, number>; sections?: Record<string, number> };
    if (parts.to) parts.to = less(parts.to);
    if (parts.sections) parts.sections = less(parts.sections);
    return out;
  }
}

/** Whether an account's name is that of a site: `@tazgetroete` for taz.de, "Deutscher Wetterdienst (DWD)" for dwd.de. */
function goesByNameOf({ acct, displayName }: Account, site: string): boolean {
  const { shortNameChars } = getConfig().pipeline.sources.standing;
  const user = foldKey(acct.split("@")[0] ?? "");
  const name = foldKey(mainLabel(site));
  if (name.length > shortNameChars) return user.includes(name) || foldKey(displayName).includes(name) || (user.length > shortNameChars && name.includes(user));
  // Two or three letters are part of many a name by accident.
  return user.startsWith(name) || displayName.split(/[^\p{L}\p{N}]+/u).some((word) => foldKey(word) === name);
}

/** The `max` entries with the highest `rank`. */
function latest<T>(entries: Record<string, T>, max: number, rank: (v: T) => number): Record<string, T> {
  const all = Object.entries(entries);
  if (all.length <= max) return entries;
  return Object.fromEntries(all.sort((a, b) => rank(b[1]) - rank(a[1])).slice(0, max));
}

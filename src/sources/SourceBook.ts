import type { Account, MastodonStatus, PageClaim, SectionId } from "../domain/models.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { SiteFacts } from "./standing.js";
import { isCarrier, isHosted, noNewsKind, siteOf } from "./sourceKind.js";
import { isFediversePath, looksLikeArticleUrl, plainLink } from "../pipeline/statusLinks.js";
import { isFollowed } from "../pipeline/sharers.js";
import { mainLabel } from "../pipeline/outletName.js";
import { foldKey } from "../topics/tagText.js";
import { dayOf } from "../util/days.js";
import { hash } from "../util/hash.js";
import { domainOf, hostMatches } from "../util/url.js";
import { getConfig } from "../config/Config.js";

const KEY = "sourceBook";
/** Bump when the SourceNotes shape changes (see AGENTS.md). Rev 2: where every followed account's links lead. Rev 3: the section `national`. */
const REVISION = 3;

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

/** Where a followed account's own links lead. */
interface AccountNotes {
  at: number;
  links: number;
  /** The sites most of them lead to. */
  to: Record<string, LinkNotes>;
}

interface LinkNotes {
  n: number;
  /** Those among them whose address looks like an article's. */
  articles: number;
  /** The days of the posts, latest last. */
  days: number[];
  /** The account goes by the site's name; its profile links there. */
  byName: boolean;
  inProfile: boolean;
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
  /** What the accounts' links say; worked out anew after a change. */
  private readings: { voices: Map<string, string>; vouched: Set<string> } | null = null;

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
    // A shortener's address says nothing about whose story it is (`landed`).
    if (noNewsKind(url) !== null || isCarrier(domain) || isShortened(url)) return;
    const site = this.site(siteOf(domain));
    const { maxPerEntry } = getConfig().pipeline.sources.book;
    const day = dayOf(this.now);
    if (isNew) site.stories += 1;
    site.by[hash((status.boostedBy ?? status.account).acct)] = day;
    site.by = latest(site.by, maxPerEntry, (d) => d);
    if (site.days.at(-1) !== day) site.days = [...site.days, day].slice(-maxPerEntry);
  }

  /** Where a post's shortened link really leads: what `posted` and `brought` couldn't know. */
  landed(status: MastodonStatus, url: string, isNew: boolean): void {
    if (isFollowed(status)) this.noteLink(status, url);
    this.brought(status, url, isNew);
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
    const hasVoice = this.reading().vouched.has(site);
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
   * The site a followed account speaks for, or null: it goes by the site's name, and it
   * either links it in its profile and posts mostly from there, or posts hardly anything
   * else (`isDevoted`). (A journalist's profile may link to the paper, and their posts to
   * little else; but they go by their own name.)
   */
  voiceOf(acct: string): string | null {
    return this.reading().voices.get(acct) ?? null;
  }

  /**
   * Besides the voices: a site is vouched for by any followed account that links to nearly
   * nothing else — somebody's feed of a newspaper, a journalist who posts their paper's
   * articles. That holds where neither the profile says so nor the pages can be read.
   */
  private reading(): { voices: Map<string, string>; vouched: Set<string> } {
    if (this.readings) return this.readings;
    const { voiceMinShare, voiceMinLinks } = getConfig().pipeline.sources.standing;
    const voices = new Map<string, string>();
    const vouched = new Set<string>();
    for (const [acct, { to, links }] of Object.entries(this.notes.accounts)) {
      const [best] = Object.entries(to).sort((x, y) => y[1].n - x[1].n);
      if (!best) continue;
      const [site, l] = best;
      if (isCarrier(site) || noNewsKind(`https://${site}/`) !== null) continue;
      const devoted = isDevoted(l, links) && !isHosted(site);
      const declared = l.inProfile && l.byName && l.n >= voiceMinLinks && l.n / links >= voiceMinShare;
      if (declared || (devoted && l.byName)) voices.set(acct, site);
      if (declared || devoted) vouched.add(site);
    }
    return (this.readings = { voices, vouched });
  }

  /** The followed accounts that have posted several links within the last `spanMs`. */
  linking(spanMs: number): string[] {
    const since = dayOf(this.now - spanMs);
    const { linkingMin } = getConfig().pipeline.sources.book;
    return Object.entries(this.notes.accounts).flatMap(([acct, { links, to }]) =>
      links >= linkingMin && Object.values(to).some((l) => l.days.at(-1)! >= since) ? acct : [],
    );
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

  private noteLink({ account, createdAt }: MastodonStatus, url: string): void {
    const home = siteOf(account.acct.split("@")[1] ?? "");
    const site = siteOf(domainOf(url));
    // Links to posts and people here and there are conversation, and a short link doesn't say where it leads.
    if (isFediversePath(url) || isShortened(url)) return;
    const { maxPerEntry, sitesPerAccount } = getConfig().pipeline.sources.book;
    const known = this.notes.accounts[account.acct];
    const a = known ? this.faded(known, ["links"]) : { at: this.now, links: 0, to: {} as Record<string, LinkNotes> };
    a.links += 1;
    const l = a.to[site] ?? { n: 0, articles: 0, days: [], byName: false, inProfile: false };
    const day = dayOf(Date.parse(createdAt) || this.now);
    a.to[site] = {
      n: l.n + 1,
      articles: l.articles + (looksLikeArticleUrl(url) ? 1 : 0),
      days: [...new Set([...l.days, day])].sort((x, y) => x - y).slice(-maxPerEntry),
      byName: goesByNameOf(account, site),
      // An outlet's own server says as much as a profile.
      inProfile: site === home || (account.sites ?? []).some((s) => siteOf(s) === site),
    };
    a.to = latest(a.to, sitesPerAccount, (s) => s.n);
    this.notes.accounts[account.acct] = a;
    this.readings = null;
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
    const parts = out as { to?: Record<string, LinkNotes>; sections?: Record<string, number> };
    if (parts.to) parts.to = Object.fromEntries(Object.entries(parts.to).map(([site, l]) => [site, { ...l, n: l.n * factor, articles: l.articles * factor }]));
    if (parts.sections) parts.sections = less(parts.sections);
    return out;
  }
}

const isShortened = (url: string): boolean => hostMatches(url, getConfig().url.shortenerHosts);

/** Whether nearly all of an account's links lead to one site: many, over some days, and to what looks like articles. */
function isDevoted({ n, articles, days }: LinkNotes, links: number): boolean {
  const { devotedMinShare, devotedMinLinks, devotedMinDays, devotedMinArticles } = getConfig().pipeline.sources.standing;
  return n >= devotedMinLinks && n / links >= devotedMinShare && days.length >= devotedMinDays && articles / n >= devotedMinArticles;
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

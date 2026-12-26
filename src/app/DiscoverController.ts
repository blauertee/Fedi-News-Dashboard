import type { Platform } from "./Bootstrap.js";
import type { SettingsStore } from "./SettingsStore.js";
import { FollowRefusedError, type MastodonApi } from "../mastodon/MastodonApi.js";
import { acctKey, parseAcct } from "../mastodon/acct.js";
import { WikidataClient } from "../discovery/WikidataClient.js";
import { DirectoryProvider } from "../discovery/DirectoryProvider.js";
import { ProfileLookup } from "../discovery/ProfileLookup.js";
import { SourceDiscovery, activityOf } from "../discovery/SourceDiscovery.js";
import { FollowService, type FollowResult, type FollowTarget, type FollowingSnapshot } from "../discovery/FollowService.js";
import type { DiscoveredOutlet } from "../discovery/types.js";
import type { FediProfile } from "../mastodon/accounts.js";
import { SatireSources } from "./OutletListStore.js";
import { StoryLanguageStore } from "./StoryLanguageStore.js";
import { DiscoverPanel, type DiscoverRow, type FollowState } from "../ui/DiscoverPanel.js";
import { HttpError, RateLimitedError, isRateLimited, retryAtOf, toAppError } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { getStrings, getLocale, format, plural, formatClock } from "../lang/Strings.js";
import { textFromHtml } from "../util/url.js";
import { createLogger } from "../util/log.js";

const log = createLogger("discover-ui");

/** What came of following one row: `refused` is about this account only, null = nothing was sent. */
type FollowOutcome = "yes" | "requested" | "refused" | "failed" | null;

export interface DiscoverControllerOptions {
  platform: Platform;
  api: MastodonApi;
  instance: string;
  settings: SettingsStore;
  /** Whether the current token may follow (OAuth scopes). */
  canFollow: () => Promise<boolean>;
  /**
   * Run the sign-in again to grant the follow scopes (profile kept). Success
   * reloads the page; resolving without that means it wasn't completed.
   */
  onAllowFollowing: () => Promise<void>;
  /**
   * Newly followed accounts (ids on the user's server) — fill the pool from
   * them. Resolves with the ones that couldn't be done yet.
   */
  onFollowed: (accountIds: string[]) => Promise<string[]>;
}

/**
 * The glue between the Discover panel (view), the discovery pipeline
 * (candidates → profiles) and following on the user's server. Built lazily on
 * the first `open()` — nothing here runs, renders or fetches at startup (the
 * page doubles as the new-tab page).
 *
 * One run per outlet language streams rows into the panel; closing the panel
 * ends it (servers are only asked while somebody looks) and opening it again
 * picks up where the cache is. Whom the user already follows is read alongside
 * and folded in. A Follow / Unfollow button shows "One moment…" until the
 * user's server answered, then what the server said — never a guess. "Follow
 * all" runs one after another and can be stopped (the Stop button, closing the
 * panel, another language).
 * A token without the follow scope (sessions from before Discover) shows the
 * "Allow following" prompt instead of failing; a rate limit pauses "Follow
 * all" with the time it may continue. Accounts followed in this session are
 * handed to `onFollowed` when the panel closes (or a "Follow all" finishes),
 * so the pool fills from their recent posts. Outlets labelled as satire are
 * remembered as such when they are followed (`SatireSources`), so their stories
 * carry the flag.
 */
export class DiscoverController {
  private panel: DiscoverPanel | null = null;
  private discovery: SourceDiscovery | null = null;
  private profiles: ProfileLookup | null = null;
  private readonly follows: FollowService;
  private language = "";
  private run = 0;
  private outlets = new Map<string, DiscoveredOutlet>();
  private following: FollowingSnapshot | null = null;
  private allowed: boolean | null = null;
  /** key -> id on the user's server, for accounts followed in this session. */
  private readonly newlyFollowed = new Map<string, string>();
  private ownList = false;
  private listTitle: string | null = null;
  private batchRunning = false;
  /** Ends a running "Follow all" after the current account. */
  private batchStopped = false;
  /** The current language's run got to its end. */
  private loaded = false;

  constructor(private readonly opts: DiscoverControllerOptions) {
    this.follows = new FollowService(opts.api, opts.platform.storage, opts.instance);
  }

  /** Open the panel; loads the list unless it is there already. */
  open(): void {
    const panel = this.ensurePanel();
    panel.open();
    void this.refreshPermission();
    void this.refreshListInfo();
    if (!this.loaded) void this.startLanguage().then((language) => this.load(language));
  }

  /** The language last looked at, else one stories may be in: others' would never be shown. */
  private async startLanguage(): Promise<string> {
    if (this.language) return this.language;
    const allowed = await new StoryLanguageStore(this.opts.platform.storage).load();
    return [...(allowed ?? [])].find((l) => l in getConfig().discovery.wikidata.languages) ?? defaultLanguage();
  }

  private ensurePanel(): DiscoverPanel {
    if (this.panel) return this.panel;
    const { platform } = this.opts;
    this.profiles = new ProfileLookup(platform.net, platform.storage);
    const wikidata = new WikidataClient(platform.net, platform.storage);
    this.discovery = new SourceDiscovery(
      [wikidata, new DirectoryProvider(platform.net, platform.storage, (hosts) => wikidata.accountKinds(hosts))],
      this.profiles,
    );
    this.panel = new DiscoverPanel(document.body, {
      languages: Object.keys(getConfig().discovery.wikidata.languages),
      onLanguage: (language) => void this.load(language),
      onFollow: (key) => void this.follow(key),
      onUnfollow: (key) => void this.unfollow(key),
      onFollowAll: (keys) => void this.followAll(keys),
      onStopFollowAll: () => {
        this.batchStopped = true;
      },
      onAddAddress: (text) => void this.addAddress(text),
      onAllowFollowing: () => void this.allowFollowing(),
      onOwnList: (checked) => {
        this.ownList = checked;
      },
      onRetry: () => void this.load(this.language),
      onOpenSource: () => platform.opener.open(getConfig().discovery.wikidata.sourceUrl),
      onClose: () => this.closed(),
    });
    return this.panel;
  }

  private closed(): void {
    this.batchStopped = true;
    if (!this.loaded) this.run++; // ends the run: its loop returns at the next event
    void this.flushFollowed();
  }

  /** The sign-in for the follow permission; one at a time. */
  private async allowFollowing(): Promise<void> {
    if (this.signingIn) return;
    this.signingIn = true;
    this.panel?.setPermissionNote(getStrings().discover.working);
    try {
      await this.opts.onAllowFollowing();
    } finally {
      this.signingIn = false;
    }
    // Still here: refused, closed, or failed (or the page is about to reload).
    if (!(await this.opts.canFollow())) this.panel?.setPermissionNote(getStrings().discover.permissionFailed);
  }
  private signingIn = false;

  // --- loading -------------------------------------------------------------

  private async load(language: string): Promise<void> {
    const panel = this.panel!;
    const run = ++this.run;
    this.language = language;
    this.loaded = false;
    this.batchStopped = true;
    this.outlets.clear();
    const scope = getConfig().discovery.wikidata.languages[language];
    panel.reset(language, Object.keys(scope?.countries ?? {}));
    panel.setLoading(getStrings().discover.loadingSources);

    void this.loadFollowing(run);
    let total = 0;
    let done = 0;
    let partial = false;
    try {
      for await (const event of this.discovery!.discover(language, uiLanguage())) {
        if (run !== this.run) return;
        if (event.type === "candidates") {
          total = event.count;
          partial = event.failed.length > 0;
          if (total === 0 && partial) {
            // Nothing found because a source failed: that's an error, not "no sources".
            panel.setError(getStrings().discover.loadFailed);
            return;
          }
          panel.setLoading(format(getStrings().discover.checking, { done, total }));
        } else if (event.type === "outlet") {
          done++;
          this.outlets.set(acctKey(event.outlet.acct), event.outlet);
          panel.upsert(this.toRow(event.outlet));
          panel.setLoading(format(getStrings().discover.checking, { done, total }));
        } else {
          this.loaded = true;
          panel.setReady(partial ? getStrings().discover.partial : undefined);
        }
      }
    } catch (err) {
      if (run !== this.run) return;
      log.warn("discover failed", err);
      const s = getStrings().discover;
      const retryAt = retryAtOf(err);
      panel.setError(retryAt ? format(s.loadBusy, { time: formatClock(retryAt) }) : s.loadFailed);
    }
  }

  /** Read whom the user follows and fold it into the rows. */
  private async loadFollowing(run: number): Promise<void> {
    if (this.following) return this.applyFollowing();
    try {
      this.following = await this.follows.following();
      // Rows of a newer run pick it up as they arrive (`toRow`); fold it into these.
      if (run === this.run) this.applyFollowing();
    } catch (err) {
      log.warn("couldn't read whom the user follows", err);
    }
  }

  private applyFollowing(): void {
    const panel = this.panel;
    if (!panel || !this.following) return;
    for (const row of panel.allRows()) {
      if (row.follow === "busy") continue;
      if (row.follow === "no" && this.isFollowed(row.key)) panel.patch(row.key, { follow: "yes" });
    }
  }

  /** Whether the account a click on this row would follow is followed already. */
  private isFollowed(key: string): boolean {
    const target = this.targetOf(key);
    if (!target) return false;
    return (
      this.followedHere.has(acctKey(target.acct)) ||
      !!this.following?.keys.has(acctKey(target.acct)) ||
      (!!target.profileUrl && !!this.following?.urls.has(target.profileUrl.toLowerCase()))
    );
  }

  private async refreshPermission(): Promise<void> {
    this.allowed = await this.opts.canFollow();
    this.panel?.setPermission(!this.allowed, this.opts.instance);
  }

  private async refreshListInfo(): Promise<void> {
    const s = getStrings().discover;
    const source = this.opts.settings.feedSource;
    if (source.kind !== "list") {
      this.panel?.setListInfo({ mode: "own", title: s.newListTitle, checked: this.ownList });
      return;
    }
    try {
      const lists = await this.follows.lists();
      this.listTitle = lists.find((l) => l.id === source.listId)?.title ?? null;
      this.panel?.setListInfo(this.listTitle ? { mode: "list", title: this.listTitle } : null);
    } catch (err) {
      log.warn("couldn't read the lists", err);
      this.panel?.setListInfo(null);
    }
  }

  // --- rows ----------------------------------------------------------------

  private toRow(outlet: DiscoveredOutlet, manual = false): DiscoverRow {
    const key = acctKey(outlet.acct);
    const profile = outlet.profile;
    const existing = this.panel?.row(key);
    return {
      key,
      acct: outlet.acct,
      name: outlet.name,
      description: outlet.description || textFromHtml(profile?.note ?? ""),
      image: profile?.avatar || outlet.logo,
      followers: profile ? profile.followersCount : null,
      lastPostAt: profile?.lastStatusAt ?? null,
      activity: outlet.activity,
      movedTo: outlet.movedTo,
      confirmation: outlet.confirmation,
      suspiciouslyNew: outlet.suspiciouslyNew,
      satire: outlet.satire,
      kind: outlet.kind,
      category: outlet.category,
      countries: outlet.countries,
      sitelinks: outlet.sitelinks,
      follow: existing?.follow ?? this.requestedHere.get(key) ?? (this.isFollowed(key) ? "yes" : "no"),
      manual: manual || existing?.manual === true,
      error: null,
    };
  }

  /** "Follow any account": look the address up on its server and show it first. */
  private async addAddress(text: string): Promise<void> {
    const panel = this.panel!;
    const s = getStrings().discover;
    const acct = parseAcct(text);
    if (!acct) {
      panel.setAddError(s.addInvalid);
      return;
    }
    panel.setAdding(true);
    const profile: FediProfile | null = await this.profiles!.lookup(acct).catch(() => null);
    panel.setAdding(false);
    void this.profiles!.flush();
    const outlet: DiscoveredOutlet = {
      acct,
      name: profile?.displayName || acct,
      description: textFromHtml(profile?.note ?? ""),
      language: this.language,
      countries: [],
      category: null,
      kind: "outlet",
      satire: this.outlets.get(acctKey(acct))?.satire ?? false,
      website: null,
      logo: null,
      sitelinks: 0,
      wikidataId: null,
      sources: [],
      profile,
      activity: activityOf(profile, Date.now()),
      movedTo: profile?.movedTo ?? null,
      confirmation: null,
      suspiciouslyNew: false,
    };
    this.outlets.set(acctKey(acct), outlet);
    panel.upsert(this.toRow(outlet, true));
    panel.addedAddress();
  }

  // --- following -----------------------------------------------------------

  /** The account a click on a row follows: the row's own, or a moved account's new home. */
  private targetOf(key: string): FollowTarget | null {
    const outlet = this.outlets.get(key);
    if (!outlet) return null;
    if (outlet.activity === "moved" && outlet.movedTo) return { acct: outlet.movedTo };
    return { acct: outlet.acct, ...(outlet.profile?.url ? { profileUrl: outlet.profile.url } : {}) };
  }

  /** Follow a row's account; the outcome, or null when nothing was sent. */
  private async follow(key: string): Promise<FollowOutcome> {
    const panel = this.panel!;
    const row = panel.row(key);
    const target = this.targetOf(key);
    if (!row || !target || row.follow !== "no") return null;
    if (this.allowed === false) {
      panel.focusPermission();
      return null;
    }
    panel.patch(key, { follow: "busy", error: null });
    try {
      const result = await this.follows.follow(target, await this.listTarget());
      if (this.outlets.get(key)?.satire) await this.rememberSatire(target.acct, result);
      return this.followed(key, row, target, result);
    } catch (err) {
      return this.handleFollowError(key, row, err);
    }
  }

  /**
   * Only the account is remembered, not the outlet's website: a broadcaster's
   * satire show sits on the broadcaster's own site.
   */
  private async rememberSatire(acct: string, { relationship }: FollowResult): Promise<void> {
    if (!relationship.following && !relationship.requested) return;
    await new SatireSources(this.opts.platform.storage).add(acct).catch((err) => {
      log.warn("couldn't remember a satire outlet", { acct, err: String(err) });
    });
  }

  /** Show what the server said about a follow, and remember it for the pool. */
  private followed(key: string, row: DiscoverRow, target: FollowTarget, result: FollowResult): FollowOutcome {
    const s = getStrings().discover;
    const { following, requested } = result.relationship;
    if (!following && !requested) {
      this.panel!.patch(key, { follow: "no", error: format(s.followFailed, { name: row.name }) });
      return "failed";
    }
    const state: FollowState = following ? "yes" : "requested";
    this.panel!.patch(key, {
      follow: state,
      error: result.list === "failed" ? format(s.listFailed, { name: row.name }) : null,
    });
    if (following) this.followedHere.add(acctKey(target.acct));
    else this.requestedHere.set(key, "requested");
    // Only what the pool will go on showing: a pool that reads a list gets nothing from accounts outside it.
    const inFeed = this.opts.settings.feedSource.kind !== "list" || result.list === "added";
    if (following && inFeed) this.newlyFollowed.set(key, result.id);
    return following ? "yes" : "requested";
  }

  /** Followed / asked to follow since the page opened (the snapshot is older). */
  private readonly followedHere = new Set<string>();
  private readonly requestedHere = new Map<string, FollowState>();

  private async unfollow(key: string): Promise<void> {
    const panel = this.panel!;
    const row = panel.row(key);
    const target = this.targetOf(key);
    if (!row || !target || (row.follow !== "yes" && row.follow !== "requested")) return;
    if (this.allowed === false) {
      panel.focusPermission();
      return;
    }
    panel.patch(key, { follow: "busy", error: null });
    try {
      const now = await this.follows.unfollow(target);
      panel.patch(key, { follow: now.following ? "yes" : now.requested ? "requested" : "no" });
      if (now.following || now.requested) return;
      this.newlyFollowed.delete(key);
      this.followedHere.delete(acctKey(target.acct));
      this.requestedHere.delete(key);
      this.following?.keys.delete(acctKey(target.acct));
      if (target.profileUrl) this.following?.urls.delete(target.profileUrl.toLowerCase());
    } catch (err) {
      this.handleFollowError(key, row, err);
    }
  }

  /**
   * "Follow all": the accounts the user confirmed, one after another. Stops at a
   * rate limit, a missing permission, too many failures in a row (the connection
   * is gone) or when told to, and then says how far it got.
   */
  private async followAll(keys: string[]): Promise<void> {
    const panel = this.panel!;
    if (this.batchRunning) return;
    if (this.allowed === false) {
      panel.focusPermission();
      return;
    }
    const s = getStrings().discover;
    this.batchRunning = true;
    this.batchStopped = false;
    this.rateLimitNote = null;
    panel.setBatch(true);
    const { maxFailuresInARow } = getConfig().discovery.follow;
    let followed = 0;
    let failed = 0;
    let inARow = 0;
    try {
      for (let i = 0; i < keys.length; i++) {
        panel.setMessage(format(s.followingProgress, { done: i, total: keys.length }));
        const outcome = await this.follow(keys[i]!);
        if (outcome === "yes") followed++;
        if (outcome === "failed" || outcome === "refused") failed++;
        inARow = outcome === "failed" ? inARow + 1 : 0;
        if (this.batchStopped || this.permissionMissing || this.rateLimitNote || inARow >= maxFailuresInARow) break;
      }
    } finally {
      this.batchRunning = false;
      panel.setBatch(false);
    }
    const note = this.rateLimitNote as string | null;
    if (note) failed--; // the paused one: the note explains it
    const parts = [
      followed > 0 ? plural(s.followedSummary, followed) : null,
      failed > 0 && !this.permissionMissing ? plural(s.followAllFailed, failed) : null,
      note,
    ].filter((p) => p !== null);
    panel.setMessage(parts.join(" ") || null, note || failed > 0 ? "warn" : "info");
    void this.flushFollowed();
  }

  /** What was said when a follow hit the rate limit (ends a running "Follow all"). */
  private rateLimitNote: string | null = null;

  /** The token turned out to lack the follow permission (ends a running "Follow all"). */
  private get permissionMissing(): boolean {
    return this.allowed === false;
  }

  private handleFollowError(key: string, row: DiscoverRow, err: unknown): FollowOutcome {
    const panel = this.panel!;
    const s = getStrings().discover;
    const error = toAppError(err);
    log.warn("follow/unfollow failed", { key, kind: error.kind, err: String(err) });
    if (err instanceof HttpError && (err.status === 403 || err.status === 401)) {
      // A read-only token (or one revoked): ask for the permission.
      this.allowed = false;
      panel.patch(key, { follow: row.follow });
      panel.setPermission(true, this.opts.instance);
      panel.focusPermission();
      return "failed";
    }
    if (isRateLimited(err)) {
      const at = (err as RateLimitedError).retryAt || Date.now();
      this.rateLimitNote = format(s.rateLimited, { instance: this.opts.instance, time: formatClock(at) });
      panel.patch(key, { follow: row.follow });
      panel.setMessage(this.rateLimitNote, "warn");
      return "failed";
    }
    const refused = err instanceof FollowRefusedError;
    const text = refused
      ? format(s.followRefused, { instance: this.opts.instance, name: row.name })
      : error.kind === "notFound"
        ? format(s.notFound, { acct: `@${this.targetOf(key)?.acct ?? row.acct}` })
        : format(row.follow === "no" ? s.followFailed : s.unfollowFailed, { name: row.name });
    panel.patch(key, { follow: row.follow, error: text });
    return refused || error.kind === "notFound" ? "refused" : "failed";
  }

  /** The list a new follow is also added to: the pool's list, or Discover's own if asked for. */
  private async listTarget(): Promise<string | undefined> {
    const source = this.opts.settings.feedSource;
    if (source.kind === "list") return source.listId;
    if (!this.ownList) return undefined;
    return (await this.follows.ensureOwnList(getStrings().discover.newListTitle)).id;
  }

  /**
   * Hand the new follows to the pool and forget the ones it filled in. A run
   * takes a bounded number, so it goes on as long as it gets anywhere; what is
   * left (a rate limit, no connection) is tried again the next time.
   */
  private async flushFollowed(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      while (this.newlyFollowed.size > 0) {
        const before = [...this.newlyFollowed.values()];
        const left = new Set(await this.opts.onFollowed(before));
        for (const [key, id] of [...this.newlyFollowed]) {
          if (before.includes(id) && !left.has(id)) this.newlyFollowed.delete(key);
        }
        if (left.size === before.length) return;
      }
    } finally {
      this.flushing = false;
    }
  }
  private flushing = false;
}

/** The outlet language Discover starts with: the UI's, if offered, else the first. */
function defaultLanguage(): string {
  const offered = Object.keys(getConfig().discovery.wikidata.languages);
  const ui = uiLanguage();
  return offered.includes(ui) ? ui : offered[0] ?? ui;
}

/** The UI's primary language subtag (`de-DE` -> `de`). */
function uiLanguage(): string {
  return getLocale().split("-")[0]!.toLowerCase();
}

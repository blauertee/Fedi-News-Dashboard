import type { Platform } from "./Bootstrap.js";
import type { SettingsStore } from "./SettingsStore.js";
import type { MastodonApi, MastodonList } from "../mastodon/MastodonApi.js";
import { acctKey, parseAcct } from "../mastodon/acct.js";
import { WikidataClient } from "../discovery/WikidataClient.js";
import { DirectoryProvider } from "../discovery/DirectoryProvider.js";
import { ProfileLookup } from "../discovery/ProfileLookup.js";
import { SourceDiscovery, activityOf } from "../discovery/SourceDiscovery.js";
import { FollowService, type FollowingSnapshot } from "../discovery/FollowService.js";
import type { DiscoveredOutlet } from "../discovery/types.js";
import type { FediProfile } from "../mastodon/accounts.js";
import { DiscoverPanel, type DiscoverRow, type FollowState } from "../ui/DiscoverPanel.js";
import { AppError, HttpError, RateLimitedError, isRateLimited, retryAtOf, toAppError } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { getStrings, getLocale, format, plural, formatClock } from "../lang/Strings.js";
import { textFromHtml } from "../util/url.js";
import { createLogger } from "../util/log.js";

const log = createLogger("discover-ui");

export interface DiscoverControllerOptions {
  platform: Platform;
  api: MastodonApi;
  instance: string;
  settings: SettingsStore;
  /** Whether the current token may follow (OAuth scopes). */
  canFollow: () => Promise<boolean>;
  /** Run the sign-in again to grant the follow scopes (profile kept). */
  onAllowFollowing: () => void;
  /** Newly followed accounts (ids on the user's server) — fill the wall from them. */
  onFollowed: (accountIds: string[]) => void;
}

/**
 * The glue between the Discover panel (view), the discovery pipeline
 * (candidates → profiles) and following on the user's server. Built lazily on
 * the first `open()` — nothing here runs, renders or fetches at startup (the
 * page doubles as the new-tab page).
 *
 * One run per outlet language streams rows into the panel; whom the user
 * already follows is read alongside and folded in. Follow / Unfollow are
 * optimistic (the button flips at once, and back with a message on failure).
 * A token without the follow scope (sessions from before Discover) shows the
 * "Allow following" prompt instead of failing; a rate limit pauses "Follow
 * all" with the time it may continue. Accounts followed in this session are
 * handed to `onFollowed` when the panel closes (or a "Follow all" finishes),
 * so the wall fills from their recent posts.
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
  private ownListTarget: MastodonList | null = null;
  private listTitle: string | null = null;
  private batchRunning = false;

  constructor(private readonly opts: DiscoverControllerOptions) {
    this.follows = new FollowService(opts.api, opts.platform.storage, opts.instance);
  }

  /** Open the panel; the first open (or a language change) loads the list. */
  open(): void {
    const panel = this.ensurePanel();
    panel.open();
    void this.refreshPermission();
    void this.refreshListInfo();
    if (!this.language) void this.load(defaultLanguage());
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
      onAddAddress: (text) => void this.addAddress(text),
      onAllowFollowing: () => this.opts.onAllowFollowing(),
      onOwnList: (checked) => {
        this.ownList = checked;
      },
      onRetry: () => void this.load(this.language),
      onOpenSource: () => platform.opener.open(getConfig().discovery.wikidata.sourceUrl),
      onClose: () => this.flushFollowed(),
    });
    return this.panel;
  }

  // --- loading -------------------------------------------------------------

  private async load(language: string): Promise<void> {
    const panel = this.panel!;
    const run = ++this.run;
    this.language = language;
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
      const followed = this.following.keys.has(row.key);
      if (followed && row.follow === "no") panel.patch(row.key, { follow: "yes" });
    }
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
    const followed = this.following?.keys.has(key) || this.newlyFollowed.has(key);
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
      verifiedDomain: outlet.confirmation?.domain ?? null,
      category: outlet.category,
      countries: outlet.countries,
      sitelinks: outlet.sitelinks,
      follow: existing?.follow ?? (followed ? "yes" : "no"),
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
    const profile: FediProfile | null = await this.profiles!.lookup(acct).catch(() => null);
    void this.profiles!.flush();
    const outlet: DiscoveredOutlet = {
      acct,
      name: profile?.displayName || acct,
      description: textFromHtml(profile?.note ?? ""),
      language: this.language,
      countries: [],
      category: null,
      kind: "outlet",
      satire: false,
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

  /** The address a click on a row follows: a moved account's new home. */
  private targetOf(key: string): string | null {
    const outlet = this.outlets.get(key);
    if (!outlet) return null;
    return outlet.activity === "moved" && outlet.movedTo ? outlet.movedTo : outlet.acct;
  }

  private async follow(key: string): Promise<boolean> {
    const panel = this.panel!;
    const row = panel.row(key);
    const acct = this.targetOf(key);
    if (!row || !acct || row.follow === "busy") return false;
    if (this.allowed === false) {
      panel.focusPermission();
      return false;
    }
    panel.patch(key, { follow: "busy", error: null });
    try {
      const listId = await this.listTarget();
      const result = await this.follows.follow(acct, listId);
      const state: FollowState = result.relationship.following ? "yes" : result.relationship.requested ? "requested" : "no";
      panel.patch(key, { follow: state });
      if (state === "yes") this.newlyFollowed.set(key, result.id);
      this.following?.keys.add(key);
      return true;
    } catch (err) {
      this.handleFollowError(key, row, err);
      return false;
    }
  }

  private async unfollow(key: string): Promise<void> {
    const panel = this.panel!;
    const row = panel.row(key);
    const acct = this.targetOf(key);
    if (!row || !acct || row.follow === "busy") return;
    if (this.allowed === false) {
      panel.focusPermission();
      return;
    }
    const before = row.follow;
    panel.patch(key, { follow: "busy", error: null });
    try {
      await this.follows.unfollow(acct);
      panel.patch(key, { follow: "no" });
      this.newlyFollowed.delete(key);
      this.following?.keys.delete(key);
    } catch (err) {
      this.handleFollowError(key, { ...row, follow: before }, err);
    }
  }

  /** "Follow all shown": one after another, stopping at a rate limit or a missing permission. */
  private async followAll(keys: string[]): Promise<void> {
    const panel = this.panel!;
    if (this.batchRunning) return;
    if (this.allowed === false) {
      panel.focusPermission();
      return;
    }
    const s = getStrings().discover;
    this.batchRunning = true;
    let followed = 0;
    try {
      for (let i = 0; i < keys.length; i++) {
        panel.setMessage(format(s.followingProgress, { done: i, total: keys.length }));
        const ok = await this.follow(keys[i]!);
        if (ok) followed++;
        if (this.permissionMissing || this.stoppedByRateLimit) break;
      }
    } finally {
      this.batchRunning = false;
    }
    if (this.stoppedByRateLimit) {
      this.stoppedByRateLimit = false;
    } else if (followed > 0) {
      panel.setMessage(plural(s.followedSummary, followed));
    } else {
      panel.setMessage(null);
    }
    this.flushFollowed();
  }

  /** Set when a follow hit the rate limit (ends a running "Follow all"). */
  private stoppedByRateLimit = false;

  /** The token turned out to lack the follow permission (ends a running "Follow all"). */
  private get permissionMissing(): boolean {
    return this.allowed === false;
  }

  private handleFollowError(key: string, row: DiscoverRow, err: unknown): void {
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
      return;
    }
    if (isRateLimited(err)) {
      this.stoppedByRateLimit = true;
      const at = (err as RateLimitedError).retryAt || Date.now();
      panel.patch(key, { follow: row.follow });
      panel.setMessage(format(s.rateLimited, { instance: this.opts.instance, time: formatClock(at) }), "warn");
      return;
    }
    const text =
      error instanceof AppError && error.kind === "notFound"
        ? format(s.notFound, { acct: `@${this.targetOf(key) ?? row.acct}` })
        : format(s.followFailed, { name: row.name });
    panel.patch(key, { follow: row.follow, error: text });
  }

  /** The list a new follow is also added to: the wall's list, or Discover's own if asked for. */
  private async listTarget(): Promise<string | undefined> {
    const source = this.opts.settings.feedSource;
    if (source.kind === "list") return source.listId;
    if (!this.ownList) return undefined;
    if (!this.ownListTarget) {
      this.ownListTarget = await this.follows.ensureOwnList(
        getStrings().discover.newListTitle,
        await this.follows.lists(),
      );
    }
    return this.ownListTarget.id;
  }

  /** Hand this session's new follows to the wall (once), then forget them. */
  private flushFollowed(): void {
    if (this.newlyFollowed.size === 0) return;
    const ids = [...this.newlyFollowed.values()];
    this.newlyFollowed.clear();
    this.opts.onFollowed(ids);
  }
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

import type { MastodonStatus } from "../domain/models.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { MastodonApi } from "../mastodon/MastodonApi.js";
import type { Delivery } from "./decide.js";
import { readHashtagState } from "./HashtagStore.js";
import { TtlMap } from "../discovery/TtlCache.js";
import { BlockedOutletStore } from "../app/BlockedOutletStore.js";
import { WallCacheStore } from "../app/WallCacheStore.js";
import { LocaleStore } from "../app/LocaleStore.js";
import { StoryLanguageStore } from "../app/StoryLanguageStore.js";
import { browserLanguages, primarySubtag, resolveLocale } from "../lang/locale.js";
import { PoolMemory, recognisedOutlets } from "./PoolMemory.js";
import { strangerProblem, type StrangerRules } from "./supply.js";
import { tagKey } from "./specificity.js";
import { dayOf } from "./evidence.js";
import { canonicalUrl, domainOf } from "../util/url.js";
import { isItemExpired } from "../util/age.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { debug } from "../util/debug.js";

const log = createLogger("tag-gate");

/** CACHE: account id on the user's server -> does the user follow it. */
const ACCOUNTS_KEY = "hashtagAccounts";
const ACCOUNTS_REV = 1;
const DELIVERY_KEY = "hashtagDelivery";
const DELIVERY_REV = 1;

/** Per tag and local day: posts of strangers it brought, and how many passed. */
type DeliveryLog = Record<string, Record<string, { raw: number; kept: number }>>;

/** What one refresh needs to know, read once. */
interface GateContext {
  managed: Map<string, string>;
  manual: Set<string>;
  me: string | null;
  rules: StrangerRules;
  blocked: Set<string>;
  /** Unexpired tag stories in the pool, by address -> tag key. */
  inPool: Map<string, string>;
  /** Every address in the pool: one more post about a story that is there takes no room. */
  known: Set<string>;
}

/**
 * Stands between the home timeline and the pipeline and deals with the posts
 * that only a hashtag the app follows brought in (docs/HASHTAG-FOLLOW.md §3).
 *
 * Mastodon doesn't mark such posts, so they are recognised by what it does say:
 * a hashtag brings in only *original* posts, never boosts; and an original post
 * is otherwise in the home timeline only if its author is followed. So a post
 * that carries a managed tag, isn't a boost and whose author isn't followed came
 * through the tag. Whether the author is followed is asked once per unknown
 * account — one request for all of a page's — and remembered for a day.
 *
 * Such a post passes only with a story from a recognised outlet
 * (`strangerProblem`), never from a blocked one, and only while there is room
 * (`maxInPool`, `maxPerTagInPool`); it is then marked `viaTag`. Everything else
 * goes through untouched. With no managed tags this costs one storage read.
 */
export class TagGate {
  private context: Promise<GateContext | null> | null = null;
  private readonly accounts: TtlMap<boolean>;

  constructor(
    private readonly api: MastodonApi,
    private readonly storage: StorageFacade,
    private readonly now: () => number = Date.now,
  ) {
    this.accounts = new TtlMap<boolean>(storage, ACCOUNTS_KEY, ACCOUNTS_REV, now);
  }

  /** One timeline page (raw entries, boosts not unwrapped): the entries that may go on. */
  async admit(entries: MastodonStatus[]): Promise<MastodonStatus[]> {
    this.context ??= this.prepare();
    const ctx = await this.context;
    if (!ctx) return entries;
    const tagged = new Map<MastodonStatus, string>();
    for (const s of entries) {
      if (s.reblog || s.account.id === ctx.me) continue;
      const keys = s.hashtags.map(tagKey);
      // The user follows this tag themselves: the post would be here anyway.
      if (keys.some((k) => ctx.manual.has(k))) continue;
      const key = keys.find((k) => ctx.managed.has(k));
      if (key) tagged.set(s, key);
    }
    if (tagged.size === 0) return entries;

    const followed = await this.followed([...new Set([...tagged.keys()].map((s) => s.account.id))]);
    const counted: { tag: string; kept: boolean }[] = [];
    const out: MastodonStatus[] = [];
    for (const s of entries) {
      const tag = tagged.get(s);
      if (!tag || followed.has(s.account.id)) {
        out.push(s);
        continue;
      }
      const problem = strangerProblem(s, ctx.rules) ?? this.placeProblem(s, tag, ctx);
      counted.push({ tag, kept: problem === null });
      debug.sample("hashtags", { stage: "gate", tag, acct: s.account.acct, url: s.card?.url ?? null, problem });
      if (problem === null) out.push({ ...s, viaTag: ctx.managed.get(tag)! });
    }
    await this.count(counted);
    return out;
  }

  private placeProblem(s: MastodonStatus, tag: string, ctx: GateContext): "blocked" | "full" | null {
    const { maxInPool, maxPerTagInPool } = getConfig().hashtagFollow.gate;
    const url = canonicalUrl(s.card!.url);
    if (ctx.blocked.has(domainOf(url))) return "blocked";
    if (ctx.known.has(url) || ctx.inPool.has(url)) return null;
    const ofTag = [...ctx.inPool.values()].filter((t) => t === tag).length;
    if (ctx.inPool.size >= maxInPool || ofTag >= maxPerTagInPool) return "full";
    ctx.inPool.set(url, tag);
    return null;
  }

  /**
   * Which of these accounts the user follows. If the server can't be asked, an
   * unknown account counts as a stranger: a followed outlet's story then still
   * passes (its domain is recognised), whereas the opposite mistake would put a
   * stranger's post on the page unchecked.
   */
  private async followed(ids: string[]): Promise<Set<string>> {
    const { accountCacheMs, maxAccounts, relationshipsPerRequest } = getConfig().hashtagFollow.gate;
    const out = new Set<string>();
    const unknown: string[] = [];
    for (const id of ids) {
      const known = await this.accounts.get(id, accountCacheMs, 0);
      if (known === undefined || known === null) unknown.push(id);
      else if (known) out.add(id);
    }
    try {
      for (let i = 0; i < unknown.length; i += relationshipsPerRequest) {
        for (const r of await this.api.relationships(unknown.slice(i, i + relationshipsPerRequest))) {
          await this.accounts.set(r.id, r.following);
          if (r.following) out.add(r.id);
        }
      }
      if (unknown.length > 0) await this.accounts.flush(maxAccounts);
    } catch (err) {
      log.warn("couldn't ask who is followed; treating unknown accounts as strangers", { err: String(err) });
    }
    return out;
  }

  private async prepare(): Promise<GateContext | null> {
    const state = await readHashtagState(this.storage);
    // Also tags on their way out, and ones an earlier account left behind: as
    // long as posts may still arrive through them, they are checked.
    const managed = new Map([
      ...state.orphans.map((o) => [tagKey(o.tag), o.tag] as const),
      ...state.tags.map((t) => [t.tag, t.name] as const),
    ]);
    if (managed.size === 0) return null;
    const now = this.now();
    const pool = await new WallCacheStore(this.storage).load();
    const facts = await new PoolMemory(this.storage).load();
    const languages = await userLanguages(this.storage);
    return {
      managed,
      manual: new Set(state.manual),
      me: state.accountId,
      blocked: await new BlockedOutletStore(this.storage).getBlocked(),
      rules: { now, languages, outlets: await recognisedOutlets(this.storage, facts, languages), knobs: getConfig().hashtagFollow.gate },
      known: new Set(pool.map((i) => i.canonicalUrl)),
      inPool: new Map(pool.filter((i) => i.viaTag && !isItemExpired(i, now)).map((i) => [i.canonicalUrl, tagKey(i.viaTag!)])),
    };
  }

  private async count(posts: readonly { tag: string; kept: boolean }[]): Promise<void> {
    if (posts.length === 0) return;
    const today = dayOf(this.now());
    const all = await loadDeliveries(this.storage);
    for (const { tag, kept } of posts) {
      const days = (all[tag] ??= {});
      const day = (days[today] ??= { raw: 0, kept: 0 });
      day.raw += 1;
      if (kept) day.kept += 1;
    }
    const { deliveryDays } = getConfig().hashtagFollow.gate;
    for (const [tag, days] of Object.entries(all)) {
      for (const day of Object.keys(days)) if (today - Number(day) > deliveryDays) delete days[day];
      if (Object.keys(days).length === 0) delete all[tag];
    }
    await this.storage.set("CACHE", DELIVERY_KEY, all, DELIVERY_REV);
  }
}

async function loadDeliveries(storage: StorageFacade): Promise<DeliveryLog> {
  return (await storage.get<DeliveryLog>("CACHE", DELIVERY_KEY, DELIVERY_REV)) ?? {};
}

/** What a followed tag has brought so far, for `decide.review`. */
export async function deliveryOf(storage: StorageFacade, tag: string, since: number, now: number): Promise<Delivery> {
  const days = Object.entries((await loadDeliveries(storage))[tag] ?? {})
    .map(([day, n]) => ({ day: Number(day), ...n }))
    .filter((d) => d.day >= dayOf(since));
  const raw = days.reduce((sum, d) => sum + d.raw, 0);
  const lastKept = Math.max(dayOf(since), ...days.filter((d) => d.kept > 0).map((d) => d.day));
  return { days: days.length, rawPerDay: days.length === 0 ? 0 : raw / days.length, silentDays: dayOf(now) - lastKept };
}

/** The languages stories may be in — while that is any, the one the user uses the app in. */
export async function userLanguages(storage: StorageFacade): Promise<ReadonlySet<string>> {
  const chosen = await new StoryLanguageStore(storage).load();
  if (chosen) return chosen;
  const choice = await new LocaleStore(storage).load();
  return new Set([primarySubtag(resolveLocale(choice, browserLanguages(), getConfig().i18n))]);
}

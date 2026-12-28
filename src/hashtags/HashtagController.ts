import type { NewsItem } from "../domain/models.js";
import type { FeedSource, MastodonApi } from "../mastodon/MastodonApi.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { LockRunner } from "../platform/sync/LockRunner.js";
import { throwIfAborted } from "../platform/sync/Deadline.js";
import { AppError, HttpError, isGone, isRateLimited, retryAtOf, toAppError } from "../platform/net/NetErrors.js";
import { RequestBudget } from "../app/RequestBudget.js";
import { StoryLanguageStore } from "../app/StoryLanguageStore.js";
import { EvidenceModel } from "./evidence.js";
import { EvidenceLog } from "./EvidenceLog.js";
import { HashtagStore } from "./HashtagStore.js";
import { PoolMemory, type PoolFacts } from "./PoolMemory.js";
import { loadStoryGate, recognisedOutlets } from "../app/loadStoryGate.js";
import { deliveryOf, userLanguages } from "./TagGate.js";
import { poolView, tagKey } from "./specificity.js";
import { byTag, loadTopics } from "./topicSource.js";
import { assessSupply, type Supply } from "./supply.js";
import { admit, plan, reasonOf, review, screening, type Admission, type Candidate, type DecisionInput } from "./decide.js";
import type { TagNotice, HashtagProblem, HashtagState, LeaveReason, ManagedTag, TagReason } from "./state.js";
import { getConfig } from "../config/Config.js";
import { attempt } from "../util/attempt.js";
import { breath, inSlices } from "../util/breath.js";
import { createLogger } from "../util/log.js";
import { debug } from "../util/debug.js";

const log = createLogger("hashtags");

const PROBES_KEY = "hashtagProbes";
/** Bump when the Probe shape changes (see AGENTS.md). */
const PROBES_REV = 1;

/** What the server said about a tag, remembered so it isn't asked every day. */
interface Probe {
  at: number;
  /** How many outlets a story could come from then. */
  outlets: number;
  name: string;
  supply: Supply;
  /** The user follows it already. */
  following: boolean;
}

/** The server knows nothing of followed hashtags (not Mastodon, or older than 4.0). */
class NoTagFollowingError extends AppError {
  constructor() {
    super("the server has no hashtag following", "notFound");
  }
}

export interface HashtagDeps {
  api: MastodonApi;
  storage: StorageFacade;
  locks: LockRunner;
  feedSource: () => FeedSource;
  /** Whether the token may follow (`write:follows`). */
  canFollow: () => Promise<boolean>;
  /** The state changed: other tabs should look again. */
  onChanged?: () => void;
  now?: () => number;
}

/**
 * Follows hashtags for topics the user demonstrably cares about, and gives them
 * up again (docs/HASHTAG-FOLLOW.md). This class only carries out: what counts
 * as evidence, narrow or worthwhile is decided by the pure modules next to it.
 *
 * It writes to the user's real account without a click each time, so:
 *  - nothing happens unless it was switched on for *this* account;
 *  - it only follows and unfollows **hashtags**, never accounts, at most one
 *    change per evaluation, at most `control.maxTags` at a time;
 *  - it only ever unfollows what it followed itself: a tag is written down as
 *    ours *before* the request, and one the user already follows is left alone;
 *  - every change is announced on the page, once, with a way back.
 *
 * `evaluate` runs at the end of a refresh that has already been saved (tab or
 * background), at most once per `evaluation.periodMs`; most runs make no
 * request at all.
 */
export class HashtagController {
  private readonly store: HashtagStore;
  readonly evidence: EvidenceLog;
  private readonly now: () => number;

  constructor(private readonly deps: HashtagDeps) {
    this.now = deps.now ?? Date.now;
    this.store = new HashtagStore(deps.storage, deps.locks);
    this.evidence = new EvidenceLog(deps.storage, deps.locks, this.now);
  }

  state(): Promise<HashtagState> {
    return this.store.load();
  }

  // ---- what the user does -------------------------------------------------------

  /**
   * Switch it on or off. On holds for the account signed in now, so the server is
   * asked which one that is. Off also unfollows every managed tag.
   */
  async setEnabled(enabled: boolean): Promise<void> {
    const problem = enabled ? await this.obstacle() : null;
    await this.change((s) => {
      if (!s.enabled) s.nextEvalAt = 0;
      s.problem = problem;
      s.enabled = enabled;
      if (!enabled) leaveAll(s);
    });
    log.info(enabled ? "switched on" : "switched off");
    if (enabled) {
      const me = await attempt("ask whose account this is", this.deps.api.verifyCredentials());
      if (me) {
        await this.change((s) => {
          if (s.accountId !== null && s.accountId !== me.id) endAccount(s); // the record is another account's
          Object.assign(s, { enabled: true, accountId: me.id, signedOut: false });
        });
      }
      return;
    }
    await this.evidence.clear();
    await this.unfollowLeaving();
  }

  /** Unfollow everything the app followed; it stays switched on. True once the server confirmed all. */
  async stopAll(): Promise<boolean> {
    const until = this.now() + getConfig().hashtagFollow.control.undoneCooldownMs;
    await this.change((s) => {
      for (const t of s.tags) s.cooldown[t.tag] = until;
      leaveAll(s);
    });
    return this.unfollowLeaving();
  }

  /**
   * Stop following one managed tag because the user says so: with "never" for
   * good, else for `undoneCooldownMs`. True once the server confirmed; otherwise
   * it stays marked and the next refresh tries again.
   */
  async stop(tag: string, never = false): Promise<boolean> {
    await this.change((s) => {
      const managed = s.tags.find((t) => t.tag === tag);
      if (managed) managed.status = "leaving";
      if (never && !s.never.includes(tag)) s.never.push(tag);
      s.cooldown[tag] = this.now() + getConfig().hashtagFollow.control.undoneCooldownMs;
      if (s.notice?.tag === tag) s.notice = null;
    });
    return this.unfollowLeaving();
  }

  /** "Follow it again" after the app gave a tag up. */
  async resume(tag: string, notice: TagNotice | null): Promise<boolean> {
    if (notice?.kind !== "unfollowed" || notice.tag !== tag || !(await this.stillSameAccount())) return false;
    const protectedUntil = this.now() + getConfig().hashtagFollow.control.protectMs;
    return this.follow({ tag, name: notice.name, topic: null }, notice.reason, 0, { protectedUntil, announce: false });
  }

  async allowAgain(tag: string): Promise<void> {
    await this.change((s) => {
      s.never = s.never.filter((t) => t !== tag);
      delete s.cooldown[tag];
    });
  }

  /** The notice made `at` this time has been seen: once is enough, in all tabs together. */
  async noticeSeen(at: number): Promise<void> {
    if ((await this.store.load()).notice?.at !== at) return;
    await this.change((s) => {
      if (s.notice?.at === at) s.notice = null;
    });
  }

  /**
   * Signing out, while the token still works. If the settings are kept on this
   * device, so are the tags and the record of them: whoever signs in to the same
   * account goes on where they were. If they are deleted, the app would forget what it
   * followed, so that is unfollowed first — as far as that is done in
   * `releaseTimeoutMs`.
   */
  async signingOut(keepsSettings: boolean): Promise<void> {
    const before = await this.store.load();
    if (!before.enabled && before.tags.length === 0) return;
    if (keepsSettings) {
      // Never learned whose account it was: then the consent must not pass to the next one.
      await this.change((s) => {
        if (s.accountId === null) return endAccount(s);
        s.signedOut = true;
        s.nextEvalAt = 0;
      });
      return;
    }
    await this.change((s) => leaveAll(s));
    const { releaseTimeoutMs } = getConfig().hashtagFollow.evaluation;
    await Promise.race([
      this.unfollowLeaving(),
      new Promise((resolve) => setTimeout(resolve, releaseTimeoutMs)),
    ]).catch((err) => log.warn("not every hashtag could be unfollowed", { err: String(err) }));
  }

  // ---- the evaluation ------------------------------------------------------------

  /** Look once a day whether something should change. Never throws; a refresh doesn't fail because of it. */
  async evaluate(items: readonly NewsItem[], signal?: AbortSignal): Promise<void> {
    try {
      const state = await this.store.load();
      const unfinished = state.tags.some((t) => t.status !== "following");
      if (!state.enabled && !unfinished && state.orphans.length === 0) return;
      const allowedNow = state.problem === "permission" && (await this.deps.canFollow());
      if (this.now() < state.nextEvalAt && !allowedNow) return;
      // What the page keeps from the user, because of its language or its source, says nothing about their interests.
      const languages = new StoryLanguageStore(this.deps.storage);
      const [gate] = await Promise.all([loadStoryGate(this.deps.storage), languages.load()]);
      await this.evaluateNow(items.filter((i) => !languages.hides(i) && gate.problem(i) === null), signal);
    } catch (err) {
      const error = toAppError(err);
      const { retryMs, unsupportedRetryMs } = getConfig().hashtagFollow.evaluation;
      const problem: HashtagProblem | null =
        err instanceof NoTagFollowingError ? "unsupported" : err instanceof HttpError && err.status === 403 ? "permission" : null;
      log.warn("hashtag evaluation stopped", { kind: error.kind, err: String(err) });
      if (signal?.aborted) return;
      const wait = problem === "unsupported" ? unsupportedRetryMs : retryMs;
      await this.change((s) => {
        s.nextEvalAt = Math.max(this.now() + wait, retryAtOf(err) ?? 0);
        if (problem) s.problem = problem;
      }).catch(() => undefined);
    }
  }

  /** What stands in the way before anything is asked. */
  private async obstacle(): Promise<HashtagProblem | null> {
    if (!(await this.deps.canFollow())) return "permission";
    // Mastodon puts a hashtag's posts into the home timeline only, never into a list.
    return this.deps.feedSource().kind === "list" ? "listFeed" : null;
  }

  private async evaluateNow(items: readonly NewsItem[], signal?: AbortSignal): Promise<void> {
    const { api, storage } = this.deps;
    const config = getConfig().hashtagFollow;
    const now = this.now();
    const budget = new RequestBudget(config.evaluation.requestBudget);
    const facts = await new PoolMemory(storage).learn(items, now);
    let state = await this.store.load();

    const problem = await this.obstacle();
    if (state.problem !== problem) state = await this.change((s) => void (s.problem = problem));
    // Without permission nothing can be done at all; while a list is shown, tags
    // bring nothing to the page, so no new ones are taken on.
    if (problem === "permission") return this.finish(now);

    // Each of these takes a slow computer a moment: the page may react in between.
    const at = await loadTopics(storage, state, this.now);
    await breath();
    const seen = byTag(await this.evidence.load(), at.keyOf);
    await breath();
    const input: DecisionInput = {
      now,
      model: new EvidenceModel(seen, now, config.evidence),
      topics: at.topics,
      pool: poolView(at.counts, facts.rubrics, [...(await recognisedOutlets(storage))], at.roots),
      state,
      config,
    };
    await breath();
    const { sliceMs } = config.evaluation;
    let candidates = !state.enabled || problem ? [] : await inSlices(screening(input), sliceMs);
    this.trace("screen", candidates.slice(0, config.evaluation.maxCachedProbes));
    const asks = candidates.some((c) => c.verdict === "probe");
    if (!asks && !state.signedOut && state.tags.length === 0 && state.orphans.length === 0) return this.finish(now);

    // From here on the server is needed. Whose account is it? A renewed sign-in
    // can end up on another one, and neither consent nor record carries over.
    budget.take(1);
    const me = (await api.verifyCredentials()).id;
    throwIfAborted(signal);
    if (state.accountId !== null && state.accountId !== me) {
      await this.change((s) => endAccount(s));
      log.warn("another account is signed in; switched off");
      return;
    }
    budget.take(1);
    const followed = await api.followedTags(config.evaluation.followedPageLimit).catch((err) => {
      throw isGone(err) ? new NoTagFollowingError() : err;
    });
    throwIfAborted(signal);
    state = await this.change((s) => reconcile(s, me, followed, now));
    await this.settleLeaving(budget);
    state = await this.store.load();
    throwIfAborted(signal);
    if (!state.enabled) return this.finish(now);

    const current: DecisionInput = { ...input, state };
    const active = state.tags.filter((t) => t.status === "following");
    const reviews = await Promise.all(
      active.map(async (t) => review(t, await deliveryOf(storage, t.tag, t.since, now), current)),
    );
    await this.change((s) => {
      for (const r of reviews) {
        const tag = s.tags.find((t) => t.tag === r.tag.tag);
        if (tag) tag.weak = r.weak;
      }
    });
    this.trace("review", reviews.map(({ tag, ...r }) => ({ tag: tag.tag, ...r })));

    candidates = problem ? [] : (await inSlices(screening(current), sliceMs)).filter((c) => c.verdict === "probe");
    const wantsOne =
      !reviews.some((r) => r.leave) &&
      now - state.lastFollowAt >= config.evaluation.minFollowGapMs;
    // With more followed tags than one page shows, "not the user's own" has to be asked afresh.
    const reuse = followed.complete;
    const admissions = wantsOne ? await this.probe(candidates, current, facts, items, budget, reuse, signal) : [];
    const change = plan(reviews, admissions, current);
    throwIfAborted(signal);
    if (change?.type === "unfollow") await this.giveUp(change.tag.tag, change.why, budget);
    if (change?.type === "follow") await this.take(change.admission, current);
    this.trace("done", { requests: budget.spent, change: change?.type ?? null });
    await this.finish(now);
  }

  /** Ask the server about the best candidates (two requests each), as far as the answers aren't known. */
  private async probe(
    candidates: readonly Candidate[],
    input: DecisionInput,
    facts: PoolFacts,
    items: readonly NewsItem[],
    budget: RequestBudget,
    reuse: boolean,
    signal?: AbortSignal,
  ): Promise<Admission[]> {
    const { api, storage } = this.deps;
    const { evaluation, supply: knobs, gate } = input.config;
    const probes = (await storage.get<Record<string, Probe>>("CACHE", PROBES_KEY, PROBES_REV)) ?? {};
    const languages = await userLanguages(storage);
    const rules = {
      now: input.now,
      languages,
      outlets: await recognisedOutlets(storage),
      knobs: gate,
      known: new Set(items.map((i) => i.canonicalUrl)),
    };
    // Nobody is familiar yet: every tag would seem to bring nothing.
    if (rules.outlets.size === 0) return [];
    const isRecent = (p: Probe): boolean =>
      input.now - p.at < evaluation.probeCacheMs && rules.outlets.size <= p.outlets * evaluation.probeOutletGrowth;
    const admissions: Admission[] = [];
    let asked = 0;
    for (const c of candidates) {
      const cached = Object.hasOwn(probes, c.tag) ? probes[c.tag] : undefined;
      let probe = reuse && cached && isRecent(cached) ? cached : undefined;
      if (probe && (probe.following || probe.supply.reasons.length > 0)) continue; // looked at lately, no
      if (asked >= evaluation.maxProbes || budget.remaining < 3) break; // keep one for the follow itself
      budget.take(2);
      asked++;
      const written = input.pool.topics.get(c.tag)?.hashtag ?? c.tag;
      let info;
      try {
        info = await api.tag(written);
      } catch (err) {
        if (isGone(err)) continue; // not a possible hashtag there
        throw err;
      }
      const sample = await api.tagTimeline(written, evaluation.sampleSize);
      throwIfAborted(signal);
      probe = {
        at: input.now,
        outlets: rules.outlets.size,
        name: tagKey(info.name) === c.tag ? info.name : written,
        supply: assessSupply(info, sample, rules, knobs, c.explicit),
        following: info.following === true,
      };
      probes[c.tag] = probe;
      if (probe.following) continue; // the user's own: never ours
      const admission = admit(c, probe.supply, { ...input, poolPerDay: facts.perDay });
      this.trace("admit", { tag: c.tag, admitted: admission.admitted, reasons: admission.reasons, supply: probe.supply });
      admissions.push(admission);
    }
    if (asked > 0) {
      const kept = Object.entries(probes)
        .filter(([, p]) => input.now - p.at < evaluation.probeCacheMs)
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, evaluation.maxCachedProbes);
      await storage.set("CACHE", PROBES_KEY, Object.fromEntries(kept), PROBES_REV);
    }
    return admissions;
  }

  private async take({ candidate, supply }: Admission, input: DecisionInput): Promise<void> {
    const { tag } = candidate;
    const probes = await this.deps.storage.get<Record<string, Probe>>("CACHE", PROBES_KEY, PROBES_REV);
    const { id: topic = null, hashtag } = input.pool.topics.get(tag) ?? {};
    const name = probes?.[tag]?.name ?? hashtag ?? tag;
    await this.follow({ tag, name, topic }, reasonOf(candidate), supply.storiesPerDay, { announce: true });
  }

  /** `topic`: the topic it stands for; null if that is on record already. */
  private async follow(
    { tag, name, topic }: { tag: string; name: string; topic: string | null },
    reason: TagReason,
    storiesPerDay: number,
    opts: { announce: boolean; protectedUntil?: number },
  ): Promise<boolean> {
    const at = this.now();
    const others = (await this.store.load()).tags.filter((t) => t.tag !== tag);
    if (others.length >= getConfig().hashtagFollow.control.maxTags) return false;
    const entry: ManagedTag = {
      tag, name, since: at, reason, status: "pending", storiesPerDay, weak: 0,
      ...(opts.protectedUntil ? { protectedUntil: opts.protectedUntil } : {}),
    };
    const noted = await this.change((s) => {
      if (!s.enabled) return; // switched off in another tab meanwhile
      if (topic !== null) s.topics[tag] = topic;
      s.tags = s.tags.filter((t) => t.tag !== tag);
      s.tags.push(entry);
    });
    if (!noted.enabled) return false;
    try {
      await this.deps.api.followTag(name);
    } catch (err) {
      // Refused: it isn't followed. Lost on the way: it may be — it stays
      // `pending` and the next look at the list of followed tags settles it.
      const { kind } = toAppError(err);
      if (kind !== "timeout" && kind !== "network") {
        await this.change((s) => void (s.tags = s.tags.filter((t) => t.tag !== tag)));
      }
      if (isRateLimited(err) || opts.announce) throw err;
      log.warn("hashtag not followed", { tag, kind });
      return false;
    }
    const after = await this.change((s) => {
      const managed = s.tags.find((t) => t.tag === tag);
      if (managed?.status === "pending") {
        managed.status = "following";
        s.lastFollowAt = at;
        delete s.cooldown[tag];
        if (s.notice?.tag === tag) s.notice = null;
        if (opts.announce) s.notice = { kind: "followed", tag, name, at, reason };
      } else if (!managed) {
        // Switched off while the request was on its way, and the unfollow may have
        // overtaken it: keep it on record until it is certainly gone.
        s.tags.push({ ...entry, status: "leaving" });
      }
    });
    if (after.tags.some((t) => t.tag === tag && t.status === "leaving")) {
      await this.settleLeaving();
      return false;
    }
    log.info("hashtag followed", { tag });
    return true;
  }

  private async giveUp(tag: string, why: LeaveReason, budget: RequestBudget): Promise<void> {
    const at = this.now();
    await this.change((s) => {
      const managed = s.tags.find((t) => t.tag === tag);
      if (!managed) return;
      managed.status = "leaving";
      s.cooldown[tag] = at + getConfig().hashtagFollow.control.cooldownMs;
      s.notice = { kind: "unfollowed", tag, name: managed.name, at, reason: managed.reason, why };
    });
    log.info("giving up a hashtag", { tag, why });
    await this.settleLeaving(budget);
  }

  /**
   * Whether the signed-in account is the one the record belongs to. Asked before
   * every change a click makes: signing in again may have led to another
   * account, whose own hashtags are none of our business.
   */
  private async stillSameAccount(): Promise<boolean> {
    const { accountId } = await this.store.load();
    if (accountId === null) return true;
    try {
      if ((await this.deps.api.verifyCredentials()).id === accountId) return true;
    } catch (err) {
      log.warn("couldn't check whose account this is", { err: String(err) });
      return false;
    }
    await this.change((s) => endAccount(s));
    return false;
  }

  /** `settleLeaving` for a click: checks the account first. */
  private async unfollowLeaving(): Promise<boolean> {
    if ((await this.store.load()).tags.every((t) => t.status !== "leaving")) return true;
    if (await this.stillSameAccount()) return this.settleLeaving();
    await this.change((s) => void (s.nextEvalAt = 0)); // the next refresh tries again
    return false;
  }

  /** Unfollow everything marked `leaving`. True when none is left. */
  private async settleLeaving(budget?: RequestBudget): Promise<boolean> {
    const leaving = (await this.store.load()).tags.filter((t) => t.status === "leaving");
    let left = leaving.length;
    for (const { tag, name } of leaving) {
      if (budget && budget.take(1) === 0) break;
      try {
        await this.deps.api.unfollowTag(name);
      } catch (err) {
        if (!isGone(err)) {
          log.warn("hashtag not unfollowed yet", { tag, err: String(err) });
          if (isRateLimited(err)) break;
          continue;
        }
      }
      left--;
      await this.change((s) => void (s.tags = s.tags.filter((t) => t.tag !== tag || t.status !== "leaving")));
    }
    // Something is left over: have the next refresh try, not tomorrow's.
    if (left > 0 && !budget) await this.change((s) => void (s.nextEvalAt = 0));
    return left === 0;
  }

  private async finish(now: number): Promise<void> {
    await this.change((s) => {
      s.nextEvalAt = now + getConfig().hashtagFollow.evaluation.periodMs;
      for (const [tag, until] of Object.entries(s.cooldown)) if (until <= now) delete s.cooldown[tag];
      const onRecord = new Set([...s.tags.map((t) => t.tag), ...s.never, ...Object.keys(s.cooldown)]);
      for (const tag of Object.keys(s.topics)) if (!onRecord.has(tag)) delete s.topics[tag];
    });
  }

  private async change(apply: (state: HashtagState) => void): Promise<HashtagState> {
    const state = await this.store.update(apply);
    this.deps.onChanged?.();
    return state;
  }

  private trace(stage: string, value: unknown): void {
    debug.sample("hashtags", { stage, value });
  }
}

/**
 * Bring the record in line with what the account really follows. A managed tag
 * that isn't there was removed by the user on Mastodon: respected, and not
 * brought back for a long time. One that was never confirmed and isn't there
 * simply didn't happen.
 */
export function reconcile(
  s: HashtagState,
  accountId: string,
  followed: { names: string[]; complete: boolean },
  now: number,
): void {
  s.accountId = accountId;
  s.signedOut = false;
  const there = new Set(followed.names.map(tagKey));
  const known = new Map(followed.names.map((name) => [tagKey(name), name]));
  for (const o of s.orphans.filter((x) => x.accountId === accountId)) {
    const tag = tagKey(o.tag);
    if (there.has(tag) && !s.tags.some((t) => t.tag === tag)) {
      s.tags.push({
        tag, name: known.get(tag)!, since: now, reason: { shown: 0, opened: 0, days: 0 },
        status: "leaving", storiesPerDay: 0, weak: 0,
      });
    }
  }
  s.orphans = s.orphans.filter((o) => o.accountId !== accountId);
  s.tags = s.tags.filter((t) => {
    if (there.has(t.tag)) {
      if (t.status === "pending") {
        // The answer to the follow got lost; it did happen, so it is announced now.
        t.status = "following";
        s.lastFollowAt = t.since;
        s.notice = { kind: "followed", tag: t.tag, name: t.name, at: now, reason: t.reason };
      }
      return true;
    }
    if (!followed.complete) return true; // can't tell
    if (t.status === "following") {
      s.cooldown[t.tag] = now + getConfig().hashtagFollow.control.undoneCooldownMs;
    }
    return false;
  });
  const managed = new Set(s.tags.map((t) => t.tag));
  s.manual = [...there].filter((t) => !managed.has(t));
}

function leaveAll(s: HashtagState): void {
  s.notice = null;
  for (const t of s.tags) t.status = "leaving";
}

/** Another account is signed in than the one this was switched on for: off, and what is still followed there is remembered. */
function endAccount(s: HashtagState): void {
  const { accountId, tags, never, topics } = s;
  const orphans = accountId === null ? [] : tags.map((t) => ({ accountId, tag: t.name }));
  const kept = [...s.orphans, ...orphans].slice(-getConfig().hashtagFollow.control.maxOrphans);
  Object.assign(s, {
    enabled: false, accountId: null, signedOut: false, tags: [], manual: [], cooldown: {}, never, topics,
    notice: null, nextEvalAt: 0, lastFollowAt: 0, problem: null, orphans: kept,
  } satisfies HashtagState);
}

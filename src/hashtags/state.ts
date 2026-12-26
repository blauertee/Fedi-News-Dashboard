/**
 * What the app remembers about the hashtags it follows for the user (PROFILE,
 * account-bound: `hashtags/HashtagStore`). Plain data.
 */

/** The plain reason shown with a tag: "12 of 15 stories read in 3 weeks". */
export interface TagReason {
  shown: number;
  opened: number;
  /** From the first to the last story read, in days. */
  days: number;
  /** The topic was set to the highest level by hand. */
  explicit?: true;
}

export interface ManagedTag {
  /** `specificity.tagKey` of its name — what is compared. */
  tag: string;
  /** As the server writes it (`KünstlicheIntelligenz`) — what is shown and asked for. */
  name: string;
  since: number;
  reason: TagReason;
  /**
   * `pending`: written down *before* the server is asked, so a crash in between
   * can't leave a tag followed that nobody knows about. `leaving`: to be
   * unfollowed, retried until the server confirms.
   */
  status: "pending" | "following" | "leaving";
  /** Forecast stories per day (for the limit on their share of the page). */
  storiesPerDay: number;
  /** Consecutive evaluations that found it not worth keeping. */
  weak: number;
  /** Not judged before this time (the user brought it back). */
  protectedUntil?: number;
}

export type LeaveReason = "faded" | "flood" | "silent" | "hidden" | "replaced";

/** A change to be announced on the page, once. */
export interface TagNotice {
  kind: "followed" | "unfollowed";
  tag: string;
  name: string;
  at: number;
  reason: TagReason;
  why?: LeaveReason;
}

export type HashtagProblem = "permission" | "unsupported" | "listFeed";

export interface HashtagState {
  /** Off until somebody switches it on. */
  enabled: boolean;
  /** Whose account this is about; null as long as the server hasn't said. */
  accountId: string | null;
  /** Signed out since: the next evaluation has to ask who is signed in now, whatever else there is to do. */
  signedOut: boolean;
  tags: ManagedTag[];
  /** Tags the user follows on Mastodon themselves, as last read: never touched. */
  manual: string[];
  /** Tags left alone until a time (ms). */
  cooldown: Record<string, number>;
  /** "Never follow this": names by tag key. */
  never: string[];
  /** The topic (its id) each tag above was followed for: refusing "#KI" is refusing the topic, however it is written. */
  topics: Record<string, string>;
  notice: TagNotice | null;
  /** The next evaluation isn't due before this time. */
  nextEvalAt: number;
  lastFollowAt: number;
  problem: HashtagProblem | null;
  /** Tags left followed on another account, to be taken back when it is signed in again. */
  orphans: { accountId: string; tag: string }[];
}

export const INITIAL_HASHTAG_STATE: HashtagState = {
  enabled: false,
  accountId: null,
  signedOut: false,
  tags: [],
  manual: [],
  cooldown: {},
  never: [],
  topics: {},
  notice: null,
  nextEvalAt: 0,
  lastFollowAt: 0,
  problem: null,
  orphans: [],
};

/** Whether a story brought in through this tag (by key) may still be shown: the user has not taken it back. */
export function bringsStories(state: Pick<HashtagState, "tags">, tag: string): boolean {
  return state.tags.some((t) => t.tag === tag && t.status !== "leaving");
}

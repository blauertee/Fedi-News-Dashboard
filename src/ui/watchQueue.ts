import type { NewsItem } from "../domain/models.js";

/**
 * "Watch all": a **finite queue the user started** — the only place where one
 * video follows another without a click. The list is fixed when it starts,
 * plays once from first to last, and never grows, repeats or starts itself.
 * Every step to the next video is announced first, with a Stop button.
 *
 * What the player can honestly know differs by video: a file reports its end;
 * a provider's iframe (YouTube, …) doesn't, a looping clip never ends, and a
 * video that failed to load has nothing to wait for. Those never advance on
 * their own (`manual`): the player shows a prominent "Next video" instead. So
 * does a file that is taking long to load — until it plays after all.
 *
 * Pure state machine: `VideoPlayerDialog` feeds it events, runs the one timer
 * (`until`) and shows the state.
 */
export type QueueState =
  /** No queue (never started, stopped, or finished). */
  | { phase: "idle" }
  /** Item `index` is on; `manual`: its end can't be known (now), so only a click goes on. */
  | { phase: "playing"; items: readonly NewsItem[]; index: number; manual: boolean }
  /** Item `index` ended; `index + 1` starts at `until` unless stopped. */
  | { phase: "announcing"; items: readonly NewsItem[]; index: number; until: number };

export type QueueEvent =
  /** The user pressed "Watch all". */
  | { type: "start"; items: readonly NewsItem[] }
  /** The file reached its end. */
  | { type: "ended"; now: number; gapMs: number }
  /** The video couldn't be played. */
  | { type: "failed" }
  /** The player is taking long to load (it may still come). */
  | { type: "slow" }
  /** The player has loaded. `manual`: whether its end can be known, if that isn't what the item says (it plays from elsewhere). */
  | { type: "loaded"; manual?: boolean }
  /** The user played the finished video again while the next one was announced. */
  | { type: "resumed" }
  /** The announcement ran out. */
  | { type: "elapsed"; now: number }
  /** The user pressed "Next video" (or "Play now"). */
  | { type: "next" }
  /** "Stop", closing the player, or opening another video. */
  | { type: "stop" };

export const IDLE: QueueState = { phase: "idle" };

export function queueStep(state: QueueState, event: QueueEvent): QueueState {
  if (event.type === "start") {
    const seen = new Set<string>();
    const items = event.items.filter((i) => i.video && !seen.has(i.canonicalUrl) && seen.add(i.canonicalUrl));
    return items.length > 0 ? playing(items, 0) : IDLE;
  }
  if (state.phase === "idle") return state;
  const { items, index } = state;
  const hasNext = index + 1 < items.length;
  switch (event.type) {
    case "ended":
      if (state.phase !== "playing" || state.manual) return state;
      return hasNext ? { phase: "announcing", items, index, until: event.now + event.gapMs } : IDLE;
    case "failed":
      if (!hasNext) return IDLE;
      return { phase: "playing", items, index, manual: true };
    case "slow":
      return state.phase === "playing" && !state.manual ? { ...state, manual: true } : state;
    case "loaded": {
      if (state.phase !== "playing") return state;
      const manual = event.manual ?? playing(items, index).manual;
      return manual === state.manual ? state : { ...state, manual };
    }
    case "resumed":
      return state.phase === "announcing" ? playing(items, index) : state;
    case "elapsed":
      return state.phase === "announcing" && event.now >= state.until ? playing(items, index + 1) : state;
    case "next":
      return hasNext ? playing(items, index + 1) : IDLE;
    case "stop":
      return IDLE;
  }
}

function playing(items: readonly NewsItem[], index: number): Extract<QueueState, { phase: "playing" }> {
  const video = items[index]!.video!;
  return { phase: "playing", items, index, manual: video.kind !== "file" || video.loop === true };
}

/** The item that is on, or null without a queue. */
export function currentOf(state: QueueState): NewsItem | null {
  return state.phase === "idle" ? null : state.items[state.index]!;
}

/** The item after the current one, or null at the end (or without a queue). */
export function upNextOf(state: QueueState): NewsItem | null {
  return state.phase === "idle" ? null : (state.items[state.index + 1] ?? null);
}

/**
 * Fire-and-forget messaging between same-origin contexts (dashboard tabs, and
 * the Firefox extension background). Backed by `BroadcastChannel`; where that is
 * missing the channel is a no-op and receivers fall back to re-reading the
 * shared wall cache (see `App.syncFromCache`). A sender never receives its own
 * messages.
 */
export interface TabChannel<M> {
  post(message: M): void;
  /** Register a receiver; returns an unsubscribe function. */
  subscribe(handler: (message: M) => void): () => void;
}

export class BroadcastTabChannel<M> implements TabChannel<M> {
  private readonly channel: BroadcastChannel;

  constructor(name: string) {
    this.channel = new BroadcastChannel(name);
  }

  post(message: M): void {
    try {
      this.channel.postMessage(message);
    } catch {
      // Un-cloneable payload or a closed channel: receivers resync from cache.
    }
  }

  subscribe(handler: (message: M) => void): () => void {
    const listener = (ev: MessageEvent): void => handler(ev.data as M);
    this.channel.addEventListener("message", listener);
    return () => this.channel.removeEventListener("message", listener);
  }
}

export class NullTabChannel<M> implements TabChannel<M> {
  post(_message: M): void {}
  subscribe(_handler: (message: M) => void): () => void {
    return () => undefined;
  }
}

/** A `BroadcastChannel`-backed channel if available, else the no-op one. */
export function selectTabChannel<M>(name: string): TabChannel<M> {
  return typeof BroadcastChannel === "function"
    ? new BroadcastTabChannel<M>(name)
    : new NullTabChannel<M>();
}

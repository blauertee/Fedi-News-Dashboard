import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { MastodonStatus } from "../domain/models.js";
import type { TimelineGate } from "../pipeline/stages/TimelineSource.js";
import { ExplainSwitch } from "../app/ExplainSwitch.js";
import { getConfig } from "../config/Config.js";
import { attempt } from "../util/attempt.js";

const KEY = "broughtBy";
/** Bump when the shape of `Arrivals` changes (see AGENTS.md). */
const REVISION = 1;

/** How a post came into the timeline: by itself, or because these accounts boosted it. */
export interface Arrival {
  direct?: true;
  boostedBy?: string[];
}
/** By status id, in the order they came. */
export type Arrivals = Record<string, Arrival>;

/**
 * Which boost brought a story. The pipeline works with the boosted post alone and forgets who
 * boosted it, so whoever wants the ranking explained (`ExplainSwitch`) has it noted here, on the
 * way in — in a CACHE record of its own, bounded, gone when the switch is turned off. The
 * pool, and what becomes of it, never sees any of it.
 */
export class BoostLog {
  constructor(private readonly storage: StorageFacade) {}

  /** `gate`, with every page of the timeline noted before it is checked — if the switch is on. */
  watch(gate: TimelineGate): TimelineGate {
    return {
      admit: async (entries) => {
        await attempt("note who boosted what", this.note(entries));
        return gate.admit(entries);
      },
    };
  }

  async load(): Promise<Arrivals> {
    return (await this.storage.get<Arrivals>("CACHE", KEY, REVISION)) ?? {};
  }

  async clear(): Promise<void> {
    await this.storage.delete("CACHE", KEY);
  }

  private async note(entries: readonly MastodonStatus[]): Promise<void> {
    if (entries.length === 0 || !(await new ExplainSwitch(this.storage).isOn())) return;
    const known = await this.load();
    for (const entry of entries) {
      const { id } = entry.reblog ?? entry;
      const before = known[id] ?? {};
      delete known[id]; // to the end: the oldest go first
      known[id] = entry.reblog ? { ...before, boostedBy: [...new Set([...(before.boostedBy ?? []), entry.account.acct])] } : { ...before, direct: true };
    }
    const kept = Object.fromEntries(Object.entries(known).slice(-getConfig().explain.maxArrivals));
    await this.storage.set("CACHE", KEY, kept, REVISION);
  }
}

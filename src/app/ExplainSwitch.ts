import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { EXPLAIN_RANKING } from "../platform/storage/keys.js";
import { createLogger } from "../util/log.js";

const log = createLogger("explain");

/**
 * Settings ▸ Display ▸ "Explain the ranking" (PROFILE, of this device), off until somebody
 * switches it on. It decides only whether an edition's explanation is noted and shown
 * (`explain/record`), never what is ranked. Read at call time: every tab goes by the choice as
 * it is now. (For developers there is another thing, `util/debug`, absent from what is shipped.)
 */
export class ExplainSwitch {
  constructor(private readonly storage: StorageFacade) {}

  async isOn(): Promise<boolean> {
    return (await this.storage.get<unknown>("PROFILE", EXPLAIN_RANKING.key, EXPLAIN_RANKING.rev)) === true;
  }

  /** Off leaves nothing behind. */
  async set(on: boolean): Promise<void> {
    if (on) await this.storage.set("PROFILE", EXPLAIN_RANKING.key, true, EXPLAIN_RANKING.rev);
    else await this.storage.delete("PROFILE", EXPLAIN_RANKING.key);
    log.info("explaining the ranking", { on });
  }
}

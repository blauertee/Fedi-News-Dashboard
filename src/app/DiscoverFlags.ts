import type { StorageFacade } from "../platform/storage/StorageFacade.js";

/** CACHE revision of both flags (`true`). */
const FLAG_REV = 1;
/** Discover opened by itself after a first load found no news (once per sign-in). */
const OFFERED = "discover:offered";
/** Reopen Discover after the sign-in that grants the follow permission. */
const RESUME = "discover:resume";

/**
 * Two small session flags around Discover, in the CACHE tier so signing out
 * (which wipes it) resets them: whether Discover already opened by itself for
 * an empty first pool, and whether it should reopen after the "Allow
 * following" sign-in round trip (a full page reload on the web).
 */
export class DiscoverFlags {
  constructor(private readonly storage: StorageFacade) {}

  /** True the first time it's asked after a sign-in; false afterwards. */
  async takeFirstRun(): Promise<boolean> {
    if (await this.storage.get<boolean>("CACHE", OFFERED, FLAG_REV)) return false;
    await this.storage.set("CACHE", OFFERED, true, FLAG_REV);
    return true;
  }

  async setResume(): Promise<void> {
    await this.storage.set("CACHE", RESUME, true, FLAG_REV);
  }

  /** Whether to reopen Discover now (clears the flag). */
  async takeResume(): Promise<boolean> {
    const resume = await this.storage.get<boolean>("CACHE", RESUME, FLAG_REV);
    if (resume) await this.storage.delete("CACHE", RESUME);
    return resume === true;
  }
}

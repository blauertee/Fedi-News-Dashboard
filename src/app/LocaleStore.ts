import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { AUTO_LOCALE, type LocaleChoice } from "../lang/locale.js";
import { createLogger } from "../util/log.js";
import { UI_LOCALE } from "../platform/storage/keys.js";

/** Key + revision live in the shared registry (`platform/storage/keys.ts`). */
const { key: KEY, rev: REVISION } = UI_LOCALE;

const log = createLogger("locale-store");

/**
 * The user's language choice: "auto" (follow the browser — the default) or a
 * supported locale tag. A lasting preference, so it lives in the portable
 * PROFILE tier: exported with the profile, kept on a "keep my settings" logout,
 * wiped with the rest of the profile otherwise. Read once at boot (`main.ts`),
 * before the strings load; a change reloads the page.
 */
export class LocaleStore {
  constructor(private readonly storage: StorageFacade) {}

  async load(): Promise<LocaleChoice> {
    try {
      return (await this.storage.get<LocaleChoice>("PROFILE", KEY, REVISION)) ?? AUTO_LOCALE;
    } catch (err) {
      // Storage trouble must never keep the app from booting in some language.
      log.warn("locale choice unreadable; using automatic", err);
      return AUTO_LOCALE;
    }
  }

  async save(choice: LocaleChoice): Promise<void> {
    await this.storage.set("PROFILE", KEY, choice, REVISION);
    log.info("locale choice saved", { choice });
  }
}

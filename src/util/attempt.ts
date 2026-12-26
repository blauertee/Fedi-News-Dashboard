import { createLogger } from "./log.js";

const log = createLogger("app");

/**
 * Do something on the side whose failure must not disturb the page — storing a
 * click, above all: a write can be refused (full disk; the profile was just
 * replaced in another tab and this page is about to reload). Logs it and resolves
 * to undefined then.
 */
export async function attempt<T>(what: string, work: Promise<T>): Promise<T | undefined> {
  try {
    return await work;
  } catch (err) {
    log.warn(`couldn't ${what}`, String(err));
    return undefined;
  }
}

import { Logger, type ILogObj } from "tslog";
import { DEFAULT_CONFIG } from "../config/Config.js";
import { isDevPage } from "./devPage.js";

/**
 * App-wide logger. `tslog` is the only third-party runtime dependency; it is
 * imported in this one module so the rest of the app depends on our facade, not
 * the library directly. On the no-bundler dev page the bare `"tslog"` specifier
 * resolves through the import map in `index.html` to the vendored ESM under
 * `public/vendor/tslog/`; bundled targets (extension/Android) resolve it from
 * `node_modules` normally.
 *
 * Shipped builds (extension, Android, standalone) log at `minLevel` (WARN), so
 * a user's console stays quiet; the localhost dev page (`isDevPage`) logs at
 * `devMinLevel` (SILLY) for full visibility. tslog levels: 0 silly · 1 trace ·
 * 2 debug · 3 info · 4 warn · 5 error · 6 fatal.
 *
 * The logger is created at module load — before `loadConfig` resolves — so it
 * reads `DEFAULT_CONFIG.logging` (the in-code defaults) rather than the fetched
 * config. To change logging, edit the `logging` defaults in `config/Config.ts`.
 */
export const log: Logger<ILogObj> = new Logger<ILogObj>({
  name: DEFAULT_CONFIG.logging.name,
  minLevel: isDevPage() ? DEFAULT_CONFIG.logging.devMinLevel : DEFAULT_CONFIG.logging.minLevel,
  type: DEFAULT_CONFIG.logging.type as "pretty" | "json" | "hidden",
});

/** A named child logger for a subsystem, e.g. `createLogger("oauth")`. */
export function createLogger(name: string): Logger<ILogObj> {
  return log.getSubLogger({ name });
}

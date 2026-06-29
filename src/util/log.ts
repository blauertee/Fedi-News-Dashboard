import { Logger, type ILogObj } from "tslog";
import { DEFAULT_CONFIG } from "../config/Config.js";

/**
 * App-wide logger. `tslog` is the only third-party runtime dependency; it is
 * imported in this one module so the rest of the app depends on our facade, not
 * the library directly. On the no-bundler dev page the bare `"tslog"` specifier
 * resolves through the import map in `index.html` to the vendored ESM under
 * `public/vendor/tslog/`; bundled targets (extension/Android) resolve it from
 * `node_modules` normally.
 *
 * minLevel 0 = SILLY — deliberately very verbose for now while the OAuth and
 * timeline flows are being brought up. Dial this up (e.g. 3 = INFO) once 1B is
 * stable. tslog levels: 0 silly · 1 trace · 2 debug · 3 info · 4 warn · 5 error
 * · 6 fatal.
 *
 * The logger is created at module load — before `loadConfig` resolves — so it
 * reads `DEFAULT_CONFIG.logging` (the in-code defaults) rather than the fetched
 * config. To change logging, edit the `logging` defaults in `config/Config.ts`.
 */
export const log: Logger<ILogObj> = new Logger<ILogObj>({
  name: DEFAULT_CONFIG.logging.name,
  minLevel: DEFAULT_CONFIG.logging.minLevel,
  type: DEFAULT_CONFIG.logging.type as "pretty" | "json" | "hidden",
});

/** A named child logger for a subsystem, e.g. `createLogger("oauth")`. */
export function createLogger(name: string): Logger<ILogObj> {
  return log.getSubLogger({ name });
}

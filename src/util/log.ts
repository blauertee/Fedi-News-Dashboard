import { Logger, type ILogObj } from "tslog";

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
 */
export const log: Logger<ILogObj> = new Logger<ILogObj>({
  name: "fedi",
  minLevel: 0,
  type: "pretty",
});

/** A named child logger for a subsystem, e.g. `createLogger("oauth")`. */
export function createLogger(name: string): Logger<ILogObj> {
  return log.getSubLogger({ name });
}

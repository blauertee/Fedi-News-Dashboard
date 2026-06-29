/**
 * Deep-merge plain objects: `override` wins over `base`, recursing into nested
 * plain objects so a partial override (e.g. a config.json that sets only one
 * knob, or a locale file that translates only some dialogs) layers cleanly on
 * top of the in-code defaults. Arrays and primitives are replaced wholesale, not
 * concatenated — a list in config.json fully supersedes the default list.
 *
 * Used by both `config/Config.ts` (config.json over DEFAULT_CONFIG) and
 * `lang/Strings.ts` (a locale over the base locale).
 */
export function deepMerge<T>(base: T, override: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return (override === undefined ? base : (override as T));
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(override)) {
    const current = (base as Record<string, unknown>)[key];
    out[key] = isPlainObject(current) && isPlainObject(value)
      ? deepMerge(current, value)
      : value;
  }
  return out as T;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

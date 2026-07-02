import { deepMerge } from "../util/merge.js";

/**
 * Every user-facing string in the app, grouped by the dialog / view that owns
 * it so the hierarchy in `lang/en-US.json` reads as a map of the UI. There is no
 * in-code copy of the prose: the JSON is the single source of truth, loaded at
 * boot (see `loadStrings`). Add a locale by dropping `lang/<bcp-47>.json` next to
 * `en-US.json`; missing keys fall back to the base locale.
 *
 * Strings may contain `{placeholder}` tokens — fill them with `format`.
 * See the project `AGENTS.md` for the rule on adding new strings.
 */
export interface Strings {
  /** App shell: header + document title (ui populated from index.html ids). */
  app: {
    documentTitle: string;
    headerTitle: string;
    discover: string;
    interests: string;
    settings: string;
    /** App.ts renderError */
    timelineErrorTitle: string;
  };
  /** ui/FediLogin.ts + App.beginLogin status */
  login: {
    title: string;
    hint: string;
    instancePlaceholder: string;
    instanceAriaLabel: string;
    submit: string;
    missingInstance: string;
    /** `{instance}` */
    connecting: string;
  };
  /** ui/SettingsDialog.ts */
  settings: {
    title: string;
    feedSourceLabel: string;
    feedSourceHint: string;
    homeOption: string;
    /** `{title}` */
    listOption: string;
    minCoverageLabel: string;
    minCoverageHint: string;
    advanced: string;
    firstPaintLabel: string;
    firstPaintTitle: string;
    firstPaintHint: string;
    reconcileLabel: string;
    reconcileTitle: string;
    reconcileHint: string;
    refreshLabel: string;
    refreshTitle: string;
    refreshHint: string;
    logout: string;
    done: string;
  };
  /** ui/ReorderBanner.ts */
  reorder: {
    message: string;
    reorder: string;
    dismiss: string;
  };
  /** ui/InterestsDialog.ts */
  interests: {
    title: string;
    hint: string;
    empty: string;
    editorEmpty: string;
    done: string;
    /** `{parent}` */
    lineageRelative: string;
    lineageTopLevel: string;
    lineageStandalone: string;
    /** The 5 affinity levels, low → high (match `ui.interests.levels`). */
    levelHide: string;
    levelLess: string;
    levelNeutral: string;
    levelMore: string;
    levelLove: string;
    /** Lock toggle title (freeze / resume automatic learning). */
    lock: string;
    unlock: string;
    /** Shown in the editor when the selected topic is locked. */
    lockedNote: string;
    /** `{count}` */
    dfTitle: string;
  };
  /** ui/Tile.ts */
  tile: {
    untagged: string;
    untaggedTitle: string;
    viewPost: string;
    /** `{value}` — normalized popularity as a percentage. */
    popularityTitle: string;
    /** Interest badge — item boosted by a loved topic. */
    interestLovedTitle: string;
    /** Interest badge — item suppressed by a disliked topic. `{topic}` */
    interestSuppressedTitle: string;
    /** Reset button label on the suppressed-interest badge. */
    interestReset: string;
    /** Reset button title. `{topic}` */
    interestResetTitle: string;
    /** "Not interested" split-button (devalues all of the tile's topics). */
    notInterested: string;
    /** aria-label / title for the caret that opens the granular menu. */
    moreOptions: string;
    /** Header above the per-topic devalue list in the dropdown. */
    notInterestedMenuTitle: string;
    /** Dropdown action to block the whole outlet. `{domain}` */
    blockOutlet: string;
  };
  /** ui/TileWall.ts */
  tileWall: {
    loading: string;
    /** `{done}` `{total}` */
    loadingProgress: string;
    empty: string;
  };
}

export const DEFAULT_LOCALE = "en-US";

let current: Strings | null = null;

/**
 * The active strings. Throws if called before `loadStrings` resolves — the
 * bootstrap awaits loading before any view renders, so in practice it's ready.
 */
export function getStrings(): Strings {
  if (!current) throw new Error("strings not loaded — call loadStrings() at boot");
  return current;
}

/**
 * Load the requested locale, falling back to the base locale for any missing
 * keys. Call once at boot. The standalone `file://` build can't `fetch`, so the
 * build inlines the strings as `globalThis.__APP_STRINGS__` and we read that first.
 */
export async function loadStrings(
  locale = DEFAULT_LOCALE,
  baseDir = "./lang",
): Promise<Strings> {
  const injected = (globalThis as Record<string, unknown>)["__APP_STRINGS__"];
  if (injected) {
    current = injected as Strings;
    return current;
  }
  const base = await fetchJson(`${baseDir}/${DEFAULT_LOCALE}.json`);
  let data: unknown = base;
  if (locale !== DEFAULT_LOCALE) {
    const localized = await fetchJson(`${baseDir}/${locale}.json`).catch(() => null);
    if (localized) data = deepMerge(base, localized);
  }
  current = data as Strings;
  return current;
}

/** Substitute `{key}` tokens in a template with values from `params`. */
export function format(template: string, params: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) =>
    key in params ? String(params[key]) : `{${key}}`,
  );
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`strings load failed: HTTP ${res.status} for ${url}`);
  return res.json();
}

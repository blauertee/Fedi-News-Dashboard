import { deepMerge } from "../util/merge.js";

/**
 * Every user-facing string in the app, grouped by the dialog / view that owns
 * it so the hierarchy in `lang/<bcp-47>.json` reads as a map of the UI. There is
 * no in-code copy of the prose: the JSON files are the single source of truth,
 * loaded at boot (see `loadStrings`). Every locale file carries exactly the keys
 * of the base locale (`en-US.json`) — `scripts/lang.test.mjs` enforces it — and
 * a key missing at runtime falls back to the base locale's text.
 *
 * Strings may contain `{placeholder}` tokens — fill them with `format`. A value
 * that depends on a count is a `Plural` — pick and fill it with `plural`.
 * See the project `AGENTS.md` for the rule on adding new strings.
 */

/** A `Intl.PluralRules` category. */
export type PluralCategory = "zero" | "one" | "two" | "few" | "many" | "other";

/**
 * A count-dependent string: one text per plural category the locale uses
 * (English and German: `one` + `other`; `other` is always required). Each form
 * may use `{count}` and the key's other placeholders.
 */
export type Plural = Partial<Record<PluralCategory, string>> & { other: string };

export interface Strings {
  /** App shell: header + document title (ui populated from index.html ids). */
  app: {
    documentTitle: string;
    headerTitle: string;
    discover: string;
    interests: string;
    settings: string;
    /** Accessible name of the tile wall (`#tile-wall` aria-label). */
    wallAriaLabel: string;
    /** App.ts renderColdError */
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
  /** ui/languagePicker.ts — the language select on the login screen and in Settings. */
  language: {
    label: string;
    /** The "follow the browser" option. `{language}` — the language that gives today. */
    auto: string;
    /** Under the picker: what happens on a change. */
    hint: string;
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
    /** Extension (Firefox) only: the background-refresh switch. */
    backgroundLabel: string;
    backgroundHint: string;
    logout: string;
    done: string;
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
    /** `{count}` — how many stories mention the topic. */
    dfTitle: Plural;
    /** Title of a topic's affinity bar. `{value}` — a percentage. */
    heatTitle: string;
  };
  /** ui/Tile.ts */
  tile: {
    viewPost: string;
    /** `{value}` — normalized popularity, already formatted as a percentage. */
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
    /** The big ▶ on a video's thumbnail (accessible name). */
    playVideo: string;
    /** Its tooltip. `{title}` */
    playVideoTitle: string;
    /** Label of the small "▶ Video" button on an article that embeds a video. */
    playVideoShort: string;
  };
  /** ui/TileWall.ts */
  tileWall: {
    loading: string;
    /** `{done}` `{total}` */
    loadingProgress: string;
    /** Empty state — the timeline had no news in the window. */
    emptyTitle: string;
    /** `{count}` — the time window in hours, home timeline. */
    emptyNoNews: Plural;
    /** `{count}` — the time window in hours, a list feed. */
    emptyNoNewsList: Plural;
    /** Action: page further back ("Load older"). */
    emptyLoadOlder: string;
    /** Action: open Settings (time window / feed source). */
    emptySettings: string;
    /** Action: open Discover to find news sources to follow. */
    emptyFollow: string;
    /** Empty state — every story is hidden by the user's own choices. */
    emptyHiddenTitle: string;
    /** `{count}` — hidden stories. */
    emptyHidden: Plural;
    /** Action: open the Interests dialog. */
    emptyInterests: string;
    /** Action: unblock every blocked website (shown when blocks emptied the wall). */
    emptyUnblock: string;
    /** Empty state — the "Videos" filter is on and no story has a video. */
    emptyVideosTitle: string;
    emptyVideos: string;
    /** Empty state — the "Articles" filter is on and every story is a video. */
    emptyArticlesTitle: string;
    emptyArticles: string;
    /** Action: switch the wall filter back to "All". */
    emptyShowAll: string;
  };
  /** The front page as editions (ui/editionLogic.ts, app/EditionStore.ts). */
  edition: {
    /** An edition's name on its own ("Morning edition"), by part of the day. */
    names: {
      morning: string;
      midday: string;
      evening: string;
    };
    /** The same inside a sentence ("morning edition") — the `{edition}` below. */
    namesInline: {
      morning: string;
      midday: string;
      evening: string;
    };
    /** `{edition}` (from `names`) `{time}` — the header line. */
    editionAt: string;
    /** The button that brings the new edition. `{count}` */
    showNew: Plural;
    /** `{title}` — the story a new edition would lead with. */
    newLead: string;
    upToDate: string;
    checkNow: string;
    /** After "check now" found nothing. `{time}` */
    noneNew: string;
    /** `{edition}` — while the first edition after a longer break is prepared. */
    composing: string;
    /** `{count}` — after a new edition was composed. */
    newEditionNote: Plural;
    /** An edition that couldn't be renewed: where it is from, by part of the day. */
    staleToday: {
      morning: string;
      midday: string;
      evening: string;
    };
    staleYesterday: {
      morning: string;
      midday: string;
      evening: string;
    };
    /** `{date}` */
    staleOlder: string;
    /** On a top story the previous edition already had. */
    earlierToday: string;
    /** On a story the user opened. */
    read: string;
    /** Block headings. */
    blocks: {
      briefing: string;
      videos: string;
      continuity: string;
      more: string;
    };
    /** Section headings, by `SectionId`. */
    sections: {
      germany: string;
      world: string;
      region: string;
      economy: string;
      science: string;
      culture: string;
      sport: string;
    };
    /** Shows a block's further stories. `{section}` `{count}` */
    showMore: string;
    /** End of the page. `{edition}` */
    end: string;
    /** …and what comes next, by the edition's part of the day. Never a time. */
    next: {
      morning: string;
      midday: string;
      evening: string;
    };
    /** Heading over the list of past editions. */
    past: string;
  };
  /** ui/WallFilterControl.ts — the All / Articles / Videos switch in the header. */
  wallFilter: {
    /** Accessible name of the group. */
    label: string;
    all: string;
    articles: string;
    videos: string;
  };
  /** ui/VideoPlayerDialog.ts — the inline video player. */
  video: {
    /** Accessible name of the dialog. */
    dialogLabel: string;
    close: string;
    closeTitle: string;
    loading: string;
    /** Label in front of the "watch on the site" button, always shown under the player. */
    notPlaying: string;
    /** `{site}` — the provider (YouTube, PeerTube, …) or the outlet's domain. */
    openOnSite: string;
    viewPost: string;
    next: string;
    /** Shown above the player when it takes long to load (it goes on loading). */
    slowTitle: string;
    /** `{site}` */
    slowText: string;
    /** Shown instead of the player when it couldn't load. */
    failedTitle: string;
    /** `{site}` */
    failedText: string;
    /** ui/watchQueue.ts — play every video on the page, one after another. */
    playAll: string;
    /** `{number}` of `{total}` */
    queuePosition: string;
    /** `{title}` — announced for a few seconds before it starts */
    queueUpNext: string;
    queueStop: string;
  };
  /** ui/StatusBar.ts + ui/statusText.ts — header status area. */
  status: {
    /** Manual refresh button label + its tooltip. */
    refresh: string;
    refreshTitle: string;
    updating: string;
    /** `{done}` `{total}` */
    updatingProgress: string;
    updatedNever: string;
    updatedJustNow: string;
    /** `{ago}` — a relative time from `Intl.RelativeTimeFormat` ("5 minutes ago"). */
    updatedAgo: string;
  };
  /** ui/statusText.ts — failures, by error kind (platform/net/NetErrors.ts). */
  errors: {
    /** `{instance}` */
    auth: string;
    signIn: string;
    /** `{instance}` */
    network: string;
    /** `{instance}` */
    timeout: string;
    /** `{instance}` */
    server: string;
    /** `{instance}` `{time}` */
    rateLimited: string;
    /** `{instance}` */
    notFound: string;
    /** `{instance}` */
    rejected: string;
    unknown: string;
    offline: string;
    signInAgain: string;
    tryAgain: string;
  };
  /** ui/UpdatePill.ts — "N new stories ↑". */
  updates: {
    /** `{count}` */
    newStories: Plural;
    /** The wall's order drifted (or holds aged-out stories) but nothing is new. */
    reordered: string;
    dismiss: string;
  };
  /** ui/WallFooter.ts — end of the wall. */
  wallFooter: {
    showMore: string;
    loadOlder: string;
    loadingOlder: string;
    end: string;
    noneFound: string;
  };
  /** ui/LogoutDialog.ts */
  logout: {
    title: string;
    /** `{instance}` */
    body: string;
    keep: string;
    keepHint: string;
    cancel: string;
    confirm: string;
  };
  /** ui/ProfileTransferSection.ts — saving the settings to a file and loading them back. */
  profileTransfer: {
    heading: string;
    hint: string;
    exportButton: string;
    importButton: string;
    /** `{fileName}` */
    exportDone: string;
    exportFailed: string;
    confirmTitle: string;
    /** `{date}` — when the file was saved, already formatted */
    confirmIntro: string;
    partInterests: string;
    /** `{count}` hidden websites in the file */
    partBlockedSites: Plural;
    /** The same part without a count (in the list of left-out parts). */
    partBlockedSitesPlain: string;
    partSettings: string;
    partLanguage: string;
    confirmKept: string;
    /** Heading over the list of parts the file has from another app version (they stay as they are here). */
    confirmSkipped: string;
    confirmWarning: string;
    confirmCancel: string;
    /** While the settings are being replaced (it may wait for a running refresh). */
    importRunning: string;
    confirmReplace: string;
    importDone: string;
    errorTooLarge: string;
    errorNotJson: string;
    errorNotProfile: string;
    errorNewerFormat: string;
    errorDamaged: string;
    errorNothingUsable: string;
    errorRead: string;
    errorWrite: string;
  };
  /** ui/DiscoverPanel.ts — finding and following news sources. */
  discover: {
    title: string;
    intro: string;
    close: string;
    languageLabel: string;
    countryLabel: string;
    countryAll: string;
    categoryLabel: string;
    categoryAll: string;
    /** Outlet types (`DiscoverCategory` in config). */
    category: {
      publicBroadcaster: string;
      broadcast: string;
      press: string;
      online: string;
      agency: string;
    };
    searchLabel: string;
    searchPlaceholder: string;
    /** Status while the candidate list is fetched. */
    loadingSources: string;
    /** `{done}` `{total}` — account checks while results stream in. */
    checking: string;
    /** `{count}` — sources in the list (no filter active). */
    shown: Plural;
    /** `{count}` of `{total}` — sources matching the filters. */
    shownFiltered: Plural;
    noResults: string;
    noSources: string;
    loadFailed: string;
    /** Wikidata asked us to wait (HTTP 429). `{time}` */
    loadBusy: string;
    retry: string;
    partial: string;
    /** `{count}` */
    followers: Plural;
    /** `{ago}` — a relative time ("2 days ago"). */
    lastPost: string;
    lastPostToday: string;
    inactive: string;
    /** `{acct}` */
    moved: string;
    /** The account's own server couldn't be asked about it. */
    unknown: string;
    /** Created recently and nothing confirms it. */
    newAccount: string;
    /** `{domain}` — the outlet's website and the account link to each other. */
    verified: string;
    /** `{domain}` */
    verifiedTitle: string;
    /** `{domain}` — the account is on the outlet's own server. */
    ownServer: string;
    /** `{domain}` */
    ownServerTitle: string;
    /** Label of satirical outlets. */
    satire: string;
    satireTitle: string;
    /** Heading and explanation of the group below the outlets. */
    peopleTitle: string;
    peopleNote: string;
    follow: string;
    /** `{name}` — the Follow button's accessible name. */
    followName: string;
    following: string;
    requested: string;
    unfollowTitle: string;
    /** Asked in the row before unfollowing. */
    unfollowConfirm: string;
    unfollowYes: string;
    working: string;
    /** `{count}` — follow the first matching, not yet followed, active outlets (capped). */
    followAll: Plural;
    /** `{count}` — followed by their names. */
    followAllConfirm: Plural;
    /** Ends a running "Follow all". */
    stop: string;
    confirmYes: string;
    confirmNo: string;
    /** `{done}` `{total}` */
    followingProgress: string;
    /** `{count}` — after following; the wall is being filled. */
    followedSummary: Plural;
    /** `{count}` — of a "Follow all", the ones that failed (each row says why). */
    followAllFailed: Plural;
    /** `{instance}` `{time}` */
    rateLimited: string;
    /** `{name}` — following or unfollowing failed */
    followFailed: string;
    /** `{name}` */
    unfollowFailed: string;
    /** `{instance}` `{name}` — the user's server doesn't allow this one. */
    followRefused: string;
    /** `{name}` — followed, but not in the list the wall reads / asked for. */
    listFailed: string;
    /** `{acct}` */
    notFound: string;
    permissionTitle: string;
    /** `{instance}` */
    permissionText: string;
    permissionButton: string;
    /** The sign-in for it was refused, closed or failed. */
    permissionFailed: string;
    /** `{title}` — the list the wall reads (list mode). */
    listNote: string;
    /** `{title}` */
    listCreate: string;
    listCreateHint: string;
    /** Title of the list Discover creates. */
    newListTitle: string;
    addTitle: string;
    addLabel: string;
    addPlaceholder: string;
    addButton: string;
    addInvalid: string;
    sourceNote: string;
    sourceLink: string;
  };
  /** The start page's own jobs: startpage/*, ui/StartPageStrip.ts, ui/StartPageSettings.ts, ui/plainStatus.ts. */
  startPage: {
    /** Heading of the block in Settings. */
    heading: string;
    /** Settings block: shown for a moment after a change. */
    saved: string;
    /** …when the weather service or the outlet hasn't answered yet. */
    savedLater: string;
    shortcuts: {
      /** Heading, and the accessible name of the shortcut bar. */
      title: string;
      hint: string;
      nameLabel: string;
      addressLabel: string;
      symbolLabel: string;
      add: string;
      /** Saves a changed shortcut. */
      save: string;
      cancel: string;
      edit: string;
      remove: string;
      moveUp: string;
      moveDown: string;
      /** `{action}` `{name}` — accessible name of a row's button ("Remove: Bahn") */
      actionFor: string;
      suggestions: string;
      /** `{name}` */
      suggest: string;
      /** Why an entry was refused (`ShortcutProblem`). */
      problem: {
        noLabel: string;
        noUrl: string;
        badUrl: string;
        notHttps: string;
        tooLong: string;
        duplicate: string;
        /** `{count}` — the limit */
        full: Plural;
        gone: string;
      };
    };
    weather: {
      title: string;
      hint: string;
      townLabel: string;
      search: string;
      searching: string;
      choose: string;
      noMatch: string;
      failed: string;
      /** The person said no when the browser asked about sending the location. */
      declined: string;
      /** A town is set, but the browser's consent is missing. */
      needsConsent: string;
      allow: string;
      /** `{place}` */
      current: string;
      turnOff: string;
      today: string;
      tomorrow: string;
      /** `{min}` `{max}` — temperatures */
      range: string;
      /** `{value}` — a percentage */
      precipitation: string;
      /** The provider's licence asks for this text, as a link, next to the weather. */
      attribution: string;
      condition: {
        clear: string;
        partlyCloudy: string;
        cloudy: string;
        fog: string;
        drizzle: string;
        rain: string;
        sleet: string;
        snow: string;
        showers: string;
        thunderstorm: string;
      };
    };
    clip: {
      title: string;
      hint: string;
      off: string;
      terms: string;
      /** `{title}` `{time}` — the button on the page */
      play: string;
      /** `{title}` — in Settings, when stories of the outlet are on the wall */
      suggest: string;
      /** Switches the suggested programme on. */
      turnOn: string;
    };
    reader: {
      label: string;
      hint: string;
    };
    helper: {
      label: string;
      hint: string;
    };
    /** ui/plainStatus.ts — for the person reading, not for a technician. */
    status: {
      /** `{since}` */
      nothingNewSince: string;
      nothingNew: string;
      waiting: string;
      /** `{helper}` */
      askHelper: string;
      askSomeone: string;
      /** `{edition}` */
      offline: string;
      offlineNothing: string;
      /** `{hour}` — "5 PM"; the phrases fill `{since}` */
      sinceToday: string;
      /** `{hour}` */
      sinceYesterday: string;
      /** `{weekday}` `{hour}` */
      sinceWeekday: string;
      /** `{date}` */
      sinceDate: string;
      /** The phrases fill `{edition}` */
      editionToday: {
        night: string;
        morning: string;
        midday: string;
        afternoon: string;
        evening: string;
      };
      editionYesterday: {
        night: string;
        morning: string;
        midday: string;
        afternoon: string;
        evening: string;
      };
      /** `{weekday}` */
      editionWeekday: string;
      /** `{date}` */
      editionDate: string;
    };
  };
  /** ui/HostAccessBanner.ts — the extension lost its "read websites" permission. */
  hostAccess: {
    title: string;
    body: string;
    /** The button that asks the browser for the permission again. */
    grant: string;
    /** Shown under the text after the user said no in the browser's prompt. */
    declined: string;
  };
}

/**
 * The locale whose file is complete and that every other locale falls back to
 * for a missing key. Structural (the parity test in `scripts/lang.test.mjs`
 * holds every locale to its key set), not a tunable — which locale the user
 * *gets* by default is `i18n.defaultLocale` in config.
 */
export const BASE_LOCALE = "en-US";

let current: Strings | null = null;
let currentLocale = BASE_LOCALE;

/**
 * The active strings. Throws if called before `loadStrings` resolves — the
 * bootstrap awaits loading before any view renders, so in practice it's ready.
 */
export function getStrings(): Strings {
  if (!current) throw new Error("strings not loaded — call loadStrings() at boot");
  return current;
}

/** The BCP-47 tag of the loaded locale (the base locale if the requested one failed). */
export function getLocale(): string {
  return currentLocale;
}

/**
 * Load `locale` over the base locale (deep-merged, so a missing key falls back
 * to the base text). Call once at boot. The standalone `file://` build can't
 * `fetch`, so the build inlines every locale file as a `{ tag: strings }` map in
 * `globalThis.__APP_STRINGS__`, which is read first. A locale that can't be
 * loaded falls back to the base locale; the base locale failing is fatal.
 */
export async function loadStrings(locale = BASE_LOCALE, baseDir = "./lang"): Promise<Strings> {
  const injected = (globalThis as Record<string, unknown>)["__APP_STRINGS__"] as
    | Record<string, unknown>
    | undefined;
  const read = async (tag: string): Promise<unknown> =>
    injected ? injected[tag] ?? null : fetchJson(`${baseDir}/${tag}.json`);

  const base = await read(BASE_LOCALE);
  if (!base) throw new Error(`strings load failed: base locale ${BASE_LOCALE} missing`);
  let data: unknown = base;
  let loaded = BASE_LOCALE;
  if (locale !== BASE_LOCALE) {
    const localized = await read(locale).catch(() => null);
    if (localized) {
      data = deepMerge(base, localized);
      loaded = locale;
    }
  }
  current = data as Strings;
  currentLocale = loaded;
  return current;
}

/**
 * Substitute `{key}` tokens in a template with values from `params`. Numbers
 * are written the active locale's way (`1,234` / `1.234`).
 */
export function format(template: string, params: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => {
    if (!(key in params)) return `{${key}}`;
    const value = params[key]!;
    return typeof value === "number" ? formatNumber(value) : value;
  });
}

/**
 * Pick the plural form of `forms` for `count` by the active locale's rules
 * (`Intl.PluralRules`) and fill it: `{count}` with the count, plus `params`.
 * A category the locale file doesn't supply falls back to `other`.
 */
export function plural(
  forms: Plural,
  count: number,
  params: Record<string, string | number> = {},
): string {
  const category = pluralRules().select(count);
  return format(forms[category] ?? forms.other, { count, ...params });
}

/** A number in the active locale's notation. */
export function formatNumber(n: number): string {
  return new Intl.NumberFormat(currentLocale).format(n);
}

/** A 0..1 share as a whole percentage in the active locale (`42%` / `42 %`). */
export function formatPercent(share: number): string {
  return new Intl.NumberFormat(currentLocale, { style: "percent", maximumFractionDigits: 0 }).format(share);
}

/**
 * A video length as a player shows it — `4:37`, `1:08:24` — with the digits
 * in the active locale's numbering system.
 */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = new Intl.NumberFormat(currentLocale, { minimumIntegerDigits: 2, useGrouping: false });
  const one = new Intl.NumberFormat(currentLocale, { useGrouping: false });
  return h > 0 ? `${one.format(h)}:${two.format(m)}:${two.format(s)}` : `${one.format(m)}:${two.format(s)}`;
}

/** A clock time (hours and minutes) in the active locale. */
export function formatClock(at: number): string {
  return new Intl.DateTimeFormat(currentLocale, { hour: "2-digit", minute: "2-digit" }).format(at);
}

/** The hour alone, as people say it ("17 Uhr", "5 PM"). */
export function formatHour(at: number): string {
  // German pads the hour ("06 Uhr") even when asked not to; nobody says it that way.
  return new Intl.DateTimeFormat(currentLocale, { hour: "numeric" })
    .formatToParts(at)
    .map((p) => (p.type === "hour" ? p.value.replace(/^0(?=\d)/, "") : p.value))
    .join("");
}

/** The day of the week ("Montag"). */
export function formatWeekday(at: number): string {
  return new Intl.DateTimeFormat(currentLocale, { weekday: "long" }).format(at);
}

/** A day without its year ("3. Dezember", "December 3"). */
export function formatDate(at: number): string {
  return new Intl.DateTimeFormat(currentLocale, { day: "numeric", month: "long" }).format(at);
}

/** Whole degrees Celsius ("-3 °C"), the locale's way. */
export function formatTemperature(celsius: number): string {
  return new Intl.NumberFormat(currentLocale, { style: "unit", unit: "celsius", maximumFractionDigits: 0 }).format(celsius);
}

/** A calendar date with clock time in the active locale ("25 Dec 2026, 10:00"). */
export function formatDateTime(at: number): string {
  return new Intl.DateTimeFormat(currentLocale, { dateStyle: "medium", timeStyle: "short" }).format(at);
}

/**
 * A relative time in the active locale — `-5, "minute"` → "5 minutes ago" /
 * "vor 5 Minuten", `-1, "day"` → "yesterday" / "gestern".
 */
export function formatRelative(value: number, unit: Intl.RelativeTimeFormatUnit): string {
  return new Intl.RelativeTimeFormat(currentLocale, { numeric: "auto" }).format(value, unit);
}

let rules: { locale: string; rules: Intl.PluralRules } | null = null;
function pluralRules(): Intl.PluralRules {
  if (rules?.locale !== currentLocale) {
    rules = { locale: currentLocale, rules: new Intl.PluralRules(currentLocale) };
  }
  return rules.rules;
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`strings load failed: HTTP ${res.status} for ${url}`);
  return res.json();
}

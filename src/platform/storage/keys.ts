/**
 * Storage keys (and their schema revisions) that are shared across layers, so a
 * single source of truth avoids a cross-layer dependency. Most keys are private
 * to the module that owns them; this is only for the few read in more than one
 * place. Bump `rev` when the stored value's shape changes (see `AGENTS.md`).
 */

/** The OAuth access token: written by `OAuthClient`, read by `NetFacade`. */
export const ACCESS_TOKEN = { key: "accessToken", rev: 1 } as const;

// ---- PROFILE tier -----------------------------------------------------------
// Every PROFILE key lives here: its owning store reads/writes it, and the
// profile export/import (`app/ProfileTransfer.ts`) needs the same key and the
// revision this build expects, to export only current data and to refuse a
// file entry written with another revision. A new PROFILE key must be added
// here *and* to the transfer table in `ProfileTransfer.ts` (the profile test
// fails otherwise).

/** The topic tree with each topic's affinity + lock (`topics/TopicStore`).
 *  Rev 3: `interest` is a signed −1..1 affinity (neutral 0), replacing the
 *  0..1 scale — stale data resets to neutral rather than mis-reading as disliked. */
export const TOPIC_TREE = { key: "topics:tree", rev: 3 } as const;
/** Blocked outlet domains, a `string[]` (`app/BlockedOutletStore`). */
export const BLOCKED_OUTLETS = { key: "blockedOutlets", rev: 1 } as const;
/** User-edited `FeedKnobs` (`app/SettingsStore`). */
export const FEED_KNOBS = { key: "feedKnobs", rev: 1 } as const;
/** User-edited `ProgressiveKnobs` (`app/SettingsStore`). */
export const PROGRESSIVE_KNOBS = { key: "progressiveKnobs", rev: 1 } as const;
/** "Keep news up to date in the background", a boolean (`app/SettingsStore`). Only
 *  the Firefox extension acts on it, but it is the person's choice: exported. */
export const BACKGROUND_REFRESH = { key: "backgroundRefresh", rev: 1 } as const;
/** The feed source, home or a list id (`app/SettingsStore`). Account-bound:
 *  a list id means nothing to another account, so it is never exported. */
export const FEED_SOURCE = { key: "feedSource", rev: 1 } as const;
/** The UI language choice, a `LocaleChoice` string (`app/LocaleStore`). */
export const UI_LOCALE = { key: "uiLocale", rev: 1 } as const;
/** The header's All / Articles / Videos choice, a `WallFilter` string (`app/WallFilterStore`). */
export const WALL_FILTER = { key: "wallFilter", rev: 1 } as const;
/** The user's main news sources, most preferred first: outlet ids (`app/OutletListStore`). */
export const PRIMARY_SOURCES = { key: "primarySources", rev: 1 } as const;
/** Outlets marked as regional: outlet ids (`app/OutletListStore`). */
export const REGIONAL_OUTLETS = { key: "regionalOutlets", rev: 1 } as const;
/** Followed outlets recognised as satire: outlet ids (`app/OutletListStore`, `SatireSources`). */
export const SATIRE_SOURCES = { key: "satireSources", rev: 1 } as const;
/** "My pages": the start page's shortcuts, a `Shortcut[]` (`startpage/ShortcutStore`). */
export const SHORTCUTS = { key: "shortcuts", rev: 1 } as const;
/** The town for the weather glance, a `WeatherPlace` with coarse coordinates
 *  (`startpage/StartPagePrefs`); absent = weather is off. */
export const WEATHER_PLACE = { key: "weatherPlace", rev: 1 } as const;
/** The pinned daily clip: an id from `startPage.dailyClip.clips`, or "off"
 *  (`startpage/StartPagePrefs`); absent = never decided, so Settings may suggest one. */
export const DAILY_CLIP = { key: "dailyClip", rev: 1 } as const;
/** "Open articles in reader view", a boolean (`startpage/StartPagePrefs`). Only
 *  Firefox on a computer acts on it, but it is the person's choice: exported. */
export const READER_VIEW = { key: "readerView", rev: 1 } as const;
/** Whom to ask when something is wrong, a name (`startpage/StartPagePrefs`). */
export const HELPER_NAME = { key: "helperName", rev: 1 } as const;
/** Simple mode, a boolean (`startpage/StartPagePrefs`). */
export const SIMPLE_MODE = { key: "simpleMode", rev: 1 } as const;
/** Setup steps done or skipped on this device (`startpage/SetupStore`).
 *  Account-bound: "signed in" and "sources followed" say nothing about another
 *  device or account, so it is never exported. */
export const SETUP_STATE = { key: "setupState", rev: 1 } as const;
/** Which profile this is: a random mark, new whenever the profile is replaced or
 *  wiped (`StorageFacade`, the only one to read or write it). Belongs to this
 *  device's storage, so it is never exported, and a file can't set it. */
export const PROFILE_EPOCH = { key: "profileEpoch", rev: 1 } as const;

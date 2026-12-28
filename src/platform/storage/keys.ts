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

/** Which profile this is: a random mark, new whenever the profile is replaced or
 *  wiped (`StorageFacade`, the only one to read or write it). Belongs to this
 *  device's storage, so it is never exported, and a file can't set it. */
export const PROFILE_EPOCH = { key: "profileEpoch", rev: 1 } as const;
/** The topic tree with each topic's affinity + lock (`topics/TopicStore`).
 *  Rev 3: `interest` is a signed −1..1 affinity (neutral 0), replacing the
 *  0..1 scale — stale data resets to neutral rather than mis-reading as disliked. */
export const TOPIC_TREE = { key: "topics:tree", rev: 3 } as const;
/** "These are not the same": spelling key → ids of the topics it was taken out
 *  of, a `Record<string, string[]>` (`topics/TopicSplitStore`). */
export const TOPIC_SPLITS = { key: "topics:splits", rev: 1 } as const;
/** Blocked outlet domains, a `string[]` (`app/BlockedOutletStore`). */
export const BLOCKED_OUTLETS = { key: "blockedOutlets", rev: 1 } as const;
/** User-edited `FeedKnobs` (`app/SettingsStore`). */
export const FEED_KNOBS = { key: "feedKnobs", rev: 1 } as const;
/** User-edited `ProgressiveKnobs` (`app/SettingsStore`). Rev 2: only the refresh interval is left. */
export const PROGRESSIVE_KNOBS = { key: "progressiveKnobs", rev: 2 } as const;
/** "Keep news up to date in the background", a boolean (`app/SettingsStore`). Only
 *  the Firefox extension acts on it, but it is the person's choice: exported. */
export const BACKGROUND_REFRESH = { key: "backgroundRefresh", rev: 1 } as const;
/** The feed source, home or a list id (`app/SettingsStore`). Account-bound:
 *  a list id means nothing to another account, so it is never exported. */
export const FEED_SOURCE = { key: "feedSource", rev: 1 } as const;
/** The UI language choice, a `LocaleChoice` string (`app/LocaleStore`). */
export const UI_LOCALE = { key: "uiLocale", rev: 1 } as const;
/** The user's main news sources, most preferred first: outlet ids (`app/OutletListStore`). */
export const PRIMARY_SOURCES = { key: "primarySources", rev: 1 } as const;
/** Outlets marked as regional: outlet ids (`app/OutletListStore`). */
export const REGIONAL_OUTLETS = { key: "regionalOutlets", rev: 1 } as const;
/** Outlets marked as satire, or recognised as such when they were followed: outlet ids (`app/OutletListStore`, `SatireSources`). */
export const SATIRE_SOURCES = { key: "satireSources", rev: 1 } as const;
/** Outlets somebody said are no satire, whatever the data has: outlet ids (the same). */
export const NOT_SATIRE = { key: "notSatire", rev: 1 } as const;
/** The town for the weather glance, a `WeatherPlace` with coarse coordinates
 *  (`startpage/StartPagePrefs`); absent = weather is off. */
export const WEATHER_PLACE = { key: "weatherPlace", rev: 1 } as const;
/** The region the user is at home in, a `HomeRegion` (`region/RegionService`): the town typed, the
 *  Land or canton it is in, the country. Absent: there is no regional section. */
export const HOME_REGION = { key: "homeRegion", rev: 1 } as const;
/** "Open articles in reader view", a boolean (`startpage/StartPagePrefs`). Only
 *  Firefox on a computer and the Android app act on it, but it is the person's choice: exported. */
export const READER_VIEW = { key: "readerView", rev: 1 } as const;
/** Text size of the app's own reading view: a place in `reader.view.textSizes` (`startpage/StartPagePrefs`). */
export const READING_SIZE = { key: "readingSize", rev: 1 } as const;
/** Simple mode, a boolean (`startpage/StartPagePrefs`). */
export const SIMPLE_MODE = { key: "simpleMode", rev: 1 } as const;
/** The search field in a new tab, a boolean (`startpage/StartPagePrefs`). Only Firefox on a
 *  computer has such a new tab, but it is the person's choice: exported. */
export const NEW_TAB_SEARCH = { key: "newTabSearch", rev: 1 } as const;
/** The most visited sites in a new tab: whether the user wants them, a boolean; absent: not
 *  decided (`startpage/StartPagePrefs`). The choice alone, exported like the one above; the
 *  sites themselves are the browser's and never stored. */
export const NEW_TAB_SITES = { key: "newTabSites", rev: 1 } as const;
/** Stories kept for later, a `SavedStory[]` (`app/SavedStore`). */
export const SAVED_STORIES = { key: "savedStories", rev: 1 } as const;
/** Text size and light/dark, an `Appearance` (`app/AppearanceStore`). */
export const APPEARANCE = { key: "appearance", rev: 1 } as const;
/** Languages stories may be in, a `string[]` of primary subtags; empty or absent:
 *  all of them (`app/StoryLanguageStore`). */
export const STORY_LANGUAGES = { key: "storyLanguages", rev: 1 } as const;
/** What to do with stories that were only boosted, a `SharedPosts` (`app/SharedPostsStore`). */
export const SHARED_POSTS_CHOICE = { key: "sharedPosts", rev: 1 } as const;
/** "Explain the ranking", a boolean (`app/ExplainSwitch`). A tool for looking into this
 *  device's page, and it stores more while it is on: it stays here, never exported. */
export const EXPLAIN_RANKING = { key: "explainRanking", rev: 1 } as const;
/** Setup steps done or skipped on this device (`startpage/SetupStore`).
 *  Account-bound: "signed in" and "sources followed" say nothing about another
 *  device or account, so it is never exported. Rev 3: whether the checklist is
 *  to be shown is kept beside the steps. Rev 4: the step `region`, for `regionalOutlets`. Rev 5: no step `helperName`. Rev 6: the step `browserPages`. */
export const SETUP_STATE = { key: "setupState", rev: 6 } as const;
/** Hashtags the app follows for the user, the switch for it and what was undone
 *  (`hashtags/HashtagStore`). Account-bound: both the consent and the record of
 *  what was changed belong to one Mastodon account, so it is never exported. */
export const HASHTAG_FOLLOW = { key: "hashtagFollow", rev: 1 } as const;

/**
 * PROFILE keys of features that are gone. Nothing reads them any more, and what is left of them is deleted (`app/ProfileTransfer.forgetRetired`); a
 * settings file saved back then may still hold them, and loading it skips them
 * silently instead of calling the file damaged.
 */
export const RETIRED_PROFILE_KEYS: readonly string[] = ["shortcuts", "dailyClip", "wallFilter", "helperName"];

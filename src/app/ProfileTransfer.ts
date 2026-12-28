import type { StorageFacade, Versioned } from "../platform/storage/StorageFacade.js";
import {
  APPEARANCE,
  BACKGROUND_REFRESH,
  BLOCKED_OUTLETS,
  EXPLAIN_RANKING,
  FEED_KNOBS,
  FEED_SOURCE,
  HASHTAG_FOLLOW,
  PRIMARY_SOURCES,
  PROFILE_EPOCH,
  PROGRESSIVE_KNOBS,
  NEW_TAB_SEARCH,
  NEW_TAB_SITES,
  NOT_SATIRE,
  READER_VIEW,
  READING_SIZE,
  HOME_REGION,
  REGIONAL_OUTLETS,
  RETIRED_PROFILE_KEYS,
  SATIRE_SOURCES,
  SAVED_STORIES,
  SETUP_STATE,
  SHARED_POSTS_CHOICE,
  SIMPLE_MODE,
  STORY_LANGUAGES,
  TOPIC_SPLITS,
  TOPIC_TREE,
  UI_LOCALE,
  WEATHER_PLACE,
} from "../platform/storage/keys.js";
import { getConfig } from "../config/Config.js";
import { AUTO_LOCALE } from "../lang/locale.js";
import { isOutletIdList } from "./OutletListStore.js";
import { isAppearance } from "./AppearanceStore.js";
import { isSavedList } from "./SavedStore.js";
import { isLanguageList } from "./StoryLanguageStore.js";
import { isSharedPosts } from "./SharedPostsStore.js";
import { isReadingSize } from "../startpage/StartPagePrefs.js";
import { isWeatherPlace } from "../startpage/weather/weather.js";
import { isHomeRegion } from "../region/region.js";
import { APP_VERSION } from "./version.js";
import { createLogger } from "../util/log.js";
import { MAX_TIMER_MS } from "../util/timer.js";
import type { TopicNode, TopicTree } from "../domain/taxonomy.js";

const log = createLogger("profile-transfer");

/**
 * Identifies a saved profile file as ours. A coordination identifier like a
 * storage key, not a tunable (AGENTS.md Rule 1 covers parameters): changing it
 * makes every file saved so far unloadable.
 */
export const PROFILE_APP_ID = "fedi-news-dashboard";
/**
 * Version of the file *envelope* (the fields below). The entries inside carry
 * their own storage revisions; bump this only when the envelope changes. A
 * build refuses files with a newer format (and anything that isn't a positive
 * integer); there is no migration (AGENTS.md Rule 4).
 */
export const PROFILE_FORMAT_VERSION = 1;

/**
 * `profile.json` — what "Save my settings to a file" writes:
 *
 * ```json
 * { "app": "fedi-news-dashboard", "format": 1,
 *   "exportedAt": "2026-12-25T10:00:00.000Z", "appVersion": "0.9.9",
 *   "entries": { "topics:tree": { "rev": 3, "value": { … } }, … } }
 * ```
 *
 * `entries` holds PROFILE-tier values with the storage revision they were
 * written with. Secrets (token, client credentials) and cache never appear.
 */
export interface ProfileFile {
  app: typeof PROFILE_APP_ID;
  format: number;
  exportedAt: string;
  appVersion: string;
  entries: Record<string, Versioned<unknown>>;
}

/** The parts of a profile, as the confirmation and messages name them. */
export type ProfilePart = "interests" | "blockedSites" | "saved" | "settings" | "language";

/**
 * Why a file was refused. Nothing in storage has been touched when one of
 * these is reported — validation finishes before anything is cleared.
 */
export type ProfileProblem =
  | "tooLarge" // over `profileTransfer.maxFileBytes`
  | "notJson" // not parseable as JSON
  | "notProfile" // valid JSON, but not one of our profile files
  | "newerFormat" // saved by a newer build with a newer envelope
  | "damaged" // our file, but an unknown key or a malformed value
  | "nothingUsable"; // every entry has a revision this build doesn't use

/** A fully validated file, ready to apply. */
export interface ImportPlan {
  exportedAt: string;
  appVersion: string;
  /** Entries to write (current revision, value checked). */
  entries: Map<string, Versioned<unknown>>;
  /** Parts present in `entries`, in display order. */
  parts: ProfilePart[];
  /** Parts left out because the file has them in another revision (no migration). */
  skipped: ProfilePart[];
  /** The keys behind `skipped`: what the device has under them now stays. */
  skippedKeys: string[];
  /** Blocked-outlet count in the file (for the confirmation text). */
  blockedCount: number;
}

export type ParseResult = { ok: true; plan: ImportPlan } | { ok: false; problem: ProfileProblem };

interface TransferRule {
  rev: number;
  part: ProfilePart;
  /** Strict shape/range check of an entry's value; a hostile file must not get past it. */
  valid: (value: unknown) => boolean;
  /** Rebuild a valid value from its known fields only, before it is stored. */
  clean?: (value: unknown) => unknown;
}

/** Display order of the parts. */
const PART_ORDER: ProfilePart[] = ["interests", "blockedSites", "saved", "settings", "language"];

/**
 * The portable PROFILE keys, with the revision this build expects and a value
 * check. Only these are exported, and a file may contain nothing else.
 */
function transferRules(): Map<string, TransferRule> {
  return new Map<string, TransferRule>([
    [TOPIC_TREE.key, { rev: TOPIC_TREE.rev, part: "interests", valid: validTopicTree, clean: cleanTopicTree }],
    [TOPIC_SPLITS.key, { rev: TOPIC_SPLITS.rev, part: "interests", valid: validTopicSplits }],
    [BLOCKED_OUTLETS.key, { rev: BLOCKED_OUTLETS.rev, part: "blockedSites", valid: validHostList, clean: (v) => [...new Set(v as string[])] }],
    [FEED_KNOBS.key, { rev: FEED_KNOBS.rev, part: "settings", valid: validFeedKnobs }],
    [PROGRESSIVE_KNOBS.key, { rev: PROGRESSIVE_KNOBS.rev, part: "settings", valid: validProgressiveKnobs }],
    [BACKGROUND_REFRESH.key, { rev: BACKGROUND_REFRESH.rev, part: "settings", valid: isBoolean }],
    [PRIMARY_SOURCES.key, { rev: PRIMARY_SOURCES.rev, part: "settings", valid: isOutletIdList }],
    [REGIONAL_OUTLETS.key, { rev: REGIONAL_OUTLETS.rev, part: "settings", valid: isOutletIdList }],
    [SATIRE_SOURCES.key, { rev: SATIRE_SOURCES.rev, part: "settings", valid: isOutletIdList }],
    [NOT_SATIRE.key, { rev: NOT_SATIRE.rev, part: "settings", valid: isOutletIdList }],
    [WEATHER_PLACE.key, { rev: WEATHER_PLACE.rev, part: "settings", valid: isWeatherPlace }],
    [HOME_REGION.key, { rev: HOME_REGION.rev, part: "settings", valid: isHomeRegion }],
    [READER_VIEW.key, { rev: READER_VIEW.rev, part: "settings", valid: isBoolean }],
    [READING_SIZE.key, { rev: READING_SIZE.rev, part: "settings", valid: isReadingSize }],
    [SIMPLE_MODE.key, { rev: SIMPLE_MODE.rev, part: "settings", valid: isBoolean }],
    [NEW_TAB_SEARCH.key, { rev: NEW_TAB_SEARCH.rev, part: "settings", valid: isBoolean }],
    [NEW_TAB_SITES.key, { rev: NEW_TAB_SITES.rev, part: "settings", valid: isBoolean }],
    [SAVED_STORIES.key, { rev: SAVED_STORIES.rev, part: "saved", valid: isSavedList }],
    [STORY_LANGUAGES.key, { rev: STORY_LANGUAGES.rev, part: "settings", valid: isLanguageList }],
    [SHARED_POSTS_CHOICE.key, { rev: SHARED_POSTS_CHOICE.rev, part: "settings", valid: isSharedPosts }],
    [APPEARANCE.key, { rev: APPEARANCE.rev, part: "settings", valid: isAppearance }],
    [UI_LOCALE.key, { rev: UI_LOCALE.rev, part: "language", valid: validLocale }],
  ]);
}

/**
 * PROFILE keys that belong to the signed-in account (or this device's setup)
 * rather than to the person: never exported, and kept as they are when a file
 * is loaded (the file may come from another account, where e.g. a list id means
 * nothing).
 */
export const ACCOUNT_BOUND_KEYS: readonly string[] = [FEED_SOURCE.key, SETUP_STATE.key, HASHTAG_FOLLOW.key, EXPLAIN_RANKING.key];

/** Delete what features that are gone have left in PROFILE: nobody would see it any more, nor could take it back. */
export async function forgetRetired(storage: StorageFacade): Promise<void> {
  const left = (await storage.list("PROFILE")).filter((key) => RETIRED_PROFILE_KEYS.includes(key));
  for (const key of left) await storage.delete("PROFILE", key);
}

/** Every PROFILE key this build knows (portable, account-bound, the storage's own epoch), for the registry test. */
export function knownProfileKeys(): string[] {
  return [...transferRules().keys(), ...ACCOUNT_BOUND_KEYS, PROFILE_EPOCH.key];
}

/**
 * Saving the portable profile to a file and loading one back. Pure policy over
 * `StorageFacade.exportProfile` / `importProfile`: which keys travel, which
 * revisions count, how strictly a file is checked. The UI (file picking,
 * confirmation) and the reload/broadcast after a load live in the caller.
 */
export class ProfileTransfer {
  constructor(private readonly storage: StorageFacade) {}

  /** Build the file: the portable entries whose stored revision is current. */
  async exportFile(now: Date = new Date()): Promise<{ fileName: string; text: string }> {
    const rules = transferRules();
    const raw = await this.storage.exportProfile([...rules.keys()]);
    const entries: Record<string, Versioned<unknown>> = {};
    for (const [key, entry] of raw) {
      // A stale revision would be cleared on its next read anyway — don't ship it.
      if (entry.rev === rules.get(key)?.rev) entries[key] = entry;
    }
    const file: ProfileFile = {
      app: PROFILE_APP_ID,
      format: PROFILE_FORMAT_VERSION,
      exportedAt: now.toISOString(),
      appVersion: APP_VERSION,
      entries,
    };
    const pad = (n: number): string => String(n).padStart(2, "0");
    // The user's own day, not UTC's: a file saved at 00:30 in Berlin is today's.
    const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const fileName = getConfig().profileTransfer.fileName.replace("{date}", date);
    log.info("profile exported", { keys: Object.keys(entries) });
    return { fileName, text: JSON.stringify(file, null, 2) };
  }

  /**
   * Check a file's text completely, without touching storage. Refuses anything
   * malformed; entries in a revision this build doesn't use are skipped (and
   * reported in `plan.skipped`), never migrated.
   */
  parse(text: string): ParseResult {
    if (byteLength(text) > getConfig().profileTransfer.maxFileBytes) return fail("tooLarge");
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return fail("notJson");
    }
    if (!isPlainObject(data) || data["app"] !== PROFILE_APP_ID) return fail("notProfile");
    const format = data["format"];
    if (typeof format !== "number" || !Number.isInteger(format) || format < 1) return fail("notProfile");
    if (format > PROFILE_FORMAT_VERSION) return fail("newerFormat");
    const { exportedAt, appVersion, entries } = data;
    if (typeof exportedAt !== "string" || Number.isNaN(Date.parse(exportedAt))) return fail("damaged");
    if (typeof appVersion !== "string") return fail("damaged");
    if (!isPlainObject(entries)) return fail("damaged");

    const rules = transferRules();
    const accepted = new Map<string, Versioned<unknown>>();
    const parts = new Set<ProfilePart>();
    const skipped = new Set<ProfilePart>();
    const skippedKeys: string[] = [];
    for (const key of Object.keys(entries)) {
      if (RETIRED_PROFILE_KEYS.includes(key)) continue; // of a feature that is gone
      const rule = rules.get(key);
      if (!rule) return fail("damaged"); // unknown or account-bound key: not from us
      const entry = entries[key];
      if (!isPlainObject(entry) || !("value" in entry)) return fail("damaged");
      const rev = entry["rev"];
      if (typeof rev !== "number" || !Number.isInteger(rev)) return fail("damaged");
      if (rev !== rule.rev) {
        skipped.add(rule.part);
        skippedKeys.push(key);
        continue;
      }
      if (!rule.valid(entry["value"])) return fail("damaged");
      const value = entry["value"];
      accepted.set(key, { rev, value: rule.clean ? rule.clean(value) : value });
      parts.add(rule.part);
    }
    if (accepted.size === 0) return fail(skipped.size > 0 ? "nothingUsable" : "damaged");
    const blocked = accepted.get(BLOCKED_OUTLETS.key)?.value;
    const plan: ImportPlan = {
      exportedAt,
      appVersion,
      entries: accepted,
      parts: PART_ORDER.filter((p) => parts.has(p)),
      // A part with one current and one stale key (settings) still counts as skipped.
      skipped: PART_ORDER.filter((p) => skipped.has(p)),
      skippedKeys,
      blockedCount: Array.isArray(blocked) ? blocked.length : 0,
    };
    return { ok: true, plan };
  }

  /**
   * Replace the profile with a validated plan's entries, all or nothing (on
   * failure the old profile is untouched and the error rethrown). Account-bound
   * keys stay, and so does what the file only has in another revision — wiping
   * the interests here because the file's can't be read would help nobody.
   * Anything else the file doesn't have goes back to its default. Afterwards no
   * page that read the old profile — this one included — can write to the new
   * one (`StorageFacade`, "Profile epochs"); the caller reloads.
   */
  async apply(plan: ImportPlan): Promise<void> {
    await this.storage.importProfile(plan.entries, [...ACCOUNT_BOUND_KEYS, ...plan.skippedKeys]);
    log.info("profile imported", { keys: [...plan.entries.keys()], skipped: plan.skipped });
  }
}

function fail(problem: ProfileProblem): ParseResult {
  log.warn("profile file refused", { problem });
  return { ok: false, problem };
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isBoolean(v: unknown): v is boolean {
  return typeof v === "boolean";
}

/**
 * An id that reads (or, for `__proto__`, replaces) a built-in of every plain
 * object. `TagNormalizer` never makes one a topic, so our files never hold one.
 */
function isBuiltInKey(id: string): boolean {
  return id in Object.prototype;
}

/** Host names exactly as `domainOf()` yields them — no paths, ports or markup. */
function validHostList(v: unknown): boolean {
  return Array.isArray(v) && v.every((s) => typeof s === "string" && isHostName(s));
}

function isHostName(s: string): boolean {
  try {
    return s !== "" && new URL(`https://${s}`).hostname === s;
  } catch {
    return false;
  }
}

function validTopicTree(v: unknown): boolean {
  if (!isPlainObject(v)) return false;
  for (const [id, node] of Object.entries(v)) {
    if (!id || isBuiltInKey(id) || !isPlainObject(node)) return false;
    if (node["id"] !== id || typeof node["label"] !== "string") return false;
    if (!Array.isArray(node["parents"]) || !node["parents"].every((p) => typeof p === "string")) return false;
    if (!Array.isArray(node["children"]) || !node["children"].every((c) => typeof c === "string")) return false;
    const { df, interest, locked } = node;
    if (!isFiniteNumber(df) || df < 0) return false;
    if (!isFiniteNumber(interest) || interest < -1 || interest > 1) return false;
    if (!isBoolean(locked)) return false;
  }
  return true;
}

/** Spelling keys → ids of the topics each was taken out of. */
function validTopicSplits(v: unknown): boolean {
  return (
    isPlainObject(v) &&
    Object.entries(v).every(
      ([key, ids]) =>
        key !== "" && !isBuiltInKey(key) && Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === "string" && id !== ""),
    )
  );
}

/**
 * The tree with only the fields a node has. Its links must form a proper forest
 * (the hierarchy only ever builds one: a single, existing parent that lists the
 * child, no cycles); if they don't, they are dropped and every topic stands on
 * its own until the next refresh regroups them — affinities and locks, the part
 * that is the user's, are kept.
 */
function cleanTopicTree(v: unknown): TopicTree {
  const tree = v as TopicTree;
  const keepLinks = isForest(tree);
  const out: TopicTree = {};
  for (const { id, label, parents, children, df, interest, locked } of Object.values(tree)) {
    const node: TopicNode = { id, label, parents: [], children: [], df, interest, locked };
    if (keepLinks) Object.assign(node, { parents, children });
    out[id] = node;
  }
  return out;
}

function isForest(tree: TopicTree): boolean {
  const { maxTopicDepth } = getConfig().profileTransfer;
  const node = (id: string): TopicNode | undefined => (Object.hasOwn(tree, id) ? tree[id] : undefined);
  // Walk down from the roots: a child must name its parent, and be reached once.
  const reached = new Set<string>();
  let level = Object.values(tree).filter((n) => n.parents.length === 0);
  for (let depth = 1; level.length > 0; depth++) {
    if (depth > maxTopicDepth) return false;
    const next: TopicNode[] = [];
    for (const parent of level) {
      reached.add(parent.id);
      for (const id of parent.children) {
        const child = node(id);
        if (!child || child.parents.length !== 1 || child.parents[0] !== parent.id) return false;
        next.push(child);
      }
      if (new Set(parent.children).size !== parent.children.length) return false;
    }
    level = next;
  }
  // Anything not reached hangs below a missing topic, or in a circle.
  return reached.size === Object.keys(tree).length;
}

/** Only known knob names, each a finite number ≥ 0. */
function validFeedKnobs(v: unknown): boolean {
  if (!isPlainObject(v)) return false;
  const known = Object.keys(getConfig().feed);
  return Object.entries(v).every(([k, n]) => known.includes(k) && isFiniteNumber(n) && n >= 0);
}

/** Only the persisted knobs, within the same bounds `SettingsStore` clamps to. */
function validProgressiveKnobs(v: unknown): boolean {
  if (!isPlainObject(v)) return false;
  const { REFRESH_INTERVAL_MIN_MS } = getConfig().progressive;
  for (const [k, n] of Object.entries(v)) {
    if (!isFiniteNumber(n)) return false;
    if (k === "REFRESH_INTERVAL_MS") {
      if (n !== 0 && (n < REFRESH_INTERVAL_MIN_MS || n > MAX_TIMER_MS)) return false;
    } else {
      return false;
    }
  }
  return true;
}

function validLocale(v: unknown): boolean {
  return v === AUTO_LOCALE || (typeof v === "string" && getConfig().i18n.supportedLocales.includes(v));
}

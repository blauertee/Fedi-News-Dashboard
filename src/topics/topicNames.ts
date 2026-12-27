import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { SUBJECT_ROOTS, type TopicId } from "../domain/taxonomy.js";
import { getLocale } from "../lang/Strings.js";
import { createLogger } from "../util/log.js";
import { openTopicLinker } from "./TopicLinker.js";

const log = createLogger("topic-names");

/** CACHE: how the topics in use are called. Written with every rebuild of the topics. Rev 2: by today's dictionary, every root among them. */
const NAMES = { key: "topicNames", rev: 2 } as const;

/**
 * A topic's name per language, or one for all (`any`) when nobody translated it.
 * Kept in every language, because the page that shows a name and the background
 * page that writes it needn't have the same one loaded.
 */
export type TopicNames = Record<TopicId, { any?: string } & Partial<Record<string, string>>>;

let names: TopicNames = {};

/** Read the names once, so that `topicLabel` can answer synchronously. Safe to skip: ids are readable. */
export async function loadTopicNames(storage: StorageFacade): Promise<void> {
  try {
    names = (await storage.get<TopicNames>("CACHE", NAMES.key, NAMES.rev)) ?? names;
  } catch (err) {
    log.warn("topic names unavailable", { err: String(err) });
  }
}

export async function saveTopicNames(storage: StorageFacade, next: TopicNames): Promise<void> {
  if (JSON.stringify(next) === JSON.stringify(names)) return;
  names = next;
  await storage.set("CACHE", NAMES.key, next, NAMES.rev);
}

/** A topic's name in the interface language: "Künstliche Intelligenz" / "AI" for one and the same topic. */
export function topicLabel(id: TopicId): string {
  return id ? (nameIn(names, id) ?? labelFromId(id)) : "";
}

/** …if `among` has it. */
export function nameIn(among: TopicNames, id: TopicId): string | undefined {
  const known = Object.hasOwn(among, id) ? among[id]! : undefined;
  return known?.[getLocale().slice(0, 2)] ?? known?.any ?? known?.["en"] ?? known?.["de"];
}

/**
 * What the subjects are called that can be sections of the page, in every language. Kept with each edition
 * (`ui/editionPage`), so that whatever draws one has them without reading the dictionary, and a
 * past one still has the name of a section there no longer is. Right after an update nothing is
 * stored yet: then the shipped dictionary is asked.
 */
export async function subjectNames(storage: StorageFacade): Promise<TopicNames> {
  const known = SUBJECT_ROOTS.every((id) => Object.hasOwn(names, id));
  const linker = known ? null : await openTopicLinker(storage);
  return Object.fromEntries(SUBJECT_ROOTS.flatMap((id) => {
    const own = linker?.entity(id)?.names ?? names[id];
    return own ? [[id, { ...own }]] : [];
  }));
}

/** `Bundesrat (Deutschland)` → Bundesrat, `sicherheitslucken` → Sicherheitslucken, `socialDemocrats` → Social Democrats. */
function labelFromId(id: TopicId): string {
  if (/^[^\p{Ll}]|\s/u.test(id)) return id.replace(/\s*\([^)]*\)$/, "");
  const spaced = id.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

import type { TopicId } from "../domain/taxonomy.js";
import { foldKey, shorterForms, tagText, umlautKey, unwrap } from "./tagText.js";
import { atOnce, inSlices, type Steps } from "../util/breath.js";

/** What a topic is, as far as anybody knows. */
export type TopicKind = "subject" | "person" | "place" | "org" | "event" | "work" | "product";

/** The kinds as the dictionary file writes them. */
export const KIND_LETTERS: Readonly<Record<string, TopicKind>> = {
  s: "subject",
  h: "person",
  l: "place",
  o: "org",
  e: "event",
  w: "work",
  p: "product",
};

/** A concept the world has a name for in more than one language. */
export interface TopicEntity {
  id: TopicId;
  /** Its Wikidata item (`Q11660`). */
  qid: string;
  kind: TopicKind;
  /** The broader topic it belongs to; null when none is certain. */
  parent: TopicId | null;
  /** How news sites call it, per language. Never empty. */
  names: Partial<Record<string, string>>;
  /** Too general a word to be read out of a headline ("Mensch"); as a tag it counts. */
  general?: true;
}

/** "This spelling is ambiguous in that language": not the same as not knowing it. */
const OPEN = null;

/**
 * The shipped topic dictionary (`public/topics/topics.txt`, built by
 * `scripts/dev/topics/build.mjs`): some thousand concepts news sites tag their
 * stories with, each with its spellings in German and English and a broader
 * topic. It answers without a request, and it is where "Klimawandel" and
 * "climate change" meet. See docs/TOPICS.md §3.2.
 *
 * Format: one concept a line, tab-separated — id, Wikidata number, kind
 * (`KIND_LETTERS`), broader id, German name, English name (empty = the same),
 * then the keys of its spellings: valid in both languages, German, English,
 * other languages. `!` lines list keys that are ambiguous in a language, `#`
 * lines are comments.
 *
 * For reading headlines (`TopicSpotter`): a `-` after the kind marks a concept too
 * general for that, a `~` before a key one that only counts as a tag, and the `+`
 * lines hold the adjectives of countries (`russisch=Russland`).
 */
export class EntityIndex {
  private readonly byId = new Map<TopicId, TopicEntity>();
  private readonly byNumber = new Map<string, TopicEntity>();
  private readonly byKey: Record<string, Map<string, TopicEntity | typeof OPEN>> = {
    de: new Map(),
    en: new Map(),
    other: new Map(),
  };
  /** Per language: keys that mean their concept as a tag, but not in a sentence. */
  private readonly tagOnly: Record<string, Set<string>> = { de: new Set(), en: new Set() };
  private readonly adjectives: Record<string, Map<string, TopicId>> = { de: new Map(), en: new Map() };

  static parse(text: string): EntityIndex {
    return atOnce(EntityIndex.parsing(text));
  }

  /** …with a pause possible after every line. */
  static *parsing(text: string): Steps<EntityIndex> {
    const index = new EntityIndex();
    const { de, en, other } = index.byKey as Record<"de" | "en" | "other", Map<string, TopicEntity | typeof OPEN>>;
    for (const line of text.split("\n")) {
      yield;
      if (!line || line[0] === "#") continue;
      const f = line.split("\t");
      if (f[0] === "!") {
        for (const key of (f[2] ?? "").split(",")) if (key) index.byKey[f[1]!]?.set(key, OPEN);
        continue;
      }
      if (f[0] === "+") {
        for (const pair of (f[2] ?? "").split(",")) {
          const [word, id] = pair.split("=");
          if (word && id) index.adjectives[f[1]!]?.set(word, id);
        }
        continue;
      }
      const [id, qid, kind, parent, nameDe, nameEn, both, onlyDe, onlyEn, rest] = f;
      if (!id || !qid) continue;
      const names: TopicEntity["names"] = {};
      if (nameDe) names["de"] = nameDe;
      if (nameEn || nameDe) names["en"] = nameEn || nameDe!;
      const entity: TopicEntity = {
        id,
        qid: `Q${qid}`,
        kind: KIND_LETTERS[kind?.[0] ?? ""] ?? "subject",
        parent: parent || null,
        names,
        ...(kind?.[1] === "-" ? { general: true as const } : {}),
      };
      index.byId.set(id, entity);
      index.byNumber.set(entity.qid, entity);
      const add = (map: Map<string, TopicEntity | typeof OPEN>, keys: string | undefined, tagOnly?: Set<string>): void => {
        for (const k of (keys ?? "").split(",")) {
          const key = k[0] === "~" ? k.slice(1) : k;
          if (key) map.set(key, entity);
          if (key !== k) tagOnly?.add(key);
        }
      };
      add(de, both, index.tagOnly["de"]);
      add(en, both, index.tagOnly["en"]);
      add(de, onlyDe, index.tagOnly["de"]);
      add(en, onlyEn, index.tagOnly["en"]);
      add(other, rest);
    }
    return index;
  }

  get size(): number {
    return this.byId.size;
  }

  get(id: TopicId): TopicEntity | undefined {
    return this.byId.get(id);
  }

  byQid(qid: string): TopicEntity | undefined {
    return this.byNumber.get(qid);
  }

  entities(): IterableIterator<TopicEntity> {
    return this.byId.values();
  }

  /**
   * The concept a key names in a sentence of `language` ("de", "en"): exactly this
   * spelling. Null when it is ambiguous there or only good as a tag, undefined when unknown.
   */
  inText(key: string, language: string): TopicEntity | null | undefined {
    return this.tagOnly[language]?.has(key) ? OPEN : this.byKey[language]?.get(key);
  }

  /** The country an adjective belongs to ("russisch", "israeli"). */
  byAdjective(key: string, language: string): TopicEntity | undefined {
    return this.byId.get(this.adjectives[language]?.get(key) ?? "");
  }

  /**
   * The concept a tag means in `language` (null = not known), or undefined. A
   * spelling that is ambiguous in its own language stays unresolved, even if
   * another language is sure ("Rat" is a council or advice, never a rat).
   */
  find(tag: string, language: string | null): TopicEntity | undefined {
    const text = tagText(tag);
    for (const key of new Set([foldKey(text), foldKey(unwrap(text))])) {
      const hit = this.lookUp(key, language);
      if (hit !== undefined) return hit ?? undefined;
    }
    return undefined;
  }

  /** `find` for a key: the entity, null when it is known to be ambiguous, undefined when unknown. */
  private lookUp(key: string, language: string | null): TopicEntity | null | undefined {
    const exact = this.exact(key, language);
    if (exact !== undefined) return exact;
    const plain = umlautKey(key);
    const umlaut = plain ? this.exact(plain, language) : undefined;
    if (umlaut) return umlaut;
    for (const short of shorterForms(key, language)) {
      const hit = this.exact(short, language);
      if (hit) return hit;
    }
    return undefined;
  }

  private exact(key: string, language: string | null): TopicEntity | null | undefined {
    const de = this.byKey["de"]!.get(key);
    const en = this.byKey["en"]!.get(key);
    if (language === "de") return de !== undefined ? de : en;
    if (language === "en") return en !== undefined ? en : de;
    const own = this.byKey["other"]!.get(key);
    if (language !== null && own !== undefined) return own;
    // Language unknown: only what German and English agree on, or just one of them knows.
    if (de !== undefined && en !== undefined) return de === en ? de : null;
    return de ?? en ?? own ?? (de === null || en === null ? null : undefined);
  }
}

/** Where the dictionary lies: beside the page, or (single-file build) in the page. Read in slices, as it takes a slow computer a while. */
export async function loadEntityIndex(url: string, sliceMs: number): Promise<EntityIndex> {
  const injected = (globalThis as Record<string, unknown>)["__APP_TOPICS__"];
  if (typeof injected === "string") return inSlices(EntityIndex.parsing(injected), sliceMs);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`topic dictionary: HTTP ${res.status}`);
  return inSlices(EntityIndex.parsing(await res.text()), sliceMs);
}

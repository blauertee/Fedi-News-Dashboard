import { rubricOf, type NearMark, type NewsItem } from "../domain/models.js";
import type { EntityIndex, TopicEntity } from "../topics/EntityIndex.js";
import { countryOfLabel, scanNames, withoutS } from "../topics/placeNames.js";
import { foldKey, umlautKey } from "../topics/tagText.js";
import { foldLabel, pathLabels } from "../pipeline/stages/SectionClassifier.js";
import { siteOf } from "../sources/sourceKind.js";
import { getConfig } from "../config/Config.js";
import type { Gazetteer } from "./region.js";

/**
 * Whether a story is from the user's region (docs/ARCHITECTURE.md, "The user's region"). Pure
 * functions of the story's words, address and tags, the region's places (`Gazetteer`) and the
 * topic dictionary; nobody wrote down a list of places.
 *
 * Most names of places mean something else, too: "Mitte", "Wald", "Buch" are districts of towns,
 * and half of all villages are surnames. So `nearMark` only notes what a story names and how sure
 * that is, and `regionalStories` decides with what is known about its outlet.
 */

/** A place a text names. */
interface Named {
  item: number;
  /** As the text has it. */
  spelling: string;
  /** It may well mean something else. */
  doubtful: boolean;
}

/** The names of a region, ready to be looked for. */
export class RegionPlaces {
  private readonly byKey = new Map<string, { item: number; doubtful: boolean }>();
  private readonly items = new Set<string>();
  private readonly region: string;

  constructor(
    { region, names }: Gazetteer,
    private readonly dictionary: EntityIndex,
  ) {
    this.region = `Q${region}`;
    const { minKeyChars } = getConfig().region.matching;
    const add = (name: string, item: number, doubtful: boolean): void => {
      const key = strictKey(name);
      if (key.length < minKeyChars) return;
      const had = this.byKey.get(key);
      if (!had || (had.doubtful && !doubtful)) this.byKey.set(key, { item, doubtful });
    };
    this.items.add(this.region);
    for (const [name, item, doubtful] of names) {
      this.items.add(`Q${item}`);
      add(name, item, item !== region && doubtful === 1);
      // "Frankfurt am Main", "Halle (Saale)": called by the first part, but not only this one is.
      const short = name.replace(/[,(].*$/, "").replace(/\s+\p{Ll}.*$/u, "").trim();
      if (short !== name) add(short, item, true);
    }
  }

  /** What Wikipedia's readers mean by a word goes before what a village is called: null, it is something else. */
  private lookUp(spelling: string, languages: readonly string[]): { item: number; doubtful: boolean } | null | undefined {
    for (const language of languages) {
      const known = this.dictionary.inText(foldKey(spelling), language);
      if (known === null) break; // ambiguous here, whatever it means in the other language
      if (known) return this.has(known) ? { item: Number(known.qid.slice(1)), doubtful: false } : known.kind === "place" ? null : undefined;
    }
    const own = this.byKey.get(strictKey(spelling));
    const isOpen = languages.some((l) => this.dictionary.inText(foldKey(spelling), l) === null);
    return own && isOpen && `Q${own.item}` !== this.region ? { ...own, doubtful: true } : own;
  }

  /** Whether a topic of the dictionary is the region, one of its places, or filed below one. */
  has(entity: TopicEntity): boolean {
    const seen = new Set<string>();
    for (let at: TopicEntity | undefined = entity; at && !seen.has(at.id); at = at.parent ? this.dictionary.get(at.parent) : undefined) {
      if (this.items.has(at.qid)) return true;
      seen.add(at.id);
    }
    return false;
  }

  /** The places of the region a text names. */
  namedIn(text: string, language: string | null): Named[] {
    const languages = language === "en" ? ["en", "de"] : ["de", "en"];
    return scanNames(text, getConfig().topics.places.maxNameWords, ({ spelling, words, hyphen }) => {
      const own = this.lookUp(spelling, languages);
      const genitive = own || withoutS(foldKey(spelling)) === null ? undefined : this.lookUp(spelling.slice(0, -1), languages);
      const found = own ?? genitive;
      if (found) return { item: found.item, spelling, // "Breitscheidplatz-Anschlag" is about the square; a village before a hyphen may be half of another name.
        doubtful: found.doubtful || (hyphen && !this.isKnown(found.item)) };
      const theirs = words === 1 && language !== "en" ? this.ofPeople(spelling, languages) : undefined;
      if (theirs) return { ...theirs, spelling, doubtful: theirs.doubtful || hyphen };
      // Another place's name goes as a whole: "Sachsen-Anhalt" isn't Sachsen, nor is "Sachsen-Anhalts".
      return own === null || genitive === null ? null : undefined;
    }).map((h) => h.value);
  }

  /** Whether the dictionary has the place: everybody means it by its name. */
  isKnown(item: number): boolean {
    return this.dictionary.byQid(`Q${item}`) !== undefined;
  }

  /** German: "Leipziger Stadtrat", "Bremer Hafen". */
  private ofPeople(spelling: string, languages: readonly string[]): { item: number; doubtful: boolean } | undefined {
    const { minKeyChars } = getConfig().region.matching;
    if (!/er$/.test(spelling) || spelling.length < minKeyChars + 2) return undefined;
    for (const base of [spelling.slice(0, -2), spelling.slice(0, -1), `${spelling.slice(0, -2)}en`]) {
      const place = this.lookUp(base, languages);
      // Only towns everybody knows are sure: "Süßer" is no one from Süßen.
      if (place) return { item: place.item, doubtful: place.doubtful || !this.isKnown(place.item) };
    }
    return undefined;
  }

  /** Whether a label names a place that isn't in the region ("/regional/brandenburg/"). */
  isElsewhere(label: string, language: string | null): boolean {
    const text = label.replace(/[-_]+/g, " ").trim();
    return !this.labelled(label, language) && countryOfLabel(this.dictionary, text, language) !== null;
  }

  /** The place a label names as a whole: a folder of the address, a tag. */
  labelled(label: string, language: string | null): Named | undefined {
    const text = label.replace(/[-_]+/g, " ").trim();
    const known = this.dictionary.find(text, language);
    if (known) return this.has(known) ? { item: Number(known.qid.slice(1)), spelling: label, doubtful: false } : undefined;
    const own = this.byKey.get(strictKey(text)) ?? this.byKey.get(strictKey(umlautKey(text) ?? ""));
    return own ? { ...own, spelling: label } : undefined;
  }
}

/** Letters only, umlauts written out: "Wört" is no "Wort". */
function strictKey(text: string): string {
  return foldLabel(text).replace(/-/g, "");
}

type Text = Pick<NewsItem, "canonicalUrl" | "title" | "description" | "tags" | "lang">;

/** What a story says of the region: which place it names and where, and whether its page calls it local. Undefined: nothing. */
export function nearMark(item: Text, places: RegionPlaces, stamp: string): NearMark {
  const language = item.lang ?? null;
  const { localLabels } = getConfig().pipeline.sectionClassifier;
  const locals = new Set(localLabels.map(foldLabel));
  const folders = pathLabels(item.canonicalUrl);
  const local = [...item.tags, ...folders].some((l) => locals.has(foldLabel(l)));
  const elsewhere = folders.some((f) => !locals.has(foldLabel(f)) && places.isElsewhere(f, language));
  const folder = folders.map((f) => places.labelled(f, language)).find(Boolean);
  const inTitle = places.namedIn(item.title, language);
  const inTeaser = places.namedIn(item.description, language);
  const told = [...inTitle, ...inTeaser].some((n) => !n.doubtful || n.item === folder?.item);
  const mark: NearMark = { stamp, ...(local ? { local: true as const } : {}), ...(elsewhere ? { elsewhere: true as const } : {}), ...(told ? { told: true as const } : {}) };
  const tagged = item.tags.flatMap((t) => places.labelled(t, language) ?? []);
  const said = (by: NearMark["by"], n: Named, isBacked = false): NearMark => {
    const how = isBacked || (!n.doubtful && by !== "tags") ? { sure: true as const } : {};
    return { ...mark, by: by!, place: n.spelling, ...how, ...(places.isKnown(n.item) ? { name: "known" as const } : n.doubtful ? {} : { name: "unique" as const }) };
  };
  /** Another place of the region among the tags. */
  const isBacked = (n: Named): boolean => tagged.some((t) => t.item !== n.item && !t.doubtful);

  const clear = inTitle.find((n) => !n.doubtful);
  if (clear) return said("title", clear);
  if (folder) return said("address", folder, isBacked(folder));
  // Doubtful alone; not beside another sign of the region.
  const [maybe] = inTitle;
  if (maybe) return said("title", maybe, isBacked(maybe));
  // Tags name whatever a story mentions, the capital above all: two places, or one the teaser names, too.
  const certain = tagged.filter((t) => !t.doubtful);
  const twice = certain.find((t) => inTeaser.some((n) => n.item === t.item)) ?? (new Set(certain.map((t) => t.item)).size > 1 ? certain[0] : undefined);
  if (twice) return said("tags", twice, true);
  return tagged[0] ? said("tags", tagged[0]) : mark;
}

/** Why a story counts as regional: the place, or that its outlet is from here. */
export type Regional = NonNullable<NewsItem["regional"]>;

/**
 * The stories of a pool that are from the region, by address. An outlet is from here if the
 * helper says so, or if its own local pages name the region's places often enough, and more often
 * than their addresses name others (tagesschau.de has a folder for every Land); then its local
 * pages count without a place in the headline ("New benches for the park"), and a doubtful name is
 * no longer doubtful.
 */
export function regionalStories(items: readonly NewsItem[], isCurrent: (stamp: string) => boolean, isMarked: (item: NewsItem) => boolean): Map<string, Regional> {
  const { homeMinStories, homeMinPlaces, uniquePlaceWeight, homeMinShare, homeOverOthers, ownSections } = getConfig().region.matching;
  const near = items.filter((i) => i.near !== undefined && isCurrent(i.near.stamp));
  const outlets = new Map<string, { local: number; here: number; known: number; places: Map<string, number>; elsewhere: number }>();
  for (const i of near) {
    if (!i.near!.local && i.near!.by !== "address") continue;
    const site = siteOf(i.outletDomain);
    const o = outlets.get(site) ?? { local: 0, here: 0, known: 0, places: new Map(), elsewhere: 0 };
    o.local += 1;
    if (i.near!.elsewhere) o.elsewhere += 1;
    else if (i.near!.place !== undefined) {
      o.here += 1;
      if (i.near!.name === "known") o.known += 1;
      o.places.set(foldKey(i.near!.place), i.near!.name === "unique" ? uniquePlaceWeight : 1);
    }
    outlets.set(site, o);
  }
  const fromHere = (i: NewsItem): boolean => {
    const o = outlets.get(siteOf(i.outletDomain));
    if (isMarked(i)) return true;
    if (!o) return false;
    // One village with a namesake in the next Land proves nothing, however often it is named; many different ones do.
    const places = [...o.places.values()].reduce((sum, n) => sum + n, 0);
    return (o.known >= homeMinStories || places >= homeMinPlaces) && o.here / o.local >= homeMinShare && o.here >= homeOverOthers * o.elsewhere;
  };
  const found = new Map<string, Regional>();
  for (const i of near) {
    const { place, by, sure, local, elsewhere, told } = i.near!;
    const filedOnly = told ? {} : { filedOnly: true as const };
    // What its publisher calls it. What only its topics lead to doesn't stand against a place it names.
    const section = i.filed?.by === "topics" || i.filed?.by === "words" ? undefined : i.filed?.section;
    const rubric = section && rubricOf(section);
    // A match is a match, whichever town it is in.
    if (rubric && ownSections.includes(rubric)) continue;
    const home = fromHere(i);
    // What its page files under "abroad" is about abroad, whoever met here for it.
    const isAbroad = section === "world" && !local && by !== "address";
    // A tag alone says little, even here: a paper tags half of what it prints with its own town.
    const isEnough = sure === true || (home && (by !== "tags" || local === true || !section));
    if (place !== undefined && by && !isAbroad && isEnough) found.set(i.canonicalUrl, { by, place, ...(by === "address" ? filedOnly : {}) });
    else if (home && !elsewhere && (local || (isMarked(i) && !section))) found.set(i.canonicalUrl, { by: "outlet", ...filedOnly });
  }
  return found;
}

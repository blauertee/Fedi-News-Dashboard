import type { Readout, ReadoutPart } from "../explain/readout.js";
import { getConfig } from "../config/Config.js";
import { format, getStrings } from "../lang/Strings.js";
import { button, el } from "./dom.js";
import { said, word } from "./termText.js";

/**
 * A story's key numbers on its picture (`explain/readout`), as one button to all the others.
 * Abbreviated on a small picture, in words on the large one; a screen reader hears the words
 * always, and also of those the picture has no room for: they wrap, and only so many lines show.
 */
export function readoutButton(readout: Readout, inWords: boolean, onClick: () => void): HTMLButtonElement {
  const s = getStrings().ranking;
  const open = button("readout", "", onClick);
  const box = el("span", "readout__box");
  if (readout.parts.length === 0) box.append(s.control);
  else {
    if (readout.isRecomputed) box.append(el("span", "readout__part", "≈"));
    box.append(...readout.parts.map((p) => partElement(p, inWords)));
  }
  open.append(box);
  open.setAttribute("aria-label", format(s.readout.label, { facts: readoutFacts(readout) }));
  open.setAttribute("aria-haspopup", "dialog");
  return open;
}

/** Everything in it, in words: "Wichtigkeit 1,51, Platz 1 von 68, …". */
export function readoutFacts({ parts, isRecomputed }: Readout): string {
  const s = getStrings().ranking;
  if (parts.length === 0) return s.gone;
  return [...(isRecomputed ? [s.readout.recomputed] : []), ...parts.map((p) => partText(p, true))].join(", ");
}

/** "W 1,51" — or "Wichtigkeit 1,51". A term nobody has words for goes by its key. */
export function partText(part: ReadoutPart, inWords: boolean): string {
  const [before, value, after] = pieces(part, inWords);
  return before + value + after;
}

/** The words before the value, the value, the words after it. */
function pieces({ key, with: saying, sign }: ReadoutPart, inWords: boolean): [string, string, string] {
  const { readout, terms } = getStrings().ranking;
  const { value } = saying;
  const own = (words: object): string | undefined => (words as Record<string, string | undefined>)[key];
  const plain = `${inWords ? word(terms, key) : key}${value === undefined ? "" : " {value}"}`;
  const text = (inWords ? own(readout.long) : own(readout.short)) ?? plain;
  const others = Object.fromEntries(Object.entries(saying).filter(([k]) => k !== "value").map(([k, v]) => [k, said(v)]));
  const [before = "", after] = format(text, others).split("{value}");
  if (after === undefined || value === undefined) return [before, "", ""];
  return [before, `${sign}${said(value, !inWords)}`, after];
}

function partElement(part: ReadoutPart, inWords: boolean): HTMLElement {
  const [before, value, after] = pieces(part, inWords);
  const e = el("span", "readout__part");
  e.dataset["part"] = part.key;
  e.append(before, ...(value ? [el("b", "", value), after] : []));
  return e;
}

/** What the abbreviations mean, in the order they are used; those that are words already need no telling. */
export function legendEntries(isRecomputed: boolean): string[] {
  const { legend } = getStrings().ranking.readout;
  const { small } = getConfig().explain.readout;
  const keys = small.flatMap(({ term, as }) => (as ?? (term === "measure" ? ["importance", "personal"] : (term.split(".")[1] ?? term))));
  const said = [...new Set(keys)].flatMap((k) => (legend as Record<string, string | undefined>)[k] ?? []);
  return [...said, ...(isRecomputed ? [legend.recomputed] : [])];
}

/**
 * The line above the stories that explains the read-outs, with the way to the table of all
 * stories. `null`: a past edition nothing was noted about; it says so instead.
 */
export function legendLine(isRecomputed: boolean | null, onTable: () => void): HTMLElement {
  const s = getStrings().ranking;
  const line = el("div", "legend");
  if (isRecomputed === null) {
    line.append(el("p", "", s.notRecordedPast));
    return line;
  }
  const list = el("ul", "legend__list");
  list.setAttribute("aria-label", s.readout.legendLabel);
  list.append(...legendEntries(isRecomputed).map((text) => el("li", "", text)));
  line.append(list, button("btn btn--text legend__table", s.table, onTable));
  return line;
}

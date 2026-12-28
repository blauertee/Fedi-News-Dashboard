import type { HomeRegion, RegionMatch } from "../region/region.js";
import type { PlacesState } from "../region/RegionService.js";
import { getConfig } from "../config/Config.js";
import { format, getStrings, plural } from "../lang/Strings.js";
import { button, el } from "./dom.js";
import { textField } from "./formParts.js";
import { createLogger } from "../util/log.js";
import type { PlaceGate } from "./placeGate.js";

const log = createLogger("region-ui");

export interface RegionActions {
  region(): Promise<HomeRegion | null>;
  /** Null: the user refused the browser's consent. Called straight from the click. */
  searchRegion(query: string): Promise<RegionMatch[] | null>;
  /** False: saved, but the names of its places aren't here yet. */
  chooseRegion(match: HomeRegion): Promise<boolean>;
  clearRegion(): Promise<void>;
  /** The browser's consent is missing: after a settings file was loaded, or withdrawn. */
  regionNeedsConsent(): Promise<boolean>;
  /** Whether the names of its places are here. */
  regionPlaces(): Promise<PlacesState | null>;
  /** Straight from the click. */
  allowRegion(): Promise<boolean>;
}

/**
 * The region the user is at home in: the one set now, a search by town or village, and what it
 * found, to be confirmed. Used in the settings and in the setup checklist. `suggested`: a town
 * known already — the weather's —, so that nobody has to type it twice.
 */
export function regionPicker(prefix: string, initial: HomeRegion | null, suggested: string, actions: RegionActions, onChange: (r: HomeRegion | null) => void = () => {}, gate?: PlaceGate): HTMLElement {
  const s = getStrings().region;
  const now = el("div", "region-now");
  const note = el("p", "hint");
  note.id = `${prefix}-region-note`;
  note.setAttribute("role", "status");
  const matches = el("div", "places");

  const draw = (region: HomeRegion | null): void => {
    now.replaceChildren();
    if (!region) return;
    const li = el("li", "");
    const clear = button("btn btn--text", s.clear, () => {
      void actions.clearRegion().then(() => {
        note.textContent = s.cleared;
        town.focus(); // the button pressed is gone
        return reload();
      });
    });
    clear.id = `${prefix}-region-clear`;
    li.append(el("span", "", regionText(region)), clear);
    const list = el("ul", "names");
    list.append(li);
    now.append(list, el("p", "hint", plural(s.sectionFrom, getConfig().ui.edition.section.minStories)));
    void Promise.all([actions.regionNeedsConsent(), actions.regionPlaces()]).then(([isMissing, places]) => {
      if (!now.contains(list)) return;
      // Opened again before they are here; right after the choice the note says it.
      if (!isMissing && places !== "here" && note.textContent === "") now.append(el("p", "hint", places === "asking" ? s.fetching : s.onPage.waiting));
      if (!isMissing) return;
      const allow = button("btn btn--soft", s.allow, () => {
        // Straight into the request (user-gesture rule).
        const answer = actions.allowRegion();
        note.textContent = s.fetching;
        void answer.then((ok) => {
          note.textContent = ok ? "" : s.notAllowed;
          return reload();
        });
      });
      allow.id = `${prefix}-region-allow`;
      now.append(el("p", "hint", s.needsConsent), allow);
    });
  };
  const reload = async (): Promise<void> => {
    const region = await actions.region();
    draw(region);
    onChange(region);
  };

  const town = textField(`${prefix}-region-town`, s.townLabel, initial ? "" : suggested, getConfig().region.maxNameChars);
  town.placeholder = s.townLabel;
  const search = (pick = false): void => {
    // Straight into the search: the browser may have to ask for consent, which needs this click.
    const found = actions.searchRegion(town.value);
    matches.replaceChildren();
    note.textContent = s.searching;
    found.then(
      (list) => {
        note.textContent = list === null ? s.declined : list.length === 0 ? s.noMatch : pick ? s.pickOne : s.choose;
        matches.append(...(list ?? []).map((m) => button("btn btn--soft", matchText(m), () => void choose(m))));
      },
      (err) => {
        log.warn("region search failed", err);
        note.textContent = s.failed;
      },
    );
  };
  const choose = async (match: RegionMatch): Promise<void> => {
    matches.replaceChildren();
    town.value = "";
    town.focus(); // the button pressed is gone
    note.textContent = s.fetching;
    const { place, name, country, id } = match;
    const region = { place, name, country, id };
    const shown = actions.chooseRegion(region);
    onChange(region); // it holds now, however long its places take: the setup may go on, or be left
    note.textContent = (await shown) ? s.saved : s.savedLater;
    await reload();
  };
  town.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    search();
  });
  gate?.attach(() => town.value, () => search(true));
  const find = button("btn btn--soft", s.search, () => search());
  find.id = `${prefix}-region-search`;
  const row = el("div", "town");
  row.append(town, find);

  draw(initial);
  const box = el("div", "region-picker");
  box.append(now, row, note, matches);
  return box;
}

/** "Tirol (Alpbach)" — once if town and region are one. */
export function regionText({ place, name }: HomeRegion): string {
  return place === name ? name : format(getStrings().region.current, { region: name, place });
}

/** "Halle: Region Sachsen-Anhalt (Deutschland)". */
function matchText({ place, name, detail }: RegionMatch): string {
  const s = getStrings().region;
  return detail ? format(s.matchDetail, { place, region: name, detail }) : format(s.match, { place, region: name });
}

import { getStrings } from "../lang/Strings.js";
import { el } from "./dom.js";
import { toggleRow } from "./formParts.js";

/** What a new tab has above the news. */
export interface NewTabValues {
  search: boolean;
  /** Wanted, and allowed by the browser. */
  sites: boolean;
}

export interface NewTabActions {
  onNewTabSearch(on: boolean): void;
  /** Straight from the click: switched on, the browser asks the user. Resolves with whether the sites are shown from now on. */
  onNewTabSites(on: boolean): Promise<boolean>;
}

/** The two switches for a new tab, the same in the settings and in the setup. */
export function newTabRows(prefix: string, values: NewTabValues, actions: NewTabActions): HTMLElement[] {
  const s = getStrings().newTab;
  const search = toggleRow(`${prefix}-newtab-search`, s.searchSetting, s.searchSettingHint, values.search, (on) => {
    values.search = on;
    actions.onNewTabSearch(on);
  });
  const denied = el("p", "hint set__message--error", s.denied);
  const said = el("div", "");
  said.setAttribute("role", "status");
  const sites = toggleRow(`${prefix}-newtab-sites`, s.sitesSetting, s.sitesSettingHint, values.sites, (on) => {
    said.replaceChildren();
    void actions.onNewTabSites(on).then((shown) => {
      values.sites = shown;
      sites.querySelector("input")!.checked = shown;
      if (on && !shown) said.append(denied);
    });
  });
  sites.querySelector(".set__text")!.append(said);
  return [search, sites];
}

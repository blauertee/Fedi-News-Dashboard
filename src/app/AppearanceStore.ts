import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { APPEARANCE } from "../platform/storage/keys.js";
import { getConfig } from "../config/Config.js";

const { key: KEY, rev: REVISION } = APPEARANCE;

export const TEXT_SIZES = ["normal", "large", "xlarge"] as const;
export type TextSize = (typeof TEXT_SIZES)[number];
/** "auto" follows the system's light or dark setting. */
export const THEMES = ["auto", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export interface Appearance {
  textSize: TextSize;
  theme: Theme;
}

/** How the page looks (PROFILE). The sizes themselves are in `styles/tokens.css`. */
export class AppearanceStore {
  constructor(private readonly storage: StorageFacade) {}

  async load(): Promise<Appearance> {
    const stored = await this.storage.get<unknown>("PROFILE", KEY, REVISION);
    if (isAppearance(stored)) return stored;
    const { textSize, theme } = getConfig().ui.appearance;
    const defaults = { textSize, theme };
    return isAppearance(defaults) ? defaults : { textSize: "normal", theme: "auto" };
  }

  async save(appearance: Appearance): Promise<void> {
    await this.storage.set("PROFILE", KEY, appearance, REVISION);
  }
}

export function isAppearance(v: unknown): v is Appearance {
  if (typeof v !== "object" || v === null) return false;
  const { textSize, theme, ...rest } = v as Record<string, unknown>;
  return (
    Object.keys(rest).length === 0 &&
    (TEXT_SIZES as readonly unknown[]).includes(textSize) &&
    (THEMES as readonly unknown[]).includes(theme)
  );
}

/** Put it on the page: attributes `tokens.css` answers to. */
export function applyAppearance({ textSize, theme }: Appearance, root: HTMLElement = document.documentElement): void {
  root.dataset["text"] = textSize;
  if (theme === "auto") delete root.dataset["theme"];
  else root.dataset["theme"] = theme;
}

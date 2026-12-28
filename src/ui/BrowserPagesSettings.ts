import type { BrowserPages, PagesNow } from "../platform/ext/BrowserPages.js";
import { getStrings } from "../lang/Strings.js";
import { button, el } from "./dom.js";
import { createLogger } from "../util/log.js";

const log = createLogger("browser-pages");

/**
 * Whether new tabs and the home page are this page: as the browser has it now, and
 * where in the browser to change it — the page itself can't (`BrowserPages`). The same
 * in the setup and in the settings.
 */
export function browserPagesForm(prefix: string, pages: BrowserPages): HTMLElement {
  const s = getStrings().browserPages;
  const box = el("div", "browser-pages");
  const now = el("div", "browser-pages__now");
  now.id = `${prefix}-pages-now`;
  now.setAttribute("role", "status");

  const show = (state: PagesNow): void => {
    const list = el("dl", "");
    for (const [name, ours] of [[s.newTabs, state.newTabs], [s.home, state.home]] as const) {
      list.append(el("dt", "", name), el("dd", "", ours ? s.thisPage : s.notThisPage));
    }
    now.replaceChildren(list);
  };
  /** Not allowed to look: the offer to ask for it, with what Firefox will say then. */
  const offer = (denied: boolean): void => {
    const look = button("btn btn--soft", s.show, () => {
      pages.request().then(
        (allowed) => (allowed ? draw() : offer(true)),
        (err) => {
          log.warn("couldn't ask to read the browser's settings", err);
          offer(true);
        },
      );
    });
    look.id = `${prefix}-pages-show`;
    now.replaceChildren(look, el("p", "hint", denied ? s.denied : s.showHint));
  };
  const draw = async (): Promise<void> => {
    try {
      const state = await pages.now();
      if (state) show(state);
      else offer(false);
    } catch (err) {
      log.warn("couldn't read the browser's settings", err);
      offer(false);
    }
  };

  const address = el("code", "browser-pages__address", pages.settingsAddress);
  const copied = el("span", "hint");
  copied.setAttribute("role", "status");
  const copy = button("btn btn--text", s.copy, () => {
    navigator.clipboard.writeText(pages.settingsAddress).then(
      () => (copied.textContent = s.copied),
      () => getSelection()?.selectAllChildren(address), // marked, ready for Ctrl+C
    );
  });
  copy.id = `${prefix}-pages-copy`;
  copy.setAttribute("aria-label", s.copyLabel);
  const by = el("div", "browser-pages__copy");
  by.append(address, copy, copied);

  box.append(now, el("p", "", s.change), el("p", "hint", s.address), by, el("p", "hint", s.button));
  void draw();
  // As long as it is on the page, it follows what the user does in the browser's settings.
  const stop = pages.watch(() => {
    if (box.isConnected) void draw();
    else stop();
  });
  return box;
}

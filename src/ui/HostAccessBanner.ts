import type { HostAccess } from "../platform/ext/HostAccess.js";
import { getStrings } from "../lang/Strings.js";
import { createLogger } from "../util/log.js";

const log = createLogger("host-access");

/**
 * A friendly notice above the stories while the extension may not read
 * websites (the user withdrew the permission it was installed with): without
 * it the page still works, but stories lose their titles, pictures and
 * summaries. One button asks the browser again — `HostAccess.request` runs
 * synchronously inside that click, as browsers require. Re-checked whenever
 * permissions change anywhere (another tab, the add-ons page), so it hides by
 * itself once access is back. Never takes focus.
 */
export class HostAccessBanner {
  private readonly element: HTMLElement;
  private readonly note: HTMLElement;

  constructor(
    root: HTMLElement,
    private readonly access: HostAccess,
  ) {
    const s = getStrings().hostAccess;
    this.element = document.createElement("section");
    this.element.className = "host-access wrap";
    this.element.hidden = true;
    this.element.setAttribute("role", "status");

    const text = document.createElement("div");
    text.className = "host-access__text";
    const title = document.createElement("p");
    title.className = "host-access__title";
    title.textContent = s.title;
    const body = document.createElement("p");
    body.className = "host-access__body";
    body.textContent = s.body;
    this.note = document.createElement("p");
    this.note.className = "host-access__note";
    this.note.hidden = true;
    text.append(title, body, this.note);

    const grant = document.createElement("button");
    grant.type = "button";
    grant.className = "btn host-access__grant";
    grant.textContent = s.grant;
    grant.addEventListener("click", () => {
      // Straight into the request — no await before it (user-gesture rule).
      this.access
        .request()
        .then((ok) => {
          this.note.hidden = ok;
          this.note.textContent = ok ? "" : s.declined;
          return this.check();
        })
        .catch((err) => log.warn("permission request failed", err));
    });

    this.element.append(text, grant);
    root.querySelector("#front-page")?.before(this.element);
    if (!this.element.isConnected) root.prepend(this.element);

    this.access.onChange(() => void this.check());
  }

  /** Show the banner iff access is missing. */
  async check(): Promise<void> {
    let granted = true;
    try {
      granted = await this.access.granted();
    } catch (err) {
      log.warn("permission check failed", err);
    }
    this.element.hidden = granted;
    if (granted) this.note.hidden = true;
  }
}

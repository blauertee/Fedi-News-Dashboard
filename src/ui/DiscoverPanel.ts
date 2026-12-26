import type { DiscoverCategory } from "../config/Config.js";
import { getConfig } from "../config/Config.js";
import { getStrings, getLocale, format, plural, formatRelative } from "../lang/Strings.js";
import { httpUrl, isPublicHost, truncate } from "../util/url.js";
import type { AccountKind, Confirmation } from "../discovery/types.js";
import { el } from "./dom.js";
import { showOverlay } from "./overlays.js";

/** The follow button's state for one row. */
export type FollowState = "no" | "yes" | "requested" | "busy";

/** One result row, as the controller hands it to the panel (plain data). */
export interface DiscoverRow {
  /** Stable identity (the lower-cased address). */
  key: string;
  /** Address shown under the name (`user@domain`). */
  acct: string;
  name: string;
  description: string;
  /** Avatar or logo URL. */
  image: string | null;
  /** Null when the account's server couldn't be asked. */
  followers: number | null;
  /** Day of the last post (`YYYY-MM-DD`), or null. */
  lastPostAt: string | null;
  activity: "active" | "inactive" | "moved" | "unknown";
  movedTo: string | null;
  /** What ties the account to the outlet. */
  confirmation: Confirmation | null;
  /** New and unconfirmed: warned about, never part of "Follow all". */
  suspiciouslyNew: boolean;
  /** Labelled, listed after the others, never part of "Follow all". */
  satire: boolean;
  /** Anything but an outlet is listed in the group below them. */
  kind: AccountKind;
  category: DiscoverCategory | null;
  countries: string[];
  /** Tie-breaker for the order (Wikidata sitelinks). */
  sitelinks: number;
  follow: FollowState;
  /** Added by address (shown first). */
  manual: boolean;
  /** A per-row problem (couldn't follow, not found). */
  error: string | null;
}

/** What the list target note says (list mode, or the offer of an own list). */
export type ListInfo = { mode: "list"; title: string } | { mode: "own"; title: string; checked: boolean } | null;

export interface DiscoverPanelOptions {
  /** Outlet languages offered (keys of `discovery.wikidata.languages`). */
  languages: string[];
  onLanguage: (language: string) => void;
  onFollow: (key: string) => void;
  onUnfollow: (key: string) => void;
  onFollowAll: (keys: string[]) => void;
  /** Stop a running "Follow all" after the current account. */
  onStopFollowAll: () => void;
  onAddAddress: (text: string) => void;
  onAllowFollowing: () => void;
  onOwnList: (checked: boolean) => void;
  onRetry: () => void;
  onOpenSource: () => void;
  onClose: () => void;
}

/**
 * The Discover panel: a side sheet (`<dialog>`, full screen on phones) that
 * lists news sources to follow. View only — it renders the rows the
 * controller (`app/DiscoverController.ts`) streams in and reports clicks; it
 * never touches the network or storage.
 *
 * Rows are ordered by followers (then notability, then name) with satire after
 * the rest, and filtered here by country, type and a search over name / address /
 * description; accounts that aren't an outlet's form a group of their own
 * below. "Follow N sources at once" takes the filtered outlets that aren't
 * followed yet, were checked and look alive (not moved, inactive, new and
 * unconfirmed, or satire), capped at `discovery.follow.maxBatch`. Its
 * confirmation names them, and exactly those are followed, whatever streams in
 * meanwhile.
 *
 * A click must do what it was aimed at, also for a slow or shaky hand: rows
 * don't re-sort while the list is being used, a click on a row that just moved
 * and the second half of a double-click do nothing, and unfollowing asks first.
 */
export class DiscoverPanel {
  private readonly dialog: HTMLDialogElement;
  private readonly list: HTMLUListElement;
  private readonly people: HTMLElement;
  private readonly peopleList: HTMLUListElement;
  private readonly status: HTMLParagraphElement;
  private readonly message: HTMLParagraphElement;
  private readonly permission: HTMLElement;
  private readonly listInfo: HTMLElement;
  private readonly followAll: HTMLElement;
  private readonly languageSelect: HTMLSelectElement;
  private readonly countrySelect: HTMLSelectElement;
  private readonly categorySelect: HTMLSelectElement;
  private readonly search: HTMLInputElement;
  private readonly addInput: HTMLInputElement;
  private readonly addButton: HTMLButtonElement;
  private readonly addError: HTMLParagraphElement;
  private readonly retry: HTMLButtonElement;

  private readonly rows = new Map<string, DiscoverRow>();
  private readonly elements = new Map<string, HTMLLIElement>();
  private renderTimer: ReturnType<typeof setTimeout> | null = null;
  private renderQueued = false;
  private renderedAt = 0;
  /** The rows "Follow all" asks about, fixed when it was clicked (null = not asking). */
  private confirming: string[] | null = null;
  /** A "Follow all" is running. */
  private batch = false;
  /** The row asking whether to unfollow. */
  private unfollowing: string | null = null;
  /** The list was last touched or scrolled (epoch ms; 0 = sort freely). */
  private touchedAt = 0;
  /** Row -> its place in the list, and when it last changed. */
  private readonly places = new Map<string, { index: number; movedAt: number }>();
  /** The last load failed, at least partly (offers "Try again"). */
  private failed = false;
  private statusText = "";
  private loading = false;

  constructor(
    root: HTMLElement,
    private readonly opts: DiscoverPanelOptions,
  ) {
    const s = getStrings().discover;
    this.dialog = el("dialog", "discover");
    this.dialog.setAttribute("aria-labelledby", "discover-title");

    const head = el("div", "discover__head");
    const title = el("h2", "discover__title", s.title);
    title.id = "discover-title";
    const close = el("button", "btn btn--soft discover__close", "×");
    close.type = "button";
    close.setAttribute("aria-label", s.close);
    close.title = s.close;
    close.addEventListener("click", () => this.close());
    head.append(title, close);

    const body = el("div", "discover__body");
    body.append(el("p", "discover__intro", s.intro));

    this.permission = el("section", "discover__permission");
    this.permission.hidden = true;

    const controls = el("div", "discover__controls");
    this.languageSelect = this.select(controls, "discover-language", s.languageLabel);
    this.countrySelect = this.select(controls, "discover-country", s.countryLabel);
    this.categorySelect = this.select(controls, "discover-category", s.categoryLabel);
    const names = displayNames("language");
    for (const tag of opts.languages) this.languageSelect.append(option(tag, names(tag)));
    this.languageSelect.addEventListener("change", () => opts.onLanguage(this.languageSelect.value));
    this.countrySelect.addEventListener("change", () => this.filterChanged());
    this.categorySelect.addEventListener("change", () => this.filterChanged());

    const searchField = el("label", "discover__field discover__search");
    searchField.append(el("span", "discover__label", s.searchLabel));
    this.search = el("input", "discover__input");
    this.search.type = "search";
    this.search.id = "discover-search";
    this.search.placeholder = s.searchPlaceholder;
    this.search.autocomplete = "off";
    this.search.addEventListener("input", () => this.filterChanged());
    searchField.append(this.search);

    const add = el("details", "discover__add");
    add.append(el("summary", "discover__add-summary", s.addTitle));
    const addForm = el("form", "discover__add-form");
    const addLabel = el("label", "discover__field");
    addLabel.append(el("span", "discover__label", s.addLabel));
    this.addInput = el("input", "discover__input");
    this.addInput.id = "discover-add";
    this.addInput.placeholder = s.addPlaceholder;
    this.addInput.autocomplete = "off";
    this.addInput.spellcheck = false;
    addLabel.append(this.addInput);
    this.addButton = el("button", "btn btn--soft", s.addButton);
    this.addButton.type = "submit";
    this.addError = el("p", "discover__add-error");
    this.addError.setAttribute("role", "alert");
    addForm.append(addLabel, this.addButton, this.addError);
    addForm.addEventListener("submit", (e) => {
      e.preventDefault();
      if (this.addButton.getAttribute("aria-disabled")) return;
      this.addError.textContent = "";
      opts.onAddAddress(this.addInput.value);
    });
    add.append(addForm);

    const bar = el("div", "discover__bar");
    this.status = el("p", "discover__status");
    this.status.setAttribute("role", "status");
    this.retry = el("button", "btn btn--soft btn--small discover__retry", s.retry);
    this.retry.type = "button";
    this.retry.hidden = true;
    this.retry.addEventListener("click", () => opts.onRetry());
    this.followAll = el("div", "discover__follow-all");
    bar.append(this.status, this.retry, this.followAll);

    this.message = el("p", "discover__message");
    this.message.setAttribute("role", "status");
    this.message.tabIndex = -1; // takes the focus when "Follow all" ends
    this.message.hidden = true;

    this.listInfo = el("div", "discover__list-info");
    this.listInfo.hidden = true;

    this.list = el("ul", "discover__list");
    this.people = el("section", "discover__people");
    const peopleTitle = el("h3", "discover__people-title", s.peopleTitle);
    peopleTitle.id = "discover-people-title";
    this.people.setAttribute("aria-labelledby", peopleTitle.id);
    this.peopleList = el("ul", "discover__list");
    this.people.append(peopleTitle, el("p", "discover__hint", s.peopleNote), this.peopleList);
    this.people.hidden = true;
    const touched = (): void => {
      this.touchedAt = Date.now();
    };
    for (const list of [this.list, this.peopleList]) {
      for (const type of ["pointerdown", "pointermove", "focusin", "keydown"]) list.addEventListener(type, touched);
    }
    body.addEventListener("scroll", touched, { passive: true });

    const foot = el("footer", "discover__foot");
    const source = el("p", "discover__source", s.sourceNote);
    const sourceLink = el("button", "discover__source-link", s.sourceLink);
    sourceLink.type = "button";
    sourceLink.addEventListener("click", () => opts.onOpenSource());
    foot.append(source, sourceLink);

    body.append(this.permission, controls, searchField, add, bar, this.message, this.listInfo, this.list, this.people, foot);
    this.dialog.append(head, body);
    this.dialog.addEventListener("close", () => opts.onClose());
    root.appendChild(this.dialog);
  }

  get isOpen(): boolean {
    return this.dialog.open;
  }

  open(): void {
    showOverlay(this.dialog);
  }

  close(): void {
    if (this.dialog.open) this.dialog.close();
  }

  /** Start over for `language`: no rows, its countries in the filter, filters kept where possible. */
  reset(language: string, countries: string[]): void {
    const s = getStrings().discover;
    this.languageSelect.value = language;
    const previous = this.countrySelect.value;
    const names = displayNames("region");
    this.countrySelect.replaceChildren(option("", s.countryAll), ...countries.map((c) => option(c, names(c))));
    this.countrySelect.value = countries.includes(previous) ? previous : "";
    this.rows.clear();
    this.elements.clear();
    this.places.clear();
    this.list.replaceChildren();
    this.peopleList.replaceChildren();
    this.confirming = null;
    this.unfollowing = null;
    this.touchedAt = 0;
    this.setMessage(null);
    this.queueRender();
  }

  /** The candidate list is being fetched / accounts are being checked / done. */
  setLoading(text: string): void {
    this.loading = true;
    this.failed = false;
    this.statusText = text;
    this.queueRender();
  }

  /** `note`: what is missing (with "Try again"). */
  setReady(note?: string): void {
    this.loading = false;
    this.failed = !!note;
    this.statusText = "";
    if (note && !this.batch) this.setMessage(note);
    this.queueRender(true);
  }

  /** Loading failed: say why, offer "Try again". */
  setError(text: string): void {
    this.loading = false;
    this.failed = true;
    this.statusText = text;
    this.queueRender(true);
  }

  /** Add or replace a row (rendered on the next frame, in order). */
  upsert(row: DiscoverRow): void {
    this.rows.set(row.key, row);
    if (this.unfollowing === row.key) this.unfollowing = null;
    this.refresh(row);
    this.queueRender();
  }

  /** Rebuild a row that is on the page. */
  private refresh(row: DiscoverRow): void {
    const node = this.elements.get(row.key);
    if (!node) return;
    const hadFocus = node.contains(document.activeElement);
    node.replaceChildren(...this.rowContent(row));
    // Keep a keyboard user on the row's button across the re-render.
    if (hadFocus) node.querySelector<HTMLButtonElement>(".discover-row__follow")?.focus({ preventScroll: true });
  }

  /** Update part of a row (follow state, error). */
  patch(key: string, changes: Partial<DiscoverRow>): void {
    const row = this.rows.get(key);
    if (row) this.upsert({ ...row, ...changes });
  }

  row(key: string): DiscoverRow | undefined {
    return this.rows.get(key);
  }

  allRows(): DiscoverRow[] {
    return [...this.rows.values()];
  }

  /** Show (or hide) the "allow following" prompt. */
  setPermission(needed: boolean, instance: string): void {
    const s = getStrings().discover;
    this.permission.hidden = !needed;
    if (!needed) {
      this.permission.replaceChildren();
      return;
    }
    const button = el("button", "btn btn--primary", s.permissionButton);
    button.type = "button";
    button.id = "discover-allow";
    button.addEventListener("click", () => this.opts.onAllowFollowing());
    this.permission.replaceChildren(
      el("h3", "discover__permission-title", s.permissionTitle),
      el("p", "discover__permission-text", format(s.permissionText, { instance })),
      button,
      this.permissionNote,
    );
    this.permissionNote.textContent = "";
  }

  /** How the sign-in for the permission is going (it happens elsewhere). */
  setPermissionNote(text: string): void {
    this.permissionNote.textContent = text;
  }
  private readonly permissionNote = permissionNote();

  /** Bring the permission prompt into view and focus its button. */
  focusPermission(): void {
    this.permission.scrollIntoView({ block: "nearest" });
    this.permission.querySelector<HTMLButtonElement>("button")?.focus();
    this.permission.classList.remove("discover__permission--flash");
    void this.permission.offsetWidth;
    this.permission.classList.add("discover__permission--flash");
  }

  setListInfo(info: ListInfo): void {
    const s = getStrings().discover;
    this.listInfo.hidden = info === null;
    if (!info) {
      this.listInfo.replaceChildren();
      return;
    }
    if (info.mode === "list") {
      this.listInfo.replaceChildren(el("p", "discover__hint", format(s.listNote, { title: info.title })));
      return;
    }
    const label = el("label", "discover__own-list");
    const box = el("input", "");
    box.type = "checkbox";
    box.id = "discover-own-list";
    box.checked = info.checked;
    box.addEventListener("change", () => this.opts.onOwnList(box.checked));
    label.append(box, el("span", "", format(s.listCreate, { title: info.title })));
    this.listInfo.replaceChildren(label, el("p", "discover__hint", s.listCreateHint));
  }

  /** A line under the toolbar: follow progress, a rate-limit pause, a summary. */
  setMessage(text: string | null, tone: "info" | "warn" = "info"): void {
    this.message.hidden = !text;
    this.message.textContent = text ?? "";
    this.message.classList.toggle("discover__message--warn", tone === "warn");
  }

  /** A "Follow all" runs: its button becomes "Stop". */
  setBatch(running: boolean): void {
    const hadFocus = this.followAll.contains(document.activeElement);
    this.batch = running;
    this.render();
    if (!hadFocus) return;
    if (running) this.stopButton?.focus();
    else if (this.followAll.hidden) this.message.focus();
    else this.followAllButton?.focus();
  }

  /** The address is being looked up. */
  setAdding(busy: boolean): void {
    const s = getStrings().discover;
    this.addButton.textContent = busy ? s.working : s.addButton;
    if (busy) this.addButton.setAttribute("aria-disabled", "true");
    else this.addButton.removeAttribute("aria-disabled");
  }

  /** The address field's problem (invalid, not found). */
  setAddError(text: string): void {
    this.addError.textContent = text;
  }

  /** An address was added: clear the field, show the row at the top. */
  addedAddress(): void {
    this.addInput.value = "";
    this.addError.textContent = "";
    this.touchedAt = 0;
    this.render();
    this.list.scrollIntoView({ block: "start" });
  }

  /** Rows the filters let through, in display order. */
  visibleRows(): DiscoverRow[] {
    const country = this.countrySelect.value;
    const category = this.categorySelect.value;
    const query = this.search.value.trim().toLowerCase();
    // An account added by address is always shown: the user just asked for it.
    return [...this.rows.values()]
      .filter((r) => r.manual || ((!country || r.countries.includes(country)) && (!category || r.category === category)))
      .filter(
        (r) =>
          r.manual ||
          !query ||
          r.name.toLowerCase().includes(query) ||
          r.acct.toLowerCase().includes(query) ||
          r.description.toLowerCase().includes(query),
      )
      .sort(byOrder);
  }

  /** What "Follow all" would follow right now: nothing doubtful, only what the user can judge by name. */
  followAllKeys(): string[] {
    return this.visibleRows()
      .filter((r) => r.follow === "no" && r.activity === "active" && r.kind === "outlet")
      .filter((r) => !r.satire && !r.suspiciouslyNew)
      .slice(0, getConfig().discovery.follow.maxBatch)
      .map((r) => r.key);
  }

  // --- rendering ---------------------------------------------------------

  private filterChanged(): void {
    this.confirming = null; // it was about other rows
    this.touchedAt = 0;
    this.queueRender(true);
  }

  /** Render on the next frame; while results stream in, not more often than `ui.discover.reorderMs`. */
  private queueRender(now = false): void {
    if (this.renderQueued) return;
    const wait = this.loading && !now ? this.renderedAt + getConfig().ui.discover.reorderMs - Date.now() : 0;
    if (wait > 0) return this.renderIn(wait);
    this.renderQueued = true;
    const run = (): void => {
      this.renderQueued = false;
      this.render();
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else queueMicrotask(run);
  }

  private renderIn(ms: number): void {
    this.renderTimer ??= setTimeout(() => {
      this.renderTimer = null;
      this.queueRender(true);
    }, ms);
  }

  /** `rows` (sorted) as they should be shown: in the order they are on the page while the list is in use. */
  private arranged(rows: DiscoverRow[]): DiscoverRow[] {
    const held = this.touchedAt + getConfig().ui.discover.reorderHoldMs - Date.now();
    if (held <= 0) return rows;
    const place = (r: DiscoverRow): number => this.places.get(r.key)?.index ?? this.places.size;
    const kept = [...rows].sort((a, b) => place(a) - place(b));
    if (kept.some((r, i) => r !== rows[i])) this.renderIn(held);
    return kept;
  }

  /** Put the rows into `list`, touching the page only when something changed. */
  private fill(list: HTMLUListElement, rows: DiscoverRow[], offset: number): void {
    const focused = document.activeElement;
    const now = Date.now();
    rows.forEach((row, i) => {
      if (this.places.get(row.key)?.index !== offset + i) this.places.set(row.key, { index: offset + i, movedAt: now });
    });
    const nodes = rows.map((row) => this.nodeFor(row));
    const current = Array.from(list.children);
    if (current.length === nodes.length && current.every((n, i) => n === nodes[i])) return;
    list.replaceChildren(...nodes);
    // Moving a node drops its focus; give it back.
    if (focused instanceof HTMLElement && list.contains(focused)) focused.focus({ preventScroll: true });
  }

  private nodeFor(row: DiscoverRow): HTMLLIElement {
    let node = this.elements.get(row.key);
    if (!node) {
      node = el("li", "discover-row");
      node.dataset["key"] = row.key;
      node.replaceChildren(...this.rowContent(row));
      this.elements.set(row.key, node);
    }
    node.className = `discover-row discover-row--${row.activity}${row.manual ? " discover-row--manual" : ""}`;
    return node;
  }

  private render(): void {
    const s = getStrings().discover;
    this.renderedAt = Date.now();
    this.fillCategories();
    const visible = this.arranged(this.visibleRows());
    const outlets = visible.filter((r) => r.manual || r.kind === "outlet");
    const people = visible.filter((r) => !outlets.includes(r));
    this.fill(this.list, outlets, 0);
    this.fill(this.peopleList, people, outlets.length);
    this.people.hidden = people.length === 0;
    this.retry.hidden = !this.failed;
    // Counting up is for the eye; read out only the result.
    this.status.setAttribute("aria-live", this.loading ? "off" : "polite");

    const total = this.rows.size;
    let text = this.statusText;
    if (!this.loading && !this.statusText) {
      if (total === 0) text = s.noSources;
      else if (visible.length === 0) text = s.noResults;
      else if (visible.length === total) text = plural(s.shown, total);
      else text = plural(s.shownFiltered, visible.length, { total });
    }
    this.status.textContent = text;
    this.renderFollowAll();
  }

  /** Offer only the types the loaded rows actually have. */
  private fillCategories(): void {
    const s = getStrings().discover;
    const present = new Set([...this.rows.values()].map((r) => r.category).filter((c): c is DiscoverCategory => !!c));
    const order: DiscoverCategory[] = ["publicBroadcaster", "broadcast", "press", "online", "agency"];
    const wanted = ["", ...order.filter((c) => present.has(c))];
    const have = Array.from(this.categorySelect.options).map((o) => o.value);
    if (have.join("|") === wanted.join("|")) return;
    const previous = this.categorySelect.value;
    this.categorySelect.replaceChildren(
      ...wanted.map((c) => option(c, c ? s.category[c as DiscoverCategory] : s.categoryAll)),
    );
    this.categorySelect.value = wanted.includes(previous) ? previous : "";
  }

  /** "Follow N sources at once", its inline confirmation, or "Stop" — the same nodes, updated in place. */
  private renderFollowAll(): void {
    const s = getStrings().discover;
    if (!this.followAllButton) this.buildFollowAll();
    const asked = this.confirming?.filter((key) => this.rows.has(key)) ?? [];
    if (asked.length === 0) this.confirming = null;
    const count = this.confirming ? asked.length : this.followAllKeys().length;
    this.followAll.hidden = count === 0 && !this.batch;
    this.followAllButton!.textContent = plural(s.followAll, count);
    this.confirmText!.textContent = plural(s.followAllConfirm, count);
    this.confirmNames!.textContent = asked.map((key) => this.rows.get(key)!.name).join(", ");
    this.followAllButton!.hidden = this.batch || this.confirming !== null;
    this.confirmBox!.hidden = this.batch || this.confirming === null;
    this.stopButton!.hidden = !this.batch;
  }

  private buildFollowAll(): void {
    const s = getStrings().discover;
    const button = (className: string, text: string, onClick: () => void): HTMLButtonElement => {
      const node = el("button", `btn btn--small ${className}`, text);
      node.type = "button";
      node.addEventListener("click", (e) => {
        if (e.detail <= 1) onClick(); // not the second half of a double-click
      });
      return node;
    };
    this.followAllButton = button("discover__follow-all-btn", "", () => {
      this.confirming = this.followAllKeys();
      this.render();
      no.focus();
    });
    const yes = button("btn--primary", s.confirmYes, () => {
      const keys = this.confirming ?? [];
      this.confirming = null;
      if (keys.length > 0) this.opts.onFollowAll(keys);
      this.render();
    });
    const no = button("", s.confirmNo, () => {
      this.confirming = null;
      this.render();
      this.followAllButton?.focus();
    });
    this.stopButton = button("discover__stop", s.stop, () => this.opts.onStopFollowAll());
    this.confirmText = el("span", "discover__confirm");
    this.confirmNames = el("span", "discover__confirm-names");
    this.confirmBox = el("span", "discover__confirm-box");
    this.confirmBox.append(this.confirmText, this.confirmNames, yes, no);
    this.followAll.append(this.followAllButton, this.confirmBox, this.stopButton);
  }

  private followAllButton: HTMLButtonElement | null = null;
  private stopButton: HTMLButtonElement | null = null;
  private confirmBox: HTMLElement | null = null;
  private confirmText: HTMLElement | null = null;
  private confirmNames: HTMLElement | null = null;

  private rowContent(row: DiscoverRow): Node[] {
    const s = getStrings().discover;
    const { descriptionMaxChars, avatarPx } = getConfig().ui.discover;
    const avatar = avatarNode(row, avatarPx);

    const main = el("div", "discover-row__main");
    const head = el("div", "discover-row__head");
    head.append(el("span", "discover-row__name", row.name));
    if (row.satire) {
      const tag = el("span", "discover-row__tag", s.satire);
      tag.title = s.satireTitle;
      head.append(tag);
    }
    head.append(el("span", "discover-row__acct", `@${row.acct}`));
    main.append(head);
    if (row.description) main.append(el("p", "discover-row__desc", truncate(row.description, descriptionMaxChars)));

    const meta: string[] = [];
    if (row.followers !== null) meta.push(plural(s.followers, row.followers));
    const posted = lastPostText(row.lastPostAt);
    if (posted && row.activity !== "inactive") meta.push(posted);
    if (meta.length) main.append(el("p", "discover-row__meta", meta.join(" · ")));
    if (row.confirmation) {
      const { by, domain } = row.confirmation;
      const [text, title] = by === "link" ? [s.verified, s.verifiedTitle] : [s.ownServer, s.ownServerTitle];
      const badge = el("p", "discover-row__verified", `✓ ${format(text, { domain })}`);
      badge.title = format(title, { domain });
      main.append(badge);
    }
    if (row.suspiciouslyNew) main.append(el("p", "discover-row__flag", s.newAccount));
    if (row.activity === "moved" && row.movedTo) {
      main.append(el("p", "discover-row__flag", format(s.moved, { acct: `@${row.movedTo}` })));
    } else if (row.activity === "inactive") {
      main.append(el("p", "discover-row__flag", s.inactive));
    } else if (row.followers === null) {
      main.append(el("p", "discover-row__flag", s.unknown));
    }
    if (row.error) {
      const err = el("p", "discover-row__error", row.error);
      err.setAttribute("role", "alert");
      main.append(err);
    }

    return [avatar, main, this.unfollowing === row.key ? this.unfollowQuestion(row) : this.followButton(row)];
  }

  /** Whether a click on a row's button was meant for it: the row didn't just move there, and it's no double-click. */
  private aimed(row: DiscoverRow, e: MouseEvent): boolean {
    if (e.detail === 0) return true; // keyboard: the focus moves with the row
    const movedAt = this.places.get(row.key)?.movedAt ?? 0;
    return e.detail === 1 && Date.now() - movedAt >= getConfig().ui.discover.misclickGuardMs;
  }

  /** "Stop following?" in place of the button; Cancel sits where the button was. */
  private unfollowQuestion(row: DiscoverRow): HTMLElement {
    const s = getStrings().discover;
    const box = el("div", "discover-row__confirm");
    const no = el("button", "btn btn--soft discover-row__follow", s.confirmNo);
    const yes = el("button", "btn btn--soft discover-row__unfollow", s.unfollowYes);
    yes.setAttribute("aria-label", `${row.name}: ${s.unfollowYes}`);
    no.type = yes.type = "button";
    no.addEventListener("click", (e) => {
      if (!this.aimed(row, e)) return;
      this.unfollowing = null;
      this.refresh(row);
    });
    yes.addEventListener("click", (e) => {
      if (this.aimed(row, e)) this.opts.onUnfollow(row.key);
    });
    box.append(el("span", "discover-row__question", s.unfollowConfirm), no, yes);
    return box;
  }

  private askUnfollow(row: DiscoverRow): void {
    const other = this.unfollowing ? this.rows.get(this.unfollowing) : undefined;
    this.unfollowing = row.key;
    if (other) this.refresh(other);
    this.refresh(row);
    // A mouse click doesn't focus the button in every browser.
    this.elements.get(row.key)?.querySelector<HTMLButtonElement>(".discover-row__follow")?.focus({ preventScroll: true });
  }

  private followButton(row: DiscoverRow): HTMLButtonElement {
    const s = getStrings().discover;
    const button = el("button", "btn btn--soft discover-row__follow");
    button.type = "button";
    switch (row.follow) {
      case "busy":
        // aria-disabled, not disabled: a disabled button drops the keyboard focus.
        button.textContent = s.working;
        button.setAttribute("aria-disabled", "true");
        button.classList.add("discover-row__follow--busy");
        break;
      case "yes":
      case "requested":
        button.textContent = row.follow === "yes" ? `✓ ${s.following}` : s.requested;
        button.classList.add("discover-row__follow--on");
        button.setAttribute("aria-label", `${row.name}: ${row.follow === "yes" ? s.following : s.requested}`);
        button.title = s.unfollowTitle;
        button.addEventListener("click", (e) => {
          if (this.aimed(row, e)) this.askUnfollow(row);
        });
        break;
      case "no":
        button.textContent = s.follow;
        button.classList.add("btn--primary");
        button.setAttribute("aria-label", format(s.followName, { name: row.name }));
        button.addEventListener("click", (e) => {
          if (this.aimed(row, e)) this.opts.onFollow(row.key);
        });
        break;
    }
    return button;
  }

  private select(parent: HTMLElement, id: string, label: string): HTMLSelectElement {
    const field = el("label", "discover__field");
    field.append(el("span", "discover__label", label));
    const select = el("select", "discover__input");
    select.id = id;
    field.append(select);
    parent.append(field);
    return select;
  }
}

/** Where the outcome of the permission sign-in is said. */
function permissionNote(): HTMLElement {
  const note = el("p", "discover__permission-note");
  note.setAttribute("role", "status");
  return note;
}

/** Display order: added-by-address first, satire last, else followers, notability, name. */
function byOrder(a: DiscoverRow, b: DiscoverRow): number {
  if (a.manual !== b.manual) return a.manual ? -1 : 1;
  if (a.satire !== b.satire) return a.satire ? 1 : -1;
  const fa = a.followers ?? -1;
  const fb = b.followers ?? -1;
  if (fa !== fb) return fb - fa;
  if (a.sitelinks !== b.sitelinks) return b.sitelinks - a.sitelinks;
  return a.name.localeCompare(b.name);
}

function avatarNode(row: DiscoverRow, size: number): HTMLElement {
  const url = row.image ? imageUrl(row.image) : null;
  const initials = el("span", "discover-row__avatar discover-row__avatar--initials", initialOf(row.name));
  initials.setAttribute("aria-hidden", "true");
  if (!url) return initials;
  const img = el("img", "discover-row__avatar");
  img.alt = "";
  img.width = size;
  img.height = size;
  img.loading = "lazy";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.src = url;
  img.addEventListener("error", () => img.replaceWith(initials), { once: true });
  return img;
}

/** An avatar's address comes from the account's server: https, and not into the home network. */
function imageUrl(raw: string): string | null {
  const url = httpUrl(raw);
  if (!url?.startsWith("https:")) return null;
  return isPublicHost(new URL(url).hostname, getConfig().discovery.privateHostSuffixes) ? url : null;
}

function initialOf(name: string): string {
  return (name.trim()[0] ?? "?").toUpperCase();
}

/** "posted today" / "last post 3 days ago" from a `YYYY-MM-DD` day. */
function lastPostText(day: string | null): string {
  if (!day) return "";
  const s = getStrings().discover;
  const then = Date.parse(day.length === 10 ? `${day}T00:00:00` : day);
  if (!Number.isFinite(then)) return "";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((today.getTime() - then) / 86_400_000);
  if (days <= 0) return s.lastPostToday;
  if (days < 14) return format(s.lastPost, { ago: formatRelative(-days, "day") });
  if (days < 60) return format(s.lastPost, { ago: formatRelative(-Math.round(days / 7), "week") });
  return format(s.lastPost, { ago: formatRelative(-Math.round(days / 30), "month") });
}

function option(value: string, label: string): HTMLOptionElement {
  const node = document.createElement("option");
  node.value = value;
  node.textContent = label;
  return node;
}

/** Names of languages / regions in the UI language (`Intl.DisplayNames`), the code if unknown. */
function displayNames(type: "language" | "region"): (code: string) => string {
  try {
    const names = new Intl.DisplayNames([getLocale()], { type });
    return (code) => {
      const name = names.of(code) ?? code;
      return name.charAt(0).toLocaleUpperCase(getLocale()) + name.slice(1);
    };
  } catch {
    return (code) => code;
  }
}

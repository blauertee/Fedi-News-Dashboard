import type { SetupProgress, SetupStep, StepState } from "../startpage/SetupStore.js";
import { getConfig } from "../config/Config.js";
import { getStrings, format, formatList, plural } from "../lang/Strings.js";
import { button, el } from "./dom.js";
import { setChoice, switchInput } from "./formParts.js";
import { icon } from "./icons.js";
import { languageForm, languagesText, pageLanguage } from "./LanguageSettings.js";
import { browserPagesForm } from "./BrowserPagesSettings.js";
import { newTabRows } from "./StartBlockSettings.js";
import { outletChecks, textSizeChoice, type SettingsActions, type SettingsValues } from "./SettingsDialog.js";
import { sharedPostsForm, sharedPostsText } from "./SharedPostsSettings.js";
import { regionPicker, regionText } from "./regionPicker.js";
import { placeText, weatherPicker } from "./weatherPicker.js";
import { PlaceGate } from "./placeGate.js";

export interface SetupViewOptions {
  /** The same as in the settings: every change is stored at once. */
  actions: SettingsActions;
  progress(): Promise<SetupProgress>;
  mark(step: SetupStep, state: StepState): Promise<void>;
  /** Finished, or to be continued `later`. */
  onClose(later: boolean): void;
}

/** The steps the checklist shows; being signed in is where it starts. */
type Step = Exclude<SetupStep, "signedIn">;

/** What a step looks like: its content, and what was chosen, in a few words ("" = nothing). */
interface StepParts {
  body(): HTMLElement[];
  value(): string;
}

/**
 * The setup checklist: what whoever sets the page up goes through once, for themselves or for somebody else. One step is open at a time; the others show what was chosen. It is
 * a page of its own in place of the news, which are fetched meanwhile.
 */
export class SetupView {
  readonly element = el("main", "column");
  private readonly rows = new Map<Step, HTMLElement>();
  private readonly parts: Record<Step, StepParts>;
  private values: SettingsValues | null = null;
  /** Accounts followed; null as long as the server hasn't said. */
  private following: number | null = null;
  private states = new Map<SetupStep, StepState>();
  private open: Step = "sources";
  private shown = false;
  /** The languages of stories as ticked in the checklist; they hold once confirmed with "Next". */
  private languages: string[] | null = null;
  /** Main sources and region as they were when it opened. */
  private sourcesBefore = "";

  constructor(private readonly opts: SetupViewOptions) {
    const s = getStrings().setup;
    const { settings } = getStrings();
    const v = (): SettingsValues => this.values!;
    const nameOf = (id: string): string => v().outlets.find((o) => o.id === id)?.name ?? id;
    this.parts = {
      browserPages: { body: () => this.browserPages(), value: () => "" },
      sources: { body: () => this.sources(), value: () => (this.following === null ? "" : plural(settings.followedCount, this.following)) },
      languages: { body: () => this.storyLanguages(), value: () => languagesText(v().languages.allowed) },
      sharedPosts: { body: () => this.sharedPosts(), value: () => sharedPostsText(v().sharedPosts) },
      primarySources: { body: () => this.primary(), value: () => formatNames(v().primary.map(nameOf)) },
      town: { body: () => this.town(), value: () => (v().weather.state !== "off" && v().weather.place ? placeText(v().weather.place!) : "") },
      region: { body: () => this.region(), value: () => (v().region ? regionText(v().region!) : "") },
      textSize: {
        body: () => this.textSize(),
        value: () => ({ normal: settings.textSizeNormal, large: settings.textSizeLarge, xlarge: settings.textSizeXLarge })[v().appearance.textSize],
      },
      extras: { body: () => this.extras(), value: () => "" },
      simpleMode: { body: () => this.finish(), value: () => "" },
    };

    this.element.id = "setup";
    const list = el("ol", "steps");
    const later = button("btn btn--text steps__later", s.later, () => this.opts.onClose(true));
    later.id = "setup-later";
    this.element.append(el("h1", "", s.title), el("p", "column__intro", s.intro), list, later);
    for (const step of Object.keys(this.parts) as Step[]) {
      if (step === "browserPages" && !opts.actions.browserPages) continue;
      const row = el("li", "step-row");
      row.dataset["step"] = step;
      this.rows.set(step, row);
      list.append(row);
    }
  }

  /** Read how far it got, and open the first step that is still open. */
  async show(): Promise<void> {
    const [values, progress] = await Promise.all([this.opts.actions.load(), this.opts.progress()]);
    this.values = values;
    this.states = new Map(progress.steps.map(({ step, state }) => [step, state]));
    // Suggested for a new page: only its own language. Nothing holds before it is confirmed.
    this.languages = values.languages.allowed ?? (this.states.get("languages") === "open" ? [pageLanguage()] : null);
    this.open = [...this.rows.keys()].find((step) => this.states.get(step) === "open") ?? "simpleMode";
    this.shown = true;
    this.sourcesBefore = this.chosenSources;
    this.draw();
    void this.countSources();
  }

  get isShown(): boolean {
    return this.shown;
  }

  /** Returns whether main sources or a region were chosen meanwhile. */
  hide(): boolean {
    this.shown = false;
    return this.chosenSources !== this.sourcesBefore;
  }

  private get chosenSources(): string {
    const { primary, region } = this.values!;
    return JSON.stringify([primary, region?.id]);
  }

  /** Accounts may have been followed meanwhile. */
  async countSources(): Promise<void> {
    if (!this.isShown) return;
    const { following } = await this.opts.actions.loadAccount().catch(() => ({ following: null }));
    if (following === null || following === this.following) return;
    this.following = following;
    this.drawRow("sources");
  }

  /** The news have arrived: only now there are outlets to choose from, and names for those chosen. */
  async outletsChanged(): Promise<void> {
    if (!this.isShown) return;
    const before = this.values!.outlets.length;
    const { outlets, languages } = await this.opts.actions.load();
    this.values!.outlets = outlets;
    this.values!.languages.stories = languages.stories;
    if (before > 0) return; // don't take a list from under somebody ticking
    this.drawRow("languages");
    this.drawRow("primarySources");
  }

  // ---- the list ------------------------------------------------------------------------

  private draw(): void {
    for (const step of this.rows.keys()) this.drawRow(step);
  }

  private drawRow(step: Step): void {
    const s = getStrings().setup;
    const row = this.rows.get(step)!;
    const hadFocus = row.contains(document.activeElement);
    const isOpen = step === this.open;
    const state = this.states.get(step) ?? "open";
    row.className = `step-row${isOpen ? " is-open" : state === "open" ? "" : ` is-${state}`}`;
    if (isOpen) row.setAttribute("aria-current", "step");
    else row.removeAttribute("aria-current");
    const mark = el("span", "mark");
    mark.setAttribute("aria-hidden", "true");
    if (!isOpen && state !== "open") mark.append(icon(state === "done" ? "check" : "minus"));
    const name = el("h2", "step-row__name", s.steps[step]);
    name.tabIndex = -1;
    row.replaceChildren(mark, name);
    if (isOpen) {
      const body = el("div", "step-row__body on-fill");
      body.append(...this.parts[step].body());
      row.append(body);
    } else if (state !== "open") {
      name.append(el("small", "", state === "skipped" ? s.skipped : this.parts[step].value() || s.done));
      const change = button("act", s.change, () => this.go(step));
      change.setAttribute("aria-label", format(s.changeLabel, { step: s.steps[step] }));
      row.append(change);
    }
    if (hadFocus && isOpen) name.focus({ preventScroll: true });
  }

  private go(step: Step): void {
    const before = this.open;
    this.open = step;
    this.drawRow(before);
    this.drawRow(step);
    const row = this.rows.get(step)!;
    row.querySelector<HTMLElement>("h2")!.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
  }

  /** On to the next step that is still open, else to the last. */
  private settle(step: Step, state: "done" | "skipped"): void {
    this.states.set(step, state);
    void this.opts.mark(step, state);
    const steps = [...this.rows.keys()];
    this.go(steps.slice(steps.indexOf(step) + 1).find((next) => this.states.get(next) === "open") ?? "simpleMode");
  }

  // ---- the steps -----------------------------------------------------------------------

  /** `chosen`: whether there is anything to go on with; without, "Next" means the same as "Skip". `confirm`: what "Next" does first. `gate`: a place field whose unpicked text keeps "Next" from going on. */
  private next(step: Step, chosen: (() => boolean) | null, confirm: () => void = () => {}, gate?: PlaceGate): HTMLElement {
    const s = getStrings().setup;
    const row = el("div", "step-row__do");
    const next = button("btn", s.next, () => {
      if (gate && !gate.allowsLeaving()) return; // text not picked from the matches: the search was run, stay
      confirm();
      this.settle(step, chosen === null || chosen() ? "done" : "skipped");
    });
    next.dataset["next"] = "";
    row.append(next);
    if (chosen) row.append(button("btn btn--text", s.skip, () => this.settle(step, "skipped")));
    return row;
  }

  private browserPages(): HTMLElement[] {
    const { newTab } = this.values!;
    const rows = newTab ? newTabRows("setup", newTab, this.opts.actions) : [];
    return [el("p", "hint", getStrings().browserPages.hint), browserPagesForm("setup", this.opts.actions.browserPages!), ...rows, this.next("browserPages", null)];
  }

  private sources(): HTMLElement[] {
    const s = getStrings();
    const few = (this.following ?? Infinity) < getConfig().ui.setup.fewSources;
    const find = button(few ? "btn" : "btn btn--soft", s.settings.findSources, () => this.opts.actions.onOpenSources());
    find.id = "setup-find";
    const row = this.next("sources", null);
    row.firstElementChild!.classList.toggle("btn--soft", few);
    if (few) row.prepend(find);
    else row.append(find);
    const count = this.following === null ? [] : [el("p", "", plural(s.settings.followedCount, this.following))];
    return [el("p", "hint", s.setup.sourcesText), ...count, row];
  }

  private storyLanguages(): HTMLElement[] {
    const { languages } = this.values!;
    const form = languageForm("setup", { ...languages, allowed: this.languages }, (allowed) => (this.languages = allowed));
    const confirm = (): void => {
      languages.allowed = this.languages;
      void this.opts.actions.onLanguages(this.languages);
    };
    return [el("p", "hint", getStrings().setup.languagesText), form, this.next("languages", null, confirm)];
  }

  /** Ticked is what holds; "Next" confirms it, changed or not. */
  private sharedPosts(): HTMLElement[] {
    const v = this.values!;
    let chosen = v.sharedPosts;
    const form = sharedPostsForm("setup", chosen, (choice) => (chosen = choice));
    const confirm = (): void => {
      if (chosen === v.sharedPosts) return;
      v.sharedPosts = chosen;
      void this.opts.actions.onSharedPosts(chosen);
    };
    return [el("p", "hint", getStrings().setup.sharedText), form, this.next("sharedPosts", null, confirm)];
  }

  private primary(): HTMLElement[] {
    const v = this.values!;
    const list = outletChecks("primary", v, (ids) => {
      v.primary = ids;
      void this.opts.actions.onPrimary(ids);
    });
    return [el("p", "hint", getStrings().setup.primaryText), list, this.next("primarySources", () => v.primary.length > 0)];
  }

  private town(): HTMLElement[] {
    const v = this.values!;
    const gate = new PlaceGate();
    const picker = weatherPicker("setup", v.weather, this.opts.actions, (now) => (v.weather = now), gate);
    return [el("p", "hint", getStrings().startPage.weather.hint), picker, this.next("town", () => v.weather.state !== "off", undefined, gate)];
  }

  /** Said as in the settings, with who is asked. The town the weather is for stands there already. */
  private region(): HTMLElement[] {
    const v = this.values!;
    const gate = new PlaceGate();
    const picker = regionPicker("setup", v.region, v.weather.place?.name ?? "", this.opts.actions, (now) => (v.region = now), gate);
    return [el("p", "hint", getStrings().region.hint), picker, this.next("region", () => v.region !== null, undefined, gate)];
  }

  private textSize(): HTMLElement[] {
    const v = this.values!;
    const size = textSizeChoice("setup-size", (textSize) => {
      v.appearance = { ...v.appearance, textSize };
      this.opts.actions.onAppearance(v.appearance);
    });
    setChoice(size, v.appearance.textSize);
    return [el("p", "hint", getStrings().setup.textSizeText), size, this.next("textSize", null)];
  }

  private extras(): HTMLElement[] {
    const { settings, setup, startPage, hashtags } = getStrings();
    const { actions } = this.opts;
    const v = this.values!;
    const list = el("div", "extras");
    const add = (id: string, name: string, hint: string, on: boolean, change: (on: boolean) => void): void => {
      const label = el("label", "switch");
      const text = el("span", "", name);
      text.append(el("small", "", hint));
      label.append(switchInput(id, name, on, change), text);
      list.append(label);
    };
    if (v.readerView !== undefined) {
      add("setup-reader", startPage.reader.label, v.readsInApp ? startPage.reader.hintApp : startPage.reader.hint, v.readerView, (on) => {
        v.readerView = on;
        actions.onReaderView(on);
      });
    }
    if (v.backgroundRefresh !== undefined) {
      add("setup-background", settings.background, settings.backgroundHint, v.backgroundRefresh, (on) => {
        v.backgroundRefresh = on;
        actions.onBackgroundRefresh(on);
      });
    }
    add("setup-hashtags", hashtags.label, hashtags.hint, v.hashtags.enabled, (on) => {
      v.hashtags.enabled = on;
      void actions.onHashtags(on).then((now) => (v.hashtags = now));
    });
    return [el("p", "hint", setup.extrasText), list, this.next("extras", null)];
  }

  private finish(): HTMLElement[] {
    const s = getStrings().setup;
    const end = (simple: boolean) => (): void => {
      if (simple || this.values!.simpleMode) this.opts.actions.onSimpleMode(simple);
      void this.opts.mark("simpleMode", simple ? "done" : "skipped");
      this.opts.onClose(false);
    };
    const row = el("div", "step-row__do");
    const yes = button("btn", s.finishButton, end(true));
    yes.id = "setup-finish";
    const no = button("btn btn--text", s.finishOther, end(false));
    no.id = "setup-finish-other";
    row.append(yes, no);
    return [el("p", "hint", s.finishText), row];
  }
}

function formatNames(names: string[]): string {
  return names.length > 0 ? formatList(names) : "";
}

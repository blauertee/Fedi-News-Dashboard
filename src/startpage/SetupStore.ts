import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { SETUP_STATE } from "../platform/storage/keys.js";

const { key: KEY, rev: REVISION } = SETUP_STATE;

/**
 * What whoever sets the page up goes through once, in the
 * order the checklist (`ui/SetupView.ts`) shows it; "simpleMode" ends it. "browserPages"
 * is there only where the page can be the browser's own (`platform/ext/BrowserPages.ts`).
 */
export const SETUP_STEPS = [
  "signedIn",
  "browserPages",
  "sources",
  "languages",
  "sharedPosts",
  "primarySources",
  "town",
  "region",
  "textSize",
  "extras",
  "simpleMode",
] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/** "skipped": the user decided against it, so the checklist needn't ask again. */
export type StepState = "open" | "done" | "skipped";

type Settled = Exclude<StepState, "open">;

interface SetupState {
  steps: Partial<Record<SetupStep, Settled>>;
  /** Being worked through: a page that opens shows the checklist. */
  running: boolean;
  /** It has been shown by itself once; from then on only when asked for. */
  offered: boolean;
}

export interface SetupProgress {
  steps: { step: SetupStep; state: StepState }[];
  /** Steps no longer open. */
  settled: number;
  total: number;
  /** The first open step, or null when setup is finished. */
  next: SetupStep | null;
}

/** Steps that belong to the signed-in account: open again after signing out. */
const ACCOUNT_STEPS: readonly SetupStep[] = ["signedIn", "sources", "primarySources"];

/**
 * Which setup steps are done on this device, so the checklist can show progress
 * across visits, and whether it is to be shown. PROFILE tier, but account-bound:
 * never exported (a new computer has its own setup), kept when a settings file is
 * loaded.
 */
export class SetupStore {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly storage: StorageFacade) {}

  async progress(): Promise<SetupProgress> {
    const stored = (await this.load()).steps;
    const steps = SETUP_STEPS.map((step) => ({ step, state: stored[step] ?? ("open" as const) }));
    const open = steps.filter((s) => s.state === "open");
    return { steps, settled: steps.length - open.length, total: steps.length, next: open[0]?.step ?? null };
  }

  /** Record a step ("open" takes it back). Writes only if something changes. */
  mark(step: SetupStep, state: StepState = "done"): Promise<void> {
    return this.change(({ steps }) => {
      if (state === "open") delete steps[step];
      else steps[step] = state;
    });
  }

  /** Somebody signed in: the first time ever, the checklist is offered. */
  offer(): Promise<void> {
    return this.change((s) => {
      if (!s.offered) s.running = s.offered = true;
    });
  }

  async isRunning(): Promise<boolean> {
    return (await this.load()).running;
  }

  /** Opened by the user, or left (finished, or "continue later"). */
  setRunning(running: boolean): Promise<void> {
    return this.change((s) => {
      s.running = running;
      s.offered = true;
    });
  }

  /** Signed out: the steps that belonged to the account are open again. */
  resetAccountSteps(): Promise<void> {
    return this.change((s) => {
      for (const step of ACCOUNT_STEPS) delete s.steps[step];
      s.running = false;
    });
  }

  private change(edit: (state: SetupState) => void): Promise<void> {
    const run = this.chain.then(async () => {
      const state = await this.load();
      const before = JSON.stringify(state);
      edit(state);
      if (JSON.stringify(state) !== before) await this.storage.set("PROFILE", KEY, state, REVISION);
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Only known steps in a known state survive reading. */
  private async load(): Promise<SetupState> {
    const raw = await this.storage.get<Partial<SetupState>>("PROFILE", KEY, REVISION);
    const steps: SetupState["steps"] = {};
    for (const step of SETUP_STEPS) {
      const v = raw?.steps?.[step];
      if (v === "done" || v === "skipped") steps[step] = v;
    }
    return { steps, running: raw?.running === true, offered: raw?.offered === true };
  }
}

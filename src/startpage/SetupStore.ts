import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { SETUP_STATE } from "../platform/storage/keys.js";

const { key: KEY, rev: REVISION } = SETUP_STATE;

/**
 * What a helper goes through once when setting the page up for someone, in the
 * order a checklist shows it; "simpleMode" ends it.
 */
export const SETUP_STEPS = [
  "signedIn",
  "sources",
  "town",
  "shortcuts",
  "primarySources",
  "regionalOutlets",
  "textSize",
  "helperName",
  "simpleMode",
] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/** "skipped": the helper decided against it, so the checklist needn't ask again. */
export type StepState = "open" | "done" | "skipped";

export interface SetupProgress {
  steps: { step: SetupStep; state: StepState }[];
  /** Steps no longer open. */
  settled: number;
  total: number;
  /** The first open step, or null when setup is finished. */
  next: SetupStep | null;
}

/** Steps that belong to the signed-in account: open again after signing out. */
const ACCOUNT_STEPS: readonly SetupStep[] = ["signedIn", "sources", "primarySources", "regionalOutlets"];

/**
 * Which setup steps are done on this device, so a checklist can show progress
 * across visits. PROFILE tier, but account-bound: never exported (a new
 * computer has its own setup), kept when a settings file is loaded.
 */
export class SetupStore {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly storage: StorageFacade) {}

  async progress(): Promise<SetupProgress> {
    const stored = await this.load();
    const steps = SETUP_STEPS.map((step) => ({ step, state: stored[step] ?? ("open" as const) }));
    const open = steps.filter((s) => s.state === "open");
    return { steps, settled: steps.length - open.length, total: steps.length, next: open[0]?.step ?? null };
  }

  /** Record a step ("open" takes it back). Writes only if something changes. */
  mark(step: SetupStep, state: StepState = "done"): Promise<void> {
    return this.change((s) => {
      if (state === "open") delete s[step];
      else s[step] = state;
    });
  }

  /** Signed out: the steps that belonged to the account are open again. */
  resetAccountSteps(): Promise<void> {
    return this.change((s) => {
      for (const step of ACCOUNT_STEPS) delete s[step];
    });
  }

  private change(edit: (state: Partial<Record<SetupStep, "done" | "skipped">>) => void): Promise<void> {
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
  private async load(): Promise<Partial<Record<SetupStep, "done" | "skipped">>> {
    const raw = await this.storage.get<Record<string, unknown>>("PROFILE", KEY, REVISION);
    const out: Partial<Record<SetupStep, "done" | "skipped">> = {};
    for (const step of SETUP_STEPS) {
      const v = raw?.[step];
      if (v === "done" || v === "skipped") out[step] = v;
    }
    return out;
  }
}

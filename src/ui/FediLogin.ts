/**
 * First-run login view. There is no global Fediverse login, so the user types
 * their instance domain; this view collects it and hands it back so the app can
 * drive `OAuthClient` (register → authorize → exchange). DOM only — it never
 * touches network or storage itself: it emits the instance the user entered and
 * renders whatever progress/error the app reports back.
 */
export class FediLogin {
  constructor(
    private readonly root: HTMLElement,
    private readonly onSubmit: (instance: string) => void,
  ) {}

  /** Render the instance-input form into the root. */
  render(): void {
    void this.root;
    void this.onSubmit;
    throw new Error("FediLogin.render not implemented (Phase 1B)");
  }

  /** Reflect an in-flight or failed auth attempt back to the user. */
  setStatus(_status: "idle" | "pending" | "error", _message?: string): void {
    throw new Error("FediLogin.setStatus not implemented (Phase 1B)");
  }
}

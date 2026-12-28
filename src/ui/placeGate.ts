/**
 * What a place field's text means for going on. A place counts only when it was picked from the
 * matches; text that is still in the field (typed, never searched, or edited after the choice) is
 * not one. A picker hands its gate to the step or window around it: asked before leaving, the gate
 * says whether to go on — and if not, has already run the search for the text, so the user sees
 * what to pick from.
 */
export class PlaceGate {
  /** Set by the picker: the text now in its field, and the search it starts (with the "pick one" note). */
  private read: () => string = () => "";
  private search: () => void = () => {};

  attach(read: () => string, search: () => void): void {
    this.read = read;
    this.search = search;
  }

  /** Text is in the field that is not a chosen place. An empty field is nothing to confirm. */
  hasUnconfirmed(): boolean {
    return this.read().trim() !== "";
  }

  /** True: nothing is left unconfirmed, go on. False: stay — the search for the text has been run. */
  allowsLeaving(): boolean {
    if (!this.hasUnconfirmed()) return true;
    this.search();
    return false;
  }
}

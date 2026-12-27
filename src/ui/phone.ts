import { getConfig } from "../config/Config.js";

/**
 * What a phone asks for beyond a narrow page: held sideways it is wide and very short
 * (`styles/phone.css` answers to `data-short`), the bar must not eat the height, and turned
 * round it has to stay at what is being read.
 */

let query: MediaQueryList | null = null;
const listeners: (() => void)[] = [];

/** Keep `data-short` on the document in step with how the phone is held. Asked for as often as wanted, done once. */
export function watchShort(): void {
  if (query || typeof matchMedia !== "function") return;
  // By touch only: a low window on a computer keeps the layout made for it. By its shape as
  // well: with the keyboard open an upright phone is low, too.
  query = matchMedia(`(max-height: ${getConfig().ui.phone.shortMaxHeightPx}px) and (orientation: landscape) and (pointer: coarse)`);
  const root = document.documentElement;
  const sync = (): void => {
    if (root.hasAttribute("data-short") === query!.matches) return;
    root.toggleAttribute("data-short", query!.matches);
    for (const listener of listeners) listener();
  };
  // With the window's own event, which comes before the query's: whoever goes by the new
  // layout then (`holdPlace`) finds it complete.
  window.addEventListener("resize", sync);
  query.addEventListener("change", sync);
  sync();
}

export function isShort(): boolean {
  return query?.matches ?? false;
}

/** The phone was turned: `data-short` is as it is to be already. */
export function onShortChange(listener: () => void): void {
  listeners.push(listener);
}

/** Where the page is, in which direction it last moved, from where on, and whether the bar is out of the way. */
export interface BarState {
  y: number;
  isDown: boolean;
  turnedAt: number;
  isAway: boolean;
}
export const BAR_AT_TOP: BarState = { y: 0, isDown: false, turnedAt: 0, isAway: false };

/**
 * The bar goes while the page is read downwards, and is back at the first move up and at the
 * top. A jump of more than a screen (`page`) is no reading: another view, or a place gone back to.
 */
export function moveBar(state: BarState, y: number, page: number, limits: { barHideAfterPx: number; barShowAfterPx: number }): BarState {
  if (y <= 0) return BAR_AT_TOP;
  if (y === state.y) return state;
  if (Math.abs(y - state.y) > page) return { ...state, y, turnedAt: y };
  const isDown = y > state.y;
  const turnedAt = isDown === state.isDown ? state.turnedAt : state.y;
  const isAway = isDown ? state.isAway || y - turnedAt >= limits.barHideAfterPx : state.isAway && turnedAt - y < limits.barShowAfterPx;
  return { y, isDown, turnedAt, isAway };
}

/** How far the page was scrolled along (`scrollAlong`) since the bar last looked. */
let along = 0;

/**
 * Something above what is being looked at has become higher (or, below 0, lower) by so much: scroll the page along.
 * To the user it stands still, and so it does to the bar. Returns how far it went: whole pixels, and not past the page's ends.
 */
export function scrollAlong(by: number): number {
  if (by === 0) return 0;
  const from = window.scrollY;
  window.scrollBy(0, by);
  const moved = window.scrollY - from;
  along += moved;
  return moved;
}

/** Let `bars` (class `is-away`) go and come with the scrolling of `scroller`, on a phone held sideways. The keyboard brings them back. */
export function hideWhileReading(scroller: Window | HTMLElement, bars: readonly HTMLElement[]): void {
  let state = BAR_AT_TOP;
  const top = (): number => (scroller instanceof Window ? scroller.scrollY : scroller.scrollTop);
  const page = (): number => (scroller instanceof Window ? scroller.innerHeight : scroller.clientHeight);
  const set = (next: BarState): void => {
    state = next;
    for (const bar of bars) bar.classList.toggle("is-away", state.isAway && isShort());
  };
  const onScroll = (): void => {
    if (scroller instanceof Window && along !== 0) {
      state = { ...state, y: state.y + along, turnedAt: state.turnedAt + along };
      along = 0;
    }
    set(moveBar(state, top(), page(), getConfig().ui.phone));
  };
  scroller.addEventListener("scroll", onScroll, { passive: true });
  for (const bar of bars) bar.addEventListener("focusin", () => set({ ...state, isAway: false, turnedAt: state.y }));
}

/** How far something is read: which of its pieces, in page order, stands at the upper edge, and how much of that is above it. */
export interface ReadTo {
  piece: number;
  share: number;
}

/** Null: from the top. */
export function readTo(scroller: HTMLElement, pieces: Iterable<Element>): ReadTo | null {
  if (scroller.scrollTop <= 0) return null;
  const { top: edge } = scroller.getBoundingClientRect();
  for (const [piece, element] of [...pieces].entries()) {
    const { top, bottom, height } = element.getBoundingClientRect();
    if (height > 0 && bottom > edge) return { piece, share: (edge - top) / height };
  }
  return null;
}

/** Scroll there again, also if the lines have another length by now. */
export function returnTo(scroller: HTMLElement, pieces: Iterable<Element>, { piece, share }: ReadTo): void {
  const box = [...pieces][piece]?.getBoundingClientRect();
  if (box) scroller.scrollBy(0, box.top + share * box.height - scroller.getBoundingClientRect().top);
}

/**
 * Turned round, the phone shows the same text in lines of another length: what was at the top of
 * the screen would be somewhere else. Note which of `pieces` (in page order) stands there, below
 * the `bar` if that is on show, and how far it is read — and put it there again.
 */
export function holdPlace(scroller: Window | HTMLElement, bar: HTMLElement, pieces: () => Iterable<Element>): void {
  if (typeof matchMedia !== "function" || !matchMedia("(pointer: coarse)").matches) return; // a computer isn't turned round
  const isPage = scroller instanceof Window;
  const width = (): number => (isPage ? document.documentElement.clientWidth : scroller.clientWidth);
  /** Where the readable part begins. */
  const edge = (): number => {
    const top = isPage ? 0 : scroller.getBoundingClientRect().top;
    return bar.classList.contains("is-away") ? top : Math.max(top, bar.getBoundingClientRect().bottom);
  };
  let place: { piece: Element; share: number } | null = null;
  let was = width();
  let waiting = 0;
  const note = (): void => {
    place = null;
    if ((isPage ? scroller.scrollY : scroller.scrollTop) <= 0) return; // the top stays the top
    const from = edge();
    for (const piece of pieces()) {
      const { top, bottom, height } = piece.getBoundingClientRect();
      if (height === 0 || bottom <= from) continue;
      place = { piece, share: (from - top) / height };
      return;
    }
  };
  /** Which of the two it is, the width tells: the browser scrolls by itself when a phone is turned, and may say so first. */
  const settle = (): void => {
    waiting = 0;
    const isTurned = width() !== was;
    was = width();
    if (!isTurned || !place?.piece.isConnected) return note();
    // The browser holds on to a piece of its own choice, in part, and would add that to ours.
    const { style } = isPage ? document.documentElement : scroller;
    style.setProperty("overflow-anchor", "none");
    const { top, height } = place.piece.getBoundingClientRect();
    if (height > 0) scroller.scrollBy(0, top + place.share * height - edge());
    requestAnimationFrame(() => requestAnimationFrame(() => style.removeProperty("overflow-anchor")));
  };
  scroller.addEventListener("scroll", () => (waiting ||= requestAnimationFrame(settle)), { passive: true });
  window.addEventListener("resize", settle);
}

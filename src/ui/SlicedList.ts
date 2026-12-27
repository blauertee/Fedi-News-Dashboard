import type { StorySnapshot } from "./editionPage.js";
import type { Near } from "../app/EditionStore.js";
import { getConfig } from "../config/Config.js";
import { breath } from "../util/breath.js";
import { el } from "./dom.js";
import { scrollAlong } from "./phone.js";

/** A grid has this many columns at most: with a multiple of it in each, several below each other look like one. */
const COLUMNS = 2;

/**
 * A long run of stories that goes on where a grid ends, drawn bit by bit: a few hundred at once
 * keep a slow computer busy for seconds. Each has its place from the start — a `room`, an empty box
 * about as high as a story —, so any place on the page can be gone to.
 * What is on the screen is drawn first, then what follows it, at last what is above; what the
 * user is looking at stays where it is all the while.
 *
 * They stand in several small grids below each other: in a single one every slice would have the
 * browser lay out all the others again.
 */
export class SlicedList {
  private readonly grids: { element: HTMLElement; stories: number }[];
  /** What isn't drawn yet, in page order. */
  private readonly rooms = new Map<HTMLElement, StorySnapshot>();
  private isRunning = false;
  /** Heights are fractions of a pixel, scrolling isn't: what is still owed, or slice by slice it would add up. */
  private owed = 0;

  constructor(
    /** The grid it goes on from, and how many `stories` are in there. */
    grid: HTMLElement,
    stories: number,
    private readonly draw: (story: StorySnapshot) => HTMLElement,
    /** Stories were drawn. */
    private readonly onDrawn: () => void,
  ) {
    this.grids = [{ element: grid, stories }];
  }

  /** Make room for these below the others. */
  reserve(stories: readonly StorySnapshot[]): void {
    const { restSlice } = getConfig().ui.frontPage;
    for (const story of stories) {
      const room = el("div", "room");
      room.dataset["url"] = story.url;
      this.rooms.set(room, story);
      let last = this.grids.at(-1)!;
      if (last.stories >= restSlice && last.stories % COLUMNS === 0) {
        const element = el("div", "grid grid--on");
        last.element.after(element);
        this.grids.push((last = { element, stories: 0 }));
      }
      last.element.append(room);
      last.stories++;
    }
  }

  /** The element of a story of this grid, drawn now if it wasn't; its stub if it was sent away. Null: it isn't in here. */
  show(url: string): HTMLElement | null {
    const child = this.children().find((e) => e.dataset["url"] === url);
    if (!child) return null;
    const isRoom = this.rooms.has(child);
    const element = isRoom ? this.replace(child) : child;
    if (isRoom) this.onDrawn();
    return element.hidden ? (element.nextElementSibling as HTMLElement | null) : element;
  }

  /** Scroll to where `near` says the user was. False: that story isn't in here. */
  returnTo({ url, off }: Near): boolean {
    const at = this.show(url);
    if (!at) return false;
    const y = window.scrollY + at.getBoundingClientRect().top + off;
    window.scrollTo(0, y);
    this.owe(y - window.scrollY);
    return true;
  }

  /** Draw what is on the screen. */
  showInSight(): void {
    this.steadily([...this.rooms.keys()].filter((room) => {
      const { top, bottom } = room.getBoundingClientRect();
      return bottom > 0 && top < window.innerHeight;
    }));
  }

  /** Draw all the rest, for as long as it `isWanted`; called again, it goes on. */
  async run(isWanted: () => boolean): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;
    let y = window.scrollY;
    let movedAt = -Infinity;
    const onScroll = (): void => {
      if (window.scrollY !== y) movedAt = performance.now(); // the user: our own steps are in `y`
      y = window.scrollY;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    try {
      while (this.rooms.size > 0) {
        await breath();
        if (!isWanted()) return;
        const { restSlice, restPauseMs } = getConfig().ui.frontPage;
        const rooms = [...this.rooms.keys()];
        const bottoms = rooms.map((room) => room.getBoundingClientRect().bottom);
        const [from, to] = nextSlice(bottoms, restSlice);
        // For what is above, the page has to be scrolled along: not under a finger that is moving it.
        const rest = bottoms[from]! > 0 ? 0 : movedAt + restPauseMs - performance.now();
        if (rest > 0) {
          await new Promise((resolve) => setTimeout(resolve, rest));
          continue;
        }
        this.steadily(rooms.slice(from, to));
        y = window.scrollY;
      }
    } finally {
      window.removeEventListener("scroll", onScroll);
      this.isRunning = false;
    }
  }

  /** The story at the upper edge of the window, or the last one above it, and how far the page is scrolled past its beginning. */
  near(): Near | undefined {
    const above = this.children().filter((e) => e.offsetParent !== null && e.getBoundingClientRect().top <= 0).at(-1);
    const url = above?.dataset["url"] ?? (above?.previousElementSibling as HTMLElement | null)?.dataset["url"]; // a stub stands behind its story
    return above && url ? { url, off: -above.getBoundingClientRect().top } : undefined;
  }

  /** Draw these, and scroll along with what becomes higher or lower above what the user is looking at. */
  private steadily(rooms: readonly HTMLElement[]): void {
    if (rooms.length === 0) return;
    const held = this.grids[0]!.element.getBoundingClientRect().top < 0 ? this.held(new Set(rooms)) : undefined;
    const before = held?.getBoundingClientRect().top ?? 0;
    for (const room of rooms) this.replace(room);
    this.onDrawn();
    if (!held) return;
    const by = held.getBoundingClientRect().top - before + this.owed;
    this.owe(by - scrollAlong(by));
  }

  private owe(left: number): void {
    this.owed = Math.abs(left) < 1 ? left : 0; // more than that: the page ended
  }

  /** The first thing on the screen that doesn't change now. */
  private held(changing: ReadonlySet<HTMLElement>): HTMLElement | undefined {
    const below: HTMLElement[] = [];
    for (let e = this.grids.at(-1)!.element.nextElementSibling; e; e = e.nextElementSibling) below.push(e as HTMLElement);
    return [...this.children(), ...below].find((e) => {
      const { top, bottom, height } = e.getBoundingClientRect();
      return height > 0 && bottom > 0 && top < window.innerHeight && !changing.has(e);
    });
  }

  private replace(room: HTMLElement): HTMLElement {
    const element = this.draw(this.rooms.get(room)!);
    this.rooms.delete(room);
    room.replaceWith(element);
    return element;
  }

  private children(): HTMLElement[] {
    return this.grids.flatMap(({ element }) => [...element.children] as HTMLElement[]);
  }
}

/**
 * Which of the undrawn stories are next, by where they end on the screen (`bottoms`, in page
 * order): `size` from the first one on that isn't above the window; if all are, the ones closest above it.
 */
export function nextSlice(bottoms: readonly number[], size: number): [from: number, to: number] {
  const first = bottoms.findIndex((bottom) => bottom > 0);
  if (first < 0) return [Math.max(0, bottoms.length - size), bottoms.length];
  return [first, Math.min(bottoms.length, first + size)];
}

import type { HashtagEvidenceKnobs } from "../config/hashtagConfig.js";

/**
 * How interested is the user in a topic, and how sure can we be?
 * (docs/HASHTAG-FOLLOW.md §1.) Pure functions of the exposure log — no DOM, no
 * storage, no clock.
 *
 * The unit of evidence is a **story that was really shown**: opened (1) or not
 * (0). Each story gets the chance `q` that this user would have opened *any*
 * story there and then — from the place on the page, how much they read that day
 * and how fond they are of the outlet. A topic's interest is an odds multiplier
 * `θ` on top of that:
 *
 *     logit P(opened) = logit q + ln θ        (θ = 1: no special interest)
 *
 * Two questions are asked of the same likelihood, summed on a grid over ln θ:
 *
 *  - `lift(level)` — the posterior quantile of θ under a sceptical prior centred
 *    on "no special interest": *how large* is the interest, at least?
 *  - `logE` — the evidence ratio "θ > 1" over "θ = 1". Its expectation is at most
 *    1 when there is no interest, at every moment (it is a test martingale), so
 *    the chance that it *ever* passes `m/α` is at most `α/m`. That is what keeps
 *    testing hundreds of topics every day from finding interests by luck.
 */

/**
 * Where on the front page a story stood. An edition is a few short views, so what
 * matters is not a running number but the kind of place: the larger story of the
 * overview or of a section, the rows below it (the further down, the fewer get as
 * far), and the two text-only blocks of the overview.
 */
export const ZONES = ["lead", "top", "sectionLead", "row", "lowRow", "followUp", "topics"] as const;
export type Zone = (typeof ZONES)[number];

/** One story the user was shown, as the model sees it. */
export interface ShownStory {
  /** Short hash of the story's address. */
  id: string;
  /** When it was first really visible (epoch ms). */
  at: number;
  zone: Zone;
  outlet: string;
  /** The hashtags its topics stand for, as tag keys (`topicSource.byTag`). */
  tags: string[];
  /** When it was opened or played (epoch ms). */
  opened?: number;
  /** Sent away with "Less like this". */
  dismissed?: boolean;
  /** Came in through this followed tag. */
  via?: string;
}

export interface TopicEvidence {
  tag: string;
  /** Stories shown / opened on days with any reading. */
  shown: number;
  opened: number;
  /** What an ordinary topic would have got in the same places on the same days. */
  expected: number;
  /** Distinct days with an open, the time between first and last, and outlets opened. */
  days: number;
  spanMs: number;
  outlets: number;
  /** Largest share of the shown stories that comes from one outlet. */
  topOutletShare: number;
  shownOutlets: number;
  /** ln of the evidence ratio against "no special interest". */
  logE: number;
  /** Lower credible bound of θ at the configured level, and its median. */
  liftLow: number;
  liftMid: number;
  /** The chance to open an average story of the topic, at `liftLow`. */
  openRateLow: number;
}

const GRID_MIN = -3;
const GRID_MAX = 5;
const GRID_STEP = 0.1;
const GRID: readonly number[] = Array.from(
  { length: Math.round((GRID_MAX - GRID_MIN) / GRID_STEP) + 1 },
  (_, i) => GRID_MIN + i * GRID_STEP,
);
/** θ − 1 at each grid point. */
const GRID_ODDS: readonly number[] = GRID.map((x) => Math.exp(x) - 1);
const DAY_MS = 24 * 60 * 60 * 1000;

/** The model of one user: every logged story with its baseline chance and likelihood. */
export class EvidenceModel {
  /** Stories on days with at least one open, with everything worked out. */
  private readonly rows: Row[];
  private readonly byTag = new Map<string, Row[]>();
  /** Opens per shown story on reading days. */
  readonly openRate: number;
  readonly shown: number;
  readonly opened: number;
  /** How many topics have enough stories to be tested at all (the `m` of the correction). */
  readonly tested: number;

  constructor(
    log: readonly ShownStory[],
    private readonly now: number,
    private readonly knobs: HashtagEvidenceKnobs,
  ) {
    const recent = log.filter((s) => s.at <= now && now - s.at <= knobs.keepMs);
    // A day without a single open says nothing about preferences: nobody was
    // reading (a new tab opened on the way to somewhere else).
    const readingDays = new Set(recent.filter((s) => s.opened !== undefined).map((s) => dayOf(s.at)));
    const days = recent.map((s) => dayOf(s.at));
    const read = recent.filter((_, i) => readingDays.has(days[i]!));
    const readDays = days.filter((d) => readingDays.has(d));
    this.shown = read.length;
    this.opened = read.filter((s) => s.opened !== undefined).length;
    this.openRate = this.shown === 0 ? 0 : this.opened / this.shown;
    const q = baseline(read, readDays, knobs);
    this.rows = read.map((story, i) => ({ story, day: readDays[i]!, q: q[i]! }));
    for (const row of this.rows) {
      for (const tag of new Set(row.story.tags)) {
        const list = this.byTag.get(tag);
        if (list) list.push(row);
        else this.byTag.set(tag, [row]);
      }
    }
    this.tested = [...this.byTag.values()].filter((r) => r.length >= knobs.minShown).length;
  }

  tags(): string[] {
    return [...this.byTag.keys()];
  }

  /** Opened stories with the tag, for a cheap first look. */
  openedWith(tag: string): number {
    return (this.byTag.get(tag) ?? []).filter((r) => r.story.opened !== undefined).length;
  }

  /** When the last `count` stories with the tag began to be shown; −∞ if there weren't that many. */
  shownSince(tag: string, count: number): number {
    const times = (this.byTag.get(tag) ?? []).map((r) => r.story.at).sort((a, b) => b - a);
    return times[count - 1] ?? -Infinity;
  }

  /** How much of `a`'s shown stories carry one of `others` too (0..1). */
  overlap(a: string, others: ReadonlySet<string>): number {
    const rows = this.byTag.get(a) ?? [];
    if (rows.length === 0) return 0;
    return rows.filter((r) => r.story.tags.some((t) => t !== a && others.has(t))).length / rows.length;
  }

  /**
   * Whether it is worth working out the evidence at all: false means that `liftLow` is
   * certainly below `minLift`. The posterior is log-concave; where it doesn't rise at
   * `minLift` any more its peak lies below, and at least a third of it below the peak. A
   * sum over the stories instead of one over stories times grid — and most topics end here.
   */
  mayExceedUsual(tag: string): boolean {
    const { minLift, priorSd } = this.knobs;
    const rows = this.byTag.get(tag) ?? [];
    const weights = this.weights(rows);
    const slope = rows.reduce((sum, { story, q }, i) => {
      const expected = (minLift * q) / (1 + (minLift - 1) * q);
      return sum + weights[i]! * ((story.opened === undefined ? 0 : 1) - expected);
    }, 0);
    return slope > Math.log(minLift) / priorSd ** 2;
  }

  /** The evidence for one topic, optionally only from stories shown since `since`. */
  assess(tag: string, since = 0): TopicEvidence {
    const rows = (this.byTag.get(tag) ?? []).filter((r) => r.story.at >= since);
    const opened = rows.filter((r) => r.story.opened !== undefined);
    const times = opened.map((r) => r.story.opened!);
    const weights = this.weights(rows);
    const ll = this.likelihood(rows, weights);
    const posterior = normalise(GRID.map((x, g) => ll[g]! - (x * x) / (2 * this.knobs.priorSd ** 2)));
    const liftLow = Math.exp(quantile(posterior, 1 - this.knobs.credibleLevel));
    const meanQ = rows.length === 0 ? this.openRate : rows.reduce((s, r) => s + r.q, 0) / rows.length;
    const outletCounts = counts(rows.map((r) => r.story.outlet));
    return {
      tag,
      shown: rows.length,
      opened: opened.length,
      expected: rows.reduce((s, r) => s + r.q, 0),
      days: new Set(times.map(dayOf)).size,
      spanMs: times.length === 0 ? 0 : Math.max(...times) - Math.min(...times),
      outlets: new Set(opened.map((r) => r.story.outlet)).size,
      topOutletShare: rows.length === 0 ? 1 : Math.max(...outletCounts.values()) / rows.length,
      shownOutlets: outletCounts.size,
      logE: logEvidence(ll, this.knobs.alternativeSd),
      liftLow,
      liftMid: Math.exp(quantile(posterior, 0.5)),
      openRateLow: logistic(logit(clamp(meanQ, this.knobs)) + Math.log(liftLow)),
    };
  }

  /** The posterior chance that θ is above `lift`, from stories shown since `since`. */
  chanceAbove(tag: string, lift: number, since = 0): number {
    const rows = (this.byTag.get(tag) ?? []).filter((r) => r.story.at >= since);
    const ll = this.likelihood(rows, this.weights(rows));
    const posterior = normalise(GRID.map((x, g) => ll[g]! - (x * x) / (2 * this.knobs.priorSd ** 2)));
    return posterior.reduce((sum, p, g) => (GRID[g]! > Math.log(lift) ? sum + p : sum), 0);
  }

  /**
   * Weighted log-likelihood ratio against θ = 1 at each grid point. With the odds
   * of `q` multiplied by θ the chance is `θq / (1 + (θ−1)q)`, so an unopened story
   * adds `−ln(1 + (θ−1)q)` and an opened one `ln θ` on top.
   */
  private likelihood(rows: readonly Row[], weights: readonly number[]): number[] {
    const ll = new Array<number>(GRID.length).fill(0);
    rows.forEach((row, i) => {
      const { story, q } = row;
      const unopened = (row.unopened ??= Float64Array.from(GRID_ODDS, (odds) => Math.log1p(odds * q)));
      const opened = story.opened !== undefined;
      const w = weights[i]!;
      for (let g = 0; g < GRID.length; g++) {
        ll[g]! += w * ((opened ? GRID[g]! : 0) - unopened[g]!);
      }
    });
    return ll;
  }

  /**
   * How much each story counts. Older ones fade (`halfLifeMs`), and one day
   * counts for at most `dailyOpensCap` opens: ten reports on the same flood read
   * in one evening are one afternoon's curiosity, not ten signs of an interest.
   */
  private weights(rows: readonly Row[]): number[] {
    const opensPerDay = counts(rows.filter((r) => r.story.opened !== undefined).map((r) => r.day));
    return rows.map((r) => {
      const fade = 2 ** (-(this.now - r.story.at) / this.knobs.halfLifeMs);
      // A story sent away is a stronger "no" than one merely passed over.
      const no = r.story.dismissed && r.story.opened === undefined ? this.knobs.dismissWeight : 1;
      return no * fade * Math.min(1, this.knobs.dailyOpensCap / (opensPerDay.get(r.day) ?? 1));
    });
  }
}

/** Whether the evidence alone would justify acting, or what is still missing. */
export function evidenceGaps(e: TopicEvidence, model: EvidenceModel, knobs: HashtagEvidenceKnobs): EvidenceGap[] {
  const gaps: EvidenceGap[] = [];
  if (model.shown < knobs.minShownTotal || model.opened < knobs.minOpenedTotal) gaps.push("userUnknown");
  if (e.shown < knobs.minShown || e.opened < knobs.minOpened) gaps.push("fewStories");
  if (e.days < knobs.minDays || e.spanMs < knobs.minSpanMs) gaps.push("notSustained");
  if (e.outlets < knobs.minOutlets) gaps.push("oneOutlet");
  if (e.liftLow < knobs.minLift) gaps.push("notMoreThanUsual");
  if (e.logE < Math.log(Math.max(1, model.tested) / knobs.falseFollowBudget)) gaps.push("couldBeChance");
  return gaps;
}

export type EvidenceGap =
  | "userUnknown"
  | "fewStories"
  | "notSustained"
  | "oneOutlet"
  | "notMoreThanUsual"
  | "couldBeChance";

// ---- the baseline --------------------------------------------------------------

interface Row {
  story: ShownStory;
  day: number;
  /** The baseline chance to open it. */
  q: number;
  /** `ln(1 + (θ−1)·q)` at each grid point, once asked for: a story counts for each of its topics. */
  unopened?: Float64Array;
}

/**
 * The chance that this user opens a story whatever it is about: their overall
 * rate × zone of the page × outlet × day. Each factor is observed over expected
 * opens, shrunk toward its prior by pseudo-opens. Outlet and day only ever
 * *raise* the expectation (factor ≥ 1), which can only make a topic look less
 * interesting: fondness for one paper, or an evening of reading everything,
 * must not pass for an interest in a subject.
 */
export function baseline(stories: readonly ShownStory[], days: readonly number[], knobs: HashtagEvidenceKnobs): number[] {
  const opened = stories.map((s) => (s.opened === undefined ? 0 : 1));
  const total = opened.reduce<number>((a, b) => a + b, 0);
  const rate = stories.length === 0 ? 0 : total / stories.length;
  let expected = stories.map(() => rate);
  const apply = (
    key: (s: ShownStory, i: number) => string | number,
    strength: number,
    prior: (k: string | number) => number,
    floor: number,
    counts: (s: ShownStory) => boolean = () => true,
  ): void => {
    const seen = new Map<string | number, { o: number; e: number }>();
    stories.forEach((s, i) => {
      const k = key(s, i);
      const at = seen.get(k) ?? { o: 0, e: 0 };
      if (counts(s)) {
        at.o += opened[i]!;
        at.e += expected[i]!;
      }
      seen.set(k, at);
    });
    expected = expected.map((e, i) => {
      const k = key(stories[i]!, i);
      const { o, e: sum } = seen.get(k)!;
      return e * Math.max(floor, (o + strength * prior(k)) / (sum + strength));
    });
  };
  // What a followed tag brought was picked by interest and mostly stands in a block of
  // its own: it must not teach the model that this block is opened a lot anyway.
  apply((s) => s.zone, knobs.zoneStrength, (z) => knobs.zonePrior[z as Zone], 0, (s) => s.via === undefined);
  apply((s) => s.outlet, knobs.outletStrength, () => 1, 1);
  apply((_, i) => days[i]!, knobs.dayStrength, () => 1, 1);
  return expected.map((q) => clamp(q, knobs));
}

/** ln of the likelihood ratio, averaged over a half-normal spread of real interests (θ > 1). */
function logEvidence(ll: readonly number[], sd: number): number {
  let top = -Infinity;
  const terms: number[] = [];
  let mass = 0;
  GRID.forEach((x, g) => {
    if (x < GRID_STEP / 2) return;
    const w = Math.exp(-(x * x) / (2 * sd * sd));
    mass += w;
    const term = Math.log(w) + ll[g]!;
    terms.push(term);
    top = Math.max(top, term);
  });
  return top + Math.log(terms.reduce((s, t) => s + Math.exp(t - top), 0)) - Math.log(mass);
}

function normalise(logs: readonly number[]): number[] {
  const top = Math.max(...logs);
  const raw = logs.map((l) => Math.exp(l - top));
  const sum = raw.reduce((a, b) => a + b, 0);
  return raw.map((r) => r / sum);
}

/** The grid point below which `level` of the posterior lies (rounded down). */
function quantile(posterior: readonly number[], level: number): number {
  let sum = 0;
  for (let g = 0; g < posterior.length; g++) {
    sum += posterior[g]!;
    if (sum >= level) return GRID[g]! - GRID_STEP / 2;
  }
  return GRID_MAX;
}

function counts<K>(keys: readonly K[]): Map<K, number> {
  const out = new Map<K, number>();
  for (const k of keys) out.set(k, (out.get(k) ?? 0) + 1);
  return out;
}

const logit = (p: number): number => Math.log(p / (1 - p));
const logistic = (x: number): number => 1 / (1 + Math.exp(-x));
const clamp = (q: number, k: HashtagEvidenceKnobs): number => Math.min(k.maxOpenChance, Math.max(k.minOpenChance, q));

/** The local calendar day, as a number. */
export function dayOf(at: number): number {
  const d = new Date(at);
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
}

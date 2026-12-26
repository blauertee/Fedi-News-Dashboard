import type { NewsItem } from "../domain/models.js";
import type { GateProblem, StoryGate } from "./gate.js";
import { isBoostedOnly } from "../pipeline/sharers.js";
import { siteOf } from "./sourceKind.js";

/**
 * Whose stories the page leaves out, and why — so that a source that is gone altogether
 * is seen in the settings instead of missed. Pure.
 */
export interface LeftOut {
  /** A followed account's own posts, by its address; or what was only boosted, by website. */
  acct?: string;
  site?: string;
  /** Its stories in the pool that may be on the page, and those that may not. */
  shown: number;
  hidden: number;
  /** The most frequent reason first. Empty: the account posts links, but none of them led to a story. */
  why: { problem: GateProblem; count: number }[];
}

/**
 * `items`: the pool, unexpired. `linking`: the followed accounts that have posted links
 * lately (`SourceBook.linking`). Who isn't on the page at all comes first, then who misses the most.
 */
export function leftOut(items: readonly NewsItem[], gate: Pick<StoryGate, "problem">, linking: readonly string[] = []): LeftOut[] {
  const rows = new Map<string, { row: Omit<LeftOut, "why">; why: Map<GateProblem, number> }>();
  const note = (key: string, who: Pick<LeftOut, "acct" | "site">, problem: GateProblem | null): void => {
    const entry = rows.get(key) ?? rows.set(key, { row: { ...who, shown: 0, hidden: 0 }, why: new Map() }).get(key)!;
    if (problem === null) entry.row.shown += 1;
    else {
      entry.row.hidden += 1;
      entry.why.set(problem, (entry.why.get(problem) ?? 0) + 1);
    }
  };
  for (const item of items) {
    if (item.viaTag) continue;
    const problem = gate.problem(item);
    if (isBoostedOnly(item)) note(siteOf(item.outletDomain), { site: siteOf(item.outletDomain) }, problem);
    else for (const acct of new Set(Object.values(item.sharers).flatMap((s) => (s.followed && s.acct ? s.acct : [])))) note(`@${acct}`, { acct }, problem);
  }
  const missing = [...rows.values()]
    .filter(({ row }) => row.hidden > 0)
    .map(({ row, why }): LeftOut => ({ ...row, why: [...why].map(([problem, count]) => ({ problem, count })).sort((a, b) => b.count - a.count) }));
  const silent = linking.filter((acct) => !rows.has(`@${acct}`)).map((acct): LeftOut => ({ acct, shown: 0, hidden: 0, why: [] }));
  const rank = (r: LeftOut): number => (r.shown === 0 ? 0 : 2) + (r.acct ? 0 : 1);
  return [...missing, ...silent].sort((a, b) => rank(a) - rank(b) || b.hidden - a.hidden || (nameOf(a) < nameOf(b) ? -1 : 1));
}

const nameOf = (r: LeftOut): string => r.acct ?? r.site ?? "";

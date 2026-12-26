import type { HashtagProblem, TagNotice, TagReason } from "../hashtags/state.js";
import { format, formatNumber, getStrings, plural } from "../lang/Strings.js";

const DAYS_PER_WEEK = 7;

/** "12 von 15 Meldungen gelesen in 3 Wochen" — or that it was asked for. */
export function reasonText(r: TagReason): string {
  const s = getStrings().hashtags;
  if (r.explicit) return s.reasonExplicit;
  if (r.shown === 0) return "";
  const weeks = Math.max(1, Math.round(r.days / DAYS_PER_WEEK));
  return `${plural(s.reason, r.shown, { opened: formatNumber(r.opened) })} ${plural(s.reasonWeeks, weeks)}`;
}

/** What the page says about a change. */
export function noticeText(n: TagNotice): string {
  const s = getStrings().hashtags;
  const template = n.kind === "unfollowed" ? s.left[n.why ?? "faded"] : n.reason.explicit ? s.followedExplicit : s.followed;
  return format(template, { tag: n.name });
}

/** Why it can't work right now. */
export function problemText(problem: HashtagProblem): string {
  return getStrings().hashtags.problem[problem];
}

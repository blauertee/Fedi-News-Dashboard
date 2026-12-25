/**
 * The longest delay `setTimeout`/`setInterval` can take: 2³¹−1 ms, 24.8 days. A
 * longer one fires at once — for a repeating timer, a loop that never lets the
 * CPU rest. A platform limit like a unit conversion, not a tunable.
 */
export const MAX_TIMER_MS = 2 ** 31 - 1;

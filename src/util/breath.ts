/**
 * Let the browser react — to a click, to scrolling — between two pieces of work
 * that each keep a slow computer busy for a while. A message rather than a
 * timer: a hidden tab's timers wait up to a minute, and preparing an edition or
 * finishing a refresh there shouldn't.
 */
export function breath(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

/** Work that can stop at any `yield` and go on later. */
export type Steps<T> = Generator<void, T>;

/** Do it all at once. */
export function atOnce<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** Do it in slices of about `sliceMs`, with a breath in between. */
export async function inSlices<T>(steps: Steps<T>, sliceMs: number): Promise<T> {
  let until = performance.now() + sliceMs;
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (performance.now() < until) continue;
    await breath();
    until = performance.now() + sliceMs;
  }
}

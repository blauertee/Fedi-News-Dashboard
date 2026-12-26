/**
 * The commands sent to a browser that it hasn't answered yet — shared by cdp.mjs and
 * marionette.mjs, whose protocols differ only in how a message is written. A browser
 * now and then never answers; without a limit the check would wait for ever, and say nothing.
 */

/** How long a browser may take to answer one command. Far more than any takes, a slow machine included. */
export const ANSWER_MS = 45_000;

/** `promise`, or an error that names `what` if nothing has come of it after `ms`. */
export function inTime(what, promise, ms = ANSWER_MS) {
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer to ${what} after ${ms / 1000} s`)), ms)));
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

export class Replies {
  #waiting = new Map();
  #gone = null;

  /** The answer to command `id`; `what` is its name. */
  wait(id, what) {
    if (this.#gone) return Promise.reject(new Error(`${what}: ${this.#gone}`));
    const answer = new Promise((resolve, reject) => this.#waiting.set(id, { what, resolve, reject }));
    return inTime(what, answer).finally(() => this.#waiting.delete(id));
  }

  has(id) {
    return this.#waiting.has(id);
  }

  resolve(id, value) {
    this.#waiting.get(id)?.resolve(value);
  }

  reject(id, error) {
    this.#waiting.get(id)?.reject(error);
  }

  /** Nothing more will be answered: say so at once to whoever waits, and to whoever asks from now on. */
  end(why) {
    this.#gone ??= why;
    for (const { what, reject } of this.#waiting.values()) reject(new Error(`${what}: ${why}`));
  }
}

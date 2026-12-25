import { webext } from "../platform/ext/webext.js";
import { installBaseListeners } from "./backgroundBase.js";
import { loadConfig, getConfig } from "../config/Config.js";
import { bootstrapPlatform } from "../app/Bootstrap.js";
import { BackgroundRefresher } from "../app/BackgroundRefresher.js";
import type { IdleState } from "../app/BackgroundPolicy.js";
import { createLogger } from "../util/log.js";

/**
 * The Firefox background (MV3 event page): the shared toolbar/install
 * listeners, plus the **background refresh** that keeps the wall fresh for the
 * next new tab while no dashboard tab is open (`app/BackgroundRefresher`).
 *
 * An event page is loaded when one of its listeners fires and suspended after
 * ~30 s without extension events or API calls, so nothing lives in globals and
 * every timer is an alarm:
 *
 *  - one named alarm, set for the exact moment the next check is due (the
 *    shared last-refresh time + interval, or the end of a back-off), repeating
 *    every `refresh.background.alarmPeriodMinutes` as a fallback;
 *  - `runtime.onStartup` / `onInstalled` set it to fire
 *    `startupDelayMinutes` after the browser starts (or the add-on updates), so
 *    the first new tab of the day is likely fresh without competing with the
 *    browser's own start-up;
 *  - coming back to the machine (`idle.onStateChanged` → active) checks at once
 *    — checks never touch the network unless a refresh is actually due.
 *
 * The event page is a DOM document of the extension's origin, so it shares
 * IndexedDB, Web Locks and BroadcastChannel with the dashboard tabs, and has
 * the `DOMParser` the pipeline's enricher needs.
 */
const ALARM = "fedi-news:refresh";
const log = createLogger("background");
const ext = webext();

installBaseListeners(ext);

let refresher: Promise<BackgroundRefresher> | null = null;

/** Config, platform and refresher, built once per event-page lifetime. */
function ready(): Promise<BackgroundRefresher> {
  refresher ??= (async () => {
    await loadConfig();
    const { idleThresholdSeconds } = getConfig().refresh.background;
    ext.idle?.setDetectionInterval(idleThresholdSeconds);
    return new BackgroundRefresher({
      platform: bootstrapPlatform(),
      idleState: async (): Promise<IdleState> =>
        ext.idle ? ext.idle.queryState(idleThresholdSeconds) : null,
      online: () => navigator.onLine !== false,
      keepAlive: () => void ext.runtime.getPlatformInfo?.().catch(() => undefined),
    });
  })();
  return refresher;
}

/** (Re)set the one alarm: at `when`, else after a fallback period; always repeating. */
function arm(when: number | null): void {
  const { alarmPeriodMinutes } = getConfig().refresh.background;
  void ext.alarms?.create(ALARM, {
    ...(when !== null ? { when } : { delayInMinutes: alarmPeriodMinutes }),
    periodInMinutes: alarmPeriodMinutes,
  });
}

async function check(trigger: string): Promise<void> {
  const bg = await ready();
  const { next } = await bg.tick(trigger);
  arm(next);
}

/** After a browser start or an add-on update: a warm-up check, a little later. */
async function warmUp(): Promise<void> {
  await ready();
  const { startupDelayMinutes } = getConfig().refresh.background;
  arm(Date.now() + startupDelayMinutes * 60_000);
}

// Listeners first, synchronously (an event page's events are only delivered
// to listeners registered in the script's first run).
ext.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) void check("alarm");
});
ext.runtime.onStartup?.addListener(() => void warmUp());
ext.runtime.onInstalled?.addListener(() => void warmUp());
ext.idle?.onStateChanged.addListener((state) => {
  if (state === "active") void check("active");
});

// Whatever woke us: make sure the alarm exists (Firefox drops alarms when the
// browser closes; `onStartup` re-creates it, this covers anything missed).
void (async () => {
  try {
    if (ext.alarms && !(await ext.alarms.get(ALARM))) await warmUp();
  } catch (err) {
    log.warn("could not check the refresh alarm", err);
  }
})();

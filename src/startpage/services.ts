import type { NetFacade } from "../platform/net/NetFacade.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { DataConsent } from "../platform/ext/DataConsent.js";
import { ShortcutStore } from "./ShortcutStore.js";
import { StartPagePrefs } from "./StartPagePrefs.js";
import { SetupStore } from "./SetupStore.js";
import { WeatherService } from "./weather/WeatherService.js";
import { OpenMeteoProvider } from "./weather/OpenMeteoProvider.js";
import { DailyClipService } from "./clip/DailyClipService.js";
import { PodcastClipProvider } from "./clip/PodcastClipProvider.js";

/** What the start page needs from the platform (`app/Bootstrap`'s `Platform` fits). */
export interface StartPageDeps {
  net: NetFacade;
  storage: StorageFacade;
  locationConsent: DataConsent;
  now?: () => number;
}

/** The start page's stores and services — no view, so a tab and the background share them. */
export interface StartPageServices {
  shortcuts: ShortcutStore;
  prefs: StartPagePrefs;
  setup: SetupStore;
  weather: WeatherService;
  clip: DailyClipService;
  /**
   * The start page's share of a refresh cycle: whatever is switched on and due.
   * Never throws. With nothing switched on it makes no request at all.
   */
  refresh(signal?: AbortSignal): Promise<void>;
}

/** The one place the weather and clip providers are chosen. */
export function createStartPageServices(deps: StartPageDeps): StartPageServices {
  const { net, storage, locationConsent: consent } = deps;
  const now = deps.now ? { now: deps.now } : {};
  const prefs = new StartPagePrefs(storage);
  const weather = new WeatherService({ storage, prefs, consent, provider: new OpenMeteoProvider(net), ...now });
  const clip = new DailyClipService({ net, storage, prefs, provider: new PodcastClipProvider(net), ...now });
  return {
    shortcuts: new ShortcutStore(storage),
    prefs,
    setup: new SetupStore(storage),
    weather,
    clip,
    async refresh(signal) {
      // `allSettled`: an unreadable store must not fail the news refresh either.
      await Promise.allSettled([weather.refreshIfDue(signal), clip.refreshIfDue(signal)]);
    },
  };
}

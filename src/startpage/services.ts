import type { NetFacade } from "../platform/net/NetFacade.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { DataConsent } from "../platform/ext/DataConsent.js";
import { StartPagePrefs } from "./StartPagePrefs.js";
import { SetupStore } from "./SetupStore.js";
import { WeatherService } from "./weather/WeatherService.js";
import { OpenMeteoProvider } from "./weather/OpenMeteoProvider.js";

/** What the start page needs from the platform (`app/Bootstrap`'s `Platform` fits). */
export interface StartPageDeps {
  net: NetFacade;
  storage: StorageFacade;
  locationConsent: DataConsent;
  now?: () => number;
}

/** The start page's stores and services — no view, so a tab and the background share them. */
export interface StartPageServices {
  prefs: StartPagePrefs;
  setup: SetupStore;
  weather: WeatherService;
  /**
   * The start page's share of a refresh cycle: whatever is switched on and due.
   * Never throws. With nothing switched on it makes no request at all.
   */
  refresh(signal?: AbortSignal): Promise<void>;
}

/** The one place the weather provider is chosen. */
export function createStartPageServices(deps: StartPageDeps): StartPageServices {
  const { net, storage, locationConsent: consent } = deps;
  const now = deps.now ? { now: deps.now } : {};
  const prefs = new StartPagePrefs(storage);
  const weather = new WeatherService({ storage, prefs, consent, provider: new OpenMeteoProvider(net), ...now });
  return {
    prefs,
    setup: new SetupStore(storage),
    weather,
    async refresh(signal) {
      // An unreadable store must not fail the news refresh either.
      await weather.refreshIfDue(signal).catch(() => undefined);
    },
  };
}

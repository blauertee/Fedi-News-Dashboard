import type { WeatherPlace, WeatherReport } from "./weather.js";

/**
 * Where weather comes from. One implementation today (`OpenMeteoProvider`);
 * another service is another class behind this, chosen in
 * `startpage/services.ts`. Both calls throw `AppError`s.
 */
export interface WeatherProvider {
  /**
   * Places matching a town name, best first, already rounded to the coarse
   * grid. Called only when someone looks a town up in Settings.
   */
  searchPlaces(query: string, language: string): Promise<WeatherPlace[]>;
  forecast(place: WeatherPlace): Promise<WeatherReport>;
  /** The page the attribution (`startPage.weather.attribution`) links to, shown wherever the data is. */
  readonly attributionUrl: string;
}

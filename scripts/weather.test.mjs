/**
 * The weather view: from an answer of the service to what a click on the glance
 * shows — parts of the day, days, the one sentence in both languages, symbols —
 * and its cache. Runs against `public/dist` (`npm test` builds first). The answers in
 * `fixtures/startpage/` are real ones (Cologne and New York, December 2026; Cologne
 * around the end of summer time, October 2026).
 */
import { readFileSync } from "node:fs";
import { isDeepStrictEqual as same } from "node:util";

process.env.TZ = "Europe/Berlin"; // the reader's clock
const B = "../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;

const { getConfig } = await import(`${B}/config/Config.js`);
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { StartPagePrefs } = await import(`${B}/startpage/StartPagePrefs.js`);
const { WeatherService } = await import(`${B}/startpage/weather/WeatherService.js`);
const { OpenMeteoProvider, parseForecast, conditionOf } = await import(`${B}/startpage/weather/OpenMeteoProvider.js`);
const { forecastView } = await import(`${B}/startpage/weather/forecastView.js`);
const { outlookOf } = await import(`${B}/startpage/weather/outlook.js`);
const { localTime, noonOf, isTimeZone } = await import(`${B}/startpage/weather/localTime.js`);
const { WEATHER_CONDITIONS, glanceOf, isWet, shownChance, summedUp } = await import(`${B}/startpage/weather/weather.js`);
const { asOf, conditionWord, dayName, outlookText, partName } = await import(`${B}/ui/weatherText.js`);
const { weatherSymbol } = await import(`${B}/ui/weatherSymbols.js`);
const L = await import(`${B}/lang/Strings.js`);

const root = new URL("../", import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const fixture = (name) => read(`scripts/fixtures/startpage/open-meteo.${name}.json`);
globalThis.__APP_STRINGS__ = { "en-US": read("public/lang/en-US.json"), "de-DE": read("public/lang/de-DE.json") };
await L.loadStrings("de-DE");

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)}`);
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const place = { name: "Köln", region: "", lat: 50.9, lon: 7 };
const at = (text) => new Date(text).getTime();
const view = (report, now, fetchedAt = now) => forecastView(place, report, fetchedAt, now);
const names = (v) => v.parts.map(partName).join(" | ");

// ---- the request ------------------------------------------------------------------------------
{
  const urls = [];
  const provider = new OpenMeteoProvider({ scrape: async ({ url }) => (urls.push(url), { ok: true, status: 200, json: async () => fixture("week") }) });
  await provider.forecast({ ...place, lat: 50.9375, lon: 6.9603 });
  const q = new URL(urls[0]).searchParams;
  const variables = [...q.get("hourly").split(","), ...q.get("daily").split(",")];
  check("one request for everything", urls.length === 1);
  check("at most ten variables and two weeks: it counts as one call", variables.length <= 10 && Number(q.get("forecast_days")) <= 14, variables);
  check("a day more than is shown, so that yesterday's report fills the view", Number(q.get("forecast_days")) === getConfig().startPage.weather.view.days + 1);
  check("the coordinates are rounded", q.get("latitude") === "50.9" && q.get("longitude") === "7");
  const answer = fixture("week");
  check("the service answers with every variable asked for", q.get("hourly").split(",").every((v) => answer.hourly[v]?.length === 192) && q.get("daily").split(",").every((v) => answer.daily[v]?.length === 8));
}

// ---- parsing ----------------------------------------------------------------------------------
const week = parseForecast(fixture("week"));
{
  const raw = fixture("week").hourly;
  check("a week: 8 days; hours are kept for three", week.days.length === 8 && week.hours.length === 72 && week.timeZone === "Europe/Berlin");
  const h = week.hours[14];
  check("an hour's temperature is that at its start", h.at === raw.time[14] * 1000 && h.temperature === Math.round(raw.temperature_2m[14]) && h.feelsLike === Math.round(raw.apparent_temperature[14]));
  check("…its rain and gusts are those until its end, which the service gives an hour later",
    week.hours.every((x, i) => x.precipitation === raw.precipitation_probability[i + 1] / 100 && x.gusts === Math.round(raw.wind_gusts_10m[i + 1]) && x.condition === conditionOf(raw.weather_code[i + 1])));
  // Rain in the night to the 27th makes that day's worst code "rain" and its chance 65 %.
  const sunday = week.days[1];
  check("a day is summed up by its daytime, not by a shower at night", sunday.condition === "partlyCloudy" && sunday.precipitation === 0.48 && fixture("week").daily.weather_code[1] === 63, sunday);
  // …which is Saturday's to tell: whoever looks at its line must not take the night for dry.
  const saturday = week.days[0];
  const nightly = Math.max(...week.hours.filter((h) => h.at >= at("2026-12-26T23:00") && h.at < at("2026-12-27T06:00")).map((h) => h.precipitation));
  check("…that shower stands with the day it follows, as that night's", saturday.night === nightly && nightly === 0.65, saturday);
  check("no day says likely rain without a symbol for it, going by the number on show", week.days.every((d) => (shownChance(d.precipitation) ?? 0) < getConfig().startPage.weather.likelyFrom || isWet(d.condition)), week.days);

  // An answer without the newer variables, as another service might give it.
  const old = parseForecast(fixture("forecast"));
  check("missing variables: hours and days all the same, the rest unknown", old.hours.length === 72 && old.days.length === 3 && old.hours.every((x) => x.feelsLike === null && x.precipitation === null && x.gusts === null));
  check("…a day is then as the service sums it up, chance and symbol", old.days[0].precipitation === 1 && old.days[0].condition === "drizzle", old.days[0]);
  const v = view(old, at("2026-12-25T10:00"));
  check("…and the view shows what there is, says that more will come, and promises nothing", v.now !== null && v.parts.length === 4 && v.parts.every((p) => p.precipitation === null) && v.isPartial && v.outlook === null, v);
  const noZone = parseForecast({ ...fixture("week"), timezone: "Mars/Olympus" });
  check("a time zone nobody knows: this device's", noZone.timeZone === null && view(noZone, at("2026-12-26T10:00")).days[0].name === "today");
  const noHours = parseForecast({ ...fixture("week"), hourly: {} });
  check("without hours the days still have the service's own summary", noHours.hours.length === 0 && noHours.days[1].condition === "rain");
}

// ---- parts of the day ---------------------------------------------------------------------------
{
  const cases = [
    ["2026-12-26T06:00", "Vormittag | Nachmittag | Abend | Nacht"],
    ["2026-12-26T10:30", "Vormittag | Nachmittag | Abend | Nacht"],
    ["2026-12-26T11:20", "Nachmittag | Abend | Nacht | Morgen Vormittag"], // the last hour is what "now" says
    ["2026-12-26T14:05", "Nachmittag | Abend | Nacht | Morgen Vormittag"],
    ["2026-12-26T18:00", "Abend | Nacht | Morgen Vormittag | Morgen Nachmittag"],
    ["2026-12-26T22:59", "Nacht | Morgen Vormittag | Morgen Nachmittag | Morgen Abend"],
    ["2026-12-26T23:30", "Nacht | Morgen Vormittag | Morgen Nachmittag | Morgen Abend"],
    ["2026-12-27T00:10", "Nacht | Vormittag | Nachmittag | Abend"], // …and past midnight "morgen" is today
    ["2026-12-27T05:30", "Vormittag | Nachmittag | Abend | Nacht"],
  ];
  for (const [when, want] of cases) check(`parts at ${when}`, names(view(week, at(when))) === want, names(view(week, at(when))));

  const v = view(week, at("2026-12-26T14:05"));
  const between = (a, b) => week.hours.filter((h) => h.at >= at(a) && h.at < at(b)).map((h) => h.temperature);
  check("now is the current hour, as in the glance", v.now.temperature === week.hours[14].temperature && v.now.temperature === glanceOf(place, week, 0, at("2026-12-26T14:05")).now.temperature);
  check("the running part counts from now on: what the afternoon still reaches", v.parts[0].temperature === Math.max(...between("2026-12-26T14:00", "2026-12-26T18:00")));
  check("the night: how cold it gets, across midnight", v.parts[2].temperature === Math.min(...between("2026-12-26T23:00", "2026-12-27T06:00")));
  check("evening in December: the symbol is the night's; of a morning, though half of it is dark, the day's", v.parts.map((p) => p.isDay).join() === "true,false,false,true", v.parts);
  const summer = view({ ...week, hours: week.hours.map((h) => ({ ...h, isDay: localTime(h.at, null).hour < 22 })) }, at("2026-12-26T14:05"));
  check("…and of a light evening too", summer.parts.map((p) => p.isDay).join() === "true,true,false,true");
  check("nothing old, nothing missing", !v.isOld && !v.isPartial);

  const hot = structuredClone(week);
  hot.hours[14].feelsLike = hot.hours[14].temperature - 2;
  check("feels like: two degrees aren't worth a word", view(hot, at("2026-12-26T14:05")).now.feelsLike === null);
  hot.hours[14].feelsLike = hot.hours[14].temperature - 3;
  check("…three are", view(hot, at("2026-12-26T14:05")).now.feelsLike === hot.hours[14].temperature - 3);
}

// ---- days ------------------------------------------------------------------------------------------
{
  const list = (v) => v.days.map(dayName).join(" ");
  check("days: today, tomorrow, then by weekday", list(view(week, at("2026-12-26T10:00"))) === "Heute Morgen Montag Dienstag Mittwoch Donnerstag Freitag", list(view(week, at("2026-12-26T10:00"))));
  const next = view(week, at("2026-12-27T10:00"), at("2026-12-26T20:00"));
  check("from yesterday's report: still seven, beginning today", list(next) === "Heute Morgen Dienstag Mittwoch Donnerstag Freitag Samstag", list(next));
  check("…and it says that it is old", next.isOld && !next.isPartial);
  const later = view(week, at("2026-12-28T12:00"), at("2026-12-26T12:00"));
  check("two days later: what is left, and that more will come", later.days.length === 6 && later.isPartial && later.now !== null);
  const last = view(week, at("2027-01-01T12:00"), at("2026-12-26T12:00"));
  check("when the hours have run out: the days alone", last.now === null && last.parts.length === 0 && last.outlook?.when === undefined && list(last) === "Heute Morgen", last);
  check("a report that doesn't cover today: nothing", view(week, at("2027-01-04T12:00")) === null && view(week, at("2026-12-20T12:00")) === null);

  const holes = fixture("week");
  holes.hourly.temperature_2m.fill(null, 30, 36); // tomorrow morning
  holes.daily.temperature_2m_max[2] = null;
  const v = view(parseForecast(holes), at("2026-12-26T18:00"));
  check("a part without any hours is left out, a day without temperatures too", names(v) === "Abend | Nacht | Morgen Nachmittag | Morgen Abend" && list(v).startsWith("Heute Morgen Dienstag"), [names(v), list(v)]);
}

// ---- rain that comes only at night ----------------------------------------------------------------------
{
  /** A dry week, then the chances (per cent) for some hours: { "2026-12-28T23:00": 70 }. */
  const forecast = (chances, code = 63) => {
    const raw = fixture("week");
    raw.hourly.precipitation_probability.fill(0);
    raw.hourly.weather_code.fill(1);
    raw.daily.precipitation_probability_max.fill(0);
    raw.daily.weather_code.fill(1);
    for (const [when, percent] of Object.entries(chances)) {
      const i = raw.hourly.time.indexOf(at(when) / 1000) + 1; // the service gives an hour's rain with the next
      raw.hourly.precipitation_probability[i] = percent;
      if (percent >= 50) raw.hourly.weather_code[i] = code;
      const d = raw.daily.time.findIndex((t, n) => t * 1000 <= at(when) && at(when) < (raw.daily.time[n + 1] ?? Infinity) * 1000);
      raw.daily.precipitation_probability_max[d] = Math.max(raw.daily.precipitation_probability_max[d], percent);
      if (percent >= 50) raw.daily.weather_code[d] = code;
    }
    return view(parseForecast(raw), at("2026-12-26T14:05")).days;
  };
  const line = (d) => [d.condition, shownChance(d.precipitation), shownChance(d.night)];
  const is = (name, days, n, want) => check(`rain at night: ${name}`, same(line(days[n]), want), line(days[n]));
  const wet = forecast({ "2026-12-28T23:00": 70, "2026-12-29T02:00": 60 });
  is("a dry Monday, and rain in the night after it", wet, 2, ["clear", null, 0.7]);
  is("…which isn't Tuesday's, though half of it is after midnight", wet, 3, ["clear", null, null]);
  is("in the small hours it is the night before's", forecast({ "2026-12-29T04:00": 80 }), 2, ["clear", null, 0.8]);
  is("tonight", forecast({ "2026-12-27T01:00": 40 }), 0, ["clear", null, 0.4]);
  is("last night's is over", forecast({ "2026-12-26T03:00": 90 }), 0, ["clear", null, null]);
  is("by day as well, and as likely: one number does", forecast({ "2026-12-28T12:00": 70, "2026-12-28T23:00": 70 }), 2, ["rain", 0.7, null]);
  is("a chance by day, likely at night: both", forecast({ "2026-12-28T12:00": 30, "2026-12-28T23:00": 80 }), 2, ["clear", 0.3, 0.8]);
  is("a chance by day, a little more at night: not worth two numbers", forecast({ "2026-12-28T12:00": 30, "2026-12-28T23:00": 50 }), 2, ["clear", 0.3, null]);
  is("less than is ever shown", forecast({ "2026-12-28T23:00": 14 }), 2, ["clear", null, null]);
  const bare = fixture("week");
  bare.hourly.precipitation_probability = [];
  check("rain at night: the service's own summary covers it", parseForecast(bare).days.every((d) => d.night === null) && parseForecast(bare).days[1].precipitation === 0.65);
}

// ---- when the clocks change ----------------------------------------------------------------------------
{
  const raw = fixture("clock-change");
  const report = parseForecast(raw);
  check("(the service lets Saturday begin at one o'clock: it takes one offset for the whole answer)", localTime(raw.daily.time[0] * 1000, "Europe/Berlin").hour === 1);
  const saturday = view(report, at("2026-10-24T20:00:00+02:00"));
  check("25 hours: the days keep their names", saturday.days.map(dayName).join(" ") === "Heute Morgen Montag Dienstag Mittwoch Donnerstag Freitag", saturday.days.map(dayName));
  check("…and the parts theirs", names(saturday) === "Abend | Nacht | Morgen Vormittag | Morgen Nachmittag", names(saturday));
  const night = report.hours.filter((h) => h.at >= at("2026-10-24T23:00:00+02:00") && h.at < at("2026-10-25T06:00:00+01:00"));
  check("…the night has eight hours, two o'clock twice", night.length === 8 && saturday.parts[1].temperature === Math.min(...night.map((h) => h.temperature)));
  const twice = [at("2026-10-25T02:30:00+02:00"), at("2026-10-25T02:30:00+01:00")].map((now) => view(report, now).now);
  check("…each has its own forecast", twice[0] !== null && twice[1] !== null && same(twice.map((n) => n.temperature), [2, 3].map((i) => report.hours.find((h) => h.at === at(`2026-10-25T0${i === 2 ? 0 : 1}:00:00Z`)).temperature)));
  for (const now of ["2026-10-25T00:30:00+02:00", "2026-10-25T23:30:00+01:00"]) {
    check(`the glance knows the day too: ${now}`, glanceOf(place, report, 0, at(now)).today === report.days[1] && view(report, at(now)).days[0].at === noonOf("2026-10-25"));
  }

  // Asked for in winter, with days of summer time in it: they begin at 23:00 the evening before… and in spring the night is short.
  const spring = (() => {
    const start = at("2026-03-28T00:00:00+01:00") / 1000;
    const n = 8 * 24;
    const row = (f) => Array.from({ length: n }, (_, i) => f(i));
    return parseForecast({
      timezone: "Europe/Berlin", utc_offset_seconds: 3600,
      hourly: { time: row((i) => start + i * 3600), temperature_2m: row((i) => i % 24), weather_code: row(() => 0), is_day: row(() => 1) },
      daily: { time: Array.from({ length: 8 }, (_, d) => start + d * 86400), weather_code: Array(8).fill(0), temperature_2m_max: Array(8).fill(20), temperature_2m_min: Array(8).fill(5) },
    });
  })();
  const v = view(spring, at("2026-03-28T19:00:00+01:00"));
  check("23 hours: days and parts are named right", v.days.map(dayName).join(" ") === "Heute Morgen Montag Dienstag Mittwoch Donnerstag Freitag" && names(v) === "Abend | Nacht | Morgen Vormittag | Morgen Nachmittag", [v.days.map(dayName), names(v)]);
  const early = at("2026-03-30T00:30:00+02:00"); // to the service still Sunday
  check("…also in the hour the service counts to the day before", dayName(view(spring, early).days[0]) === "Heute" && view(spring, early).days[0].at === noonOf("2026-03-30") && glanceOf(place, spring, 0, early).today === spring.days[2]);
}

// ---- a place in another time zone ---------------------------------------------------------------------------
{
  const report = parseForecast(fixture("new-york"));
  const morning = at("2026-12-26T09:00"); // three o'clock at night over there
  const v = view(report, morning);
  check("elsewhere: its own time of day", report.timeZone === "America/New_York" && names(v) === "Nacht | Vormittag | Nachmittag | Abend" && v.now.isDay === false, names(v));
  check("…and the view says that the clocks differ", v.timeZone === "America/New_York" && L.formatTime(morning, v.timeZone) === "3:00");
  check("…not where they agree", view(week, morning).timeZone === null && view({ ...week, timeZone: "Europe/Paris" }, morning).timeZone === null);
  const evening = at("2026-12-27T04:00"); // there it is still the 26th
  const e = view(report, evening);
  check("…its own today, with the right weekdays", e.days.map(dayName).join(" ") === "Heute Morgen Montag Dienstag Mittwoch Donnerstag Freitag" && L.formatDate(e.days[0].at) === "26. Dezember", e.days.map((d) => L.formatDate(d.at)));
  check("time zones: what is one", isTimeZone("Europe/Berlin") && !isTimeZone("Berlin") && !isTimeZone("") && !isTimeZone(1));
}

// ---- hours summed up, chances ----------------------------------------------------------------------------------
{
  const hour = (condition, precipitation = null, temperature = 9) => ({ at: 0, temperature, condition, isDay: true, feelsLike: null, precipitation, gusts: null });
  const sum = (...hours) => summedUp(hours.map((h) => (typeof h === "string" ? hour(h) : h)));
  const is = (name, got, condition, precipitation = null) => check(`summed up: ${name}`, got.condition === condition && got.precipitation === precipitation, got);
  check("summed up: nothing from nothing", summedUp([]) === null);
  is("half sun, half cloud", sum("clear", "clear", "cloudy", "cloudy"), "partlyCloudy");
  is("one wet hour of six is none", sum("cloudy", "cloudy", "drizzle", "cloudy", "cloudy", "cloudy"), "cloudy");
  is("two are", sum("cloudy", "cloudy", "drizzle", "rain", "cloudy", "cloudy"), "rain");
  is("the more frequent kind", sum("drizzle", "drizzle", "rain"), "drizzle");
  is("a short thunderstorm counts", sum("clear", "clear", "clear", "clear", "clear", "clear", "thunderstorm"), "thunderstorm");
  is("…freezing rain too", sum("cloudy", "cloudy", "cloudy", "cloudy", "cloudy", "cloudy", "freezingRain"), "freezingRain");
  is("fog, if it is there most of the time", sum("fog", "fog", "fog", "clear"), "fog");
  is("…else the sky", sum("fog", "clear", "clear", "clear"), "clear");
  is("the highest chance", sum(hour("cloudy", 0.1), hour("cloudy", 0.4), hour("cloudy")), "cloudy", 0.4);
  is("likely rain shows, though the one model run has none: from clouds", sum(hour("cloudy", 0.7), hour("cloudy", 0.2)), "rain", 0.7);
  is("…between them", sum(hour("clear", 0.7), hour("clear", 0.2)), "showers", 0.7);
  is("…below zero as snow", sum(hour("cloudy", 0.7, -1), hour("cloudy", 0.2, 0)), "snow", 0.7);
  is("…and with a single wet hour as that", sum(hour("cloudy", 0.7), ...Array(9).fill("cloudy"), "drizzle"), "drizzle", 0.7);
  check("a chance is shown in steps of ten, from twenty on", same([null, 0, 0.1, 0.14, 0.15, 0.24, 0.48, 1].map(shownChance), [null, null, null, null, 0.2, 0.2, 0.5, 1]));
}

// ---- the sentence -------------------------------------------------------------------------------------------------
{
  const PARTS = ["morning", "afternoon", "evening", "night"];
  /** Four parts from `first` on; `changes` by their number. */
  const parts = (first, changes = {}) =>
    [0, 1, 2, 3].map((i) => {
      const n = PARTS.indexOf(first) + i;
      return { part: PARTS[n % 4], tomorrow: n >= 4, temperature: 9, condition: "cloudy", isDay: true, precipitation: 0, gusts: 20, ...changes[i] };
    });
  const days = (...highs) => highs.map((max, i) => ({ at: at("2026-12-26T12:00") + i * DAY, name: ["today", "tomorrow"][i] ?? null, min: 2, max, condition: "cloudy", precipitation: 0 }));
  const flat = days(9, 9, 8, 9, 10, 9, 9);
  const now = (condition = "cloudy", temperature = 9) => ({ at: 0, temperature, condition, isDay: true, feelsLike: null, precipitation: 0, gusts: 20 });
  const rain = { condition: "rain", precipitation: 0.8 };
  const snow = { condition: "snow", precipitation: 0.8, temperature: -1 };
  const cases = [
    ["dry", now(), parts("morning"), flat, "Es bleibt vorerst trocken.", "It will stay dry for now."],
    ["a chance that is shown isn't dry", now(), parts("morning", { 2: { precipitation: 0.3 } }), flat, null, null],
    ["…nor is a symbol with drops", now(), parts("morning", { 2: { condition: "drizzle", precipitation: 0.1 } }), flat, null, null],
    ["an unknown chance: no promise", now(), parts("morning", { 2: { precipitation: null } }), flat, null, null],
    ["rain later today", now(), parts("morning", { 1: rain }), flat, "Heute Nachmittag ist Regen wahrscheinlich.", "Rain is likely this afternoon."],
    ["rain tomorrow", now(), parts("evening", { 3: rain }), flat, "Morgen Nachmittag ist Regen wahrscheinlich.", "Rain is likely tomorrow afternoon."],
    ["the first of several", now(), parts("evening", { 1: rain, 2: rain, 3: rain }), flat, "In der Nacht ist Regen wahrscheinlich.", "Rain is likely tonight."],
    ["snow", now(), parts("afternoon", { 1: snow }), flat, "Heute Abend ist Schnee wahrscheinlich.", "Snow is likely this evening."],
    ["it rains, and will stop", now("rain"), parts("morning", { 0: rain, 1: rain }), flat, "Heute Abend hört der Regen voraussichtlich auf.", "The rain should stop this evening."],
    ["it rains on", now("drizzle"), parts("morning", { 0: rain, 1: rain, 2: rain, 3: rain }), flat, "Es regnet vorerst weiter.", "The rain will continue for now."],
    ["it rains, and what comes is unclear", now("rain"), parts("morning", { 0: rain, 1: { precipitation: 0.5 }, 2: { precipitation: 0.5 }, 3: { precipitation: 0.5 } }), flat, null, null],
    ["it snows, and will stop", now("snow", -2), parts("night", { 0: snow }), flat, "Morgen Vormittag hört es voraussichtlich auf zu schneien.", "The snow should stop tomorrow morning."],
    ["it snows on", now("snow", -2), parts("night", { 0: snow, 1: snow, 2: snow, 3: snow }), flat, "Es schneit vorerst weiter.", "The snow will continue for now."],
    ["thunderstorms before rain", now(), parts("morning", { 1: rain, 2: { condition: "thunderstorm", precipitation: 0.4 } }), flat, "Heute Abend sind Gewitter möglich.", "Thunderstorms are possible this evening."],
    ["freezing rain before everything", now("rain"), parts("evening", { 0: { gusts: 90 }, 1: { condition: "freezingRain" }, 2: { condition: "thunderstorm" } }), flat, "In der Nacht ist gefrierender Regen möglich. Dann kann es glatt werden.", "Freezing rain is possible tonight. It may be slippery then."],
    ["a storm, at its strongest", now("rain"), parts("evening", { 1: { gusts: 68 }, 2: { gusts: 91 } }), flat, "Morgen Vormittag wird es stürmisch, mit Böen bis zu 90 km/h.", "It will be stormy tomorrow morning, with gusts of up to 90 km/h."],
    ["wind isn't a storm", now(), parts("evening", { 1: { gusts: 64 } }), flat, "Es bleibt vorerst trocken.", "It will stay dry for now."],
    ["frost", now(), parts("afternoon", { 2: { temperature: -1 } }), flat, "In der Nacht ist Frost zu erwarten.", "Frost is expected tonight."],
    ["frost already: no news", now("clear", -3), parts("afternoon", { 0: { temperature: -2 }, 1: { temperature: -4 }, 2: { temperature: -6 }, 3: { temperature: -2 } }), flat, "Es bleibt vorerst trocken.", "It will stay dry for now."],
    ["colder by the coldest day", now(), parts("morning"), days(12, 11, 8, 6, 5, 9, 0), "Bis Mittwoch wird es deutlich kälter.", "It will get much colder by Wednesday."],
    ["warmer tomorrow", now(), parts("morning"), days(4, 10, 9, 8), "Morgen wird es deutlich wärmer.", "It will be much warmer tomorrow."],
    ["colder tomorrow", now(), parts("morning"), days(12, 6, 8, 8), "Morgen wird es deutlich kälter.", "It will be much colder tomorrow."],
    ["warmer in some days", now(), parts("morning"), days(4, 5, 7, 11), "Bis Dienstag wird es deutlich wärmer.", "It will get much warmer by Tuesday."],
    ["four degrees are no turn, and the week after isn't looked at", now(), parts("morning"), days(9, 8, 7, 5, 6, 0, 0), "Es bleibt vorerst trocken.", "It will stay dry for now."],
    ["nothing known: nothing said", null, [], days(9), null, null],
  ];
  for (const [i, lang] of ["de-DE", "en-US"].entries()) {
    await L.loadStrings(lang);
    for (const [name, n, p, d, ...want] of cases) {
      const o = outlookOf(n, p, d);
      const text = o && outlookText(o).replace(/[  ]/g, " ");
      check(`sentence (${lang}): ${name}`, text === want[i], text);
    }
    check(`every part of the day has a name and a phrase (${lang})`, PARTS.every((part) => [false, true].every((tomorrow) => partName({ part, tomorrow }) && !/\{/.test(outlookText({ kind: "rain", when: { part, tomorrow } })))));
  }
}

// ---- when it was fetched --------------------------------------------------------------------------------------------
{
  const now = at("2026-12-26T14:05");
  const said = () => [asOf(now, now), asOf(at("2026-12-25T17:05"), now)].map((t) => t.replace(/ /g, " "));
  await L.loadStrings("en-US");
  check("as of (en)", same(said(), ["As of 2:05 PM", "As of Friday, 5:05 PM"]), said());
  await L.loadStrings("de-DE");
  check("as of (de)", same(said(), ["Stand 14:05 Uhr", "Stand Freitag, 17:05 Uhr"]), said());
}

// ---- conditions, words, symbols --------------------------------------------------------------------------------------------
{
  // Every code the service documents (open-meteo.com/en/docs, "WMO Weather interpretation codes").
  const codes = {
    clear: [0, 1], partlyCloudy: [2], cloudy: [3], fog: [45, 48], drizzle: [51, 53, 55], freezingRain: [56, 57, 66, 67], rain: [61, 63, 65],
    snow: [71, 73, 75, 77, 85, 86], showers: [80, 81, 82], thunderstorm: [95, 96, 97, 99],
  };
  for (const [want, list] of Object.entries(codes)) for (const code of list) check(`WMO ${code} is ${want}`, conditionOf(code) === want, conditionOf(code));
  check("every condition comes from some code", same(Object.keys(codes).sort(), [...WEATHER_CONDITIONS].sort()));

  const node = (name) => ({ name, attributes: {}, children: [], setAttribute(k, v) { this.attributes[k] = v; }, append(...c) { this.children.push(...c); } });
  globalThis.document = { createElementNS: (_ns, name) => node(name) };
  const drawn = new Set();
  for (const c of WEATHER_CONDITIONS) for (const isDay of [true, false]) {
    const svg = weatherSymbol(c, isDay);
    const paths = svg.children.map((p) => p.attributes.d);
    check(`symbol: ${c}, ${isDay ? "day" : "night"}`, paths.length > 0 && paths.every((d) => /^M[\d\sa-zA-Z.-]+$/.test(d)) && svg.attributes["aria-hidden"] === "true");
    drawn.add(paths.join());
  }
  check("no two look the same; clear, half clear and showers have a night", drawn.size === WEATHER_CONDITIONS.length + 3, drawn.size);
  for (const lang of ["en-US", "de-DE"]) {
    await L.loadStrings(lang);
    const words = WEATHER_CONDITIONS.map((c) => conditionWord(c));
    check(`every condition has a word of its own (${lang})`, words.every(Boolean) && new Set(words).size === words.length, words);
    check(`…and nothing is sunny at night (${lang})`, conditionWord("clear", false) !== conditionWord("clear", true));
  }
  delete globalThis.document;
}

// ---- the cache -----------------------------------------------------------------------------------------------------------------
{
  const m = new Map();
  const storage = new StorageFacade({
    get: async (t, key) => structuredClone(m.get(`${t}|${key}`) ?? null),
    set: async (t, key, v) => void m.set(`${t}|${key}`, structuredClone(v)),
    delete: async (t, key) => void m.delete(`${t}|${key}`),
    list: async () => [],
  });
  let now = at("2026-12-26T10:00");
  let asked = 0;
  const provider = { attributionUrl: "https://open-meteo.com/", searchPlaces: async () => [], forecast: async () => (asked++, week) };
  const prefs = new StartPagePrefs(storage);
  const service = new WeatherService({ storage, prefs, provider, consent: { granted: async () => true, request: async () => true }, now: () => now });
  check("no town: no view", (await service.forecast()) === null);
  await prefs.setWeatherPlace(place);
  // What the version before stored: hours without a chance of rain, days without a time zone.
  await storage.set("CACHE", "weather", { subject: "50.9,7", value: { hours: [], days: [{ start: at("2026-12-26T00:00"), min: 1, max: 2, condition: "sleet", precipitation: 0 }] }, fetchedAt: now, triedAt: now, failed: false }, 2);
  check("a report of the older shape is thrown away, not misread", (await service.forecast()) === null && (await service.glance()) === null);
  check("…and the next refresh fetches one, however fresh the old one was", (await service.refreshIfDue()) === true && asked === 1);
  const v = await service.forecast();
  check("the view comes from storage: nobody is asked", v.placeName === "Köln" && v.parts.length === 4 && v.days.length === 7 && asked === 1);
  check("…again and again", (await service.forecast()) !== null && (await service.glance()).now.temperature === v.now.temperature && asked === 1);
  now += 26 * HOUR;
  const next = await service.forecast();
  check("without a connection since yesterday: still today's weather, marked as old", next.isOld && next.now !== null && next.days.length === 7 && asked === 1);
}

if (failures.length) {
  console.error(`weather view: ${failures.length} failed, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`weather view tests: ${passed} checks passed`);

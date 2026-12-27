/**
 * Locale files and locale choice (work package 4). Runs in Node against the
 * JSON in public/lang, the `Strings` interface in src/lang/Strings.ts, and the
 * compiled lang modules in public/dist (`npm test` builds first).
 *
 * Parity — what keeps every language complete as strings are added:
 *   - en-US.json has exactly the keys of the `Strings` interface, with a plural
 *     object exactly where the interface says `Plural`;
 *   - every other locale has exactly the same keys as en-US (none missing, none
 *     extra) and the same `{placeholder}` tokens per key;
 *   - plural objects supply exactly the categories `Intl.PluralRules` uses for
 *     that locale (each form may drop `{count}`, never add another token);
 *   - no string is empty; every file is listed in `i18n.supportedLocales` and
 *     vice versa; the extension's _locales agree with each other and the manifest.
 * Behaviour: locale matching (de-AT → de-DE, fr → en-US, the stored choice
 * wins), the loader's fallback, plural selection and Intl formatting.
 *
 * Run: `npm test` (or `tsc && node scripts/lang.test.mjs`).
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const readJson = (path) => JSON.parse(read(path));

let failed = 0;
let passed = 0;
function check(name, cond, detail = "") {
  if (cond) passed++;
  else {
    failed++;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const PLURAL_CATEGORIES = new Set(["zero", "one", "two", "few", "many", "other"]);
const isPlural = (v) =>
  typeof v === "object" && v !== null && !Array.isArray(v) && "other" in v &&
  Object.keys(v).every((k) => PLURAL_CATEGORIES.has(k));
const tokens = (text) => new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));
const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
const show = (set) => `{${[...set].sort().join(", ")}}`;

/** Leaves of a strings object: path → "string" | "plural" | something invalid. */
function leaves(obj, prefix = "", out = new Map()) {
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") out.set(path, { kind: "string", value });
    else if (isPlural(value)) out.set(path, { kind: "plural", value });
    else if (typeof value === "object" && value !== null && !Array.isArray(value)) leaves(value, path, out);
    else out.set(path, { kind: "invalid", value });
  }
  return out;
}

/** Key paths of `interface Strings` in Strings.ts: path → "string" | "plural". */
function interfaceShape() {
  const src = read("src/lang/Strings.ts");
  const start = src.indexOf("export interface Strings {");
  const body = src
    .slice(start + "export interface Strings {".length)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  const shape = new Map();
  const stack = [];
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    let m;
    if ((m = line.match(/^(\w+):\s*\{$/))) stack.push(m[1]);
    else if (/^\};?$/.test(line)) {
      if (stack.length === 0) break; // end of the interface
      stack.pop();
    } else if ((m = line.match(/^(\w+):\s*(string|Plural);$/))) {
      shape.set([...stack, m[1]].join("."), m[2] === "Plural" ? "plural" : "string");
    } else {
      shape.set(`<unparsed: ${line}>`, "invalid");
    }
  }
  return shape;
}

// ---- files and config ---------------------------------------------------------

const config = readJson("public/config.json");
const { DEFAULT_CONFIG } = await import("../public/dist/config/Config.js");
const supported = config.i18n.supportedLocales;
const files = readdirSync(new URL("public/lang/", root)).filter((f) => f.endsWith(".json"));
const fileLocales = files.map((f) => f.slice(0, -".json".length)).sort();

check("config.json and DEFAULT_CONFIG agree on i18n", JSON.stringify(config.i18n) === JSON.stringify(DEFAULT_CONFIG.i18n));
check("every supported locale has a lang file", supported.every((l) => fileLocales.includes(l)), `files: ${fileLocales}`);
check("every lang file is a supported locale", fileLocales.every((l) => supported.includes(l)), `supported: ${supported}`);
check("the default locale is supported", supported.includes(config.i18n.defaultLocale));
check("en-US (the base locale) ships", fileLocales.includes("en-US"));

// ---- parity -------------------------------------------------------------------

const shape = interfaceShape();
const base = leaves(readJson("public/lang/en-US.json"));

check("Strings interface parsed", shape.size > 50 && ![...shape.values()].includes("invalid"),
  [...shape.keys()].filter((k) => k.startsWith("<")).join(" | "));
for (const [path, kind] of shape) {
  check(`en-US has ${path} (${kind})`, base.get(path)?.kind === kind, base.has(path) ? `is ${base.get(path).kind}` : "missing");
}
for (const path of base.keys()) check(`en-US key ${path} is in the Strings interface`, shape.has(path));

for (const locale of fileLocales) {
  const strings = leaves(readJson(`public/lang/${locale}.json`));
  const categories = new Set(new Intl.PluralRules(locale).resolvedOptions().pluralCategories);
  const missing = [...base.keys()].filter((k) => !strings.has(k));
  const extra = [...strings.keys()].filter((k) => !base.has(k));
  check(`${locale}: no missing keys`, missing.length === 0, missing.join(", "));
  check(`${locale}: no extra keys`, extra.length === 0, extra.join(", "));

  for (const [path, entry] of strings) {
    const ref = base.get(path);
    if (entry.kind === "invalid") {
      check(`${locale}: ${path} is a string or a plural object`, false, JSON.stringify(entry.value));
      continue;
    }
    if (!ref) continue;
    check(`${locale}: ${path} has the same kind as en-US`, entry.kind === ref.kind, `${entry.kind} vs ${ref.kind}`);
    if (entry.kind === "string") {
      check(`${locale}: ${path} not empty`, entry.value.trim().length > 0);
      if (ref.kind === "string") {
        const [mine, theirs] = [tokens(entry.value), tokens(ref.value)];
        check(`${locale}: ${path} placeholders match en-US`, sameSet(mine, theirs), `${show(mine)} vs ${show(theirs)}`);
      }
    } else {
      const forms = Object.keys(entry.value);
      check(`${locale}: ${path} supplies exactly the plural categories of ${locale}`,
        sameSet(new Set(forms), categories), `${show(new Set(forms))} vs ${show(categories)}`);
      if (ref.kind !== "plural") continue;
      const refOther = tokens(ref.value.other);
      check(`${locale}: ${path}.other placeholders match en-US`, sameSet(tokens(entry.value.other), refOther),
        `${show(tokens(entry.value.other))} vs ${show(refOther)}`);
      for (const [category, text] of Object.entries(entry.value)) {
        check(`${locale}: ${path}.${category} not empty`, typeof text === "string" && text.trim().length > 0);
        const allowed = new Set([...refOther, "count"]);
        const stray = [...tokens(text)].filter((t) => !allowed.has(t));
        check(`${locale}: ${path}.${category} uses no unknown placeholder`, stray.length === 0, stray.join(", "));
      }
    }
  }
}

// ---- who is spoken to ---------------------------------------------------------------

{
  // The page is for anybody, also for whoever has set it up for themselves: there is nobody else to ask or to tell.
  const SOMEBODY_ELSE = /\bhelfer|\bbescheid\b|wenden sie sich an|eingerichtet hat|für jemanden|\bhelper\b|\bset up (?:this|the) page\b|\blet \{?\w+\}? .*know\b|for someone\b/i;
  for (const locale of fileLocales) {
    const said = [...leaves(readJson(`public/lang/${locale}.json`))].filter(([, { value }]) => SOMEBODY_ELSE.test(JSON.stringify(value))).map(([path]) => path);
    check(`${locale}: no text sends the user to the person who set the page up`, said.length === 0, said.join(", "));
  }
}

// ---- the names of the views -------------------------------------------------------

{
  // One of them has the country in it. Read past ui/viewNames.ts, "{country}" would be on the page.
  const files = readdirSync(new URL("src/", root), { recursive: true }).map(String).filter((f) => f.endsWith(".ts") && !/(^|[\\/])(viewNames|Strings)\.ts$/.test(f));
  const past = files.filter((f) => /\.(goTo|endOf)\b|\bview\.(names|tabs)\b/.test(read(`src/${f}`)));
  check("the names of the views are read in ui/viewNames.ts only", files.length > 100 && past.length === 0, past.join(", "));
}

// ---- extension manifest localisation ---------------------------------------------

{
  const manifest = readJson("public/ext/manifest.base.json");
  const dirs = readdirSync(new URL("public/ext/_locales/", root));
  const msgKeys = (d) => Object.keys(readJson(`public/ext/_locales/${d}/messages.json`)).sort().join(",");
  const used = [...JSON.stringify(manifest).matchAll(/__MSG_(\w+)__/g)].map((m) => m[1]);
  check("manifest default_locale has a _locales dir", existsSync(new URL(`public/ext/_locales/${manifest.default_locale}/messages.json`, root)));
  check("every _locales dir has the same message keys", dirs.every((d) => msgKeys(d) === msgKeys(manifest.default_locale)));
  check("every __MSG_*__ in the manifest is defined", used.length > 0 && used.every((k) => msgKeys(manifest.default_locale).split(",").includes(k)), used.join(","));
  check("_locales cover every supported UI language", supported.every((l) => dirs.includes(l.split("-")[0])), dirs.join(","));
  for (const d of dirs) {
    const msgs = readJson(`public/ext/_locales/${d}/messages.json`);
    check(`_locales/${d}: no empty message`, Object.values(msgs).every((m) => typeof m.message === "string" && m.message.trim()));
  }
}

// ---- locale matching ----------------------------------------------------------------

const L = await import("../public/dist/lang/locale.js");
const i18n = { supportedLocales: ["en-US", "de-DE"], defaultLocale: "en-US" };
check("match: exact tag", L.matchLocale(["de-DE"], i18n.supportedLocales) === "de-DE");
check("match: de-AT → de-DE (primary subtag)", L.matchLocale(["de-AT"], i18n.supportedLocales) === "de-DE");
check("match: bare de → de-DE", L.matchLocale(["de"], i18n.supportedLocales) === "de-DE");
check("match: case and underscore insensitive", L.matchLocale(["DE_de"], i18n.supportedLocales) === "de-DE");
check("match: fr → none", L.matchLocale(["fr-FR", "fr"], i18n.supportedLocales) === null);
check("match: order of preference wins (de-AT before en-US)", L.matchLocale(["de-AT", "en-US"], i18n.supportedLocales) === "de-DE");
check("match: an unsupported first choice falls to the next (fr, en-GB → en-US)", L.matchLocale(["fr", "en-GB"], i18n.supportedLocales) === "en-US");
check("resolve: fr → default en-US", L.resolveLocale("auto", ["fr-FR"], i18n) === "en-US");
check("resolve: no browser languages → default", L.resolveLocale(null, [], i18n) === "en-US");
check("resolve: auto follows the browser (de-AT → de-DE)", L.resolveLocale("auto", ["de-AT"], i18n) === "de-DE");
check("resolve: stored choice wins over the browser", L.resolveLocale("en-US", ["de-DE"], i18n) === "en-US" && L.resolveLocale("de-DE", ["en-US"], i18n) === "de-DE");
check("resolve: an unsupported stored choice is ignored", L.resolveLocale("fr-FR", ["de-DE"], i18n) === "de-DE");
check("resolve: the configured default is honoured", L.resolveLocale("auto", ["ja"], { ...i18n, defaultLocale: "de-DE" }) === "de-DE");

// ---- loader, plurals, formatting ---------------------------------------------------------

const en = readJson("public/lang/en-US.json");
const de = readJson("public/lang/de-DE.json");
const S = await import("../public/dist/lang/Strings.js");

globalThis.__APP_STRINGS__ = { "en-US": en, "de-DE": { ...de, app: { ...de.app, skip: undefined } } };
delete globalThis.__APP_STRINGS__["de-DE"].app.skip;
await S.loadStrings("de-DE");
check("loader: inline map, German loaded", S.getLocale() === "de-DE" && S.getStrings().settings.title === de.settings.title);
check("loader: a key missing in de-DE falls back to en-US", S.getStrings().app.skip === en.app.skip);
check("plural (de): one / other", S.plural(S.getStrings().update.showNewShort, 1) === "1 neue Meldung" && S.plural(S.getStrings().update.showNewShort, 3) === "3 neue Meldungen");
check("format (de): numbers in German notation", S.format("{n}", { n: 1234 }) === "1.234");
check("formatRelative (de)", S.formatRelative(-5, "minute") === "vor 5 Minuten" && S.formatRelative(-1, "day") === "gestern");
check("formatPercent (de)", S.formatPercent(0.42).replace(/\s/g, " ") === "42 %");
check("formatTime / formatDay / formatList / formatDegrees (de)", S.formatTime(new Date(2026, 11, 25, 8, 5).getTime()) === "8:05" && S.formatDay(new Date(2026, 11, 25, 8, 5).getTime()) === "Freitag, 25. Dezember" && S.formatList(["taz", "FAZ", "WDR"]) === "taz, FAZ und WDR" && S.formatDegrees(-3) === "-3°");
check("formatClock (de): 24-hour", S.formatClock(new Date(2026, 11, 25, 14, 5).getTime()) === "14:05");

await S.loadStrings("fr-FR");
check("loader: an unknown locale falls back to en-US", S.getLocale() === "en-US" && S.getStrings().settings.title === en.settings.title);
check("plural (en): one / other", S.plural(S.getStrings().update.showNewShort, 1) === "1 new story" && S.plural(S.getStrings().update.showNewShort, 2) === "2 new stories");
check("plural (en): a form without {count}", S.plural(S.getStrings().settings.refreshMinutes, 1) === "Every minute");
check("format (en): numbers in English notation", S.format("{n}", { n: 1234 }) === "1,234");
check("format: unknown tokens are left alone", S.format("{a} {b}", { a: "x" }) === "x {b}");

globalThis.__APP_STRINGS__ = { "de-DE": de };
let threw = false;
try {
  await S.loadStrings("de-DE");
} catch {
  threw = true;
}
check("loader: a missing base locale is fatal", threw);

console.log(`lang: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

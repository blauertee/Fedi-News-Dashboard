# AGENTS.md — conventions for contributors (human and AI)

This file is binding for everyone working in this repo. It documents the rules
that are **mandatory for all future work**. The first two exist so the app stays
configurable and localizable by construction — never by going back and clawing
hard-coded values out of the source again.

## Rule 1 — No hard-coded parameters. Everything goes through `config.json`.

There are **no magic numbers, tunable thresholds, endpoints, caps, timeouts, or
literal config strings inside class logic.** Every such value lives in
[`public/config.json`](public/config.json), typed in
[`src/config/Config.ts`](src/config/Config.ts), and is read at runtime via
`getConfig()`.

The config is **grouped by module/class** so that, opening either `config.json`
or `Config.ts`, you can see at a glance which class owns a parameter (e.g.
`pipeline.metadataEnricher.fetchTimeoutMs`, `ui.edition.awayMs`,
`ranking.K_BOOST`). Keep that hierarchy: a new parameter goes under the slice for
the class that uses it.

`config.json` is the authoritative source of values; `DEFAULT_CONFIG` in
`Config.ts` is the in-code fallback (the **default settings parameters**) used
when the file is missing or a key is absent, so the app always runs.

### Adding a parameter

1. Add the field (with a doc comment) to the right slice of the `AppConfig`
   interface in `src/config/Config.ts`.
2. Give it a default in `DEFAULT_CONFIG` in the same file.
3. Add the **same** value to `public/config.json` under the matching path.
4. Read it in the owning class via `getConfig().<module>.<field>` — never a
   literal. Do not re-introduce a module-level `const` for it.

### Reading config

```ts
import { getConfig } from "../config/Config.js";
const { fetchTimeoutMs } = getConfig().pipeline.metadataEnricher;
```

`loadConfig()` runs once at boot (in `src/main.ts`) before anything is
constructed, so `getConfig()` returns the merged values everywhere. Read config
at **call time** (inside the method), not at module-load time, so the loaded
values win.

### Narrow, documented exceptions

- **`util/log.ts`** is created at module load — before `loadConfig` resolves — so
  it reads `DEFAULT_CONFIG.logging` directly (`minLevel` for shipped builds,
  `devMinLevel` on the localhost dev page). Change logging via those defaults.
- **`domain/`** is the bottom layer and depends on nothing; structural domain
  data that is coupled to types (e.g. `SEED_TOPIC_ROOTS` in
  `domain/taxonomy.ts`) stays in code, not config.
- Pure unit conversions (e.g. `HOUR_MS = 60 * 60 * 1000`) are not parameters and
  stay inline.

## Rule 2 — No hard-coded user-facing strings. Everything goes through `lang/`.

Every string a user can see lives in
[`public/lang/en-US.json`](public/lang/en-US.json) (the default locale,
`en-US` — BCP-47 naming), typed in [`src/lang/Strings.ts`](src/lang/Strings.ts),
and is read at runtime via `getStrings()`.

The strings file is a **hierarchy that mirrors the dialogs / views** that own the
text: `login.*`, `settings.*`, `interests.*`, `story.*`, `edition.*`, `view.*`, `app.*`.
A new string goes under the group for the dialog it belongs to.

The JSON is the **single source of truth** for prose — there is no in-code copy.
The app ships **English (`en-US.json`, the base locale) and German
(`de-DE.json`)**; other locales are added as `public/lang/<bcp-47>.json` next to
them and listed in `i18n.supportedLocales` in config. At runtime a missing key
falls back to `en-US`, but that is a safety net, not a licence: **every locale
file must carry every key.**

### Adding a string

1. Add the key (with a `// placeholder` note if it has `{tokens}`) to the right
   group of the `Strings` interface in `src/lang/Strings.ts`. Text that depends
   on a number is typed `Plural`.
2. Add the text to the matching group in **every** locale file —
   `public/lang/en-US.json` **and** `public/lang/de-DE.json` (and any other). Write
   the German as a native speaker would for a general audience: "Sie", plain
   words over anglicisms, short enough for a button. `npm test`
   (`scripts/lang.test.mjs`) **fails** if a locale is missing a key or has an
   extra one, if a key's `{placeholder}` tokens differ from en-US, if a plural
   doesn't supply exactly the locale's `Intl.PluralRules` categories (en/de:
   `one` + `other`), if any string is empty, or if en-US doesn't match the
   `Strings` interface.
3. Render it via `getStrings()` (and `format()` for placeholders, `plural()` for
   a `Plural`) — never a literal. **Escape it** with `escapeHtml()` when
   interpolating into `innerHTML`.
4. Numbers, percentages, clock times, dates and relative times go through the
   `Intl` helpers in `lang/Strings.ts` (`formatNumber`, `formatPercent`,
   `formatClock`, `formatRelative`; `format()` already localises numeric
   params) — never `toLocale*String()` with the browser default or a literal
   `"%"`.

### Reading strings

```ts
import { getStrings, format } from "../lang/Strings.js";
const s = getStrings().settings;
el.textContent = s.title;
status.textContent = format(getStrings().login.connecting, { instance });
```

Placeholders are `{name}` tokens filled by `format(template, params)`. A plural
is an object of forms — `{ "one": "{count} new story", "other": "{count} new
stories" }` — filled by `plural(forms, count, params)`; a form may leave out
`{count}` ("in the last hour").

`loadStrings(locale)` runs once at boot (in `src/main.ts`, after the platform is
bootstrapped so the stored language choice can be read) before any view renders;
`getStrings()` throws if called before that, which never happens in normal flow.
Changing the language stores the choice and reloads the page — don't build views
that try to re-render themselves in place.

### Shell HTML and the extension manifest

The shells (`public/index.html`, `public/ext/dashboard.html`,
`public/ext/newtab.html`, `public/android/index.html`) hold no text but a title: everything visible is built
by the views, and `App.applyShellStrings` sets `<html lang>` and the title. Keep it
that way: if you add shell chrome, fill it from `getStrings().app` there, don't
hard-code the label, `lang` or `aria-label`.
The extension's manifest strings (name, description, toolbar title) are browser
i18n: `__MSG_*__` keys in `public/ext/_locales/<lang>/messages.json`, one
directory per language, all with the same keys (also checked by the test).

## Rule 3 — Debug code is dev-only and must never change behaviour.

The introspection hook (`src/util/debug.ts`, exposed as `window.__fedi` and
driven by `scripts/debug.mjs` / `npm run debug`) exists so live data can be
inspected from the terminal (see [`docs/DEBUG.md`](docs/DEBUG.md)). It is gated
by `isDebugEnabled()` and is **inert and absent** on the extension and standalone
`file://` builds.

- Never let debug state affect production logic or output. `debug.sample(...)`
  and the window hook must stay cheap, guarded no-ops when disabled.
- When you add a pipeline stage worth inspecting, you may add a
  `debug.sample("<channel>", value)` tap; document the new channel in
  `docs/DEBUG.md`.
- Do not expose new secrets through the hook without redaction (see `redact()`).

## Rule 4 — Bump a stored object's revision when its shape changes.

Every value written through `StorageFacade` carries a **schema revision**. Reads
pass the *expected* revision (`get(tier, key, revision)`); on a mismatch — or
legacy/unwrapped data — the facade **clears the entry and returns `null`**, so the
owner treats it as uninitialized and falls back to its defaults. There is **no
migration logic**: bumping a revision is how stale data is discarded.

- **Whenever you change the interface/shape of any persisted object** (the value
  type behind a storage key — a knob shape, the topic tree, cached items, OAuth
  creds, …), **increment its revision constant.** The constant lives next to the
  key it guards (e.g. `REVISION` in `WallCacheStore`, `FEED_REV` in
  `SettingsStore`); keys shared across modules live in
  `src/platform/storage/keys.ts`.
- Always pass a revision to `get`/`set` — don't reach around the facade. Generic
  iteration that has no single revision (export/import, the debug dump) uses the
  raw backend copy / `peek()` instead, never a revisioned `get`.
- Don't write back-compat shims for old stored shapes (missing fields, renamed
  keys); bump the revision and let the old value be cleared.
- **Every PROFILE key is registered** in `src/platform/storage/keys.ts` (key +
  revision) and in the transfer table of `src/app/ProfileTransfer.ts` — as
  portable (with a strict value check) or account-bound (never exported, kept on
  import). Unregistered data is silently left out of the user's settings file;
  `scripts/profile.test.mjs` fails when a new module touches PROFILE. A saved file
  carries each entry's revision, so bumping one means files saved before the
  bump skip that entry on import (the user is told) — no migration either.

## Cross-target note

The app ships as a dev page, a browser extension (`scripts/build-extension.mjs`),
an Android APK (`scripts/build-android.mjs` + Capacitor), and a single `file://`
HTML (`scripts/build-standalone.mjs`). Only the `file://` build can't `fetch`, so
it inlines `config.json` and every `public/lang/*.json` (a `{ tag: strings }`
map) as `globalThis.__APP_CONFIG__` / `globalThis.__APP_STRINGS__`, which the
loaders read first; the other three fetch
copies packaged beside the bundle. **If you add a config/lang file, wire it into
all three build scripts** — and note that a missing lang file is fatal, since
`loadStrings` throws where `loadConfig` falls back to its defaults.
The topic dictionary (`public/topics/topics.txt`, `__APP_TOPICS__`) and the satire
data (`public/topics/satire.txt`, `__APP_SATIRE__`) travel the
same way; without the former every tag just stands for itself, without the latter invented
news pass for real ones. Both are generated — change
`scripts/dev/topics/curated.mjs` and rebuild (docs/TOPICS.md §9), or correct Wikidata (§12), never the files.

Two rules that keep the dev page working, both easy to break by accident:

- **Never add a bare-specifier import that `main.ts` can reach.** The dev page has
  no bundler and resolves bare specifiers through the import map in
  `public/index.html`, which lists only `tslog`. This is why the `@capacitor/*`
  packages are never imported by the JS — `platform/native/capacitor.ts` reads the
  bridge off `globalThis`, exactly as `platform/ext/webext.ts` does for `chrome.*`.
  Those packages are still real dependencies (Capacitor and Gradle consume them
  from `node_modules`); don't remove them for looking unused.
- **In Firefox the extension page is the browser's new-tab and home page** (for as long as the user leaves it so), opened
  constantly, with search and the most visited sites above the news (`newtab.html`,
  `app/NewTabStart`; the toolbar button opens the page without them). Nothing on the startup path may wait on, or add, network requests
  beyond the refresh protocol: paint from storage first, fetch on demand (as the
  lists are, when Settings opens). `scripts/dev/verify-firefox.mjs` checks that a
  new tab with a fresh cache makes zero requests — with stories that have no
  picture: the pictures themselves are loaded by the browser, from its own cache
  where the site allows it.
- **Never call `window.open` or render `target="_blank"` in app code.** In the
  Android WebView that navigates the app away and destroys its state. Leaving the
  app goes through the `Opener` seam (`platform/open/Opener.ts`), like every other
  target-specific capability.

## Building the Android APK

A sandboxed/CI session has a JDK and Gradle preinstalled but **no Android
SDK** — `make apk` detects that and skips itself with a notice instead of
failing, so plain `make`/`make all` stays safe to run anywhere. To actually
produce the APK, an Android SDK (`platform-tools` + the `platforms;android-N`
and `build-tools;N` matching `android/variables.gradle`) has to be fetched
from Google and pointed to via `android/local.properties` (gitignored, never
committed). Full step-by-step for doing this from scratch — and for handing
the resulting APK back to whoever asked — is in the `build-android-apk`
project skill (`.claude/skills/build-android-apk/SKILL.md`).

# Readability

`Readability.js` is Mozilla's library behind Firefox's reader view, unchanged.

- **Version:** 0.6.0
- **From:** <https://raw.githubusercontent.com/mozilla/readability/0.6.0/Readability.js>
  (<https://github.com/mozilla/readability>, tag `0.6.0`)
- **SHA-256:** `34dcab3d0832d0019f02990eed6b6124e029e8c32b9f0c6f2550544ff8dff174` (checked by
  `scripts/reader.test.mjs`)
- **Licence:** Apache License 2.0 (`LICENSE`), Copyright (c) 2010 Arc90 Inc, and Mozilla

It is loaded by a script element with the first article opened in the reading view
(`src/reader/ArticleReader.ts`), never imported by name and never part of the bundle. Only
builds with that view ship it (`scripts/build-android.mjs`).

**To update it**, replace the file by the one of another tag, change version, address and
checksum here, and run `npm test` and `scripts/dev/verify-reader.mjs`. It gets a document that
belongs to no window and hands back an element, not HTML (`src/reader/extract.ts`); what of
that is shown is decided by `src/reader/sanitize.ts`, whatever the library does.

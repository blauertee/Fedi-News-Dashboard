// Compile the dashboard into a loadable MV3 browser extension, per target
// browser, from the SAME source tree as the dev page and the standalone build.
//
//   node scripts/build-extension.mjs --target=chrome  [--minify]
//   node scripts/build-extension.mjs --target=firefox [--update-url=https://…]
//
// Output: dist-ext/<target>/ — an unpacked extension you can load directly
// (chrome://extensions "Load unpacked" / about:debugging "Load Temporary
// Add-on"). Nothing is inlined: the dashboard is one esbuild-bundled classic
// script (MV3-CSP-safe), and config.json / every lang/*.json / the topic
// dictionary are copied alongside so the page fetches them at runtime exactly as
// on the dev page. The
// manifest's own strings come from public/ext/_locales (browser i18n).
//
// The Firefox build is never minified, whatever the flag says: Mozilla's
// reviewers read (and rebuild, then diff) exactly this output, so it stays
// readable. `--update-url` (Firefox only) bakes `gecko.update_url` into the
// manifest for self-hosted auto-updates — see docs/INSTALL-FIREFOX.md; an
// installed copy keeps that URL for good, which is why it is opt-in.

import { build } from "esbuild";
import { readFile, writeFile, mkdir, rm, readdir, copyFile, cp } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const target = args.find((a) => a.startsWith("--target="))?.split("=")[1] ?? "chrome";
const updateUrl = args.find((a) => a.startsWith("--update-url="))?.slice("--update-url=".length) ?? "";
// Firefox ships unminified for review (see above).
const minify = args.includes("--minify") && target !== "firefox";
if (args.includes("--minify") && target === "firefox") {
  console.log("note: the Firefox build is never minified (AMO reviewers read it); ignoring --minify");
}

if (!["chrome", "firefox"].includes(target)) {
  console.error(`unknown --target=${target} (expected "chrome" or "firefox")`);
  process.exit(1);
}

if (updateUrl && target !== "firefox") {
  console.error("--update-url only applies to --target=firefox (Chrome-family stores update their own)");
  process.exit(1);
}
if (updateUrl && !/^https:\/\/[^/\s]+\/\S*$/.test(updateUrl)) {
  console.error(`--update-url must be an https:// URL (Firefox ignores anything else): ${updateUrl}`);
  process.exit(1);
}

const outDir = join(root, "dist-ext", target);

const bundle = async (entry, outfile, kind) => {
  const res = await build({
    entryPoints: [join(root, entry)],
    // Paths in the bundle's comments are relative to the repo root, whatever
    // the cwd — so a reviewer's rebuild diffs clean against the shipped one.
    absWorkingDir: root,
    bundle: true,
    write: false,
    minify,
    format: kind === "css" ? undefined : "iife",
    platform: "browser",
    target: ["es2022"],
    legalComments: "none",
    logLevel: "warning",
  });
  await writeFile(join(outDir, outfile), res.outputFiles[0].text);
};

await rm(outDir, { recursive: true, force: true });
await mkdir(join(outDir, "lang"), { recursive: true });

// Code: the dashboard page bundle, the background, and the stylesheet. Firefox's
// background is an event page with a DOM and runs the background refresh;
// Chrome's is a service worker without DOMParser and doesn't (see the header of
// src/ext/background.ts).
await bundle("src/main.ts", "dashboard.js", "js");
await bundle(
  target === "firefox" ? "src/ext/background-firefox.ts" : "src/ext/background.ts",
  "background.js",
  "js",
);
await bundle("public/styles/main.css", "dashboard.css", "css");

// Page shells — the new tab's only where the manifest makes it one —, and the icon
// (toolbar, add-ons list, tab favicon).
await copyFile(join(root, "public/ext/dashboard.html"), join(outDir, "dashboard.html"));
if (target === "firefox") await copyFile(join(root, "public/ext/newtab.html"), join(outDir, "newtab.html"));
await mkdir(join(outDir, "icons"), { recursive: true });
for (const f of await readdir(join(root, "public/icons"))) {
  if (f.endsWith(".png")) await copyFile(join(root, "public/icons", f), join(outDir, "icons", f));
}

// Runtime-fetched data (an extension page may fetch its own packaged files).
await copyFile(join(root, "public/config.json"), join(outDir, "config.json"));
for (const f of await readdir(join(root, "public/lang"))) {
  if (f.endsWith(".json")) await copyFile(join(root, "public/lang", f), join(outDir, "lang", f));
}

await mkdir(join(outDir, "topics"), { recursive: true });
for (const f of ["topics.txt", "satire.txt"]) await copyFile(join(root, "public/topics", f), join(outDir, "topics", f));

// The browser's own localisation of the manifest (name, description, toolbar
// title: the `__MSG_*__` placeholders), one _locales/<lang>/messages.json each.
await cp(join(root, "public/ext/_locales"), join(outDir, "_locales"), { recursive: true });

// Manifest: base deep-merged with the per-browser overrides (so e.g. Firefox's
// `action.default_area` joins the base `action` instead of replacing it; arrays
// are replaced, not concatenated — except `permissions`, which the overrides
// only add to, e.g. Firefox's `alarms` + `idle` for the background refresh);
// version from package.json — the one place a release bumps it.
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const deepMerge = (a, b) => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    if (k === "permissions" && Array.isArray(v) && Array.isArray(a[k])) out[k] = [...new Set([...a[k], ...v])];
    else out[k] = isObject(v) && isObject(a[k]) ? deepMerge(a[k], v) : v;
  }
  return out;
};
const base = JSON.parse(await readFile(join(root, "public/ext/manifest.base.json"), "utf8"));
const over = JSON.parse(await readFile(join(root, `public/ext/manifest.${target}.json`), "utf8"));
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const manifest = deepMerge(base, { ...over, version: pkg.version });
if (updateUrl) manifest.browser_specific_settings.gecko.update_url = updateUrl;
await writeFile(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

console.log(
  `extension (${target}) ${pkg.version} written to dist-ext/${target}/` +
    (minify ? " — minified" : "") +
    (updateUrl ? ` — update_url ${updateUrl}` : ""),
);

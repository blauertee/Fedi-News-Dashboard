// Compile the dashboard into a loadable MV3 browser extension, per target
// browser, from the SAME source tree as the dev page and the standalone build.
//
//   node scripts/build-extension.mjs --target=chrome  [--minify]
//   node scripts/build-extension.mjs --target=firefox [--minify]
//
// Output: dist-ext/<target>/ — an unpacked extension you can load directly
// (chrome://extensions "Load unpacked" / about:debugging "Load Temporary
// Add-on"). Nothing is inlined: the dashboard is one esbuild-bundled classic
// script (MV3-CSP-safe), and config.json / every lang/*.json are copied
// alongside so the page fetches them at runtime exactly as on the dev page. The
// manifest's own strings come from public/ext/_locales (browser i18n).

import { build } from "esbuild";
import { readFile, writeFile, mkdir, rm, readdir, copyFile, cp } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const target = args.find((a) => a.startsWith("--target="))?.split("=")[1] ?? "chrome";
const minify = args.includes("--minify");

if (!["chrome", "firefox"].includes(target)) {
  console.error(`unknown --target=${target} (expected "chrome" or "firefox")`);
  process.exit(1);
}

const outDir = join(root, "dist-ext", target);

const bundle = async (entry, outfile, kind) => {
  const res = await build({
    entryPoints: [join(root, entry)],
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

// Code: the dashboard page bundle, the background worker, and the stylesheet.
await bundle("src/main.ts", "dashboard.js", "js");
await bundle("src/ext/background.ts", "background.js", "js");
await bundle("public/styles/main.css", "dashboard.css", "css");

// Page shell.
await copyFile(join(root, "public/ext/dashboard.html"), join(outDir, "dashboard.html"));

// Runtime-fetched data (an extension page may fetch its own packaged files).
await copyFile(join(root, "public/config.json"), join(outDir, "config.json"));
for (const f of await readdir(join(root, "public/lang"))) {
  if (f.endsWith(".json")) await copyFile(join(root, "public/lang", f), join(outDir, "lang", f));
}

// The browser's own localisation of the manifest (name, description, toolbar
// title: the `__MSG_*__` placeholders), one _locales/<lang>/messages.json each.
await cp(join(root, "public/ext/_locales"), join(outDir, "_locales"), { recursive: true });

// Manifest: base merged with the per-browser overrides; version from package.json.
const base = JSON.parse(await readFile(join(root, "public/ext/manifest.base.json"), "utf8"));
const over = JSON.parse(await readFile(join(root, `public/ext/manifest.${target}.json`), "utf8"));
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const manifest = { ...base, ...over, version: pkg.version };
await writeFile(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

console.log(`extension (${target}) written to dist-ext/${target}/${minify ? " — minified" : ""}`);

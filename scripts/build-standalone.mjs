// Build the dashboard into ONE self-contained `build/index.html` that runs
// straight from `file://` — no dev server, no bundler runtime, no ES-module or
// importmap loading (both are blocked from a null `file://` origin).
//
// How it stays openable from disk:
//   - the TypeScript app (and its one dependency, tslog) is bundled by esbuild
//     into a single classic IIFE script — no cross-file `import`s to resolve;
//   - the CSS @import layers are bundled into one stylesheet;
//   - both are inlined into the page, so the result is a single portable file.
//
// Usage:  node scripts/build-standalone.mjs [--minify]

import { build } from "esbuild";
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const minify = process.argv.includes("--minify");

const bundle = async (entry, loader) => {
  const out = await build({
    entryPoints: [join(root, entry)],
    bundle: true,
    write: false,
    minify,
    format: loader === "css" ? undefined : "iife",
    platform: "browser",
    target: ["es2022"],
    legalComments: "none",
    logLevel: "warning",
  });
  return out.outputFiles[0].text;
};

const js = await bundle("src/main.ts");
const css = await bundle("public/styles/main.css");

// A null `file://` origin can't `fetch` config.json / the locales, so inline
// them as globals the loaders read before falling back to fetch (see
// config/Config.ts and lang/Strings.ts). Every public/lang/<tag>.json goes in,
// as a `{ tag: strings }` map, so the language choice works offline too.
const config = await readFile(join(root, "public/config.json"), "utf8");
const locales = {};
for (const f of (await readdir(join(root, "public/lang"))).sort()) {
  if (!f.endsWith(".json")) continue;
  locales[f.slice(0, -".json".length)] = JSON.parse(await readFile(join(root, "public/lang", f), "utf8"));
}
// The topic dictionary too (topics/EntityIndex.ts), as text: it is parsed only when a refresh needs it.
const topics = await readFile(join(root, "public/topics/topics.txt"), "utf8");
const satire = await readFile(join(root, "public/topics/satire.txt"), "utf8"); // sources/satireData.ts
const prelude =
  `globalThis.__APP_CONFIG__ = ${config};\n` +
  `globalThis.__APP_STRINGS__ = ${JSON.stringify(locales)};\n` +
  `globalThis.__APP_TOPICS__ = ${JSON.stringify(topics)};\n` +
  `globalThis.__APP_SATIRE__ = ${JSON.stringify(satire)};\n`;

// `</script>` appearing inside the bundled JS would close the inline tag early;
// the escaped form is equivalent to the parser but never terminates the block.
const safeJs = (prelude + js).replaceAll("</script", "<\\/script");

const template = await readFile(join(root, "public/index.html"), "utf8");
// The favicon is inlined too: a file:// page can't count on a sibling file.
const iconSvg = await readFile(join(root, "public/icons/icon.svg"));
const iconUri = `data:image/svg+xml;base64,${iconSvg.toString("base64")}`;
// Replacements are functions: in a replacement *string*, `$&`, `$'` or `$1`
// inside the bundled code would be expanded and corrupt it.
const html = template
  .replace(/<!--[\s\S]*?-->/g, "") // build-note comments (incl. the importmap one)
  .replace(/\s*<script type="importmap">[\s\S]*?<\/script>/, "")
  .replace(/\s*<script type="module"[^>]*><\/script>/, "")
  .replace(/\s*<link rel="stylesheet"[^>]*>/, "")
  .replace(/(<link rel="icon"[^>]*href=")[^"]*"/, (_, tag) => `${tag}${iconUri}"`)
  .replace(/\n{3,}/g, "\n\n")
  .replace("</head>", () => `  <style>\n${css}</style>\n  </head>`)
  .replace("</body>", () => `  <script>\n${safeJs}</script>\n  </body>`);
if (!html.includes(safeJs) || !html.includes(css)) throw new Error("the inlined code was altered");

await mkdir(join(root, "build"), { recursive: true });
await writeFile(join(root, "build/index.html"), html);

const kb = (html.length / 1024).toFixed(0);
console.log(`build/index.html written (${kb} KB${minify ? ", minified" : ""}).`);
console.log("Open it directly in a browser via File ▸ Open.");

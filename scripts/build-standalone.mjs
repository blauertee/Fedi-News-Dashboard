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
import { readFile, writeFile, mkdir } from "node:fs/promises";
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

// `</script>` appearing inside the bundled JS would close the inline tag early;
// the escaped form is equivalent to the parser but never terminates the block.
const safeJs = js.replaceAll("</script", "<\\/script");

const template = await readFile(join(root, "public/index.html"), "utf8");
const html = template
  .replace(/<!--[\s\S]*?-->/g, "") // build-note comments (incl. the importmap one)
  .replace(/\s*<script type="importmap">[\s\S]*?<\/script>/, "")
  .replace(/\s*<script type="module"[^>]*><\/script>/, "")
  .replace(/\s*<link rel="stylesheet"[^>]*>/, "")
  .replace("</head>", `  <style>\n${css}</style>\n  </head>`)
  .replace("</body>", `  <script>\n${safeJs}</script>\n  </body>`)
  .replace(/\n{3,}/g, "\n\n");

await mkdir(join(root, "build"), { recursive: true });
await writeFile(join(root, "build/index.html"), html);

const kb = (html.length / 1024).toFixed(0);
console.log(`build/index.html written (${kb} KB${minify ? ", minified" : ""}).`);
console.log("Open it directly in a browser via File ▸ Open.");

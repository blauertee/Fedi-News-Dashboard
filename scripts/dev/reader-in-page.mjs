/**
 * `src/reader/sanitize.ts` inside a browser page, on that browser's own `DOMParser` — bundled for
 * the occasion, as the app's bundle keeps its modules to itself.
 */
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../../", import.meta.url));

/** Returns `run(html, base)`: the sanitised content of `html`'s body, parsed by the page. */
export async function sanitizeIn({ ev }) {
  const { outputFiles } = await build({
    stdin: { contents: 'export { sanitize } from "./src/reader/sanitize.ts";', resolveDir: root, loader: "ts" },
    bundle: true, write: false, format: "iife", globalName: "__reader", platform: "browser", target: ["es2022"], logLevel: "warning",
  });
  await ev(`(0, eval)(${JSON.stringify(outputFiles[0].text.replace("var __reader", "globalThis.__reader"))}); globalThis.alert = () => void (globalThis.__alerted = (globalThis.__alerted ?? 0) + 1); 0`);
  return (html, base) => ev(`__reader.sanitize(new DOMParser().parseFromString(${JSON.stringify(html)}, "text/html").body, ${JSON.stringify(base)})`);
}

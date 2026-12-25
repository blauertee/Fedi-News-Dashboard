// Render the app icon's PNG sizes from its SVG source.
//
//   node scripts/gen-icons.mjs
//
// public/icons/icon.svg is the one source of truth; this writes
// public/icons/icon-<size>.png for every size the extension manifest and the
// page favicons use. The PNGs are committed, so building never needs a
// rasteriser — run this only after changing the SVG. It uses the first tool it
// finds on PATH: inkscape, rsvg-convert, or ImageMagick (magick / convert).

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "public/icons/icon.svg");
const SIZES = [16, 32, 48, 96, 128];

const has = (cmd) => spawnSync(cmd, ["--version"], { stdio: "ignore" }).status === 0;

const renderers = [
  ["inkscape", (size, out) => ["inkscape", [src, "-w", String(size), "-h", String(size), "-o", out]]],
  ["rsvg-convert", (size, out) => ["rsvg-convert", ["-w", String(size), "-h", String(size), "-o", out, src]]],
  ["magick", (size, out) => ["magick", ["-background", "none", "-density", "384", src, "-resize", `${size}x${size}`, out]]],
  ["convert", (size, out) => ["convert", ["-background", "none", "-density", "384", src, "-resize", `${size}x${size}`, out]]],
];

const found = renderers.find(([cmd]) => has(cmd));
if (!found) {
  console.error("no SVG rasteriser found — install inkscape, librsvg (rsvg-convert) or ImageMagick");
  process.exit(1);
}

for (const size of SIZES) {
  const out = join(root, "public/icons", `icon-${size}.png`);
  const [cmd, args] = found[1](size, out);
  const res = spawnSync(cmd, args, { stdio: ["ignore", "ignore", "inherit"] });
  if (res.status !== 0) {
    console.error(`${cmd} failed for ${size}px`);
    process.exit(1);
  }
}
console.log(`wrote public/icons/icon-{${SIZES.join(",")}}.png with ${found[0]}`);

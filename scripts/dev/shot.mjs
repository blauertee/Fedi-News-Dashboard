/**
 * Screenshot the running dev page (optionally after seeding storage / running JS).
 *
 *   npm run build && npm run serve        # in another terminal (port 8080)
 *   node --experimental-websocket scripts/dev/shot.mjs <url> <out.png> [w] [h] [waitMs]
 *
 * e.g. `... shot.mjs http://localhost:8080/ /tmp/page.png 1280 800 3000`
 *
 * Env vars:
 *   SEED=<file.js>  evaluated in the page after the first load (needs the dev
 *                   debug hook, i.e. a localhost URL), then the page is reloaded
 *                   — see seed.js, which plants a fake sign-in and cached news.
 *   EVAL=<expr>     evaluated (awaited) before the screenshot; its value is printed.
 *
 * Prints page exceptions / console warnings, the page's first text, and the
 * document scroll width (to catch horizontal overflow at phone widths). Widths
 * under 600px emulate a mobile device.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { launch, evaluate, sleep } from "./cdp.mjs";

const [url, out, w = "1280", h = "800", wait = "3000"] = process.argv.slice(2);
if (!url || !out) {
  console.error("usage: shot.mjs <url> <out.png> [width] [height] [waitMs]");
  process.exit(2);
}

const { send, close } = await launch({ width: +w, height: +h });
try {
  await send("Emulation.setDeviceMetricsOverride", {
    width: +w,
    height: +h,
    deviceScaleFactor: 1,
    mobile: +w < 600,
  });
  await send("Page.navigate", { url });
  await sleep(+wait);
  if (process.env.SEED) {
    const seeded = await evaluate(send, readFileSync(process.env.SEED, "utf8"));
    console.log("SEED", JSON.stringify(seeded));
    await send("Page.reload");
    await sleep(+wait);
  }
  if (process.env.EVAL) {
    console.log("EVAL", JSON.stringify(await evaluate(send, process.env.EVAL)).slice(0, 4000));
    await sleep(800);
  }
  const shot = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(out, Buffer.from(shot.result.data, "base64"));
  const text = await evaluate(
    send,
    "(document.querySelector('#front-page')?.innerText ?? '').slice(0, 300) + ' | scrollW=' + document.documentElement.scrollWidth",
  );
  console.log("TEXT:", text);
} finally {
  close();
}

/**
 * Smoke-test the unpacked Chrome extension build in headless Chrome.
 *
 *   make extension
 *   node --experimental-websocket scripts/dev/extshot.mjs [out.png]
 *
 * Loads dist-ext/chrome, opens its dashboard page, and prints the page's first
 * text plus `typeof window.__fedi` — which must be "undefined" (the debug hook
 * never ships in the extension, AGENTS.md Rule 3). Writes a screenshot if a
 * path is given. Page exceptions / console errors are printed as they occur.
 */
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, evaluate, sleep } from "./cdp.mjs";

const out = process.argv[2];
const ext = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist-ext/chrome");
const { send, targets, close } = await launch({
  args: [`--load-extension=${ext}`, `--disable-extensions-except=${ext}`],
  waitFor: (t) => t.url.endsWith("/background.js"),
});
try {
  const sw = targets.find((t) => t.url.endsWith("/background.js"));
  if (!sw) throw new Error(`extension service worker not found — built ${ext}?`);
  const id = new URL(sw.url).host;
  console.log("extension:", id);
  await send("Page.navigate", { url: `chrome-extension://${id}/dashboard.html` });
  await sleep(3000);
  const text = await evaluate(
    send,
    "(document.querySelector('#front-page')?.innerText ?? document.body.innerText).slice(0, 200) + ' | debugHook=' + typeof window.__fedi",
  );
  console.log("TEXT:", text);
  if (out) {
    const shot = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(out, Buffer.from(shot.result.data, "base64"));
  }
} finally {
  close();
}

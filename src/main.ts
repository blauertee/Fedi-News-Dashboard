import { App } from "./app/App.js";
import { loadConfig } from "./config/Config.js";
import { loadStrings } from "./lang/Strings.js";

/**
 * Boot order matters: load config.json and the locale strings before anything
 * is constructed, so every class sees the resolved values (not just the in-code
 * defaults) and views can read strings synchronously while rendering.
 */
async function main(): Promise<void> {
  await Promise.all([loadConfig(), loadStrings()]);
  const root = document.getElementById("app");
  if (root) await new App(root).start();
}

void main();

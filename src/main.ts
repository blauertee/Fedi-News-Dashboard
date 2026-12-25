import { App } from "./app/App.js";
import { bootstrapPlatform } from "./app/Bootstrap.js";
import { LocaleStore } from "./app/LocaleStore.js";
import { getConfig, loadConfig } from "./config/Config.js";
import { loadStrings } from "./lang/Strings.js";
import { browserLanguages, resolveLocale } from "./lang/locale.js";

/**
 * Boot order matters: load config.json first (the platform and the locale
 * choice depend on it), bootstrap the platform so storage is available, then
 * load the strings for the user's language — the stored choice, else the
 * browser's languages matched against `i18n.supportedLocales`, else
 * `i18n.defaultLocale` — before anything renders, so every class sees the
 * resolved config and views can read strings synchronously.
 */
async function main(): Promise<void> {
  await loadConfig();
  const platform = bootstrapPlatform();
  platform.storage.onProfileReplaced(() => location.reload());
  const choice = await new LocaleStore(platform.storage).load();
  await loadStrings(resolveLocale(choice, browserLanguages(), getConfig().i18n));
  const root = document.getElementById("app");
  if (root) await new App(root, platform, choice).start();
}

void main();

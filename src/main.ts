import { App } from "./app/App.js";
import { bootstrapPlatform } from "./app/Bootstrap.js";
import { LocaleStore } from "./app/LocaleStore.js";
import { getConfig, loadConfig } from "./config/Config.js";
import { loadStrings } from "./lang/Strings.js";
import { browserLanguages, resolveLocale } from "./lang/locale.js";
import { loadTopicNames } from "./topics/topicNames.js";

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
  const choice = await new LocaleStore(platform.storage).load();
  await Promise.all([
    loadStrings(resolveLocale(choice, browserLanguages(), getConfig().i18n)),
    loadTopicNames(platform.storage), // tiles name their topics as soon as they are painted
  ]);
  const root = document.getElementById("app");
  if (root) await new App(root, platform, choice).start();
}

void main();

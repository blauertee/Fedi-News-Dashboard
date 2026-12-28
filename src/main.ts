import { App } from "./app/App.js";
import { AppearanceStore, applyAppearance } from "./app/AppearanceStore.js";
import { bootstrapPlatform } from "./app/Bootstrap.js";
import { LocaleStore } from "./app/LocaleStore.js";
import { NewTabStart } from "./app/NewTabStart.js";
import { getConfig, loadConfig } from "./config/Config.js";
import { loadStrings } from "./lang/Strings.js";
import { browserLanguages, resolveLocale } from "./lang/locale.js";
import { loadTopicNames } from "./topics/topicNames.js";
import { attempt } from "./util/attempt.js";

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
  // Text size and colours first, so nothing is painted in the wrong ones.
  const look = new AppearanceStore(platform.storage).load().then(applyAppearance);
  const root = document.getElementById("app");
  // A new tab's own shell (public/ext/newtab.html): search and sites above the news, and before them.
  const start = root?.dataset["page"] === "newtab" ? new NewTabStart(root, platform) : null;
  const choice = await new LocaleStore(platform.storage).load();
  await Promise.all([
    loadStrings(resolveLocale(choice, browserLanguages(), getConfig().i18n)),
    loadTopicNames(platform.storage), // so that a story's menu can name its topics at once
  ]);
  await look.catch(() => undefined); // the defaults do
  if (start) await attempt("show the search and the sites", start.show()); // the news come without, too
  if (root) await new App(root, platform, choice, start?.head).start();
}

void main();

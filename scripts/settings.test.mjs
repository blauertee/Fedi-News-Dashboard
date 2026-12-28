/**
 * What becomes of a setting whose window is closed right after the click: `SettingsController`, with
 * storage that takes its time and a Wikidata that takes minutes. Nothing here looks at the window
 * itself (scripts/dev/verify-front-page.mjs does, in a browser); it gets just enough of a DOM to be
 * built. Runs in Node against public/dist, no network (`npm test` builds first).
 */
import { readFileSync } from "node:fs";

const B = "../public/dist";
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
globalThis.__APP_CONFIG__ = JSON.parse(read("public/config.json"));
globalThis.__APP_STRINGS__ = { "en-US": JSON.parse(read("public/lang/en-US.json")) };
globalThis.__APP_SATIRE__ = read("public/topics/satire.txt");

/** An element that can be put together, listened to and closed. */
function node(tag) {
  const listeners = {};
  return {
    tag, dataset: {}, style: {}, classList: { add() {}, toggle() {}, remove() {} }, open: false,
    append() {}, replaceWith() {}, replaceChildren() {}, setAttribute() {},
    addEventListener: (type, f) => (listeners[type] ??= []).push(f),
    close() { for (const f of listeners.close ?? []) f(); },
  };
}
globalThis.document = { createElement: node, createElementNS: (_ns, tag) => node(tag), documentElement: node("html") };

const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 7;
const { loadConfig, getConfig } = await import(`${B}/config/Config.js`);
await loadConfig();
const { loadStrings } = await import(`${B}/lang/Strings.js`);
await loadStrings("en-US");
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { createStartPageServices } = await import(`${B}/startpage/services.js`);
const { SettingsController } = await import(`${B}/app/SettingsController.js`);
const { EditionStore } = await import(`${B}/app/EditionStore.js`);
const { SatireSources, loadOutletLists } = await import(`${B}/app/OutletListStore.js`);

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)}`);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The settings of a page, whose storage takes a moment for everything. `platform`: what the target can do besides. */
function world(platform = {}) {
  const m = new Map(), key = (t, k) => `${t}|${k}`;
  const storage = new StorageFacade({
    get: async (t, k) => { await wait(1); return structuredClone(m.get(key(t, k)) ?? null); },
    set: async (t, k, v) => { await wait(1); m.set(key(t, k), structuredClone(v)); },
    delete: async (t, k) => { await wait(1); m.delete(key(t, k)); },
    list: async (t, p = "") => [...m.keys()].filter((k) => k.startsWith(key(t, p))).map((k) => k.slice(t.length + 1)),
  });
  let answer;
  const thinking = new Promise((r) => (answer = r));
  const Q = (n) => `<http://www.wikidata.org/entity/Q${n}>`;
  const net = {
    scrape: async ({ body }) => {
      await thinking;
      const query = new URLSearchParams(body).get("query");
      const text = /VALUES/.test(query) ? "?name\t?d\n" : `?p\t?name\n${/P1566/.test(query) ? `${Q(42880)}\t"Tirol"@de` : `${Q(501)}\t"Alpbach"@de`}\n`;
      return { ok: true, status: 200, headers: {}, text: async () => text };
    },
  };
  const consent = { granted: async () => true, request: async () => true };
  const services = createStartPageServices({ storage, net, locationConsent: consent });
  const editions = new EditionStore(storage);
  const root = node("main"), dialogs = [];
  root.append = (d) => dialogs.push(d);
  /** What the page does when the settings close; `outdated`: whether the edition is to be made anew then. */
  const renewed = [];
  /** What the page finds each time it is told that there is news of the region: the state of its places, and whether the edition is to be made anew. */
  const said = [];
  /** What other pages are told of. */
  const told = [];
  const controller = new SettingsController(root, {
    platform: { storage, ...platform }, settings: { feedSource: { kind: "home" }, feedKnobs: { MIN_TIME_WINDOW_MS: 1 }, progressiveKnobs: { REFRESH_INTERVAL_MS: 1 } }, services,
    hashtags: { actions: {}, controller: { state: async () => ({}) } }, blockedOutlets: { getBlocked: async () => new Set() }, steering: { excludes: () => false, blocked: new Set() },
    languages: { load: async () => null }, sources: { load: async () => ({ mode: "news", problem: () => null }), hides: () => false }, instance: "social.example", items: () => [], language: {},
    onOutdated: () => editions.outdate(), onRenew: () => renewed.push(editions.isOutdated()), onRebuild() {}, onStartPage: (what) => told.push(what),
    onRegion: () => said.push(Promise.all([services.region.places(), editions.isOutdated()]).then((a) => a.join())),
  });
  return { storage, services, controller, actions: controller.actions, renewed, said, told, answer, close: () => dialogs.find((d) => d.id === "settings-dialog").close() };
}
const tirol = { place: "Alpbach", name: "Tirol", country: "AT", id: 2763586 };
const soon = (p) => Promise.race([Promise.resolve(p).then(() => "done"), wait(300).then(() => "still waiting")]);

// ---- the region ------------------------------------------------------------------------------------

{
  const w = world();
  const chosen = w.actions.chooseRegion(tirol);
  w.close();
  check("a region chosen, the settings closed at once: what else is to be done doesn't wait for Wikidata", (await soon(w.controller.settled())) === "done");
  await wait(20);
  check("…a new edition is made, with the region", w.renewed.length === 1 && (await w.renewed[0]) === true && (await w.services.region.region())?.id === tirol.id, w.renewed.length);
  check("…the setup has the step done", (await w.services.setup.progress()).steps.find((s) => s.step === "region").state === "done");
  // The edition was made without the names of the places.
  await w.storage.delete("CACHE", "editionOutdated");
  w.answer();
  check("the places have come: said, and the next edition is made with them", (await chosen) === true && (await new EditionStore(w.storage).isOutdated()));
  const said = await Promise.all(w.said);
  check("…and the page hears of it: while they are being asked for, and when they are here", said.length === 2 && said[0].startsWith("asking") && said[1] === "here,true", said);
}
{
  const w = world();
  await w.services.region.save(tirol);
  void w.actions.clearRegion();
  w.close();
  await wait(40);
  check("a region removed, the settings closed at once: a new edition without it", w.renewed.length === 1 && (await w.renewed[0]) === true && (await w.services.region.region()) === null, w.renewed.length);
}

// ---- outlets ---------------------------------------------------------------------------------------

{
  const w = world();
  await w.actions.load();
  // Two rows ticked one after the other, faster than the first is stored.
  void w.actions.onSatire(["eins.example"]);
  void w.actions.onSatire(["eins.example", "zwei.example"]);
  await w.controller.settled();
  const both = (await loadOutletLists(w.storage)).satire;
  check("two outlets ticked as satire in quick succession: both are", both.has("eins.example") && both.has("zwei.example"), await new SatireSources(w.storage).marked.list());
  void w.actions.onSatire(["zwei.example"]);
  void w.actions.onSatire(["eins.example", "zwei.example"]);
  void w.actions.onSatire(["zwei.example"]);
  await w.controller.settled();
  const last = await loadOutletLists(w.storage);
  check("one ticked and unticked again: the last word holds", !last.satire.has("eins.example") && last.notSatire.has("eins.example") && !last.notSatire.has("zwei.example"), [...last.notSatire]);
  for (const [name, change, list] of [["main sources", "onPrimary", "primary"], ["outlets of the region", "onRegional", "regional"]]) {
    void w.actions[change](["eins.example"]);
    void w.actions[change]([]);
    await w.controller.settled();
    check(`${name}: ticked and unticked is unticked`, (await w.actions.load())[list].length === 0);
  }
}
{
  const w = world();
  const sources = new SatireSources(w.storage);
  await sources.say([], ["blatt@social.example"]);
  await sources.add("blatt@social.example"); // followed through "Find news sources", which takes it for satire
  check("what was said to be no satire isn't shown as satire, whoever says so later", !(await w.actions.load()).satire.includes("blatt@social.example") && !(await loadOutletLists(w.storage)).satire.has("blatt@social.example"));
  await w.actions.onSatire(["blatt@social.example"]);
  check("…until it is ticked", (await w.actions.load()).satire.includes("blatt@social.example") && (await loadOutletLists(w.storage)).satire.has("blatt@social.example"));
}

// ---- a new tab: search and sites ---------------------------------------------------------------------

{
  check("without a new tab of ours there is nothing to set about one", (await world({ webSearch: null, topSites: null }).actions.load()).newTab === undefined);
  const did = [];
  const topSites = {
    allowed: false, says: false,
    granted: async () => topSites.allowed,
    request: () => (did.push("ask"), wait(5).then(() => (topSites.allowed = topSites.says))),
    giveBack: async () => void (did.push("give back"), (topSites.allowed = false)),
  };
  const w = world({ webSearch: {}, topSites });
  const now = async () => JSON.stringify((await w.actions.load()).newTab);
  check("new tab: the field is on, the sites are off until asked for", (await now()) === '{"search":true,"sites":false}', await now());
  const asked = w.actions.onNewTabSites(true);
  check("new tab: the browser is asked within the click, before anything else", did.join() === "ask");
  check("…refused: off, and nothing decided", (await asked) === false && (await w.services.prefs.newTabSites()) === null);
  topSites.says = true;
  check("…allowed: on", (await w.actions.onNewTabSites(true)) === true && (await now()) === '{"search":true,"sites":true}', await now());
  await w.actions.onNewTabSites(false);
  check("…switched off: for good, and the permission goes back", did.at(-1) === "give back" && !topSites.allowed && (await w.services.prefs.newTabSites()) === false);
  w.actions.onNewTabSearch(false);
  await w.controller.settled();
  check("new tab: the field switched off", (await now()) === '{"search":false,"sites":false}', await now());
  await wait(5);
  check("new tab: each time the open ones are told", w.told.length === 4 && w.told.every((t) => t === "newTab"), w.told);
}

// ---- report ----------------------------------------------------------------------------------------

console.log(failures.length === 0 ? `settings tests: ${passed} checks passed` : `settings tests: ${failures.length} FAILED, ${passed} passed`);
for (const f of failures) console.log(`  ✗ ${f}`);
process.exit(failures.length === 0 ? 0 : 1);

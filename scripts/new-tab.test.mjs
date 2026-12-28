/**
 * The new tab's start block: what counts as an address, which of the browser's sites are shown
 * and which are not, what is asked of the browser and when, what is stored, what its head says. Firefox's two APIs
 * are stand-ins that answer as Firefox 162 does; the real ones are in
 * scripts/dev/verify-new-tab.mjs. Runs in Node against public/dist, no network (`npm test` builds first).
 */
import { readFileSync } from "node:fs";
import { isDeepStrictEqual as same } from "node:util";

const B = "../public/dist";
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
globalThis.__APP_CONFIG__ = JSON.parse(read("public/config.json"));
globalThis.__APP_STRINGS__ = { "en-US": JSON.parse(read("public/lang/en-US.json")), "de-DE": JSON.parse(read("public/lang/de-DE.json")) };

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)}`);
}
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** Just enough of a DOM to build the block, press what is on it and read what it says. */
class Node {
  constructor(tag) {
    Object.assign(this, { tag, children: [], attributes: {}, dataset: {}, listeners: {}, hidden: false, className: "", own: "", parent: null });
  }
  set textContent(t) { this.own = t; this.children = []; }
  get textContent() { return this.own + this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join(""); }
  adopt(nodes) { return nodes.map((n) => (typeof n === "string" ? n : Object.assign(n, { parent: this }))); }
  append(...n) { this.children.push(...this.adopt(n)); }
  prepend(...n) { this.children.unshift(...this.adopt(n)); }
  replaceChildren(...n) { this.own = ""; this.children = this.adopt(n); }
  setAttribute(k, v) { this.attributes[k] = v; }
  addEventListener(type, f) { (this.listeners[type] ??= []).push(f); }
  fire(type, e = {}) { for (const f of this.listeners[type] ?? []) f({ preventDefault() {}, target: this, ...e }); }
  contains(n) { return n === this || this.children.some((c) => typeof c !== "string" && c.contains(n)); }
  querySelector() { return null; }
  focus() { globalThis.document.activeElement = this; }
  *all() { yield this; for (const c of this.children) if (typeof c !== "string") yield* c.all(); }
  /** What isn't hidden. */
  *shown() { if (this.hidden) return; yield this; for (const c of this.children) if (typeof c !== "string") yield* c.shown(); }
}
const shownAgain = [];
globalThis.document = { createElement: (tag) => new Node(tag), createElementNS: (_ns, tag) => new Node(tag), activeElement: null, addEventListener: (type, f) => type === "visibilitychange" && shownAgain.push(f) };

const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 7;
const { loadConfig, getConfig } = await import(`${B}/config/Config.js`);
await loadConfig();
const { loadStrings, formatDay } = await import(`${B}/lang/Strings.js`);
await loadStrings("en-US");
const { typedAddress } = await import(`${B}/startpage/typedAddress.js`);
const { frequentSites, initialOf } = await import(`${B}/startpage/frequentSites.js`);
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { NewTabStart } = await import(`${B}/app/NewTabStart.js`);
const { FirefoxSearch, selectWebSearch } = await import(`${B}/platform/ext/WebSearch.js`);
const { FirefoxTopSites, selectTopSites } = await import(`${B}/platform/ext/TopSites.js`);
const S = JSON.parse(read("public/lang/en-US.json")).newTab;

// ---- an address, or something to search for ----------------------------------------------------------------------
{
  // The endings as Firefox's own list has them ("js" and "gut" are none).
  const endings = ["de", "com", "org", "social", "box", "co.uk", "md", "berlin", "xn--p1ai", "museum"];
  const knows = (host) => endings.some((e) => host.toLowerCase().endsWith(`.${e}`));
  const goesTo = (text, ending = knows) => typedAddress(text, ending);
  for (const [text, want] of [
    ["https://www.example.org/a?b=c#d", "https://www.example.org/a?b=c#d"],
    ["HTTP://Example.org", "http://example.org/"],
    ["  example.org  ", "http://example.org/"],
    ["www.example.org", "http://www.example.org/"],
    ["example.org/some/path?q=1 ", "http://example.org/some/path?q=1"],
    ["example.org:8443", "http://example.org:8443/"],
    ["mastodon.social", "http://mastodon.social/"],
    ["fritz.box", "http://fritz.box/"],
    ["bbc.co.uk", "http://bbc.co.uk/"],
    ["müller.de", "http://xn--mller-kva.de/"],
    ["localhost", "http://localhost/"],
    ["localhost:8080/x", "http://localhost:8080/x"],
    ["192.168.178.1", "http://192.168.178.1/"],
  ]) check(`address: "${text}"`, goesTo(text) === want, goesTo(text));
  for (const text of [
    "wetter", "wetter morgen", "example.org is down", "node.js", "z.B.", "usw.", "das.ist.gut", "3.14", "1.2.3", "999.1.1.1", "11.12.2026", "a@example.org", "user:pass@example.org",
    "about:config", "javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "ftp://example.org/", "moz-extension://abc/", "https://", "http://a b", "C:\\temp", "?", ".de", "example..org", "/etc/hosts", "example.org.", "what:ever",
  ]) check(`search: "${text}"`, goesTo(text) === null, goesTo(text));
  // A Firefox that can't tell which endings exist (before 153): only what says so itself.
  const cannotTell = () => null;
  check("endings unknown: a name alone is searched for", goesTo("example.org", cannotTell) === null && goesTo("node.js", cannotTell) === null);
  check("…with www. or a path it is an address, as is anything with http", ["www.example.org", "example.org/a", "https://example.org", "localhost"].every((t) => goesTo(t, cannotTell) !== null));
}

// ---- which sites ----------------------------------------------------------------------------------------------------
{
  const ICON = "data:image/png;base64,AAAA";
  const site = (url, title, over = {}) => ({ url, title, icon: null, isSearch: false, ...over });
  const own = [site("https://news.example/", "The News"), site("https://work.example/start", "Work"), site("https://github.example/", ""), site("https://www.shop.example/", "Shop: good prices"), site("https://enc.example/wiki/Main", "Encyclopedia")];
  const shown = [
    site("https://work.example/start", "Work", { icon: ICON }),
    site("https://shop.example/?tag=paid", "Shop", { icon: "https://ads.example/shop.png" }),
    site("https://travel.example/?aid=7", "Travel", { icon: ICON }),
    site("https://news.example/", "The News", { icon: "https://ads.example/x.png" }),
    site("https://www.wikipedia.org/", "Wikipedia", { icon: ICON }),
    site("https://github.example/", "GitHub", { icon: ICON }),
    site("https://enc.example/wiki/Main", "@enc", { isSearch: true }),
  ];
  const tiles = frequentSites({ shown, own }, 8);
  check("sites: the browser's order, without what isn't the user's own", same(tiles.map((t) => t.url), ["https://work.example/start", "https://www.shop.example/", "https://news.example/", "https://github.example/", "https://enc.example/wiki/Main"]), tiles);
  check("sites: a paid tile in place of a site the user visits: that site, with its own address and name", same(tiles[1], { url: "https://www.shop.example/", name: "Shop: good prices", icon: null }), tiles[1]);
  check("sites: no address of a picture is ever passed on", tiles.every((t) => t.icon === null || t.icon.startsWith("data:image/")) && tiles[2].icon === null);
  check("sites: the name as under the browser's tile", tiles[0].name === "Work" && tiles[3].name === "GitHub", tiles);
  check("sites: a search shortcut becomes the site it stands for, never named after a search once made", tiles[4].name === "enc.example" && tiles[4].url === "https://enc.example/wiki/Main", tiles[4]);
  const shortcut = frequentSites({ shown: [site("https://enc.example", "@enc", { isSearch: true })], own }, 8);
  check("sites: …where the user's own page of it is known, that one", same(shortcut, [{ url: "https://enc.example/wiki/Main", name: "Encyclopedia", icon: null }]), shortcut);
  check("sites: no more than there is room for", frequentSites({ shown, own }, 2).length === 2);
  check("sites: nothing visited yet: nothing, whatever the browser suggests", frequentSites({ shown, own: [] }, 8).length === 0);
  const odd = [site("https://plain.example/", "  "), site("javascript:alert(1)", "x"), site("about:config", "y"), site("https://plain.example/", "again")];
  check("sites: without a title the name of the site; only addresses on the web; none twice", same(frequentSites({ shown: odd, own: odd }, 8), [{ url: "https://plain.example/", name: "plain.example", icon: null }]), frequentSites({ shown: odd, own: odd }, 8));
  // Firefox lists visits to amazon.de as amazon.com, and compares sites by the name without its ending.
  const shop = site("https://amazon.com", "Amazon.de: good prices", { icon: ICON });
  const paidShop = site("https://www.amazon.de/?tag=paid", "Amazon", { icon: "https://ads.example/a.png" });
  check("sites: a paid tile for a shop listed under another ending: the user's own comes back, with its icon", same(frequentSites({ shown: [paidShop, own[1]], own: [own[1], shop] }, 8), [{ url: "https://amazon.com/", name: "Amazon.de: good prices", icon: ICON }, { url: "https://work.example/start", name: "Work", icon: null }]), frequentSites({ shown: [paidShop, own[1]], own: [own[1], shop] }, 8));
  const replaced = (paid, mine) => frequentSites({ shown: [site(paid, "Paid")], own: [site(mine, "Mine")] }, 8).length === 1;
  check("sites: the same name is the same site, whatever its ending", replaced("https://shop.co.uk/?x", "https://www.shop.com/") && replaced("https://shop.com.br/?x", "http://shop.de/"));
  check("sites: …another part of a site, another name and another device are not", !replaced("https://maps.shop.com/?x", "https://shop.com/") && !replaced("https://shop.com/?x", "https://shopping.com/") && !replaced("http://192.168.1.1/", "http://192.168.1.2/"));
  check("letter: the first there is", initialOf("«zeit» online") === "Z" && initialOf("Österreich") === "Ö" && initialOf("3sat") === "3" && initialOf("…") === "");
}

// ---- Firefox's APIs ---------------------------------------------------------------------------------------------------
const event = () => {
  const cbs = new Set();
  return { addListener: (cb) => cbs.add(cb), removeListener: (cb) => cbs.delete(cb), fire: (...a) => [...cbs].forEach((cb) => cb(...a)) };
};
{
  const did = [];
  const manifest = { permissions: ["search", "publicSuffix"], optional_permissions: ["browserSettings", "topSites"] };
  const ext = {
    runtime: { getManifest: () => manifest },
    tabs: { getCurrent: async () => ({ id: 7 }) },
    search: { get: async () => [{ name: "One", isDefault: false }, { name: "Two", isDefault: true }], query: async (q) => void did.push(q) },
    publicSuffix: { getKnownSuffix: (h) => { if (h.includes("*")) throw new Error("Invalid hostname"); return h.endsWith("de") ? "de" : null; }, isKnownSuffix: (h) => h === "de" },
    permissions: { contains: async () => true, request: async (p) => (did.push(["request", p]), true), remove: async (p) => (did.push(["remove", p]), true), onAdded: event(), onRemoved: event() },
    topSites: { get: async (o) => (did.push(o), o.newtab ? [{ type: "search", url: "https://a.example/", title: "@a", favicon: "data:image/png;base64,A" }] : [{ url: "https://a.example/" }]) },
  };
  globalThis.browser = ext;
  const search = new FirefoxSearch();
  check("search: the default engine's name", (await search.engineName()) === "Two");
  await search.search("weather & so");
  check("search: the browser does it, with the text alone, in this very tab", same(did.splice(0), [{ text: "weather & so", tabId: 7 }]));
  check("search: which endings exist, the browser says", search.hasKnownEnding("heise.de") === true && search.hasKnownEnding("node.js") === false && search.hasKnownEnding("de") === false && search.hasKnownEnding("*.de") === false);
  ext.extension = { inIncognitoContext: true };
  check("search: in a private window the engine isn't named", (await search.engineName()) === null);
  check("sites: none in a private window", selectTopSites(true) === null && selectWebSearch(true) !== null);
  delete ext.extension;
  delete ext.publicSuffix;
  check("search: …and an older Firefox can't", search.hasKnownEnding("heise.de") === null);
  check("both: only in Firefox on a computer, where the manifest has them", selectWebSearch(true) !== null && selectTopSites(true) !== null && selectWebSearch(false) === null && selectTopSites(false) === null);

  const sites = new FirefoxTopSites();
  const lists = await sites.lists();
  check("sites: what the new tab shows, with icons, and the user's own, without", same(did.splice(0), [{ newtab: true, includeFavicon: true, limit: 50 }, { includePinned: true, limit: 50 }]), did);
  check("sites: as they are", same(lists, { shown: [{ url: "https://a.example/", title: "@a", icon: "data:image/png;base64,A", isSearch: true }], own: [{ url: "https://a.example/", title: "", icon: null, isSearch: false }] }), lists);
  // A paid tile for a site of the user's: its icon is asked for apart, as Firefox can't give icons together with pinned sites.
  const paid = [{ url: "https://a.example/?aid=1", title: "A", favicon: "https://ads.example/a.png" }, null, { url: "https://b.example/", title: "B", favicon: null }];
  ext.topSites.get = async (o) => (did.push(o), o.newtab ? paid : [{ url: "https://a.example/", title: "A site", ...(o.includeFavicon ? { favicon: "data:image/png;base64,OWN" } : {}) }, ...(o.includePinned ? [{ url: "https://b.example/" }] : [])]);
  const mixed = await sites.lists();
  check("sites: a third question, for icons, only where a tile isn't the user's own", same(did.splice(0).at(-1), { includeFavicon: true, limit: 50 }) && mixed.own[0].icon === "data:image/png;base64,OWN" && mixed.own[1].icon === null, mixed.own);
  check("sites: a place Firefox leaves free is no site", mixed.shown.length === 2 && mixed.shown[1].url === "https://b.example/", mixed.shown);
  await sites.request();
  await sites.giveBack();
  check("sites: one permission, asked for and given back", same(did.splice(0), [["request", { permissions: ["topSites"] }], ["remove", { permissions: ["topSites"] }]]));
  delete ext.topSites;
  check("sites: without the permission there are none", same(await sites.lists(), { shown: [], own: [] }));
  manifest.permissions = [];
  manifest.optional_permissions = [];
  check("both: …not in a build without them", selectWebSearch(true) === null && selectTopSites(true) === null);
  delete globalThis.browser;
}

// ---- the block ----------------------------------------------------------------------------------------------------------
/** A browser and a store; `open()` is a new tab in it. */
function world({ granted = false, stored = {}, weather = null, engine = "Findig", lists = [] } = {}) {
  const m = new Map(Object.entries(stored).map(([k, value]) => [`PROFILE|${k}`, { rev: 1, value }]));
  if (weather) m.set("CACHE|weather", { rev: 3, value: weather });
  const noNetwork = new Proxy({}, { get() { throw new Error("a request"); } });
  const storage = new StorageFacade({ get: async (t, k) => structuredClone(m.get(`${t}|${k}`) ?? null), set: async (t, k, v) => void m.set(`${t}|${k}`, structuredClone(v)), delete: async (t, k) => void m.delete(`${t}|${k}`), list: async () => [...m.keys()] });
  const heard = [];
  const w = {
    m, storage, granted, says: true, asked: 0, read: 0, searched: [], went: [], tabs: [],
    choice: (key) => m.get(`PROFILE|${key}`)?.value,
    change: () => w.tabs.forEach((t) => t.changed.forEach((cb) => cb())),
    async open() {
      const changed = [];
      const root = new Node("div");
      root.append(new Node("main"));
      const tab = { root, changed };
      w.tabs.push(tab);
      const start = new NewTabStart(root, {
        storage,
        net: noNetwork,
        locationConsent: noNetwork,
        webSearch: { engineName: async () => engine, search: async (t) => { if (t === "fails") throw new Error("no engine"); w.searched.push(t); }, hasKnownEnding: (h) => h.endsWith(".de") },
        topSites: {
          granted: async () => w.granted,
          request: () => { w.asked++; return Promise.resolve().then(() => { if (w.says) { w.granted = true; w.change(); } return w.says; }); },
          giveBack: async () => {},
          lists: async () => { w.read++; return lists[Math.min(w.read, lists.length) - 1] ?? { shown: [], own: [] }; },
          onChange: (cb) => changed.push(cb),
        },
        channel: () => { const me = {}; return { post: (msg) => heard.filter((h) => h.me !== me).forEach((h) => h.cb(msg)), subscribe: (cb) => (heard.push({ me, cb }), () => {}) }; },
      });
      await start.show();
      await wait(5);
      const block = root.children[0];
      const visible = () => [...block.shown()];
      return Object.assign(tab, {
        block,
        start,
        head: () => visible().find((n) => n.className === "head wrap"),
        field: () => visible().find((n) => n.tag === "input"),
        tiles: () => visible().filter((n) => n.tag === "a").map((a) => a.children[1].textContent),
        links: () => visible().filter((n) => n.tag === "a"),
        texts: () => visible().filter((n) => n.tag === "p" && n.className !== "head__date").map((n) => n.textContent),
        press: async (id) => { visible().find((n) => n.id === id).fire("click"); await wait(20); },
        enter: async (text) => { tab.field().value = text; visible().find((n) => n.tag === "form").fire("submit"); await wait(5); },
      });
    },
    tell: () => heard.forEach((h) => h.cb({ type: "startPage" })),
  };
  globalThis.location = { assign: (url) => w.went.push(url) };
  return w;
}
const A = { url: "https://a.example/", title: "A site", icon: "data:image/png;base64,A", isSearch: false };
const HERE = { shown: [A], own: [A] };
{
  const w = world({ lists: [HERE] });
  const tab = await w.open();
  check("block: first on the page, the rest stays", tab.root.children[0] === tab.block && tab.root.children[1].tag === "main");
  check("block: the field names the user's engine, to a screen reader, too", tab.field().placeholder === "Search with Findig or enter address" && tab.field().attributes["aria-label"] === tab.field().placeholder, tab.field().placeholder);
  check("block: nothing decided: the offer, and nothing asked or read", same(tab.texts(), [S.showSitesHint]) && w.asked === 0 && w.read === 0, tab.texts());
  check("block: it doesn't take the focus", globalThis.document.activeElement === null);
  await tab.enter("weather in Berlin");
  await tab.enter("  example.de/x ");
  await tab.enter("");
  check("block: a search goes to the browser, an address is opened, nothing is nothing", same(w.searched, ["weather in Berlin"]) && same(w.went, ["http://example.de/x"]), [w.searched, w.went]);
  await tab.enter("fails");
  check("block: a search that can't be started says so", tab.texts().includes(S.searchFailed), tab.texts());
  check("block: nothing typed is stored", w.m.size === 0, [...w.m.keys()]);

  w.says = false;
  await tab.press("newtab-show-sites");
  check("sites refused: said, offered again, nothing decided", w.asked === 1 && same(tab.texts().at(-1), S.denied) && w.choice("newTabSites") === undefined && w.read === 0, tab.texts());
  w.says = true;
  const other = await w.open();
  await tab.press("newtab-show-sites");
  check("sites allowed: there they are, and the choice is kept", same(tab.tiles(), ["A site"]) && w.choice("newTabSites") === true, tab.tiles());
  check("…a link like any other: its address, no target", tab.links()[0].href === A.url && !("target" in tab.links()[0]) && tab.links()[0].title.includes("a.example"));
  check("…in the other new tab, too", same(other.tiles(), ["A site"]), other.tiles());
  check("…of the sites themselves nothing is stored", same([...w.m.keys()], ["PROFILE|newTabSites"]) && !JSON.stringify([...w.m.values()]).includes("a.example"));
  const before = w.read;
  const next = await w.open();
  check("the next new tab has them at once, read once", same(next.tiles(), ["A site"]) && w.read === before + 1 && w.asked === 2);
  w.granted = false;
  w.change();
  await wait(5);
  check("permission withdrawn in the browser: no sites, but the offer", next.tiles().length === 0 && same(next.texts(), [S.showSitesHint]), next.texts());
}
{
  const w = world({ lists: [HERE] });
  const tab = await w.open();
  await tab.press("newtab-no-sites");
  check("turned down: where to find it, for this once", same(tab.texts(), [S.notShown]) && w.choice("newTabSites") === false, tab.texts());
  const next = await w.open();
  check("…and never offered again", next.texts().length === 0 && next.tiles().length === 0 && w.asked === 0 && w.read === 0);
  check("…the field is there all the same", next.field() !== undefined);
  // Switched on in the settings, in whichever tab.
  w.granted = true;
  await w.storage.set("PROFILE", "newTabSites", true, 1);
  await w.storage.set("PROFILE", "newTabSearch", false, 1);
  w.tell();
  await wait(5);
  check("changed in the settings: the open page follows", same(next.tiles(), ["A site"]) && next.field() === undefined);
}
{
  const late = { shown: [], own: [A] };
  const w = world({ granted: true, stored: { newTabSites: true }, lists: [late, late, HERE] });
  const tab = await w.open();
  check("right after the browser's start its list isn't there: the row waits", tab.tiles().length === 0 && !tab.block.children[1].hidden && w.read === 1);
  await wait(3 * getConfig().startPage.newTab.sitesRetryMs);
  check("…and has them as soon as they are", same(tab.tiles(), ["A site"]) && w.read === 3, [tab.tiles(), w.read]);
}
{
  const w = world({ granted: true, stored: { newTabSites: true }, lists: [HERE] });
  const tile = (await w.open()).links()[0].children[0];
  const { minIconPx } = getConfig().startPage.newTab;
  const picture = tile.children[0];
  picture.naturalWidth = minIconPx;
  picture.fire("load");
  check("an icon of the smallest size is shown", tile.children[0] === picture);
  picture.naturalWidth = 1;
  picture.fire("load");
  check("…a single empty pixel isn't: the letter", tile.textContent === "A");
}
{
  const w = world({ granted: true, stored: { newTabSites: true }, lists: [{ shown: [{ ...A, url: "https://suggested.example/" }], own: [] }], engine: null });
  const tab = await w.open();
  check("nothing visited yet: no row, no suggestions, no word about it", tab.block.children[1].hidden && w.read === 1);
  check("an engine nobody names", tab.field().placeholder === S.placeholder);
  const fresh = world({ lists: [{ shown: [], own: [] }] });
  const first = await fresh.open();
  await first.press("newtab-show-sites");
  check("…but whoever has just asked for them is told", same(first.texts(), [S.noSites]), first.texts());
}

// ---- the head: the day, and the weather from the store ------------------------------------------------------------------
{
  const NOW = Date.now();
  const midnight = new Date(NOW).setHours(0, 0, 0, 0);
  const plain = (text) => text.replace(/\u00a0/g, " ");
  const forecast = {
    timeZone: null,
    hours: Array.from({ length: 48 }, (_, i) => ({ at: midnight + i * 3600_000, temperature: 7, condition: "cloudy", isDay: true, feelsLike: 5, precipitation: 0, gusts: 20 })),
    days: Array.from({ length: 8 }, (_, d) => ({ start: midnight + d * 86_400_000, min: 3, max: 9, condition: "cloudy", precipitation: 0, night: null })),
  };
  const place = { name: "Münster", region: "", lat: 52, lon: 7.6 };
  const weather = { subject: "52,7.6", value: forecast, fetchedAt: NOW, triedAt: NOW, failed: false };
  const inButton = (tab) => tab.head().children[0].tag === "button";

  const without = await world().open();
  check("head: without weather the date alone, and no button", without.head().textContent === formatDay(NOW) && !inButton(without) && ![...without.head().all()].some((n) => n.tag === "svg"), without.head().textContent);
  check("head: the Tab key comes to the field first", without.block.children.at(-1) === without.head());

  const tab = await world({ stored: { weatherPlace: place }, weather }).open();
  check("head: the weather of the store is there with the block, nobody asked", inButton(tab) && plain(tab.head().textContent).startsWith(`${formatDay(NOW)}Münster 7°`), tab.head().textContent);
  const open = tab.head().children[0];
  const name = plain(open.attributes["aria-label"]);
  check("head: its symbol beside it; the button says date, weather and what it opens", open.children[0].tag === "svg" && name.includes(formatDay(NOW)) && name.includes("Münster 7°") && name.length > plain(open.textContent).length && open.attributes["aria-haspopup"] === "dialog" && open.id === "weather-btn", name);
  let opened = 0;
  tab.start.head.onOpenWeather = () => opened++;
  open.fire("click");
  check("head: pressed, it opens the weather", opened === 1);
  tab.start.head.keepDate(NOW + 86_400_000);
  check("head: the next day it says so, on the same button", tab.head().children[0] === open && tab.head().textContent.startsWith(formatDay(NOW + 86_400_000)) && plain(open.attributes["aria-label"]).includes(formatDay(NOW + 86_400_000)));
  shownAgain.forEach((f) => f());
  check("head: …and looked at again today's, before the sign-in, too", tab.head().textContent.startsWith(formatDay(NOW)));
  tab.start.head.setWeather(null);
  check("head: weather switched off: the date stays", tab.head().textContent === formatDay(NOW) && !inButton(tab));

  const far = await world({ stored: { weatherPlace: place }, weather: { ...weather, subject: "1,1" } }).open();
  check("head: never another town's weather", far.head().textContent === formatDay(NOW));
}

if (failures.length) {
  console.log(`new tab tests: ${failures.length} FAILED\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log(`new tab tests: ${passed} checks passed`);

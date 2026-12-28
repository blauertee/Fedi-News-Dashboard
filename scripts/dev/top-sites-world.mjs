/**
 * What verify-top-sites.mjs needs around it: a web of made-up sites with icons of every kind, an
 * ad server that answers as Mozilla's does, and the two pages read tile by tile — Firefox's own
 * new tab and ours. All of it is one proxy on this computer: no site and no service is asked,
 * and `refused` lists whom Firefox wanted to reach by itself.
 */
import { createServer } from "node:http";
import { deflateSync } from "node:zlib";
import { NEW, waitFor } from "./installed-addon.mjs";
import { sleep } from "./marionette.mjs";

// ---- icons ---------------------------------------------------------------------------------------
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  let c = 0xffffffff;
  for (const b of body) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length);
  body.copy(out, 4);
  out.writeUInt32BE((c ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}
/** A square picture in a colour of the name's own, with a white mark in it. */
export function png(size, name) {
  let h = 7;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const colour = [40 + (h % 150), 40 + ((h >> 8) % 150), 40 + ((h >> 16) % 150)];
  const rows = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const isMark = (h >> 4) % 2 ? Math.hypot(x - size / 2, y - size / 2) < size / 4 : Math.abs(x - size / 2) < size / 4 && Math.abs(y - size / 2) < size / 8;
    rows.set(isMark ? [255, 255, 255] : colour, y * (size * 3 + 1) + 1 + x * 3);
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size);
  head.writeUInt32BE(size, 4);
  head.set([8, 2], 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

// ---- the web --------------------------------------------------------------------------------------
/** `sites`: { host: { title, icons: [sizes], to } }, `icons` as the page names them, `to`: where it redirects. */
export async function madeUpWeb(sites) {
  const web = { ads: [], refused: new Set(), adRequests: 0 };
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://nobody.invalid");
    const send = (type, body) => (res.setHeader("content-type", type), res.end(body));
    if (url.hostname === "ads.example") {
      if (url.pathname === "/v1/ads-preflight") return send("application/json", JSON.stringify({ normalized_ua: null, geoname_id: "", geo_location: "" }));
      if (url.pathname === "/v1/ads") {
        web.adRequests++;
        const tile = (ad, i) => [`newtab_tile_${i + 1}`, [{ block_key: `key-${i}`, callbacks: { click: "http://ads.example/click", impression: "http://ads.example/seen" }, attributions: null, ...ad }]];
        return send("application/json", JSON.stringify(Object.fromEntries(web.ads.map(tile))));
      }
      return url.pathname.endsWith(".png") ? send("image/png", png(200, url.pathname)) : res.end();
    }
    const site = sites[url.hostname.replace(/^www\./, "")];
    if (!site) {
      web.refused.add(url.hostname);
      res.statusCode = 502;
      return res.end();
    }
    const icon = /^\/icon-(\d+)\.png$/.exec(url.pathname);
    if (icon) return send("image/png", png(Number(icon[1]), url.hostname));
    if (url.pathname === "/favicon.ico") return ((res.statusCode = 404), res.end());
    if (site.to) return (res.writeHead(301, { location: site.to }), res.end());
    const link = (size) => `<link rel="${size > 64 ? "apple-touch-icon" : "icon"}" type="image/png" sizes="${size}x${size}" href="/icon-${size}.png">`;
    send("text/html; charset=utf-8", `<!doctype html>${site.title ? `<title>${site.title}</title>` : ""}${(site.icons ?? []).map(link).join("")}<p>${url.hostname}`);
  });
  server.on("connect", (req, socket) => {
    web.refused.add(req.url.replace(/:443$/, ""));
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  web.close = () => server.close();
  /** Firefox as it is shipped, where remote control would have it otherwise; the ad server is ours. */
  web.prefs = {
    "network.proxy.type": 1,
    "network.proxy.http": "127.0.0.1",
    "network.proxy.http_port": port,
    "network.proxy.ssl": "127.0.0.1",
    "network.proxy.ssl_port": port,
    "browser.search.region": "DE",
    "browser.newtabpage.activity-stream.testing.shouldInitializeFeeds": true, // else its page stays blank
    "browser.topsites.contile.enabled": true,
    "browser.newtabpage.activity-stream.showSponsoredTopSites": true,
    "browser.newtabpage.activity-stream.unifiedAds.endpoint": "http://ads.example/",
    "browser.newtabpage.activity-stream.unifiedAds.ohttp.enabled": false,
  };
  return web;
}

// ---- Firefox's own side ------------------------------------------------------------------------------
const FEED = `
  const { AboutNewTab } = ChromeUtils.importESModule("resource:///modules/AboutNewTab.sys.mjs");
  const { NewTabUtils } = ChromeUtils.importESModule("resource://gre/modules/NewTabUtils.sys.mjs");
  const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
  const { store } = AboutNewTab.activityStream;
  const feed = store.feeds.get("feeds.system.topsites");
  const anew = async () => { feed.frecentCache.expire(); feed.pinnedCache.expire(); await feed.refresh({ broadcast: true }); };`;

/** Everything that is done to a profile, and both pages read, on a browser of installed-addon.mjs. */
export function twoPages(w) {
  const t = {};
  /** A new profile with the add-on, its new tab kept, the sites wanted and allowed. */
  t.start = async (extDir) => {
    await w.start();
    await w.withoutSignatures();
    await w.openFile(w.pack(extDir));
    await w.prompt();
    await w.answer(true);
    await waitFor(async () => (await w.now()).on);
    await sleep(1200);
    await w.newTab(); // Firefox's question about the change comes over the first one
    await waitFor(() => w.question("extension-new-tab-notification"), 5000);
    await w.chrome(`document.getElementById("extension-new-tab-notification")?.button?.click();`);
    await sleep(500);
    await open(NEW);
    await w.store({ profile: { newTabSites: { rev: 1, value: true } } });
    await w.chrome(`
      const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
      return ExtensionPermissions.add(arguments[0], { permissions: ["topSites"], origins: [] }, WebExtensionPolicy.getByID(arguments[0]).extension).then(() => "ok");`, [w.ID]);
    await sleep(500);
  };
  /** `visits`: [url, title, how many, hours between them, days since the last], each a click on a link. */
  t.visited = (visits) => w.chrome(`${FEED}
    const [visits, now] = arguments;
    return (async () => {
      await PlacesUtils.history.insertMany(visits.map(([url, title, count, hours = 20, days = 0]) => ({ url, title, visits: Array.from({ length: count }, (_, n) => ({ date: new Date(now - (n * hours + days * 24) * 3600_000 - 60_000), transition: PlacesUtils.history.TRANSITIONS.LINK })) })));
      await Cc["@mozilla.org/places/frecency-recalculator;1"].getService(Ci.nsIObserver).wrappedJSObject.recalculateAnyOutdatedFrecencies();
      await anew();
    })();`, [visits, Date.now()]);
  /** Go there for real, so that Firefox finds the icon by itself. */
  t.goTo = async (url) => {
    await w.chrome(`gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`, [url]);
    await waitFor(() => w.chrome(`return !gBrowser.selectedBrowser.webProgress.isLoadingDocument && gBrowser.selectedBrowser.currentURI.scheme === "http"`), 4000);
    await sleep(250);
  };
  /** An icon for an address that is only in the history. */
  t.icon = (url, size) => w.chrome(`${FEED} return PlacesUtils.favicons.setFaviconForPage(Services.io.newURI(arguments[0]), Services.io.newURI(new URL("/favicon-seeded.png", arguments[0]).href), Services.io.newURI(arguments[1])).then(anew)`, [url, `data:image/png;base64,${png(size, url).toString("base64")}`]);
  /** Pinned at these places, others free: { place: { url, label } }. As a list from an older Firefox may be. */
  t.pin = (pins) => w.chrome(`${FEED} for (const p of NewTabUtils.pinnedLinks.links.filter(Boolean)) NewTabUtils.pinnedLinks.unpin(p); for (const [at, link] of Object.entries(arguments[0])) NewTabUtils.pinnedLinks.pin(link, Number(at)); return anew();`, [pins]);
  /** "Dismiss" in a tile's menu. */
  t.dismiss = (url) => w.chrome(`${FEED} NewTabUtils.activityStreamLinks.blockURL({ url: arguments[0], title: "" }); return new Promise((r) => setTimeout(r, 300)).then(anew);`, [url]);
  /** A setting of the page itself, as its own switches change it. */
  t.set = async (name, value) => {
    await w.chrome(`const [name, value] = ["browser.newtabpage.activity-stream." + arguments[0], arguments[1]]; typeof value === "boolean" ? Services.prefs.setBoolPref(name, value) : Services.prefs.setIntPref(name, value);`, [name, value]);
    await sleep(700);
  };
  /** Ask the ad server again. */
  t.newAds = async () => {
    await w.chrome(`${FEED} return feed._contile.refresh();`);
    await sleep(700);
  };
  /** Firefox's list with what the page doesn't show: which tiles are paid, suggested, pinned. */
  t.rows = () => w.chrome(`${FEED} return Array.from(AboutNewTab.getTopSites(), (s) => s ? { url: s.url, isPaid: !!s.sponsored_position, isSuggested: !!s.isDefault && !s.sponsored_position, isSearch: !!s.searchTopSite, isPinned: !!s.isPinned, iconSize: s.faviconSize ?? null, builtIn: !!s.tippyTopIcon } : null);`);

  const open = async (url) => {
    // Only this one of its kind: an older one shows what was right when it was opened.
    await w.chrome(`gBrowser.selectedTab = gBrowser.addTrustedTab(arguments[0]); gBrowser.removeTabs(gBrowser.tabs.filter((t) => t !== gBrowser.selectedTab && t.linkedBrowser.currentURI.spec === arguments[0]));`, [url]);
    const isInFront = () => w.newestPage(url).then(() => w.page("return document.visibilityState === 'visible'")).catch(() => false);
    if (!(await waitFor(isInFront))) throw new Error(`${url} didn't open`);
  };
  const close = () => w.chrome("gBrowser.removeCurrentTab();");
  /** The tiles about:newtab draws, as they stand there. */
  t.firefoxs = async (shot) => {
    await open("about:newtab");
    await waitFor(() => w.page("return !!document.querySelector('.top-site-outer .title-label') || document.querySelectorAll('.top-sites-list li').length > 0"), 4000);
    await sleep(700);
    const tiles = await w.page(`
      const picture = (e) => (e ? /url\\("?(.*?)"?\\)/.exec(getComputedStyle(e).backgroundImage)?.[1] ?? null : null);
      return [...document.querySelectorAll(".top-site-outer")].filter((li) => li.offsetParent && li.querySelector(".title-label")).map((li) => {
        const rich = picture(li.querySelector(".rich-icon")), small = picture(li.querySelector(".default-icon"));
        return { url: li.querySelector("a.top-site-button").getAttribute("href"), name: li.querySelector(".title-label").textContent, icon: rich ?? small, isSmall: !rich && !!small, letter: li.querySelector(".letter-fallback")?.dataset.fallback ?? null,
          isPaid: !!li.querySelector(".title.sponsored"), isPinned: !!li.querySelector(".icon-pin-small"), isSearch: li.classList.contains("search-shortcut"), top: Math.round(li.getBoundingClientRect().top) };
      });`);
    if (shot) await w.shot(shot);
    await close();
    return tiles;
  };
  /** The tiles of our new tab. */
  t.ours = async (shot) => {
    await open(NEW);
    await waitFor(() => w.page("return !!document.querySelector('.start') && document.querySelectorAll('.story, #login-title, #setup').length > 0"));
    await waitFor(() => w.page("return document.querySelectorAll('a.site').length > 0 || document.querySelector('.start__sites').hidden"), 5000);
    await sleep(400);
    const tiles = await w.page(`return [...document.querySelectorAll("a.site")].filter((a) => a.offsetParent).map((a) => ({ url: a.getAttribute("href"), name: a.querySelector(".site__name").textContent, icon: a.querySelector("img")?.src ?? null, letter: a.querySelector("img") ? null : a.querySelector(".site__icon").textContent, top: Math.round(a.getBoundingClientRect().top) }));`);
    if (shot) await w.shot(shot);
    await close();
    return tiles;
  };
  return t;
}

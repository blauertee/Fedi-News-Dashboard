/**
 * Whether the most visited sites in our new tab are those Firefox shows in its own: both pages
 * opened one after the other in the same profile, and read as they are drawn — address, name and
 * icon, place by place. Headless, muted, throwaway profiles, a made-up web and a made-up ad
 * server behind a proxy on this computer (top-sites-world.mjs): no site is visited and nobody is
 * asked; whom Firefox would have liked to reach by itself is printed at the end.
 *
 *   node scripts/build-extension.mjs --target=firefox
 *   node --experimental-websocket scripts/dev/verify-top-sites.mjs --firefox /path/to/firefox [--out dir]
 *
 * What differs on purpose is taken off before comparing: paid tiles, and Firefox's suggestions.
 * Where a paid tile stands for a site the user visits, that site is expected in its place. What
 * no extension can have the same is checked, too, marked "(limit)": should a later Firefox lift one, a check fails here.
 *
 *   new     a new profile, without and with paid tiles
 *   few     few sites, some hardly ever visited; pins that keep their places, as before pins were grouped
 *   much    many sites: several pages of one, http and https, www, a redirect, results of a search,
 *           every kind of icon; rows and widths; pins; a search shortcut; a dismissed site; paid
 *           tiles, pins and history together; Firefox's switches
 *
 * Exits non-zero on a failure.
 */
import { existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checks, installedAddon } from "./installed-addon.mjs";
import { sleep } from "./marionette.mjs";
import { madeUpWeb, twoPages } from "./top-sites-world.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const binary = opt("firefox", process.env.FIREFOX);
const outDir = opt("out", join(tmpdir(), "fedi-verify-top-sites"));
const extDir = opt("ext", join(root, "dist-ext/firefox"));
if (!binary || !existsSync(join(extDir, "newtab.html"))) {
  console.error("usage: build the Firefox extension, then verify-top-sites.mjs --firefox /path/to/firefox [--out dir]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const ROW = 8;
const web = await madeUpWeb({
  "zeitung.example": { title: "Zeitung für alle", icons: [32, 180] },
  "wetter.example": { title: "Wetter und Klima", icons: [48] },
  "kurz.example": { to: "http://lang.example/start" },
  "lang.example": { title: "Lange Adresse", icons: [180] },
  "klein.example": { title: "Kleines Symbol", icons: [16] },
  "winzig.example": { title: "Winziges Symbol", icons: [10] },
  "ohne.example": { title: "Ohne Symbol" },
  "ohnetitel.example": { icons: [64] },
  "laden.example": { title: "Laden für alles", icons: [180] },
});
const AD = (host, name) => ({ name, url: `https://www.${host}/?tag=bezahlt-21`, image_url: `http://ads.example/${host}.png` });
const result = checks();
const { check } = result;
const w = await installedAddon({ binary, extDir, outDir, size: [1366, 768], prefs: web.prefs });
const t = twoPages(w);

const address = (url) => (url ? new URL(url).href : null);
const listed = (tiles) => tiles.map((s) => s.name).join(", ") || "nothing";
/**
 * Both pages now, and what is different place by place. `instead`: the user's own site expected
 * where Firefox draws a paid tile, by the paid one's name: its address, or null for none.
 */
async function compare(name, { instead = {}, shot } = {}) {
  const rows = (await t.rows()).filter(Boolean);
  const theirs = await t.firefoxs(shot && `${shot}-firefox`);
  const ours = await t.ours(shot && `${shot}-ours`);
  const wrong = [];
  const kept = [];
  for (const tile of theirs) {
    const row = rows.find((r) => (tile.url ? r.url === tile.url : r.isSearch));
    if (tile.isPaid !== row.isPaid) wrong.push(`${tile.name}: paid or not?`);
    if (row.isPaid) {
      const url = instead[tile.name];
      if (url === undefined) wrong.push(`${tile.name}: a paid tile nobody expected`);
      else if (url) kept.push({ url, isOwn: true });
    } else if (!row.isSuggested) kept.push({ ...tile, row });
  }
  const wanted = kept.slice(0, ROW);
  if (ours.length !== wanted.length) wrong.push(`${ours.length} tiles, not ${wanted.length}`);
  wanted.forEach((want, i) => {
    const is = ours[i];
    const where = `place ${i + 1}`;
    if (!is) return;
    if (address(is.url) !== address(want.url ?? want.row.url)) return wrong.push(`${where}: ${is.url}, not ${want.url ?? want.row.url}`);
    if (want.isOwn || want.isSearch) return;
    if (is.name !== want.name) wrong.push(`${where}: "${is.name}", not "${want.name}"`);
    // A picture of Firefox's own is handed over as data, but only where the site has no icon at all.
    const isSame = want.icon?.startsWith("chrome:") ? is.icon?.startsWith("data:image/") : is.icon === want.icon;
    if (!isSame) wrong.push(`${where}, ${want.name}: another icon`);
    if (!want.icon && is.letter !== want.letter.toLocaleUpperCase()) wrong.push(`${where}: letter ${is.letter}, not ${want.letter}`);
  });
  if (new Set(ours.map((o) => o.top)).size > 1) wrong.push("more than one row");
  check(name, wrong.length === 0, `${wrong.length ? `${wrong.join("; ")} — ` : ""}Firefox: ${listed(theirs)} | ours: ${listed(ours)}`);
  return { rows, theirs, ours };
}
const names = (tiles) => tiles.map((s) => s.name);
const resize = (width, height) => w.chrome("window.resizeTo(arguments[0], arguments[1]); return new Promise((r) => setTimeout(r, 700));", [width, height]);
const SUGGESTED = ["https://www.wikipedia.org/", "https://www.youtube.com/", "http://tagesschau.de/", "https://www.reddit.com/"];

try {
  // ---- new ---------------------------------------------------------------------------------
  await t.start(extDir);
  console.log(`Firefox ${w.ff.version}\n\nnew`);
  let is = await compare("a new profile: Firefox draws only suggestions, we nothing");
  check("…they are suggestions, and there are some", is.theirs.length > 0 && is.rows.every((r) => r.isSuggested) && is.ours.length === 0, listed(is.theirs));
  web.ads = [AD("reisen.example", "Reisen"), AD("schuhe.example", "Schuhe"), AD("autos.example", "Autos")];
  await t.newAds();
  is = await compare("the same with paid tiles: still nothing", { instead: { Reisen: null, Schuhe: null, Autos: null } });
  check("…of which Firefox draws three, first in the row", is.theirs.slice(0, 3).every((s) => s.isPaid) && is.theirs.filter((s) => s.isPaid).length === 3);

  // ---- few ---------------------------------------------------------------------------------
  console.log("\nfew");
  web.ads = [];
  await t.newAds();
  await t.visited([["https://oft.example/", "Oft besucht", 12], ["https://heute.example/", "Heute dreimal", 3, 1], ["https://einmal.example/", "Einmal", 1]]);
  is = await compare("few sites: those the user visits, in Firefox's order, without its suggestions");
  check("…once is not enough, for either", is.ours.length === 2 && !names(is.theirs).includes("Einmal"));
  await t.visited([["https://selten.example/", "Zweimal, vor zehn Tagen", 2, 1, 10]]);
  const [theirs, ours] = [names(await t.firefoxs()), names(await t.ours())];
  check("(limit) a site hardly ever visited: Firefox draws it, an extension can't tell it from a paid tile", theirs.includes("Zweimal, vor zehn Tagen") && !ours.includes("Zweimal, vor zehn Tagen") && ours.length === 2, [theirs, ours]);
  await t.dismiss("https://selten.example/");
  for (const url of SUGGESTED) await t.dismiss(url);
  await t.set("topSitesGroupedPins", false);
  await t.pin({ 5: { url: "https://weit.example/", label: "Weit hinten" } });
  is = await compare("a pin that keeps its place behind free ones: all sites are there");
  check("…and there were free places", (await t.rows()).includes(null) && is.ours.length === 3);
  await w.ff.close();

  // ---- much --------------------------------------------------------------------------------
  console.log("\nmuch");
  await t.start(extDir);
  for (const url of ["www.zeitung.example", "wetter.example", "klein.example", "winzig.example", "ohne.example", "ohnetitel.example", "laden.example"]) await t.goTo(`http://${url}/`);
  for (let i = 0; i < 4; i++) await t.goTo("http://kurz.example/");
  await t.visited([
    ["http://www.zeitung.example/", "Zeitung für alle", 30], ["http://www.zeitung.example/politik/", "Politik – Zeitung für alle", 20], ["http://www.zeitung.example/sport/", "Sport – Zeitung für alle", 12],
    ["https://post.example/eingang", "Posteingang (3)", 28], ["http://post.example/", "Post", 6],
    ["http://wetter.example/", "Wetter und Klima", 14], ["http://www.wetter.example/", "Wetter und Klima (www)", 10],
    ["https://www.google.com/search?q=wetter+morgen", "wetter morgen - Google Suche", 25], ["https://duckduckgo.com/?q=wetter", "wetter at DuckDuckGo", 24],
    ["https://www.amazon.de/", "Amazon.de: Günstige Preise", 24], ["https://www.amazon.de/gp/bestsellers", "Bestseller", 15],
    ["https://www.reddit.com/", "Reddit - das Herz des Internets", 23], ["http://klein.example/", "Kleines Symbol", 22], ["http://winzig.example/", "Winziges Symbol", 21],
    ["http://ohne.example/", "Ohne Symbol", 21], ["http://ohnetitel.example/", "", 20], ["http://laden.example/", "Laden für alles", 25], ["http://lang.example/start", "Lange Adresse", 15],
    ["https://bahn.example/", "Bahn", 18], ["https://bahn.test/", "Bahn anderswo", 19],
    ...["Markt", "Garten", "Rezepte", "Spiele"].map((name, i) => [`https://${name.toLowerCase()}.example/`, name, 14 - i]),
  ]);
  await t.icon("https://post.example/eingang", 64);
  is = await compare("many sites: the same eight, with the same names and icons", { shot: "much" });
  check("…a full row in both", is.theirs.length === ROW && is.ours.length === ROW);
  await t.set("topSitesRows", 2);
  is = await compare("two rows in Firefox: our row is the first eight of them", { shot: "two-rows" });
  const all = names(is.theirs);
  check("…one tile a site, whatever pages of it, with www or not, http or https", is.theirs.length === 2 * ROW && all.filter((n) => /Zeitung/.test(n)).length === 1 && all.filter((n) => /Post/.test(n)).length === 1 && all.filter((n) => /Wetter/.test(n)).length === 1 && all.filter((n) => /Bahn/.test(n)).length === 1, all.join(", "));
  check("…no results of a search, no address that only leads elsewhere", !all.some((n) => /Google|DuckDuckGo/.test(n)) && is.theirs.every((s) => !s.url.includes("kurz.example")) && is.theirs.some((s) => s.url.includes("lang.example")));
  for (const width of [1920, 1366]) {
    await resize(width, width === 1920 ? 1080 : 768);
    const inRows = Object.values(Object.groupBy(await t.firefoxs(), (s) => s.top)).map((r) => r.length);
    check(`${width} px wide: eight in a row in both`, inRows.join() === `${ROW},${ROW}` && (await t.ours()).length === ROW, inRows);
  }
  await t.set("topSitesRows", 1);

  await t.visited([["https://www.youtube.com/", "YouTube", 40]]);
  await t.icon("https://www.youtube.com/", 32);
  const [drawn, mine] = [await t.firefoxs(), await t.ours()].map((l) => l.find((s) => s.name === "YouTube"));
  check("(limit) a well-known site whose own icon is small: Firefox draws a picture it has built in, an extension is given the small one", drawn?.icon?.startsWith("chrome:") && mine?.icon?.startsWith("data:image/png"), [drawn?.icon, mine?.icon?.slice(0, 22)]);
  await t.dismiss("https://www.youtube.com/");

  await t.pin({ 2: { url: "http://klein.example/", label: "Mein Name dafür" }, 5: { url: "https://angeheftet.example/seite", label: "Nur angeheftet" }, 7: { url: "https://post.example/eingang" } });
  is = await compare("pins, in the middle and with gaps, one with a name of the user's own, one never visited", { shot: "pins" });
  check("…three, where Firefox has them", is.theirs.slice(0, 3).every((s) => s.isPinned) && names(is.ours).slice(0, 3).join() === names(is.theirs).slice(0, 3).join() && names(is.ours).includes("Mein Name dafür"));
  await t.pin({ 0: { url: "https://google.com", label: "@google", searchTopSite: true } });
  is = await compare("a pinned search shortcut: the site it stands for, in its place");
  check("(limit) …there Firefox writes @google into the address bar, which no extension can", is.theirs[0].name === "@google" && is.theirs[0].url === null && is.ours[0].url === "https://google.com/");
  check("…and nothing the user has searched for stands on ours", is.ours[0].name === "google.com", is.ours[0].name);
  await t.pin({});
  await t.dismiss("http://www.zeitung.example/");
  is = await compare("a site dismissed in Firefox");
  check("…is gone from both", !names([...is.theirs, ...is.ours]).some((n) => n === "Zeitung für alle"), listed(is.ours));

  web.ads = [AD("reisen.example", "Reisen"), AD("amazon.de", "Amazon"), AD("laden.example", "Laden")];
  await t.pin({ 1: { url: "https://garten.example/", label: "Garten" } });
  await t.newAds();
  is = await compare("history, a pin and three paid tiles: the paid ones left out, the user's own sites back in their places", { instead: { Reisen: null, Amazon: "https://amazon.com", Laden: "http://laden.example/" }, shot: "mixed" });
  check("…with their own names and icons", is.ours[0].name === "Amazon.de: Günstige Preise" && is.ours[1].name === "Laden für alles" && is.ours[1].icon?.startsWith("data:image/png"), is.ours.slice(0, 2).map((s) => [s.name, s.icon?.slice(0, 22) ?? s.letter]));
  await t.set("showSponsoredTopSites", false);
  is = await compare("paid tiles switched off in Firefox: the same eight again");
  check("…none left there", is.theirs.length === ROW && !is.theirs.some((s) => s.isPaid));
  await t.set("feeds.topsites", false);
  const [none, still] = [await t.firefoxs(), await t.ours()];
  check("(limit) shortcuts switched off in Firefox: an extension isn't told; ours have a switch of their own", none.length === 0 && still.length === ROW, [none.length, still.length]);
  await sleep(200);
} catch (err) {
  result.error(err);
} finally {
  await w.close();
  web.close();
}
console.log(`\n(whom Firefox wanted to reach by itself, all refused: ${[...web.refused].join(", ") || "nobody"}; the ad server here was asked ${web.adRequests} times)`);
console.log(`${result.failed ? `${result.failed} check(s) FAILED` : "all checks passed"} — screenshots in ${outDir}`);
process.exit(result.failed ? 1 : 0);

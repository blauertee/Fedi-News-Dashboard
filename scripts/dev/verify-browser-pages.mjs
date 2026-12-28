/**
 * New tabs, the home page and the toolbar button in a real Firefox: the first minutes
 * after installing, as a user has them, and what each choice does — headless, muted,
 * throwaway profile.
 *
 *   node scripts/build-extension.mjs --target=firefox
 *   node --experimental-websocket scripts/dev/verify-browser-pages.mjs --firefox /path/to/firefox [--out dir]
 *
 * Unlike the other checks it installs the add-on for good, through Firefox's own install
 * prompt, so that it is still there when the browser starts again. (A release Firefox
 * takes only signed add-ons; that one check is switched off in the running test browser.)
 *
 * Checks, in order:
 *   install   what the install prompt says; the page opens once; Firefox has the add-on's new
 *             tab for new tabs and as the home page before anybody was asked
 *   newTab    the first new tab shows it, and Firefox's own question with it; its
 *             second button leads to Firefox's settings, where each of the two can be
 *             chosen; the address bar of a new tab is empty, has the focus, and takes typing
 *   setup     the first step says so, asks for the permission to look only on a click,
 *             says it plainly when that is denied, and shows what is set
 *   undo      new tabs given back to Firefox: at once Firefox's own page, no trace of the
 *             extension, which stays on; the step follows; the home page is untouched; the
 *             settings of the page say the same
 *   button    goes to the page that is open, opens one if none is
 *   restart   the new tab at the start of the browser while it is the home page, Firefox's
 *             own once it isn't; the choice for new tabs outlives the restart
 *
 * What a new tab shows is verify-new-tab.mjs's.
 *
 * Exits non-zero on a failure.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FULL, NEW, OWN, checks, installedAddon, waitFor } from "./installed-addon.mjs";
import { sleep } from "./marionette.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const binary = opt("firefox", process.env.FIREFOX);
const outDir = opt("out", join(tmpdir(), "fedi-verify-browser-pages"));
const extDir = join(root, "dist-ext/firefox");
if (!binary || !existsSync(join(extDir, "manifest.json"))) {
  console.error("usage: build the Firefox extension, then verify-browser-pages.mjs --firefox /path/to/firefox [--out dir]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const L = JSON.parse(readFileSync(join(root, "public/lang/de-DE.json"), "utf8")).browserPages;
const config = JSON.parse(readFileSync(join(root, "public/config.json"), "utf8"));
const SETUP_REV = Number(/key: "setupState", rev: (\d+)/.exec(readFileSync(join(root, "src/platform/storage/keys.ts"), "utf8"))[1]);

const result = checks();
const { check } = result;
const w = await installedAddon({ binary, extDir, outDir });
const { ID, chrome, selected, tabs, now, newTab, bar, prompt, answer, question, page, click, shot, pressButton } = w;
const ours = async () => (await tabs()).filter((u) => u.startsWith(OWN)).length;
/** The two choices in Firefox's settings: read, or made as the page there does. */
const choices = () => chrome(`
  const w = gBrowser.tabs.map((t) => t.linkedBrowser).find((b) => b.currentURI.spec.startsWith("about:preferences"))?.contentWindow;
  const of = (id) => { const c = w.document.getElementById(id); return { value: c.controlEl?.value ?? c.value, offered: [...(c.shadowRoot?.querySelector("select") ?? c).options].map((o) => o.textContent.trim()) }; };
  return { newTabs: of("homepageNewTabs"), home: of("homepageNewWindows") };`);
const choose = async (id, value) => {
  await chrome(`
    const w = gBrowser.tabs.map((t) => t.linkedBrowser).find((b) => b.currentURI.spec.startsWith("about:preferences")).contentWindow;
    w.Preferences.getSetting(arguments[0]).value = arguments[1];`, [id, value]);
  await sleep(500);
};
const openFirefoxSettings = async () => {
  await chrome(`openPreferences("home-homeOverride");`);
  await waitFor(() => chrome(`const w = gBrowser.selectedBrowser.contentWindow; return !!w.document.getElementById("homepageNewTabs");`));
  await sleep(500);
};

/** Signed in, with the setup under way. */
const seed = () => w.store({
  local: { instance: { rev: 1, value: "social.invalid" }, accessToken: { rev: 1, value: "x" } },
  profile: { setupState: { rev: SETUP_REV, value: { steps: { signedIn: "done" }, running: true, offered: true } } },
  cache: { lastFetchAt: { rev: 1, value: Date.now() } },
});
const step = () => page(`const s = document.querySelector(".step-row.is-open"); return s && { step: s.dataset.step, text: s.innerText,
  now: Object.fromEntries([...s.querySelectorAll("dl dt")].map((t) => [t.textContent, t.nextElementSibling.textContent])), show: !!s.querySelector("#setup-pages-show") }`);

try {
  await w.start();
  console.log(`Firefox ${w.ff.version}`);

  // ---- install ----------------------------------------------------------------------------
  console.log("\ninstall");
  await w.withoutSignatures();
  const before = await now();
  await w.openFile(w.pack(extDir));
  const says = await prompt();
  check("Firefox asks before installing", Boolean(says), says ?? "no prompt");
  check("…without the permission to look at its settings", Boolean(says) && !/browser settings/i.test(says));
  check("…and until then nothing has changed", JSON.stringify(await now()) === JSON.stringify(before), await now());
  await answer(true);
  await waitFor(async () => (await ours()) > 0);
  await sleep(1000);
  check("the page opens by itself, once", (await ours()) === 1, await tabs());
  const after = await now();
  check("Firefox has its new tab for new tabs and as the home page already, before asking", after.newTabs === NEW && after.home === NEW, after);
  check("…and has not asked about it yet", (await question("extension-new-tab-notification")) === null);

  // ---- newTab -----------------------------------------------------------------------------
  console.log("\nnewTab");
  check("the first new tab shows it", (await newTab()) === NEW);
  const q = await waitFor(() => question("extension-new-tab-notification"), 6000);
  check("…and Firefox's own question about it", q?.keep === "Keep Changes" && q.manage === "Manage New Tabs", q);
  await chrome(`document.getElementById("extension-new-tab-notification").secondaryButton.click();`);
  await waitFor(() => chrome(`return !!gBrowser.selectedBrowser.contentWindow?.document.getElementById("homepageNewTabs");`));
  await sleep(700);
  check("its second button leads to Firefox's settings, at the address the page names", (await selected()) === config.extension.homeSettingsAddress, await selected());
  const offered = await choices();
  check("…with the add-on beside Firefox's own page, for each of the two", [offered.newTabs, offered.home].every((c) => c.value === ID && c.offered[0].startsWith("Firefox Home") && c.offered.at(-1).startsWith("Extension (")), offered);
  check("…and the add-on is still on", (await now()).on);
  await newTab();
  await newTab(); // the question is asked once per session unless answered
  await waitFor(async () => (await bar()).focus, 3000);
  check("a new tab's address bar is empty and has the focus", (await bar()).text === "" && (await bar()).focus, await bar());
  await w.typeInBrowser("wetter");
  check("…and takes what is typed, nothing else in it", (await bar()).text === "wetter", await bar());

  // ---- setup ------------------------------------------------------------------------------
  console.log("\nsetup");
  await w.newestPage(FULL);
  await seed();
  await page("location.reload(); return 1");
  await sleep(500);
  let s = await waitFor(() => step().catch(() => null));
  check("the first step is about it", s?.step === "browserPages" && s.text.includes(L.hint) && s.text.includes(L.button), s);
  check("…with the way to Firefox's settings", s?.text.includes(L.change) && s.text.includes(config.extension.homeSettingsAddress));
  check("…and what is set only once asked for", s?.show === true && Object.keys(s.now).length === 0 && s.text.includes(L.showHint));
  await shot("setup-before");
  await click("#setup-pages-show");
  const asks = await prompt();
  check("the click makes Firefox ask for that one permission", /Read and modify browser settings/.test(asks ?? ""), asks ?? "no prompt");
  await answer(false);
  s = await waitFor(async () => ((await step()).text.includes(L.denied) ? step() : null));
  check("denied: one sentence, and it can be asked for again", s?.show === true, s?.text);
  await click("#setup-pages-show");
  await prompt();
  await answer(true);
  s = await waitFor(async () => (Object.keys((await step()).now).length === 2 ? step() : null));
  check("allowed: it shows both", s?.now[L.newTabs] === L.thisPage && s.now[L.home] === L.thisPage, s?.now);
  await shot("setup-both");
  await click("#setup-pages-copy");
  await sleep(300);
  check("the address can be copied", (await chrome(`
    const t = Cc["@mozilla.org/widget/transferable;1"].createInstance(Ci.nsITransferable); t.init(null); t.addDataFlavor("text/plain");
    Services.clipboard.getData(t, Ci.nsIClipboard.kGlobalClipboard); const d = {}; t.getTransferData("text/plain", d); return d.value.QueryInterface(Ci.nsISupportsString).data;`)) === config.extension.homeSettingsAddress);
  check("…and all of it asked nobody on the web but the instance", w.web().filter((u) => !u.includes("social.invalid") && !/mozilla|firefox/.test(u)).length === 0, w.web().join(", "));

  // ---- undo -------------------------------------------------------------------------------
  console.log("\nundo");
  await openFirefoxSettings();
  await choose("homepageNewTabs", "home");
  const undone = await now();
  check("new tabs given back: Firefox's own, the home page and the add-on stay", undone.newTabs === "about:newtab" && undone.home === NEW && undone.on, undone);
  s = await waitFor(async () => ((await step()).now[L.newTabs] === L.notThisPage ? step() : null));
  check("…and the step shows it at once", s?.now[L.home] === L.thisPage, s?.now);
  await shot("setup-undone");
  const had = await ours();
  const asked = w.requests.length;
  check("a new tab is Firefox's own", (await newTab()) === "about:newtab", await selected());
  await sleep(1000);
  check("…with no trace of the add-on", (await ours()) === had && !w.requests.slice(asked).some((u) => u.startsWith(OWN)) && (await question("extension-new-tab-notification")) === null, w.requests.slice(asked).join(", "));

  await click("#setup-later");
  await waitFor(() => page("return !!document.querySelector('#settings-btn')?.offsetParent"));
  // With nothing followed, the search for sources comes up by itself.
  await waitFor(() => page("return !!document.querySelector('dialog[open]')"), 3000);
  await page("for (const d of document.querySelectorAll('dialog[open]')) d.close(); document.querySelector('#settings-btn').click();");
  const inSettings = await waitFor(() => page("const b = document.querySelector('#settings-pages-now dl'); return b?.offsetParent ? [...b.querySelectorAll('dd')].map((d) => d.textContent) : null"));
  check("the page's settings show the same", JSON.stringify(inSettings) === JSON.stringify([L.notThisPage, L.thisPage]), inSettings);
  await page("document.querySelector('.browser-pages').scrollIntoView({ block: 'center' })");
  await sleep(400);
  await shot("settings");

  // ---- button -----------------------------------------------------------------------------
  console.log("\nbutton");
  const open = (await tabs()).length;
  await pressButton();
  check("the button goes to the page that is open", (await selected()) === FULL && (await tabs()).length === open, await tabs());
  await w.closeTabs(OWN);
  await sleep(500);
  await pressButton();
  await waitFor(async () => (await ours()) > 0);
  check("…and opens one if none is", (await ours()) === 1 && (await selected()) === FULL, await tabs());

  // ---- restart ----------------------------------------------------------------------------
  console.log("\nrestart");
  await w.restart();
  check("the new tab at the start, as the home page", (await selected()) === NEW && (await ours()) === 1, await tabs());
  check("…and new tabs are still Firefox's own", (await newTab()) === "about:newtab" && (await now()).newTabs === "about:newtab", await now());
  await openFirefoxSettings();
  await choose("homepageNewWindows", "home");
  await w.restart();
  check("home page given back, too: Firefox's own at the start, no trace of the add-on", (await selected()) === "about:home" && (await ours()) === 0, await tabs());
  check("…which is still on", (await now()).on, await now());
  await pressButton();
  await waitFor(async () => (await ours()) > 0);
  check("…and its button opens the page", (await selected()) === FULL, await tabs());
  await openFirefoxSettings();
  await choose("homepageNewTabs", ID);
  check("chosen again in Firefox's settings, new tabs show it", (await newTab()) === NEW, await now());
} catch (err) {
  result.error(err);
} finally {
  await w.close();
}
console.log(`\n${result.failed ? `${result.failed} check(s) FAILED` : "all checks passed"} — screenshots in ${outDir}`);
process.exit(result.failed ? 1 : 0);

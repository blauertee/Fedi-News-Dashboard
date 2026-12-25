/**
 * The "Watch all" queue's rules (`src/ui/watchQueue.ts`) and the openers'
 * (`src/platform/open/`): which backend opens what, when the reader view is
 * given up for the normal page, and what a page must look like to be read.
 * Runs against `public/dist` (`npm test` builds first).
 */
const B = "../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
const { IDLE, queueStep, currentOf, upNextOf } = await import(`${B}/ui/watchQueue.js`);
const { WebOpener } = await import(`${B}/platform/open/Opener.js`);
const { ReaderOpener, supportsReaderTabs } = await import(`${B}/platform/open/ReaderOpener.js`);
const { readerVerdict } = await import(`${B}/platform/open/readable.js`);
const { selectLocationConsent } = await import(`${B}/platform/ext/DataConsent.js`);

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)}`);
}

// ---- queue ----------------------------------------------------------------------
{
  const item = (n, video = { kind: "file" }) => ({ canonicalUrl: `https://v.example/${n}`, title: `V${n}`, ...(video ? { video } : {}) });
  const [a, b, c] = [item(1), item(2, { kind: "iframe" }), item(3)];
  const run = (state, ...events) => events.reduce(queueStep, state);
  const start = (...items) => ({ type: "start", items });
  const ended = { type: "ended", now: 1000, gapMs: 5000 };

  let q = run(IDLE, start(a, b, c));
  check("start plays the first", q.phase === "playing" && currentOf(q) === a && !q.manual && upNextOf(q) === b);
  q = run(q, ended);
  check("a file's end announces the next, it doesn't start it", q.phase === "announcing" && currentOf(q) === a && q.until === 6000);
  check("the announcement can't be cut short by the clock", run(q, { type: "elapsed", now: 5999 }) === q);
  const second = run(q, { type: "elapsed", now: 6000 });
  check("then the next plays", second.phase === "playing" && currentOf(second) === b);
  check("a provider's player: only a click goes on", second.manual === true && run(second, ended) === second && run(second, { type: "elapsed", now: 1e12 }) === second);
  const third = run(second, { type: "next" });
  check("…which plays the third", currentOf(third) === c && upNextOf(third) === null);
  check("the end of the last ends the queue", run(third, ended) === IDLE);
  check("nothing restarts it", run(IDLE, ended, { type: "elapsed", now: 1e12 }, { type: "next" }, { type: "failed" }, { type: "resumed" }) === IDLE);
  check("Stop during the announcement ends it", run(q, { type: "stop" }) === IDLE);
  check("closing the player ends it", run(third, { type: "stop" }) === IDLE);
  check("watching the finished one again calls the next off", (() => { const r = run(q, { type: "resumed" }); return r.phase === "playing" && currentOf(r) === a; })());
  check("'next' during the announcement plays at once", currentOf(run(q, { type: "next" })) === b);
  check("an ordinary 'play' event changes nothing", run(second, { type: "resumed" }) === second);
  const failed = run(IDLE, start(a, c), { type: "failed" });
  check("a video that failed waits for a click", failed.phase === "playing" && failed.manual && run(failed, ended) === failed && currentOf(run(failed, { type: "next" })) === c);
  check("the last one failing ends the queue", run(IDLE, start(a), { type: "failed" }) === IDLE);
  const slow = run(IDLE, start(a, c), { type: "slow" });
  check("a file that loads slowly offers the next by click", slow.phase === "playing" && slow.manual && currentOf(slow) === a && currentOf(run(slow, { type: "next" })) === c);
  check("…and goes on by itself again once it plays", (() => { const r = run(slow, { type: "loaded" }); return !r.manual && run(r, ended).phase === "announcing"; })());
  check("a slow file that then fails keeps waiting", run(slow, { type: "failed" }).manual === true);
  check("a provider's player that has loaded stays manual", run(second, { type: "slow" }) === second && run(second, { type: "loaded" }) === second);
  check("loading says nothing without a queue or during an announcement", run(IDLE, { type: "slow" }, { type: "loaded" }) === IDLE && run(q, { type: "slow" }, { type: "loaded" }) === q);
  check("a looping clip never ends: manual", run(IDLE, start(item(9, { kind: "file", loop: true }), a)).manual);
  check("duplicates and items without a video are left out", run(IDLE, start(a, a, item(7, null), c)).items.length === 2);
  check("nothing to play: no queue", run(IDLE, start(item(7, null))) === IDLE);
  const list = [a, b];
  const fixed = run(IDLE, { type: "start", items: list });
  list.push(c);
  check("the list is fixed at the start", fixed.items.length === 2);
}

// ---- what the reader can show ------------------------------------------------------
{
  const limits = { minTextChars: 600, minParagraphChars: 40 };
  const p = `<p>${"Ein Satz mit genug Text, um als Fließtext zu zählen. ".repeat(4)}</p>`;
  const verdict = (html) => readerVerdict(html, limits);
  check("an article", verdict(`<article><h1>T</h1>${p.repeat(5)}</article>`) === "article");
  check("unclosed paragraphs count too", verdict(`<body>${p.replace("</p>", "").repeat(5)}`) === "article");
  check("a page with one sentence", verdict("<p>Nur ein Satz.</p>") === "tooShort");
  check("a video page", verdict("<title>V</title><video src=x></video><p>Ein Clip.</p>") === "tooShort");
  check("many short teasers aren't an article", verdict("<p>Kurzer Teaser hier.</p>".repeat(200)) === "tooShort");
  check("text in navigation, footer, scripts and comments doesn't count", verdict(`<nav>${p.repeat(9)}</nav><footer>${p.repeat(9)}</footer><script>"${p.repeat(9)}"</script><!--${p.repeat(9)}-->`) === "tooShort");
  check("a subscribers-only story", verdict(`<script type="application/ld+json">{"isAccessibleForFree": false}</script>${p.repeat(9)}`) === "paywalled");
  check("…also as a string", verdict(`{"isAccessibleForFree":"False"}${p.repeat(9)}`) === "paywalled");
  check("a free story that says so", verdict(`{"isAccessibleForFree":true}${p.repeat(9)}`) === "article");
  check("empty", verdict("") === "tooShort");
  const t0 = performance.now();
  verdict("<nav><p>".repeat(130_000));
  verdict("<".repeat(1_000_000));
  verdict("<!--".repeat(250_000));
  check("hostile markup is judged quickly", performance.now() - t0 < 1500, Math.round(performance.now() - t0));
}

// ---- openers ---------------------------------------------------------------------------
{
  const opened = [];
  const went = [];
  globalThis.window = { open: (url, target, features) => opened.push([url, target, features]) };
  globalThis.location = { assign: (url) => went.push(url) };
  const web = new WebOpener();
  for (const url of ["javascript:alert(1)", "data:text/html,x", "file:///x", "nonsense"]) {
    web.openArticle(url);
    web.openHere(url);
  }
  check("web: hostile addresses ignored", opened.length === 0 && went.length === 0);
  web.openArticle("https://news.example/a");
  check("web: an article opens like everything else", opened.length === 1 && opened[0][1] === "_blank" && opened[0][2] === "noopener");
  web.openHere("https://bahn.de/");
  check("web: a shortcut opens in this tab", went[0] === "https://bahn.de/" && opened.length === 1);

  const article = `<p>${"Ein Satz mit genug Text, um als Fließtext zu zählen. ".repeat(20)}</p>`;
  const settle = () => new Promise((r) => setTimeout(r, 10));
  /** One click on an article; what happened to its tab. */
  const click = async ({ enabled = true, page = { status: 200, body: article }, tabUrl, create, get } = {}) => {
    const calls = [];
    opened.length = 0;
    const tabs = {
      getCurrent: async () => ({ id: 7 }),
      create: create ?? (async (props) => (calls.push(["create", props]), { id: 8 })),
      get: get ?? (async () => ({ id: 8, ...(tabUrl ? { url: tabUrl } : {}) })),
      update: async (id, props) => void calls.push(["update", id, props]),
    };
    const net = { scrape: async (req) => {
      calls.push(["check", req.url]);
      if (page instanceof Error) throw page;
      return { ok: page.status === 200, status: page.status, text: async () => page.body };
    } };
    const opener = new ReaderOpener({ tabs, net, enabled: async () => enabled });
    opener.openArticle("https://news.example/a");
    await settle();
    return calls;
  };
  const url = "https://news.example/a";
  const readerTab = JSON.stringify(["create", { url, openerTabId: 7, openInReaderMode: true }]);
  const toPage = JSON.stringify(["update", 8, { url, loadReplace: true }]);
  const kinds = (calls) => calls.map((c) => c[0]).join();

  let calls = await click();
  check("reader: an article opens in reader mode, tied to this tab, and stays", JSON.stringify(calls[0]) === readerTab && kinds(calls) === "create,check", calls);
  calls = await click({ enabled: false });
  check("reader: switched off → a normal tab, no check, still tied to this tab", JSON.stringify(calls) === JSON.stringify([["create", { url, openerTabId: 7 }]]), calls);
  for (const [name, page] of [["nothing to read", { status: 200, body: "<p>Kurz.</p>" }], ["HTTP 404", { status: 404, body: "" }], ["subscribers only", { status: 200, body: `"isAccessibleForFree":false${article}` }]]) {
    calls = await click({ page });
    check(`reader: ${name} → the normal page replaces it`, JSON.stringify(calls[0]) === readerTab && JSON.stringify(calls.at(-1)) === toPage, calls);
  }
  {
    // Firefox drops the new address while the reader tab is still opening: wait for its first load.
    const listeners = new Set();
    const calls = [];
    const tabs = {
      getCurrent: async () => ({ id: 7 }), create: async () => ({ id: 8 }), get: async () => ({ id: 8 }),
      update: async () => void calls.push("update"),
      onUpdated: { addListener: (l) => listeners.add(l), removeListener: (l) => listeners.delete(l) },
    };
    const net = { scrape: async () => ({ ok: false, status: 404 }) };
    new ReaderOpener({ tabs, net, enabled: async () => true }).openArticle(url);
    await settle();
    const fire = (id, change) => listeners.forEach((l) => l(id, change));
    fire(9, { status: "complete" });
    fire(8, { status: "loading" });
    await settle();
    check("reader: still opening → not sent on yet", calls.length === 0 && listeners.size === 1);
    fire(8, { status: "complete" });
    await settle();
    check("reader: opened → sent on once, listener gone", calls.length === 1 && listeners.size === 0);
  }
  check("reader: our check failing proves nothing", kinds(await click({ page: new Error("timeout") })) === "create,check");
  check("reader: the person already went elsewhere in that tab → left alone", kinds(await click({ page: { status: 404 }, tabUrl: "https://else.example/" })) === "create,check");
  check("reader: the tab was closed meanwhile → no error", kinds(await click({ page: { status: 404 }, get: async () => { throw new Error("Invalid tab ID"); } })) === "create,check");
  await click({ create: async () => { throw new Error("no reader mode"); } });
  check("reader: tabs.create refused → opened the ordinary way", opened.length === 1 && opened[0][0] === url);
  const other = new ReaderOpener({ tabs: { create: () => { throw new Error("unused"); } }, net: {}, enabled: async () => true });
  opened.length = 0;
  other.open("https://video.example/");
  other.openArticle("javascript:alert(1)");
  await settle();
  check("reader: videos and posts open normally; hostile addresses not at all", opened.length === 1);

  // Which browser gets it.
  const asBrowser = (tabs, manifest = {}) => (globalThis.browser = { storage: { local: {} }, tabs, runtime: { getManifest: () => manifest }, permissions: { contains: async () => false, request: async () => true } });
  asBrowser({ create() {}, toggleReaderMode() {} });
  check("Firefox on a computer has reader tabs", supportsReaderTabs("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:162.0) Gecko/20100101 Firefox/162.0"));
  check("Firefox for Android: no", !supportsReaderTabs("Mozilla/5.0 (Android 15; Mobile; rv:162.0) Gecko/162.0 Firefox/162.0"));
  asBrowser({ create() {} });
  check("Chrome: no", !supportsReaderTabs("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140 Safari/537.36"));

  check("location consent: only where the manifest declares it", (await selectLocationConsent(true).granted()) === true && (await selectLocationConsent(false).granted()) === true);
  asBrowser({}, { browser_specific_settings: { gecko: { data_collection_permissions: { required: ["authenticationInfo"], optional: ["locationInfo"] } } } });
  const consent = selectLocationConsent(true);
  check("location consent: Firefox decides", (await consent.granted()) === false && (await consent.request()) === true);
}

if (failures.length) {
  console.error(`queue and openers: ${failures.length} failed, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`queue and opener tests: ${passed} checks passed`);

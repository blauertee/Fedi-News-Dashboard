/**
 * The reading view's insides (src/reader/): what of a page's markup is let through, what makes an
 * article of a page, and what is said if there is none. Runs against `public/dist` (`npm test`
 * builds first). The same markup through a real browser's parser and the real Readability:
 * scripts/dev/verify-reader.mjs.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { decodeEntities, MiniDOMParser } from "./minidom.mjs";
import { BASE, CASES, QUIRKS, breaches, written } from "./reader.fixtures.mjs";

const B = "../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
const { getConfig } = await import(`${B}/config/Config.js`);
const { sanitize, textOf } = await import(`${B}/reader/sanitize.js`);
const { ArticleReader, isPassing } = await import(`${B}/reader/ArticleReader.js`);
const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
}

/** A tree out of HTML, just good enough for the sanitiser: no implied tags, no error recovery worth the name. */
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const RAW = new Set(["script", "style", "textarea", "title", "iframe", "noscript"]);
function tree(html) {
  const text = (value) => ({ nodeType: 3, nodeName: "#text", textContent: value, childNodes: [] });
  const element = (name, attrs = {}) => ({ nodeType: 1, nodeName: name.toUpperCase(), childNodes: [], getAttribute: (n) => attrs[n] ?? null, get textContent() { return this.childNodes.map((c) => c.textContent).join(""); } });
  const root = element("div");
  const open = [root];
  let at = 0;
  const add = (node) => open.at(-1).childNodes.push(node);
  while (at < html.length) {
    const lt = html.indexOf("<", at);
    if (lt !== at) add(text(decodeEntities(html.slice(at, lt < 0 ? html.length : lt))));
    if (lt < 0) break;
    const m = /^<!--[\s\S]*?-->|^<(\/?)([a-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/i.exec(html.slice(lt, lt + 60_000));
    if (!m) {
      add(text("<"));
      at = lt + 1;
      continue;
    }
    at = lt + m[0].length;
    if (!m[2]) {
      add({ nodeType: 8, nodeName: "#comment", textContent: m[0], childNodes: [] });
      continue;
    }
    const name = m[2].toLowerCase();
    if (m[1]) {
      const i = open.findLastIndex((e) => e.nodeName.toLowerCase() === name);
      if (i > 0) open.length = i;
      continue;
    }
    const attrs = {};
    for (const a of m[3].matchAll(/([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) attrs[a[1].toLowerCase()] ??= decodeEntities(a[2] ?? a[3] ?? a[4] ?? "");
    const node = element(name, attrs);
    add(node);
    if (VOID.has(name)) continue;
    if (RAW.has(name)) {
      const end = html.toLowerCase().indexOf(`</${name}`, at);
      node.childNodes.push(text(html.slice(at, end < 0 ? html.length : end)));
      at = end < 0 ? html.length : html.indexOf(">", end) + 1;
    } else open.push(node);
  }
  return root;
}

// ---- the sanitiser ------------------------------------------------------------------
for (const { name, html, want } of CASES) {
  const out = sanitize(tree(html), BASE);
  check(`sanitiser: ${name}`, written(out) === want, written(out));
  check(`sanitiser: ${name} — nothing forbidden`, breaches(out).length === 0, breaches(out));
}
for (const html of QUIRKS) check(`sanitiser, odd markup: ${html.slice(0, 50)}`, breaches(sanitize(tree(html), BASE)).length === 0, breaches(sanitize(tree(html), BASE)));
{
  const deep = sanitize(tree(QUIRKS.at(-1)), BASE);
  check("nested far too deep: the text is there, once, without the script", textOf(deep) === "tief", textOf(deep).slice(0, 80));
  const t0 = performance.now();
  sanitize(tree(`<img src="/a.jpg" srcset="${"a,".repeat(200_000)}">`), BASE);
  sanitize({ nodeType: 1, nodeName: "DIV", textContent: "", getAttribute: () => null, childNodes: Array.from({ length: 60_000 }, () => ({ nodeType: 3, nodeName: "#text", textContent: "x ", childNodes: [] })) }, BASE);
  check("a page made to take long doesn't", performance.now() - t0 < 1500, Math.round(performance.now() - t0));
}

// ---- the library --------------------------------------------------------------------
{
  const readme = readFileSync(new URL("../public/vendor/readability/README.md", import.meta.url), "utf8");
  const file = readFileSync(new URL("../public/vendor/readability/Readability.js", import.meta.url));
  check("Readability is the file its README names, unchanged", readme.includes(createHash("sha256").update(file).digest("hex")));
}

// ---- from a page to an article ------------------------------------------------------
const sentence = "Der Wind erreichte gegen drei Uhr morgens Böen von mehr als hundertfünfzig Kilometern in der Stunde, teilte der Wetterdienst mit. ";
const article = (extra = "") => `<p>${sentence.repeat(3)}</p>${extra}<p>${sentence.repeat(3)}</p>`;
const page = (body, head = "") => `<html lang="de"><head>${head}</head><body>${body}</body></html>`;

/** The document pieces `extract` asks for, beside those the page harvester needs. */
globalThis.DOMParser = class extends MiniDOMParser {
  parseFromString(html) {
    const doc = super.parseFromString(html);
    return Object.assign(doc, { html, createElement: () => ({}), head: { prepend: (base) => (doc.base = base.href) }, getElementsByTagName: () => ({ length: (html.match(/<[a-z]/gi) ?? []).length }) });
  }
};
/** Stands for Mozilla's: takes the whole body for the article. */
class Library {
  constructor(doc, options) { Object.assign(this, { doc, options }); }
  parse() {
    const body = /<body>([\s\S]*)<\/body>/.exec(this.doc.html)?.[1];
    return body === undefined ? null : { title: " Der  Titel ", byline: "Jule Martens", lang: "de", dir: null, content: tree(body) };
  }
}
let requests = [];
/** A reader whose publisher answers with `answer`. */
function reader(answer, library = async () => Library) {
  requests = [];
  return new ArticleReader({
    page: async (req) => {
      requests.push(req);
      if (answer instanceof Error) throw answer;
      const { status = 200, type = "text/html; charset=utf-8", body = "", finalUrl = req.url } = typeof answer === "string" ? { body: answer } : answer;
      return { status, ok: status < 300, finalUrl, headers: type === null ? {} : { "content-type": type }, text: async () => body, json: async () => null };
    },
  }, library);
}
const online = (is) => Object.defineProperty(globalThis, "navigator", { value: { onLine: is, languages: ["de"] }, configurable: true });
online(true);
const why = async (answer, library) => {
  const r = await reader(answer, library).read(BASE);
  return r.ok ? "article" : r.why;
};
const LD = (o) => `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", ...o })}</script>`;
{
  const r = await reader({ body: page(article(), '<meta property="og:image" content="/bild-vom-turm.jpg">'), finalUrl: "https://news.example/neu/2" }).read(BASE);
  check("an article", r.ok && r.article.title === "Der Titel" && r.article.lang === "de" && r.article.content.length === 2, r);
  check("…with the picture the page names, by the address it ended at", r.ok && r.article.lead.image.src === "https://news.example/bild-vom-turm.jpg" && r.article.url === "https://news.example/neu/2", r.article?.lead);
  check("asked for once, with limits, and nothing about who asks", requests.length === 1 && requests[0].timeoutMs === getConfig().reader.article.fetchTimeoutMs && requests[0].maxBytes === getConfig().reader.article.maxBytes && requests[0].headers === undefined && requests[0].body === undefined, requests);
}
{
  let seen;
  class Base extends Library { parse() { seen = this.doc.base; return super.parse(); } }
  await reader(page(article()), async () => Base).read(BASE);
  check("the library is told where the page is from: its links are relative to that, not to the app", seen === BASE, seen);
}
check("a page with two sentences: nothing to read", (await why(page("<p>Nur ein Satz.</p>"))) === "noText");
check("many teasers are no article", (await why(page("<p>Kurzer Teaser hier.</p>".repeat(100)))) === "noText");
check("a page Readability can't make sense of", (await why("<html><head></head></html>")) === "noText");
check("a video page says so", (await why(page("<p>Ein Clip.</p>", '<meta property="og:type" content="video.other">'))) === "media");
check("…also by its data", (await why(page("<p>Ein Gespräch.</p>", LD({ "@type": "PodcastEpisode", name: "Folge 12" })))) !== "article");
check("a report with a video in it is a report", (await why(page(article(), '<meta property="og:type" content="video.other">'))) === "article");
check("for subscribers, as the page declares", (await why(page(article(), LD({ "@type": "NewsArticle", headline: "T", isAccessibleForFree: false })))) === "paywalled");
check("…or its content tier", (await why(page(article(), '<meta property="article:content_tier" content="locked">'))) === "paywalled");
check("…but free where it says that", (await why(page(article(), LD({ "@type": "NewsArticle", headline: "T", isAccessibleForFree: true })))) === "article");
{
  // spiegel.de declares everything not free; its own mark counts.
  const spiegel = async (body) => {
    const r = await reader(page(body, LD({ "@type": "NewsArticle", headline: "T", isAccessibleForFree: false }))).read("https://www.spiegel.de/politik/a-1.html");
    return r.ok ? "article" : r.why;
  };
  check("a site known to declare that wrongly is read all the same", (await spiegel(article())) === "article");
  check("…unless it carries its own mark", (await spiegel(`${article()}<script>{"paywall":{"attributes":{"is_active":true}}}</script>`)) === "paywalled");
}
check("payment required", (await why({ status: 402 })) === "paywalled");
for (const status of [403, 404, 410, 429, 500, 503]) check(`HTTP ${status}`, (await why({ status })) === "failed");
check("a site that asks about cookies first", (await why({ body: page(article()), finalUrl: "https://www.derstandard.at/consent/tcf/story/1" })) === "consent");
check("a PDF isn't read", (await why({ type: "application/pdf", body: page(article()) })) === "noText");
check("no type at all may be a page", (await why({ type: null, body: page(article()) })) === "article");
check("a page cut off at the limit isn't shown as if it were whole", (await why(page(article("x".repeat(getConfig().reader.article.maxBytes))))) === "tooLarge");
check("a page with too many elements isn't worked through", (await why(page(article("<i>x</i>".repeat(getConfig().reader.extract.maxElements))))) === "tooLarge");
{
  const { NetworkError } = await import(`${B}/platform/net/NetErrors.js`);
  check("no answer in time", (await why(new NetworkError("slow", "timeout"))) === "timeout");
  check("no answer at all", (await why(new NetworkError("gone", "network"))) === "failed");
  online(false);
  check("offline", (await why(new NetworkError("gone", "network"))) === "offline");
  online(true);
}
check("the library missing or broken: a sentence, no exception", (await why(page(article()), async () => { throw new Error("404"); })) === "failed");
check("…or failing over a page", (await why(page(article()), async () => class { parse() { throw new Error("x"); } })) === "failed");
check("trying again is offered where it may help", ["offline", "timeout", "failed"].every(isPassing) && !["paywalled", "media", "noText", "tooLarge"].some(isPassing));

// ---- lead picture, byline ------------------------------------------------------------
const read = async (body, head) => {
  const r = await reader(page(body, head)).read(BASE);
  if (!r.ok) throw new Error(r.why);
  return r.article;
};
{
  const figure = '<figure><img src="https://p.example/leuchtturm-am-strand.jpg"><figcaption>Der Turm</figcaption></figure>';
  const head = '<meta property="og:image" content="https://p.example/16x9/leuchtturm-am-strand.jpg">';
  let a = await read(`${figure}${article()}`, head);
  check("the article's own first picture leads, with its caption, and leaves the text", a.lead.image.src === "https://p.example/leuchtturm-am-strand.jpg" && written(a.lead.caption) === "Der Turm" && !written(a.content).includes("<img"), a.lead);
  a = await read(`${article(figure)}`, head);
  check("one further down leaves the page's picture on top, and isn't shown twice", a.lead.image.src.includes("16x9") && a.lead.caption.length === 0 && !written(a.content).includes("<img"), written(a.content).slice(0, 80));
  a = await read(article('<figure><img src="https://p.example/ganz-anderes-bild.jpg"></figure>'), head);
  check("another picture stays where it is", written(a.content).includes("ganz-anderes-bild"));
  a = await read(article());
  check("no picture at all", a.lead === null);
  a = await read(article(), '<meta property="og:image" content="javascript:alert(1)">');
  check("nor a hostile one", a.lead === null);
  a = await read(`<p>Von Jule Martens, Helgoland</p>${article()}`);
  check("the line with the author's name is the byline, once", a.byline === "Von Jule Martens, Helgoland" && !written(a.content).includes("Martens"), a.byline);
  a = await read(article());
  check("without one the page's data names the author", a.byline === "Jule Martens");
  a = await read(`<p>Jule Martens stand am Strand. ${sentence.repeat(3)}</p>${article()}`);
  check("a name within the text stays in the text", a.byline === "" && written(a.content).includes("Martens"));
}

{
  let a = await read(`<h1>Heiligabend <span>Der Titel</span></h1>${article()}<h2>0 Kommentare</h2><h3>Mehr</h3>`);
  check("the headline isn't repeated, and no heading stands at the end with nothing under it", !/<h\d>/.test(written(a.content)), written(a.content).slice(0, 90));
  a = await read(`<h2>Fähren fallen aus</h2>${article("<h2>Der Turm in Zahlen</h2>")}`);
  check("…the article's own headings stay", (written(a.content).match(/<h2>/g) ?? []).length === 2);
  class ByOutlet extends Library { parse() { return { ...super.parse(), byline: "DER BOTE" }; } }
  const r = await reader(page(article(), '<meta property="og:site_name" content="Der Bote">'), async () => ByOutlet).read(BASE);
  check("an outlet is no author", r.ok && r.article.byline === "", r.article?.byline);
  class BySpiegel extends Library { parse() { return { ...super.parse(), byline: "DER SPIEGEL" }; } }
  const s = await reader(page(article()), async () => BySpiegel).read("https://www.spiegel.de/a");
  check("…also where only its address tells", s.ok && s.article.byline === "", s.article?.byline);
}

// ---- memory --------------------------------------------------------------------------
{
  const r = reader(page(article()));
  await r.read(BASE);
  await r.read(BASE);
  check("the second time nobody is asked", requests.length === 1);
  const { keep } = getConfig().reader.article;
  for (let i = 0; i < keep; i++) await r.read(`https://news.example/${i}`);
  await r.read(BASE);
  check("…of the last few articles only", requests.length === keep + 2, requests.length);
  const failing = reader({ status: 503 });
  await failing.read(BASE);
  await failing.read(BASE);
  check("a failure isn't remembered", requests.length === 2);
}

// ---- how the page is asked for -------------------------------------------------------
{
  const sent = [];
  let release;
  const slow = new Promise((r) => (release = r));
  const backend = { request: async (req) => {
    sent.push(req);
    if (req.url.includes("slow")) await slow;
    return { finalUrl: req.url, status: 200, ok: true, headers: {}, text: async () => "x", json: async () => null };
  } };
  const net = new NetFacade(backend, { get: async () => "geheim" }, { apiConcurrency: 1, scrapeConcurrency: 1, scrapePerHost: 1, userAgent: "App", pageUserAgent: "Browser", apiTimeoutMs: 1000, deadlineGraceMs: 100 });
  const queue = net.scrape({ url: "https://slow.example/" });
  await net.page({ url: "https://news.example/a" });
  check("a page somebody waits for doesn't queue behind a refresh's", sent.length === 2);
  check("…carries no token and not the app's name", !("Authorization" in sent[1].headers) && sent[1].headers["User-Agent"] === "Browser", sent[1].headers);
  check("so do the pages a refresh reads", sent[0].headers["User-Agent"] === "Browser");
  await net.request({ url: "https://social.example/" });
  check("the user's server hears the app's name", sent[2].headers["User-Agent"] === "App");
  release();
  await queue;
}

if (failures.length) {
  console.error(`reader: ${failures.length} failed, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`reader tests: ${passed} checks passed`);

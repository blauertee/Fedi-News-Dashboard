/**
 * Step 1 of the topic dictionary (see build.mjs): what do news sites tag their
 * stories with right now? Public posts of the outlets in OUTLETS over the last
 * days, and the metadata of the pages they link, read the way the app reads
 * them. Tags, dates, addresses, and the headline and teaser (for the audit of what is
 * read out of them; they stay in the cache folder) end up in `corpus.json`.
 *
 * Polite: one request at a time per host and at least a second apart, robots.txt
 * obeyed for article pages, a page read no further than the app would, nothing
 * fetched twice.
 *
 *   node scripts/dev/topics/collect.mjs --cache=<folder> [--days=7.5] [--perOutlet=240]
 */
import { readdirSync } from "node:fs";
import { MiniDOMParser } from "../../minidom.mjs";
import { app, has, readJson, sha, sleep, writeJson, CACHE } from "./lib.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const option = (name, fallback) => Number(process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? fallback);
const DAYS = option("days", 7.5);
const PER_OUTLET = option("perOutlet", 240);
const MAX_BYTES = 1024 * 1024;
const BROWSER_UA = "Mozilla/5.0 (compatible; topic-dictionary-build/1)";

/** language, account, and the server to ask when it isn't the account's own */
const OUTLETS = `
de tagesschau@ard.social | de BR24@ard.social | de NDR@ard.social | de ZDF@zdf.social | de heiseonline@social.heise.de | de telepolis@social.heise.de
de tazgetroete@mastodon.social | de tonline@mastodon.social | de netzpolitik_feed@chaos.social | de heidenheimer_zeitung@mastodon.social
de KSTA@social.cologne | de RNZonline@rheinneckar.social | de FR@frankfurt.social | de ndaktuell@troet.cafe | de watson_news@mstdn.social
de ejz@zeitung.social | de lz@leipzig.town | de Riffreporter@mastodon.social | de derStandard@derstandard.at mastodon.social
de zdfheute@squeet.me mastodon.social | de deutschewelle@squeet.me mastodon.social | de deutschlandfunk@squeet.me mastodon.social
de DerSpiegel@flipboard.com mastodon.social | en BBCNews@flipboard.com mastodon.social | en ProPublica@newsie.social
en arstechnica@mastodon.social | en 404mediaco@mastodon.social | en verge@mastodon.social | en TechCrunch@mstdn.social
en theintercept@journa.host | en euobserver@mastodon.social | en EuromaidanPress@mastodon.social | fr mediapart@mediapart.social
fr lapresse@mastodon.quebec | fr politis@piaille.fr | es ElSaltoDiario@mastodon.social | it ilpost@flipboard.com mastodon.social
`.trim().split(/\s*[|\n]\s*/).map((l) => l.split(" "));

const links = (html) =>
  [...html.matchAll(/<a\b[^>]*>/gi)].map((m) => m[0]).filter((t) => !/class="[^"]*(mention|hashtag)/.test(t))
    .map((t) => /href="([^"]*)"/.exec(t)?.[1]?.replace(/&amp;/g, "&")).filter(Boolean);
const linkOf = (post) => post.card?.url || links(post.content)[0];
const perHost = (jobs, host, run) => {
  const by = new Map();
  for (const j of jobs) (by.get(host(j)) ?? by.set(host(j), []).get(host(j))).push(j);
  return Promise.all([...by].map(([h, list]) => run(h, list)));
};

// ---- posts ----
const since = Date.now() - DAYS * 86_400_000;
const json = async (url) => {
  await sleep(1000);
  const res = await fetch(url, { headers: { "User-Agent": "topic-dictionary-build/1 (node)" }, signal: AbortSignal.timeout(25_000) });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
};
await perHost(OUTLETS, ([, acct, via]) => via ?? acct.split("@")[1], async (host, list) => {
  for (const [lang, acct, via] of list) {
    if (has(`api/${acct}.json`)) continue;
    try {
      const { id } = await json(`https://${host}/api/v1/accounts/lookup?acct=${via ? acct : acct.split("@")[0]}`);
      const posts = [];
      for (let page = 0, max = ""; page < 10; page++) {
        const batch = await json(`https://${host}/api/v1/accounts/${id}/statuses?limit=40&exclude_replies=true${max && `&max_id=${max}`}`);
        posts.push(...batch);
        max = batch.at(-1)?.id;
        if (!max || Date.parse(batch.at(-1).created_at) < since) break;
      }
      const statuses = posts.filter((p) => Date.parse(p.created_at) >= since);
      writeJson(`api/${acct}.json`, { acct, lang, statuses });
      console.log(acct, statuses.length);
    } catch (e) {
      console.log(acct, String(e.message ?? e));
    }
  }
});

// ---- pages ----
/** Whether robots.txt lets anyone read the address (longest rule wins). */
async function robots(host) {
  const f = `${CACHE}robots/${host}.txt`;
  if (!existsSync(f)) {
    const text = await fetch(`https://${host}/robots.txt`, { headers: { "User-Agent": BROWSER_UA }, signal: AbortSignal.timeout(15_000) }).then((r) => (r.ok ? r.text() : ""), () => "");
    writeFileSync(f, /^\s*</.test(text) ? "" : text);
  }
  const rules = [];
  let mine = false;
  let last = "";
  for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
    const m = /^\s*([\w-]+)\s*:\s*(.*?)\s*$/.exec(line.replace(/#.*/, ""));
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === "user-agent") mine = (last === "user-agent" && mine) || m[2] === "*";
    else if (mine && m[2] && (key === "allow" || key === "disallow")) rules.push([key === "allow", m[2]]);
    last = key;
  }
  return (url) => {
    const path = new URL(url).pathname + new URL(url).search;
    let best = [-1, true];
    for (const [ok, pattern] of rules) {
      const re = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$")}`);
      if (re.test(path) && (pattern.length > best[0] || (pattern.length === best[0] && ok))) best = [pattern.length, ok];
    }
    return best[1];
  };
}
/** Just what the harvester looks at: <html>, <meta>, the ActivityPub link, JSON-LD. */
const head = (html) =>
  [/<html\b[^>]*>/i.exec(html)?.[0] ?? "<html>", ...[...html.matchAll(/<meta\b[^>]*>|<link\b[^>]*activity\+json[^>]*>|<script\b[^>]*application\/ld\+json[^>]*>[\s\S]*?<\/script\s*>/gi)].map((m) => m[0])].join("\n");
const posts = readdirSync(`${CACHE}api`).sort().flatMap((f) => {
  const { acct, lang, statuses } = readJson(`api/${f}`);
  const seen = new Set();
  const own = statuses.map((s) => ({ acct, lang, at: s.created_at, post: s.reblog ?? s })).filter((p) => ((p.url = linkOf(p.post)), p.url && !seen.has(p.url) && seen.add(p.url)));
  const step = Math.max(1, own.length / PER_OUTLET);
  return Array.from({ length: Math.ceil(own.length / step) }, (_, i) => own[Math.floor(i * step)]);
}).filter((p) => URL.canParse(p.url));
await perHost(posts, (p) => new URL(p.url).host, async (host, list) => {
  const allowed = await robots(host);
  let failed = 0;
  for (const { url } of list) {
    const f = `pages/${sha(url)}.json`;
    if (has(f) || !allowed(url) || failed >= 6) continue;
    await sleep(1100);
    try {
      const res = await fetch(url, { headers: { "User-Agent": BROWSER_UA, Accept: "text/html" }, signal: AbortSignal.timeout(25_000) });
      const parts = [];
      let n = 0;
      for await (const c of res.body) {
        parts.push(c);
        if ((n += c.length) > MAX_BYTES) break;
      }
      const bytes = Buffer.concat(parts);
      const charset = (/charset=([\w-]+)/i.exec(res.headers.get("content-type") ?? "") ?? /charset=["']?([\w-]+)/i.exec(bytes.subarray(0, 3000).toString("latin1")))?.[1] ?? "utf-8";
      writeJson(f, { url, finalUrl: res.url, status: res.status, html: res.ok ? head(new TextDecoder(charset).decode(bytes)) : "" });
      failed = res.ok ? 0 : failed + 1;
    } catch {
      failed++;
    }
  }
});

// ---- tags, as the app harvests them ----
const { parsePage } = await app("pipeline/stages/MetadataEnricher");
const { canonicalUrl, domainOf } = await app("util/url");
const stories = new Map();
for (const { acct, lang, at, post, url } of posts) {
  if (!has(`pages/${sha(url)}.json`)) continue;
  const page = readJson(`pages/${sha(url)}.json`);
  if (page.status !== 200) continue;
  const meta = parsePage(new MiniDOMParser().parseFromString(page.html));
  const address = canonicalUrl(page.finalUrl);
  if (meta.contentKind === null || stories.has(address)) continue;
  const pageLang = /<html\b[^>]*\blang=["']?([a-z]{2})/i.exec(page.html)?.[1].toLowerCase() ?? lang;
  const hashtags = (post.tags ?? []).map((t) => t.name);
  stories.set(address, { url: address, outlet: domainOf(page.finalUrl), acct: acct.toLowerCase(), lang, pageLang, at, title: meta.title ?? post.card?.title ?? "", teaser: (meta.description ?? post.card?.description ?? "").slice(0, 400), tags: [...new Set([...hashtags, ...meta.tags])] });
}
const corpus = [...stories.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.url < b.url ? -1 : 1));
writeJson("corpus.json", corpus);
console.log(`${corpus.length} stories of ${new Set(corpus.map((s) => s.outlet)).size} outlets, ${corpus.filter((s) => s.tags.length).length} with tags`);

/**
 * Step 2 of the topic dictionary (see build.mjs): which article does each tag of
 * the corpus lead to? Titles are asked of the Wikipedia in the tag's language,
 * fifty a request, redirects followed. Paced for whom Wikimedia takes us
 * (lib.mjs), `Retry-After` obeyed, saved after every answer — safe to interrupt.
 *
 *   node scripts/dev/topics/resolve.mjs --cache=<folder>
 */
import { PACE_MS, UA, app, has, readJson, sleep, writeJson } from "./lib.mjs";

const { tagText, unwrap } = await app("topics/tagText");
const known = has("wd/wp-resolve.json") ? readJson("wd/wp-resolve.json") : {};
const titleOf = (t) => {
  const s = unwrap(tagText(t)).replace(/[#<>[\]|{}_\u0000-\u001f�]/g, " ").replace(/\s+/g, " ").trim();
  return s && s[0].toUpperCase() + s.slice(1);
};

const uses = new Map();
for (const s of readJson("corpus.json")) {
  for (const t of new Set(s.tags)) {
    const title = titleOf(t);
    const key = `${s.lang}|${title}`;
    if (!title || title.length > 80 || /^[\d\W]+$/.test(title) || /[:=].*[:=]|==$/.test(title) || key in known) continue;
    uses.set(key, (uses.get(key) ?? 0) + 1);
  }
}
const waiting = new Map(); // language → titles, most used first
for (const [key] of [...uses].sort((a, b) => b[1] - a[1])) (waiting.get(key.slice(0, 2)) ?? waiting.set(key.slice(0, 2), []).get(key.slice(0, 2))).push(key.slice(3));
const batches = [...waiting].flatMap(([lang, list]) => Array.from({ length: Math.ceil(list.length / 50) }, (_, i) => ({ lang, i, titles: list.slice(i * 50, i * 50 + 50) }))).sort((a, b) => a.i - b.i);
console.log(`${uses.size} titles to look up in ${batches.length} requests`);

for (let refused = 0; batches.length > 0 && refused < 6; ) {
  const { lang, titles } = batches[0];
  const res = await fetch(`https://${lang}.wikipedia.org/w/api.php`, {
    method: "POST",
    headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ action: "query", titles: titles.join("|"), redirects: "1", prop: "pageprops", ppprop: "wikibase_item|disambiguation", format: "json", formatversion: "2", maxlag: "5" }),
    signal: AbortSignal.timeout(30_000),
  }).catch(() => null);
  const body = res?.ok ? await res.json() : null;
  if (!body?.query) {
    refused++;
    await sleep(((Number(res?.headers.get("retry-after")) || 60) + 2) * 1000);
    continue;
  }
  refused = 0;
  batches.shift();
  const step = new Map([...(body.query.normalized ?? []), ...(body.query.redirects ?? [])].map((n) => [n.from, n]));
  const pages = new Map((body.query.pages ?? []).map((p) => [p.title, p]));
  for (const title of titles) {
    let at = title;
    let section = null;
    for (let hops = 0; step.has(at) && hops < 5; hops++) {
      section ??= step.get(at).tofragment ?? null;
      at = step.get(at).to;
    }
    const p = pages.get(at);
    // t: article, q: Wikidata item, d: a disambiguation page, r: reached by redirect, f: only to a section
    known[`${lang}|${title}`] = !p || p.missing || p.invalid ? null : { t: at, q: p.pageprops?.wikibase_item ?? null, d: p.pageprops?.disambiguation !== undefined ? 1 : 0, r: at !== title ? 1 : 0, ...(section ? { f: section } : {}) };
  }
  writeJson("wd/wp-resolve.json", known);
  await sleep(PACE_MS);
}
console.log(`${Object.values(known).filter((r) => r?.q && !r.d).length} of ${Object.keys(known).length} titles lead to an article; ${batches.length} requests left`);

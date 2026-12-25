/**
 * Regression tests for defects found in review — each block reproduces one
 * concrete failure (it failed before its fix). Like the other suites these run
 * against the compiled output in `public/dist` with no dependencies: a fake
 * `NetBackend`, an in-memory `StorageBackend` behind the real `StorageFacade`.
 *
 * Run: `npm test` (built first).
 */
import { readFileSync } from "node:fs";

const B = "../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;

globalThis.__APP_STRINGS__ = {
  "en-US": JSON.parse(readFileSync(new URL("../public/lang/en-US.json", import.meta.url), "utf8")),
};
const { loadStrings } = await import(`${B}/lang/Strings.js`);
await loadStrings();
const { getConfig } = await import(`${B}/config/Config.js`);
const { StorageFacade } = await import(`${B}/platform/storage/StorageFacade.js`);
const { RateLimitGate } = await import(`${B}/platform/net/RateLimitGate.js`);
const { NetFacade } = await import(`${B}/platform/net/NetFacade.js`);
const { readCapped } = await import(`${B}/platform/net/FetchNetBackend.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { CooccurrenceStore } = await import(`${B}/topics/CooccurrenceStore.js`);
const { TopicHierarchy } = await import(`${B}/topics/TopicHierarchy.js`);
const { TagNormalizer } = await import(`${B}/topics/TagNormalizer.js`);

// ---- harness ---------------------------------------------------------------

let passed = 0;
const failures = [];
function check(name, cond, detail = "") {
  if (cond) passed++;
  else failures.push(name + (detail ? ` — ${detail}` : ""));
}
const cfg = getConfig();

/** In-memory storage with IndexedDB's rules: values are structured clones. */
function memBackend({ delay = 0 } = {}) {
  const m = new Map();
  const key = (t, k) => t + "\u0001" + k;
  const wait = () => (delay ? new Promise((r) => setTimeout(r, delay)) : Promise.resolve());
  return {
    async get(t, k) {
      await wait();
      const v = m.get(key(t, k));
      return v === undefined ? null : structuredClone(v);
    },
    async set(t, k, v) {
      const copy = structuredClone(v);
      await wait();
      m.set(key(t, k), copy);
    },
    async delete(t, k) {
      m.delete(key(t, k));
    },
    async list(t, prefix = "") {
      return [...m.keys()].filter((k) => k.startsWith(key(t, prefix))).map((k) => k.slice(t.length + 1));
    },
  };
}

// ---- topics: tags named like built-in object properties ------------------------

{
  // "#constructor" (or a page keyword) used to read Object.prototype.constructor
  // as an existing tree node; storing it threw and failed the whole refresh.
  const storage = new StorageFacade(memBackend());
  const topics = new TopicStore(storage);
  const co = new CooccurrenceStore(storage);
  const ids = new TagNormalizer().normalizeAll(["#constructor", "valueOf", "toString", "__proto__", "Politik"]);
  let error = null;
  try {
    await co.observe(ids);
    await co.flush();
    await topics.observeMany([ids]);
    await new TopicHierarchy(topics, co, cfg.topics).recompute();
  } catch (err) {
    error = err;
  }
  check("a #constructor tag doesn't break tagging", error === null, String(error));
  const { df } = await co.snapshot();
  check("every df is a number", Object.values(df).every((n) => typeof n === "number"), JSON.stringify(df));
  check("ordinary tags are unaffected", ids.includes("politik") && df.politik === 1);
}

// ---- topics: recompute walks co-occurring pairs only ---------------------------

{
  let seed = 11;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const storage = new StorageFacade(memBackend());
  const topics = new TopicStore(storage);
  const co = new CooccurrenceStore(storage);
  // Nested vocabularies, so real parent/child relations emerge.
  for (let i = 0; i < 400; i++) {
    const a = Math.floor(rand() * 4);
    const b = Math.floor(rand() * 4);
    const tags = [`root${a}`];
    if (rand() < 0.7) tags.push(`root${a}Mid${b}`);
    if (rand() < 0.4) tags.push(`root${a}Mid${b}Leaf${Math.floor(rand() * 3)}`);
    if (rand() < 0.3) tags.push(`noise${Math.floor(rand() * 20)}`);
    await co.observe(tags);
  }
  await co.flush();
  const tree = await new TopicHierarchy(topics, co, cfg.topics).recompute();
  // Reference: subsumption over every pair of the vocabulary (the definition).
  const { df, co: pairs } = await co.snapshot();
  const vocab = Object.keys(df).filter((t) => df[t] >= cfg.topics.MIN_TAG_DF);
  const subsumes = (a, c) => {
    const n = pairs[CooccurrenceStore.pairKeyFor(a, c)] ?? 0;
    return df[a] > df[c] && n / df[c] >= cfg.topics.SUBSUMPTION_MIN && n / df[c] > n / df[a];
  };
  const hasAny = new Set(vocab.filter((c) => vocab.some((a) => a !== c && subsumes(a, c))));
  check("the fixture has a real hierarchy", hasAny.size > 5, String(hasAny.size));
  check("exactly the subsumed topics get a parent", vocab.every((t) => (tree[t].parents.length === 1) === hasAny.has(t)));
  check("every chosen parent subsumes its child", vocab.every((t) => tree[t].parents.every((p) => subsumes(p, t))));
}

// ---- topics: an interest set while the tree is recomputed survives ---------------

{
  const storage = new StorageFacade(memBackend({ delay: 2 }));
  const topics = new TopicStore(storage);
  const co = new CooccurrenceStore(storage);
  for (let i = 0; i < 5; i++) await co.observe(["politik", "wahl"]);
  await co.flush();
  const hierarchy = new TopicHierarchy(topics, co, cfg.topics);
  let lost = 0;
  for (let i = 0; i < 12; i++) {
    const value = i % 2 ? 1 : -1;
    const run = hierarchy.recompute();
    await new Promise((r) => setTimeout(r, i)); // land at different points of the run
    await Promise.all([topics.setInterest("wahl", value), run]);
    if ((await topics.getInterest("wahl")) !== value) lost++;
  }
  check("setInterest during a recompute is never lost", lost === 0, `${lost} of 12 lost`);
}

// ---- rate-limit gate: reset formats and wrong clocks -----------------------------

{
  const now = Date.parse("2026-12-25T12:00:00Z");
  const { defaultBackoffMs, maxBackoffMs, minRemaining } = cfg.net.rateLimit;
  const closedFor = (headers, status = 429) => {
    const gate = new RateLimitGate(() => now);
    gate.observe("h", { status, headers });
    const until = gate.blockedUntil("h");
    return until ? until - now : 0;
  };
  const iso = (offsetMs) => new Date(now + offsetMs).toISOString();
  check("ISO reset", closedFor({ "x-ratelimit-reset": iso(120_000) }) === 120_000);
  check("delta-seconds reset (not the year 1960)", closedFor({ "x-ratelimit-reset": "60" }) === 60_000);
  check("epoch-seconds reset", closedFor({ "x-ratelimit-reset": String(now / 1000 + 90) }) === 90_000);
  check("epoch-milliseconds reset", closedFor({ "x-ratelimit-reset": String(now + 90_000) }) === 90_000);
  // Our clock an hour fast: the server's reset looks long past.
  check("429 with a reset in the past still pauses", closedFor({ "x-ratelimit-reset": iso(-3600_000) }) === defaultBackoffMs);
  check(
    "…until the real reset when the Date header shows the skew",
    closedFor({ date: new Date(now - 3600_000).toUTCString(), "x-ratelimit-reset": iso(-3600_000 + 200_000) }) === 200_000,
  );
  // Our clock a day slow: the reset looks a day away.
  check("a far-future reset closes for at most maxBackoffMs", closedFor({ "x-ratelimit-reset": iso(86_400_000) }) === maxBackoffMs);
  check(
    "…also for the low-remaining pause",
    closedFor({ "x-ratelimit-remaining": String(minRemaining), "x-ratelimit-reset": iso(86_400_000) }, 200) === maxBackoffMs,
  );
}

// ---- pages in other charsets, split anywhere -------------------------------------

{
  const latin1 = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
  const utf8 = (text) => new TextEncoder().encode(text);
  /** A response streaming `bytes` in chunks of `size`. */
  const page = (bytes, contentType, size) => {
    let at = 0;
    const body = new ReadableStream({
      pull(ctrl) {
        if (at >= bytes.length) return ctrl.close();
        ctrl.enqueue(bytes.slice(at, at + size));
        at += size;
      },
    });
    return new Response(body, { headers: contentType ? { "content-type": contentType } : {} });
  };
  const html = (meta, filler = 0) => `<html><head>${meta}<title>Müller grüßt Köln</title></head><body>${"x".repeat(filler)}Äpfel</body>`;
  const read = async (bytes, type, size, cap = 1 << 20, until) => readCapped(page(bytes, type, size), cap, until);
  const good = (text) => text.includes("Müller grüßt Köln") && !text.includes("\ufffd");

  check("charset from the Content-Type header", good(await read(latin1(html("")), "text/html; charset=ISO-8859-1", 7)));
  check("charset from <meta charset>", good(await read(latin1(html('<meta charset="windows-1252">')), "text/html", 7)));
  check(
    "charset from <meta http-equiv>",
    good(await read(latin1(html('<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-15">', 5000)), "text/html", 700)),
  );
  check("the header wins over a wrong <meta>", good(await read(utf8(html('<meta charset="iso-8859-1">')), "text/html; charset=utf-8", 5)));
  check("UTF-8 by default, multi-byte characters split across chunks", good(await read(utf8(html("", 3000)), "text/html", 1)));
  check("an unknown charset label falls back to UTF-8", good(await read(utf8(html("")), "text/html; charset=bogus", 100)));
  const capped = await read(utf8(html("", 5000)), "text/html", 500, 2000);
  check("the byte cap still holds", capped.length <= 2000 && good(capped));
  const early = await read(utf8(html("", 50_000)), "text/html", 2000, 1 << 20, (soFar) => soFar.includes("</head>"));
  check("the early stop still works", early.length < 5000 && good(early));
}

// ---- the scrape caps cover the download, not just the headers ----------------------

{
  let reading = 0;
  let maxReading = 0;
  const backend = {
    async request() {
      return {
        finalUrl: "", status: 200, ok: true, headers: {},
        async text() {
          maxReading = Math.max(maxReading, ++reading);
          await new Promise((r) => setTimeout(r, 5));
          reading--;
          return "{}";
        },
        json: async () => ({}),
      };
    },
  };
  const net = new NetFacade(backend, new StorageFacade(memBackend()), {
    apiConcurrency: 1, scrapeConcurrency: 3, scrapePerHost: 3, userAgent: "t", apiTimeoutMs: 1000, deadlineGraceMs: 10,
  });
  const bodies = await Promise.all(
    Array.from({ length: 12 }, (_, i) => net.scrape({ url: `https://h${i}.example/` }).then((r) => r.text())),
  );
  check("at most scrapeConcurrency pages download at once", maxReading === 3, `max ${maxReading}`);
  check("the page text is handed on", bodies.every((b) => b === "{}"));
}

// ---- report ----------------------------------------------------------------

if (failures.length) {
  console.error(`regression tests: ${failures.length} FAILED, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`regression tests: ${passed} checks passed`);

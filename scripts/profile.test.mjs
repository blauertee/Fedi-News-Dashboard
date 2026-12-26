/**
 * Profile export/import tests (roadmap 1E). Like the other suites these run
 * against the compiled output in `public/dist` (`npm test` builds first) with no
 * dependencies: storage is an in-memory `StorageBackend` behind the real
 * `StorageFacade`, filled through the real stores.
 *
 * Covered: export → fresh device → import restores the topic tree (affinities,
 * locks), blocked outlets, knobs and language unchanged, while the account-bound
 * feed source stays the importing device's; secrets, cache and the feed source
 * never appear in the file; every refusal (wrong app id, newer/invalid format,
 * oversize, unknown or account-bound key, malformed value, wrong revision only,
 * non-JSON) leaves the profile byte-for-byte untouched; entries in another
 * revision are skipped, reported and kept as they are on the device; hostile
 * values (timer overflows, non-hosts, cyclic trees, extra fields) are refused or
 * neutralised; a failing write leaves the old profile (the transaction itself is
 * checked against a real IndexedDB in scripts/dev/verify-profile.mjs); a page
 * that read the old profile can't write it back after an import or a wipe;
 * every PROFILE key in the source is registered for transfer; the app version
 * matches package.json.
 *
 * Run: `npm test` (built first).
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { fakeIndexedDB } from "./fakeidb.mjs";

const B = "../public/dist";
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;

const { getConfig, DEFAULT_CONFIG } = await import(`${B}/config/Config.js`);
const { StorageFacade, ProfileReplacedError } = await import(`${B}/platform/storage/StorageFacade.js`);
const { DevIndexedDBBackend } = await import(`${B}/platform/storage/DevIndexedDBBackend.js`);
const { SettingsStore } = await import(`${B}/app/SettingsStore.js`);
const { LocaleStore } = await import(`${B}/app/LocaleStore.js`);
const { BlockedOutletStore } = await import(`${B}/app/BlockedOutletStore.js`);
const { SavedStore } = await import(`${B}/app/SavedStore.js`);
const { AppearanceStore } = await import(`${B}/app/AppearanceStore.js`);
const { StorySteering } = await import(`${B}/app/StorySteering.js`);
const { DismissedStore } = await import(`${B}/app/DismissedStore.js`);
const { primarySources } = await import(`${B}/app/OutletListStore.js`);
const { StoryLanguageStore } = await import(`${B}/app/StoryLanguageStore.js`);
const { SetupStore } = await import(`${B}/startpage/SetupStore.js`);
const { StartPagePrefs } = await import(`${B}/startpage/StartPagePrefs.js`);
const { InterestLearner } = await import(`${B}/topics/InterestLearner.js`);
const { attempt } = await import(`${B}/util/attempt.js`);
const { TopicStore } = await import(`${B}/topics/TopicStore.js`);
const { CooccurrenceStore } = await import(`${B}/topics/CooccurrenceStore.js`);
const { TopicHierarchy } = await import(`${B}/topics/TopicHierarchy.js`);
const { APP_VERSION } = await import(`${B}/app/version.js`);
const keys = await import(`${B}/platform/storage/keys.js`);
const { ProfileTransfer, PROFILE_APP_ID, PROFILE_FORMAT_VERSION, ACCOUNT_BOUND_KEYS, knownProfileKeys } =
  await import(`${B}/app/ProfileTransfer.js`);

const root = join(fileURLToPath(import.meta.url), "..", "..");

// ---- harness ---------------------------------------------------------------

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)}`);
}

function memBackend() {
  const m = new Map();
  let full = false;
  return {
    m,
    diskFull(on) {
      full = on;
    },
    async get(t, k) {
      const v = m.get(t + "\u0001" + k);
      return v === undefined ? null : structuredClone(v);
    },
    async set(t, k, v) {
      if (full) throw new Error("disk full (simulated)");
      m.set(t + "\u0001" + k, structuredClone(v));
    },
    async delete(t, k) {
      m.delete(t + "\u0001" + k);
    },
    async replaceProfile(entries, keep) {
      if (full) throw new Error("disk full (simulated)");
      const kept = new Set(keep.map((k) => "PROFILE\u0001" + k));
      for (const k of [...m.keys()]) if (k.startsWith("PROFILE\u0001") && !kept.has(k)) m.delete(k);
      for (const [k, v] of entries) m.set("PROFILE\u0001" + k, structuredClone(v));
    },
    async list(t, prefix = "") {
      return [...m.keys()]
        .filter((k) => k.startsWith(t + "\u0001" + prefix))
        .map((k) => k.slice(t.length + 1));
    },
  };
}

/** Raw copy of one tier (revision wrappers included). */
async function rawTier(backend, tier) {
  const out = {};
  for (const k of await backend.list(tier)) out[k] = await backend.get(tier, k);
  return out;
}

/** A device whose profile has been used for a while, plus a session and a cache. */
async function seededDevice() {
  const backend = memBackend();
  const storage = new StorageFacade(backend);
  const topics = new TopicStore(storage);
  await topics.setInterest("tech", 0.7);
  await topics.setLocked("tech", true);
  await topics.setInterest("sports", -0.5);
  const blocked = new BlockedOutletStore(storage);
  await blocked.block("tabloid.example");
  await blocked.block("spam.example");
  const settings = new SettingsStore(storage);
  await settings.load();
  await settings.setMinTimeWindowMs(12 * 3600_000);
  await settings.setRefreshIntervalMs(0);
  await settings.setBackgroundRefresh(false);
  await settings.setFeedSource({ kind: "list", listId: "4242" });
  await new LocaleStore(storage).save("de-DE");
  await new SavedStore(storage).add({ url: "https://news.example/a", title: "Kept", outlet: "News", publishedAt: "2026-12-24T10:00:00.000Z" }, 1000);
  await new AppearanceStore(storage).save({ textSize: "xlarge", theme: "dark" });
  // Things that must never leave the device.
  await storage.set("SECRET", keys.ACCESS_TOKEN.key, "tok-SECRET-123", keys.ACCESS_TOKEN.rev);
  await storage.set("SECRET", "instance", "inst.example", 1);
  await storage.set("SECRET", "creds:inst.example", { clientId: "cid", clientSecret: "csecret-XYZ" }, 1);
  await storage.set("CACHE", "wall:items", [{ url: "https://cached.example/story" }], 1);
  return { backend, storage };
}

/** What the stores read back (the user-visible profile). */
async function readProfile(storage) {
  const settings = new SettingsStore(storage);
  await settings.load();
  return {
    tree: await new TopicStore(storage).getTree(),
    blocked: [...(await new BlockedOutletStore(storage).getBlocked())].sort(),
    feed: settings.feedKnobs,
    progressive: settings.progressiveKnobs,
    source: settings.feedSource,
    background: settings.backgroundRefresh,
    locale: await new LocaleStore(storage).load(),
    saved: await new SavedStore(storage).list(),
    appearance: await new AppearanceStore(storage).load(),
  };
}

// ---- export → fresh device → import ----------------------------------------

{
  const { backend, storage } = await seededDevice();
  const before = await readProfile(storage);
  const { fileName, text } = await new ProfileTransfer(storage).exportFile(new Date("2026-12-25T10:00:00Z"));
  const file = JSON.parse(text);

  check("file name carries the export date", fileName === "fedi-news-settings-2026-12-25.json", fileName);
  check("envelope: app id", file.app === PROFILE_APP_ID);
  check("envelope: format version", file.format === PROFILE_FORMAT_VERSION);
  check("envelope: export date", file.exportedAt === "2026-12-25T10:00:00.000Z");
  check("envelope: app version", file.appVersion === APP_VERSION);
  check(
    "entries: exactly the portable keys",
    isDeepStrictEqual(Object.keys(file.entries).sort(), ["appearance", "backgroundRefresh", "blockedOutlets", "feedKnobs", "progressiveKnobs", "savedStories", "topics:tree", "uiLocale"]),
    Object.keys(file.entries),
  );
  check("entries carry their revision", file.entries["topics:tree"].rev === keys.TOPIC_TREE.rev);
  for (const needle of ["tok-SECRET-123", "csecret-XYZ", "clientSecret", "accessToken", "cached.example", "wall:items", "inst.example", "4242", "feedSource"]) {
    check(`export never contains ${needle}`, !text.includes(needle));
  }

  // Wiping this device and loading the file back restores everything.
  await storage.wipeProfile();
  check("wipe emptied the profile", (await storage.list("PROFILE")).length === 0);
  check("…all it leaves is the new epoch", (await backend.list("PROFILE")).join() === keys.PROFILE_EPOCH.key);
  const r = new ProfileTransfer(storage).parse(text);
  check("own export parses", r.ok, r.problem);
  check("plan lists the parts", isDeepStrictEqual(r.plan?.parts, ["interests", "blockedSites", "saved", "settings", "language"]), r.plan?.parts);
  check("plan counts the blocked outlets", r.plan?.blockedCount === 2);
  check("plan skips nothing", r.plan?.skipped.length === 0);
  await new ProfileTransfer(storage).apply(r.plan);
  const after = await readProfile(storage);
  check("round trip restores the topic tree (affinity + locks)", isDeepStrictEqual(after.tree, before.tree));
  check("tech affinity + lock survived", after.tree.tech?.interest === 0.7 && after.tree.tech?.locked === true);
  check("round trip restores blocked outlets", isDeepStrictEqual(after.blocked, before.blocked));
  check("round trip restores feed knobs", isDeepStrictEqual(after.feed, before.feed));
  check("round trip restores progressive knobs", isDeepStrictEqual(after.progressive, before.progressive));
  check("round trip restores the language", after.locale === "de-DE");
  check("round trip restores the background switch", after.background === false);
  check("round trip restores the saved stories and the look", isDeepStrictEqual(after.saved, before.saved) && after.saved.length === 1 && isDeepStrictEqual(after.appearance, { textSize: "xlarge", theme: "dark" }));
  check("secrets untouched by the import", (await storage.peek("SECRET", keys.ACCESS_TOKEN.key)) === "tok-SECRET-123");

  // A new PC signed in to another account: its feed source (a list of *that*
  // account) is kept, its old settings are replaced, defaults fill the rest.
  const other = memBackend();
  const otherStorage = new StorageFacade(other);
  const otherSettings = new SettingsStore(otherStorage);
  await otherSettings.load();
  await otherSettings.setFeedSource({ kind: "list", listId: "other-account-7" });
  await otherSettings.setRefreshIntervalMs(60_000);
  await new BlockedOutletStore(otherStorage).block("only-here.example");
  const r2 = new ProfileTransfer(otherStorage).parse(text);
  await new ProfileTransfer(otherStorage).apply(r2.plan);
  const moved = await readProfile(otherStorage);
  check("new device: tree imported", isDeepStrictEqual(moved.tree, before.tree));
  check("new device: blocked list replaced, not merged", isDeepStrictEqual(moved.blocked, before.blocked));
  check("new device: knobs imported", isDeepStrictEqual(moved.progressive, before.progressive) && isDeepStrictEqual(moved.feed, before.feed));
  check("new device: language imported", moved.locale === "de-DE");
  check(
    "new device: account-bound feed source kept",
    isDeepStrictEqual(moved.source, { kind: "list", listId: "other-account-7" }),
    moved.source,
  );

  // A file with only some parts: the rest goes back to defaults.
  const partial = { ...file, entries: { blockedOutlets: file.entries.blockedOutlets } };
  const third = new StorageFacade(memBackend());
  await new LocaleStore(third).save("en-US");
  const r3 = new ProfileTransfer(third).parse(JSON.stringify(partial));
  check("partial file parses", r3.ok && isDeepStrictEqual(r3.plan.parts, ["blockedSites"]));
  await new ProfileTransfer(third).apply(r3.plan);
  check("parts missing from the file reset to defaults", (await new LocaleStore(third).load()) === "auto");
}

// ---- stale revisions are not exported ---------------------------------------

{
  const backend = memBackend();
  const storage = new StorageFacade(backend);
  await storage.set("PROFILE", keys.TOPIC_TREE.key, { old: true }, keys.TOPIC_TREE.rev - 1);
  await storage.set("PROFILE", keys.BLOCKED_OUTLETS.key, ["a.example"], keys.BLOCKED_OUTLETS.rev);
  await backend.set("PROFILE", "legacyUnwrapped", { x: 1 });
  const file = JSON.parse((await new ProfileTransfer(storage).exportFile()).text);
  check("stale-revision entry left out of the export", !("topics:tree" in file.entries));
  check("unwrapped/unknown key left out of the export", !("legacyUnwrapped" in file.entries));
  check("current entry exported", isDeepStrictEqual(file.entries.blockedOutlets, { rev: keys.BLOCKED_OUTLETS.rev, value: ["a.example"] }));
}

// ---- refusals leave the profile untouched ----------------------------------

{
  const { backend, storage } = await seededDevice();
  const good = JSON.parse((await new ProfileTransfer(storage).exportFile()).text);
  // Give the device a different profile than the file, so any write would show.
  await new BlockedOutletStore(storage).block("device-only.example");
  const snapshot = await rawTier(backend, "PROFILE");
  const transfer = new ProfileTransfer(storage);
  const tree = good.entries["topics:tree"];
  const withEntries = (entries) => JSON.stringify({ ...good, entries });
  const big = getConfig().profileTransfer.maxFileBytes;

  const cases = [
    ["non-JSON", "this is { not json", "notJson"],
    ["empty file", "", "notJson"],
    ["JSON array", "[1,2,3]", "notProfile"],
    ["JSON null", "null", "notProfile"],
    ["wrong app id", JSON.stringify({ ...good, app: "some-other-app" }), "notProfile"],
    ["missing app id", JSON.stringify({ ...good, app: undefined }), "notProfile"],
    ["future format version", JSON.stringify({ ...good, format: PROFILE_FORMAT_VERSION + 1 }), "newerFormat"],
    ["format 0", JSON.stringify({ ...good, format: 0 }), "notProfile"],
    ["format as string", JSON.stringify({ ...good, format: "1" }), "notProfile"],
    ["fractional format", JSON.stringify({ ...good, format: 1.5 }), "notProfile"],
    ["oversize", JSON.stringify({ ...good, padding: "x".repeat(big) }), "tooLarge"],
    ["unknown key", withEntries({ ...good.entries, somethingElse: { rev: 1, value: 1 } }), "damaged"],
    ["secret key smuggled in", withEntries({ ...good.entries, accessToken: { rev: 1, value: "evil" } }), "damaged"],
    ["account-bound key", withEntries({ ...good.entries, feedSource: { rev: 1, value: { kind: "list", listId: "x" } } }), "damaged"],
    ["__proto__ key", `{"app":"${PROFILE_APP_ID}","format":1,"exportedAt":"${good.exportedAt}","appVersion":"x","entries":{"__proto__":{"rev":1,"value":{}}}}`, "damaged"],
    ["entries missing", JSON.stringify({ ...good, entries: undefined }), "damaged"],
    ["entries as array", JSON.stringify({ ...good, entries: [] }), "damaged"],
    ["no entries at all", withEntries({}), "damaged"],
    ["bad export date", JSON.stringify({ ...good, exportedAt: "yesterday-ish" }), "damaged"],
    ["entry without value", withEntries({ ...good.entries, blockedOutlets: { rev: 1 } }), "damaged"],
    ["entry rev not a number", withEntries({ ...good.entries, blockedOutlets: { rev: "1", value: [] } }), "damaged"],
    ["affinity out of range", withEntries({ ...good.entries, "topics:tree": { ...tree, value: { tech: { ...tree.value.tech, interest: 5 } } } }), "damaged"],
    ["tree node id mismatch", withEntries({ ...good.entries, "topics:tree": { ...tree, value: { tech: { ...tree.value.tech, id: "sports" } } } }), "damaged"],
    ["tree as array", withEntries({ ...good.entries, "topics:tree": { ...tree, value: [] } }), "damaged"],
    ["blocked list with a number", withEntries({ ...good.entries, blockedOutlets: { rev: 1, value: ["a.example", 7] } }), "damaged"],
    ["unknown feed knob", withEntries({ ...good.entries, feedKnobs: { rev: 1, value: { EVIL: 1 } } }), "damaged"],
    ["refresh interval below the clamp", withEntries({ ...good.entries, progressiveKnobs: { rev: 2, value: { REFRESH_INTERVAL_MS: 5 } } }), "damaged"],
    ["topic id that is an object built-in", withEntries({ ...good.entries, "topics:tree": { ...tree, value: { constructor: { ...tree.value.tech, id: "constructor" } } } }), "damaged"],
    ["background switch as a string", withEntries({ ...good.entries, backgroundRefresh: { rev: 1, value: "yes" } }), "damaged"],
    ["unknown text size", withEntries({ ...good.entries, appearance: { rev: 1, value: { textSize: "9000px", theme: "auto" } } }), "damaged"],
    ...[
      { url: "javascript:alert(1)" }, { url: "https://news.example/" + "x".repeat(5000) }, { title: "" }, { title: 5 }, { publishedAt: "soon" }, { savedAt: "x" }, { onclick: "x" },
    ].map((over) => [`saved story with ${JSON.stringify(over).slice(0, 40)}`, withEntries({ ...good.entries, savedStories: { rev: 1, value: [{ url: "https://news.example/a", title: "T", outlet: "O", publishedAt: "2026-12-24T10:00:00.000Z", savedAt: 1, ...over }] } }), "damaged"]),
    ["too many saved stories", withEntries({ ...good.entries, savedStories: { rev: 1, value: Array.from({ length: 5000 }, (_, i) => ({ url: `https://news.example/${i}`, title: "T", outlet: "O", publishedAt: "2026-12-24T10:00:00.000Z", savedAt: 1 })) } }), "damaged"],
    ["unsupported language", withEntries({ ...good.entries, uiLocale: { rev: 1, value: "xx-XX" } }), "damaged"],
    ["refresh interval no timer can take", withEntries({ ...good.entries, progressiveKnobs: { rev: 2, value: { REFRESH_INTERVAL_MS: 1e300 } } }), "damaged"],
    ["number overflowing to Infinity", withEntries({ ...good.entries, feedKnobs: { rev: 1, value: { MIN_TIME_WINDOW_MS: 0 } } }).replace('"MIN_TIME_WINDOW_MS":0', '"MIN_TIME_WINDOW_MS":1e999'), "damaged"],
    ["negative time span", withEntries({ ...good.entries, feedKnobs: { rev: 1, value: { MIN_TIME_WINDOW_MS: -1 } } }), "damaged"],
    ["negative topic frequency", withEntries({ ...good.entries, "topics:tree": { ...tree, value: { tech: { ...tree.value.tech, df: -3 } } } }), "damaged"],
    ...["https://a.example/x", "a.example/path", "A.example", "a.example:8080", "user@a.example", "a b", "<img src=x onerror=alert(1)>", ""].map((d) => [
      `blocked entry that is no host name: ${JSON.stringify(d)}`,
      withEntries({ ...good.entries, blockedOutlets: { rev: 1, value: ["a.example", d] } }),
      "damaged",
    ]),
    ["values nested 100,000 deep", withEntries({ ...good.entries, uiLocale: { rev: 1, value: 0 } }).replace('"value":0', `"value":${"[".repeat(1e5)}${"]".repeat(1e5)}`), "damaged"],
    ["only wrong revisions", withEntries({ "topics:tree": { ...tree, rev: tree.rev + 1 }, uiLocale: { rev: 99, value: "de-DE" } }), "nothingUsable"],
  ];
  for (const [name, text, problem] of cases) {
    const r = transfer.parse(text);
    check(`refused: ${name}`, !r.ok && r.problem === problem, r.ok ? "accepted" : r.problem);
    check(`refused: ${name} — profile untouched`, isDeepStrictEqual(await rawTier(backend, "PROFILE"), snapshot));
  }

  // "#prototype" is an ordinary topic (only names every object has are not):
  // a tree the app itself built must load again.
  const proto = transfer.parse(withEntries({ ...good.entries, "topics:tree": { ...tree, value: { ...tree.value, prototype: { ...tree.value.tech, id: "prototype" } } } }));
  check("a topic called 'prototype' loads", proto.ok, proto.problem);

  // A wrong revision on one entry: skipped and reported, the rest still loads.
  const mixed = transfer.parse(withEntries({ ...good.entries, "topics:tree": { ...tree, rev: tree.rev + 1 } }));
  check("wrong revision on one entry: file still accepted", mixed.ok);
  check("wrong revision: entry skipped", mixed.ok && !mixed.plan.entries.has("topics:tree"));
  check("wrong revision: reported as skipped", mixed.ok && isDeepStrictEqual(mixed.plan.skipped, ["interests"]), mixed.plan?.skipped);
  check("wrong revision: the rest is planned", mixed.ok && isDeepStrictEqual(mixed.plan.parts, ["blockedSites", "saved", "settings", "language"]));
  check("parsing alone wrote nothing", isDeepStrictEqual(await rawTier(backend, "PROFILE"), snapshot));

  // …and loading it must not cost the interests this device has.
  await transfer.apply(mixed.plan);
  const kept = await rawTier(backend, "PROFILE");
  check("wrong revision: the device's own interests are kept", isDeepStrictEqual(kept["topics:tree"], snapshot["topics:tree"]));
  check("wrong revision: the usable parts are replaced", isDeepStrictEqual(kept.blockedOutlets, good.entries.blockedOutlets));

  // Exactly at the size cap (in bytes) is fine, one byte more is not.
  const base = JSON.stringify({ ...good, padding: "" });
  const fill = "x".repeat(big - Buffer.byteLength(base));
  check("a file of exactly the size cap is accepted", transfer.parse(JSON.stringify({ ...good, padding: fill })).ok);
  check("one byte over the cap is refused", transfer.parse(JSON.stringify({ ...good, padding: fill + "x" })).problem === "tooLarge");

  // The last of two equal keys is what JSON.parse yields, and what is checked.
  const twice = `{"app":"${PROFILE_APP_ID}","format":1,"exportedAt":"${good.exportedAt}","appVersion":"x","entries":{"blockedOutlets":{"rev":1,"value":["fine.example"]},"blockedOutlets":{"rev":1,"value":[7]}}}`;
  check("duplicate key: the value that counts is the one checked", transfer.parse(twice).problem === "damaged");

  // Repeated hosts are stored (and counted) once.
  const repeated = transfer.parse(withEntries({ blockedOutlets: { rev: 1, value: ["a.example", "a.example", "xn--bcher-kva.example", "[::1]"] } }));
  check("repeated hidden websites count once", repeated.ok && repeated.plan.blockedCount === 3, repeated.plan?.blockedCount);
}

// ---- topic trees are rebuilt from known fields, broken links dropped ---------

{
  const transfer = new ProfileTransfer(new StorageFacade(memBackend()));
  const node = (id, parents = [], children = [], more = {}) => ({ id, label: id, parents, children, df: 2, interest: 0.5, locked: false, ...more });
  const load = (nodes) => {
    const value = Object.fromEntries(nodes.map((n) => [n.id, n]));
    const r = transfer.parse(JSON.stringify({ app: PROFILE_APP_ID, format: 1, exportedAt: new Date().toISOString(), appVersion: "x", entries: { "topics:tree": { rev: keys.TOPIC_TREE.rev, value } } }));
    return r.ok ? r.plan.entries.get("topics:tree").value : r.problem;
  };
  const flat = (nodes) => Object.fromEntries(nodes.map((n) => [n.id, node(n.id)]));

  const forest = [node("a", [], ["b", "c"]), node("b", ["a"], ["d"]), node("c", ["a"]), node("d", ["b"])];
  check("a proper tree keeps its links", isDeepStrictEqual(load(forest), Object.fromEntries(forest.map((n) => [n.id, n]))));

  // …and so does what the app itself builds: a tree with real links (from a dictionary of three topics).
  globalThis.__APP_TOPICS__ = ["sports\t349\ts\t\tSports", "football\t2736\ts\tsports\tFootball", "bundesliga\t82595\ts\tfootball\tBundesliga"].join("\n");
  const real = new StorageFacade(memBackend());
  const topics = new TopicStore(real);
  const counts = new CooccurrenceStore(real);
  for (let i = 0; i < 40; i++) {
    const item = ["sports", ...(i % 2 ? ["football", ...(i % 4 === 1 ? ["bundesliga"] : [])] : [])];
    await counts.observe(item);
  }
  await new TopicHierarchy(topics, counts, getConfig().topics).recompute();
  const built = await topics.getTree();
  check("the app's own hierarchy has levels", built.bundesliga?.parents[0] === "football" && built.football?.parents[0] === "sports", built.bundesliga?.parents);
  check("the app's own hierarchy keeps its links", isDeepStrictEqual(load(Object.values(built)), built));

  const last = getConfig().profileTransfer.maxTopicDepth;
  const chain = Array.from({ length: last + 1 }, (_, i) => node(`t${i}`, i > 0 ? [`t${i - 1}`] : [], i < last ? [`t${i + 1}`] : []));
  const broken = {
    "a circle": [node("a", ["b"], ["b"]), node("b", ["a"], ["a"])],
    "its own parent": [node("a", ["a"], ["a"])],
    "a missing parent": [node("a", ["gone"])],
    "a missing child": [node("a", [], ["gone"])],
    "a built-in as child": [node("a", [], ["toString"])],
    "a child listed twice": [node("a", [], ["b", "b"]), node("b", ["a"])],
    "two parents": [node("a", [], ["c"]), node("b", [], ["c"]), node("c", ["a", "b"])],
    "a parent that doesn't list it": [node("a"), node("b", ["a"])],
    "too many levels": chain,
  };
  for (const [name, nodes] of Object.entries(broken)) {
    check(`tree with ${name}: links dropped, affinities kept`, isDeepStrictEqual(load(nodes), flat(nodes)), load(nodes));
  }
  check("unknown node fields are not stored", isDeepStrictEqual(load([node("a", [], [], { evil: [[[]]], __html: "x" })]), flat([node("a")])));
}

// ---- file name: the user's own day ------------------------------------------

{
  const local = new Date(2026, 0, 5, 0, 30); // half past midnight, whatever the time zone
  const { fileName } = await new ProfileTransfer(new StorageFacade(memBackend())).exportFile(local);
  check("file name has the local date", fileName === "fedi-news-settings-2026-01-05.json", fileName);
}

// ---- a failing write leaves the previous profile ----------------------------

{
  const { backend, storage } = await seededDevice();
  const text = (await new ProfileTransfer(storage).exportFile()).text;
  await new BlockedOutletStore(storage).block("device-only.example");
  const snapshot = await rawTier(backend, "PROFILE");
  const r = new ProfileTransfer(storage).parse(text);
  backend.diskFull(true);
  let threw = false;
  try {
    await new ProfileTransfer(storage).apply(r.plan);
  } catch {
    threw = true;
  }
  backend.diskFull(false);
  check("write failure is reported", threw);
  check("write failure: previous profile still there exactly", isDeepStrictEqual(await rawTier(backend, "PROFILE"), snapshot));
}

// ---- late writes never bring the old profile back -----------------------------
// Two pages over one (fake) IndexedDB with the real backend: the check has to
// happen inside the write's transaction, which a plain map can't show.

{
  globalThis.indexedDB = fakeIndexedDB();
  const stored = () => {
    const all = globalThis.indexedDB.dump("fedi-news-dashboard");
    return Object.fromEntries(Object.entries(all).filter(([k]) => k !== `PROFILE:${keys.PROFILE_EPOCH.key}`));
  };
  /** A page as the app has it: one facade, stores that live as long as the page. */
  const page = async () => {
    const storage = new StorageFacade(new DevIndexedDBBackend());
    const p = { storage, topics: new TopicStore(storage), settings: new SettingsStore(storage), blocked: new BlockedOutletStore(storage), reloads: 0 };
    storage.onProfileReplaced(() => p.reloads++);
    await p.settings.load();
    await p.topics.getTree();
    return p;
  };
  const refused = (promise) => promise.then(() => false, (err) => err instanceof ProfileReplacedError);

  const first = await page();
  await first.topics.setInterest("tech", 0.9);
  await first.settings.setMinTimeWindowMs(6 * 3600_000);
  await first.settings.setFeedSource({ kind: "list", listId: "4" });
  const { text } = await new ProfileTransfer(first.storage).exportFile();
  await first.topics.setInterest("tech", -0.8);
  await first.topics.setInterest("gossip", 0.4);
  await first.settings.setMinTimeWindowMs(3600_000);

  // The other tab reads the old topics before the import and writes after it.
  const other = await page();
  const transfer = new ProfileTransfer(first.storage);
  const { plan } = transfer.parse(text);
  const learning = other.topics.updateInterests(["tech", "gossip"], (a) => a - 0.1);
  await Promise.all([transfer.apply(plan), learning.catch(() => undefined)]);
  const imported = () => {
    const now = stored();
    return now["PROFILE:topics:tree"].value.tech.interest === 0.9 && !("gossip" in now["PROFILE:topics:tree"].value) && now["PROFILE:feedKnobs"].value.MIN_TIME_WINDOW_MS === 6 * 3600_000;
  };
  check("import while another tab learns: the file's topics stand", imported(), stored());
  check("another tab's later learning is refused", await refused(other.topics.setInterest("tech", -1)));
  check("…its other settings too", (await refused(other.blocked.block("late.example"))) && (await refused(other.settings.setRefreshIntervalMs(0))));
  {
    // What the front page stores on the side: refused like the rest, and no harm to the click.
    const story = { url: "https://late.example/1", title: "Late", outlet: "Late", outletDomain: "late.example", publishedAt: new Date().toISOString(), topics: ["tech"] };
    const steering = new StorySteering({
      learner: new InterestLearner(other.topics, new CooccurrenceStore(other.storage)),
      blockedOutlets: other.blocked,
      dismissedStories: new DismissedStore(other.storage),
      onDismissed: () => undefined,
    });
    const prefs = new StartPagePrefs(other.storage);
    const setup = new SetupStore(other.storage);
    const writers = {
      "a saved story": () => new SavedStore(other.storage).add(story),
      "a setup step": () => setup.mark("town"),
      "the setup being open": () => setup.setRunning(true),
      "the text size": () => new AppearanceStore(other.storage).save({ textSize: "large", theme: "auto" }),
      "simple mode": () => prefs.setSimpleMode(true),
      "the helper's name": () => prefs.setHelperName("Kim"),
      "the languages of stories": () => new StoryLanguageStore(other.storage).save(["de"]),
      "the main sources": () => primarySources(other.storage).add("late.example"),
      "more like this": () => steering.more(story),
      "nothing more from": () => steering.block(story),
    };
    for (const [what, write] of Object.entries(writers)) {
      check(`…${what} too`, await refused(write()));
      check(`…${what}: the page's attempt() takes it calmly`, (await attempt("store it", write())) === undefined);
    }
    check("…none of it is stored", !/late\.example|Kim/.test(JSON.stringify(Object.entries(stored()).filter(([k]) => k.startsWith("PROFILE:")))));
  }
  check("…and it is told to reload", other.reloads > 0);
  const clicks = other.reloads;
  check("a setting changed in the importing tab before it reloads is refused", await refused(first.settings.setMinTimeWindowMs(12 * 3600_000)));
  check("…without cutting its message short with a reload", first.reloads === 0);
  check("nothing of the old profile came back", imported() && !("PROFILE:blockedOutlets" in stored()), stored());
  check("the account's feed source stayed", stored()["PROFILE:feedSource"].value.listId === "4");
  check("CACHE is no part of it", await other.storage.set("CACHE", "wall", [], 1).then(() => true, () => false));

  // Reloaded, everything works again; so does the background after renewing.
  const reloaded = await page();
  await reloaded.topics.setInterest("tech", 0.5);
  check("a reloaded tab writes again", stored()["PROFILE:topics:tree"].value.tech.interest === 0.5 && reloaded.reloads === 0);
  other.storage.renewProfile();
  await other.topics.setInterest("tech", 0.6);
  check("a page that lives on writes again once it has started over", stored()["PROFILE:topics:tree"].value.tech.interest === 0.6 && other.reloads === clicks);

  // An entry in another revision is cleared on read — not by a page of the old profile, though.
  const stale = await page();
  await new ProfileTransfer(reloaded.storage).apply(plan);
  check("a page of the old profile reads an unknown revision as missing and leaves it", (await stale.storage.get("PROFILE", "feedKnobs", 99)) === null && "PROFILE:feedKnobs" in stored());

  // Signing out with "delete everything".
  const leaving = await page();
  const bystander = await page();
  const late = bystander.topics.setInterest("politics", -1).catch(() => undefined);
  await Promise.all([leaving.storage.wipeProfile(), late]);
  check("wiped: a learning write on its way doesn't bring topics back", Object.keys(stored()).every((k) => !k.startsWith("PROFILE:")), stored());
  check("wiped: nor does a later one", (await refused(bystander.topics.setInterest("politics", 1))) && (await refused(leaving.settings.setBackgroundRefresh(false))) && Object.keys(stored()).every((k) => !k.startsWith("PROFILE:")));
  check("wiping leaves the other tiers alone", "CACHE:wall" in stored());

  // A failed import changes nothing, and the page goes on working.
  const same = await page();
  await same.topics.setInterest("tech", 0.1);
  const before = JSON.stringify(stored());
  const broken = { ...plan, entries: new Map([...plan.entries, ["feedKnobs", { rev: 1, value: { bad: () => 1 } }]]) };
  check("an import that can't be stored fails", await new ProfileTransfer(same.storage).apply(broken).then(() => false, () => true));
  check("…leaves everything as it was", JSON.stringify(stored()) === before);
  await same.topics.setInterest("tech", 0.2);
  check("…and the page can still write", stored()["PROFILE:topics:tree"].value.tech.interest === 0.2);
  delete globalThis.indexedDB;
}

// ---- registry + version ------------------------------------------------------

{
  // Every module that touches the PROFILE tier must be one whose keys are
  // registered in keys.ts + ProfileTransfer's table — a new one fails here.
  const exempt = new Set(["src/platform/storage/StorageFacade.ts", "src/platform/storage/StorageBackend.ts", "src/platform/storage/ExtensionBackend.ts", "src/platform/storage/AndroidBackend.ts", "src/platform/storage/DevIndexedDBBackend.ts", "src/util/debug.ts"]);
  const expected = ["src/app/AppearanceStore.ts", "src/app/BlockedOutletStore.ts", "src/app/ExplainSwitch.ts", "src/app/LocaleStore.ts", "src/app/OutletListStore.ts", "src/app/SavedStore.ts", "src/app/SettingsStore.ts", "src/app/SharedPostsStore.ts", "src/app/StoryLanguageStore.ts", "src/hashtags/HashtagStore.ts", "src/region/RegionService.ts", "src/startpage/SetupStore.ts", "src/startpage/StartPagePrefs.ts", "src/topics/TopicSplitStore.ts", "src/topics/TopicStore.ts"];
  const users = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith(".ts")) {
        const rel = relative(root, p);
        if (!exempt.has(rel) && readFileSync(p, "utf8").includes('"PROFILE"')) users.push(rel);
      }
    }
  };
  walk(join(root, "src"));
  check(
    "PROFILE is used only by stores whose keys are registered for transfer (add new keys to keys.ts + ProfileTransfer)",
    isDeepStrictEqual(users.sort(), expected),
    users,
  );
  // And the stores write nothing beyond the registry.
  const { backend } = await seededDevice();
  const written = await backend.list("PROFILE");
  const known = knownProfileKeys();
  check("every key the stores write is known to the transfer", written.every((k) => known.includes(k)), written);
  const registered = Object.values(keys).filter((k) => k.key && k !== keys.ACCESS_TOKEN).map((k) => k.key);
  check("every PROFILE key in keys.ts is known to the transfer", isDeepStrictEqual(registered.sort(), [...known].sort()), registered);
  check("feed source is account-bound", ACCOUNT_BOUND_KEYS.includes(keys.FEED_SOURCE.key));

  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  check("APP_VERSION matches package.json", APP_VERSION === pkg.version, { APP_VERSION, pkg: pkg.version });
  const json = JSON.parse(readFileSync(join(root, "public/config.json"), "utf8"));
  check("config.json profileTransfer matches DEFAULT_CONFIG", isDeepStrictEqual(json.profileTransfer, DEFAULT_CONFIG.profileTransfer));
}

// ---- report -----------------------------------------------------------------

if (failures.length) {
  console.error(`profile: ${failures.length} failed, ${passed} passed`);
  for (const f of failures) console.error("  ✗ " + f);
  process.exit(1);
}
console.log(`profile: all ${passed} checks passed`);

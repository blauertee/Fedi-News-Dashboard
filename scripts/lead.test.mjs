/**
 * What leads a page, and what stands large in a section (docs/SCORING.md §7), on made-up follow
 * lists: how many newsrooms report a story decides, from two on; else the order of importance, and
 * never what is newest. Then what an article is if not a report (`StoryFlagger`, on labelled
 * public headlines). Runs in Node against public/dist (`npm test` builds first).
 */
import { readFileSync } from "node:fs";
import { isDeepStrictEqual as same } from "node:util";

process.env.TZ = "Europe/Berlin";
const B = "../public/dist";
const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
const configFile = read("public/config.json");
globalThis.__APP_CONFIG__ = structuredClone(configFile);
const { log } = await import(`${B}/util/log.js`);
log.settings.minLevel = 6;
const { loadConfig, getConfig, DEFAULT_CONFIG } = await import(`${B}/config/Config.js`);
await loadConfig();
const E = await import(`${B}/ui/editionLogic.js`);
const { flagStory } = await import(`${B}/pipeline/stages/StoryFlagger.js`);

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) passed++;
  else failures.push(detail === undefined ? name : `${name} — ${JSON.stringify(detail)?.slice(0, 500)}`);
}

const HOUR = 3_600_000;
const NOW = new Date(2026, 11, 22, 18, 0).getTime();
const K = getConfig().ui.edition;
const item = (id, { ageH = 1, ...rest } = {}) => {
  const outletDomain = rest.outletDomain ?? `o${id}.example`;
  return {
    canonicalUrl: `https://${outletDomain}/${id}`, postUrl: null, sharers: { [`s${id}`]: { favourites: 0, reblogs: 0, at: 0, acct: `o@${outletDomain}` } },
    sourcePostCreatedAt: new Date(NOW - ageH * HOUR).toISOString(), kind: "article", title: `Title ${id}`, description: "", lang: "de",
    imageUrl: "https://i.example/p.jpg", outletDomain, tags: [], topics: [], engagement: { favourites: 0, reblogs: 0 },
    popularity: 0.5, score: 0.5, interestSignal: 0, gatingTopic: null, read: false, section: "world", ...rest,
  };
};
/** An event as `n` newsrooms report it. */
const event = (id, n, over = {}) => Array.from({ length: n }, (_, i) => item(`${id}-${i}`, over));
const together = (...events) => ({ cluster: () => events.map(([lead, ...rest]) => ({ leadUrl: lead.canonicalUrl, memberUrls: rest.map((m) => m.canonicalUrl) })) });
const compose = (pool, ctx = {}, trace) => E.compose(pool, null, { now: NOW, ...ctx }, trace);
const id = (url) => url?.split("/").pop() ?? null;
const leadOf = (edition) => id(edition.lead);
const sectionOf = (edition, section) => edition.blocks.find((b) => b.section === section);
const byImportance = (pool, ctx = {}) => [...pool].sort((a, b) => E.importance([b], { now: NOW, ...ctx }) - E.importance([a], { now: NOW, ...ctx })).map((i) => id(i.canonicalUrl));

// ---- the start view ------------------------------------------------------------------------------------------

// Many newsrooms followed: the event of the day is reported by several.
{
  const big = event("big", 4, { popularity: 0.1, ageH: 7.5 });
  const two = event("two", 2, { popularity: 0.9, ageH: 0.5 });
  const alone = [item("hit", { popularity: 0.99, ageH: 0.1 }), item("other", { ageH: 2 })];
  const pool = [...big, ...two, ...alone];
  check("a national list: what most newsrooms report leads, however old and unloved", leadOf(compose(pool, together(big, two))) === "big-0");
  check("…by newsrooms, not articles", leadOf(compose(pool, { ...together(big, two), standingOf: (i) => (/big-[123]/.test(i.canonicalUrl) ? "unknown" : "probable") })) === "two-0");
  check("…nor two sites of one house", leadOf(compose([...event("house", 3, { outletDomain: "a.house.example" }).map((i, n) => ({ ...i, outletDomain: `s${n}.house.example` })), ...two], together(two))) === "two-0");
  const tie = event("tie", 2, { popularity: 0.95, ageH: 5 }), newer = event("newer", 2, { popularity: 0.2, ageH: 0.1 });
  check("as many for two: the more important, not the newer", leadOf(compose([...newer, ...tie], together(newer, tie))) === "tie-0");
  const main = item("main", { popularity: 0.99 });
  check("a main source's story has its bonus, and doesn't lead for that", leadOf(compose([...pool, main], { ...together(big, two), primarySources: new Set(["omain.example"]) })) === "big-0"
    && E.importance([main], { now: NOW, primarySources: new Set(["omain.example"]) }) > E.importance([main], { now: NOW }));
}

// A few mixed sources: every event has one newsroom.
{
  const pool = [item("a", { popularity: 0.3, ageH: 5 }), item("b", { popularity: 0.9, ageH: 4 }), item("c", { popularity: 0.6, ageH: 0.05 }), item("d", { popularity: 0.7, ageH: 7 }), item("e", { popularity: 0.2, ageH: 1 })];
  const trace = E.newTrace();
  const lead = leadOf(compose(pool, {}, trace));
  check("one newsroom each: the order of importance decides", lead === byImportance(pool)[0] && lead === "b" && trace.lead.why === "lead", lead);
  check("…and not what came last", lead !== "c");
  let order = [], left = pool;
  while (left.length > 0) {
    const next = leadOf(compose(left));
    order.push(next);
    left = left.filter((i) => id(i.canonicalUrl) !== next);
  }
  check("…down to the last story", same(order, byImportance(pool)), order);
  check("a single newsroom is no coverage, whatever the others are", leadOf(compose([...pool, ...event("blogs", 3, { popularity: 0.1 })], { ...together(event("blogs", 3)), standingOf: (i) => (/blogs-[12]/.test(i.canonicalUrl) ? "unknown" : "probable") })) === "b");
}
{
  const old = event("old", 5, { ageH: K.lead.maxAgeMs / HOUR + 0.1 });
  check("eight hours, and a lead has had its day", K.lead.maxAgeMs === 8 * HOUR && leadOf(compose([...old, item("x")], together(old))) === "x");
  const fresh = event("old", 5, { ageH: K.lead.maxAgeMs / HOUR - 0.1 });
  check("…not a minute before", leadOf(compose([...fresh, item("x")], together(fresh))) === "old-0");
  const nothing = compose([...old], together(old));
  check("nothing newer: no lead by the rules, but the overview shows its best all the same", nothing.lead === null && nothing.blocks[0].lead === old[0].canonicalUrl);
}
// Three steps, one after the other: the rule; the most important fresh story of any other section; the best older one.
{
  const old = event("old", 3, { ageH: 12, popularity: 0.99 });
  const usual = item("usual", { section: "business", popularity: 0.05, ageH: 7 });
  const others = [item("culture", { section: "culture", popularity: 0.4, ageH: 5 }), item("science", { section: "science", popularity: 0.6, ageH: 5.5 }), item("nowhere", { section: undefined, popularity: 0.2, ageH: 0.1 })];
  const barred = [
    item("sport", { section: "sports", popularity: 0.99 }), item("talk", { section: "culture", popularity: 0.99, flags: { form: "interview" } }), item("joke", { section: "culture", popularity: 0.99, flags: { satire: true } }),
    item("live", { section: "science", popularity: 0.99, flags: { live: true } }), item("bare", { section: "science", popularity: 0.99, imageUrl: null }), item("tagesschau", { section: "culture", popularity: 0.99, title: "tagesschau in 100 Sekunden" }),
  ];
  const told = (pool, ctx = {}) => {
    const trace = E.newTrace();
    const e = compose(pool, { ...together(old), ...ctx }, trace);
    return { step: trace.lead.why, could: trace.lead.eligible, lead: leadOf(e), large: id(e.blocks[0].lead), first: id(e.blocks[0].stories[0].leadUrl) };
  };
  const is = (step, lead, could) => ({ step, could, lead: step === null ? null : lead, large: lead, first: lead });
  check("step 1: one fresh story of the usual sections, however light, goes before everything else", same(told([...old, ...others, ...barred, usual]), is("lead", "usual", 1)), told([...old, ...others, ...barred, usual]));
  check("step 2: none of those: the most important fresh one, whatever its section — not the older one three newsrooms report", same(told([...old, ...others, ...barred]), is("leadFresh", "science", 3)), told([...old, ...others, ...barred]));
  check("…not the newest", told([...old, ...others]).lead === byImportance(others)[0] && told([...old, ...others]).lead !== "nowhere");
  const pair = event("pair", 2, { section: "culture", popularity: 0, ageH: 7.9 });
  check("…but what two newsrooms report is step 1, wherever it stands, and goes before one's story from the usual sections", told([...old, ...pair], together(old, pair)).step === "leadCovered" && told([...old, ...pair, usual], together(old, pair)).lead === "pair-0");
  const { step, could, lead, large } = told([...old, ...barred, item("lone", { ageH: 9 })]);
  check("step 3: only what may never lead is fresh: the best older one", step === null && could === 0 && lead === null && large === "old-0", [step, could, lead, large]);
  // Far down: too light for the overview by itself.
  const many = Array.from({ length: 20 }, (_, i) => item(`m${i}`, { ageH: 8.5, popularity: 0.99 }));
  const light = item("light", { section: "science", popularity: 0, ageH: 7.9 });
  check("…also if the only fresh one wouldn't have come onto the overview otherwise", same(told([...many, ...old, light]), is("leadFresh", "light", 1)), told([...many, ...old, light]));
}
{
  const final = event("final", 6, { section: "sports", popularity: 0.99 });
  const e = compose([...final, item("x", { popularity: 0.1 }), ...Array.from({ length: 4 }, (_, i) => item(`s${i}`, { section: "sports" }))], together(final));
  check("sport never leads the start view, not with six newsrooms", leadOf(e) === "x");
  const only = compose([...final, item("s", { section: "sports" })], together(final));
  check("…nor does it stand there for want of anything else", only.lead === null && (only.blocks[0].kind !== "briefing" || only.blocks[0].lead === null));
  const sport = compose([...["national", "world", "business"].flatMap((section) => event(section, 4, { section, popularity: 0.9 })), ...Array.from({ length: 6 }, (_, i) => item(`s${i}`, { section: "sports" }))]);
  check("…its own section has it as large as any", sectionOf(sport, "sports")?.lead != null);
}
// What one newsroom reports leads from home, the world, the region and business; what two report, from anywhere.
{
  const from = (section, n) => { const one = event("one", n, { section, popularity: 0.99 }); return leadOf(compose([...one, item("x", { popularity: 0.1 })], together(one))); };
  const usual = ["national", "world", "region", "business", "Arbeit (Sozialwissenschaften)"], others = ["technology", "science", "health", "environment", "Wetter", "culture", "Religion", "Ausbildung"];
  check("one newsroom's story leads from the sections of the news and of business", usual.every((s) => from(s, 1) === "one-0"), usual.map((s) => from(s, 1)));
  check("…not from the other subjects, nor from none", [...others, undefined].every((s) => from(s, 1) === "x"), others.map((s) => from(s, 1)));
  check("two newsrooms are enough from any of them, or from none", [...usual, ...others, undefined].every((s) => from(s, 2) === "one-0"), others.map((s) => from(s, 2)));
  check("…but for sport", from("sports", 1) === "x" && from("sports", 5) === "x");
  const placed = item("placed", { section: "national", filed: { section: "national", country: "DE", by: "topics" }, popularity: 0.99 });
  check("a story its topics put at home leads like any other from there", leadOf(compose([placed, item("x", { popularity: 0.1 })])) === "placed");
  const trace = E.newTrace();
  compose([item("y", { section: "culture" }), item("x")], {}, trace);
  const said = trace.stories.find((s) => id(s.story.leadUrl) === "y").checks.find((c) => c.key === "section");
  check("the reason names the sections, a rubric by all it covers", !said.ok && same([...said.with.sections.sections].sort(), [...usual].sort()) && said.with.count.count === 2, said);
}
for (const form of K.lead.barredForms.filter((f) => f !== "plea")) {
  const talk = event("talk", 3, { flags: { form } });
  const e = compose([...talk, item("x")], together(talk));
  check(`no ${form} leads, however many print it; it is on the overview all the same`, leadOf(e) === "x" && e.blocks[0].stories.some((s) => s.leadUrl === talk[0].canonicalUrl));
}

// What somebody said, and nothing else, is mostly an interview: "Criticism of X: “He never talks about home”" led the page for three hours, on one paper's word.
{
  const quote = { flags: { form: "statement" }, popularity: 0.99 };
  for (const section of ["national", "world", "region", "business"]) {
    const alone = compose([item("said", { ...quote, section }), item("x", { section, popularity: 0.1 })]);
    check(`${section}: one newsroom's quote doesn't lead; it is on the overview all the same`, leadOf(alone) === "x" && alone.blocks[0].stories.some((s) => id(s.leadUrl) === "said"));
    const three = [item("t0", { section, popularity: 0.1 }), item("t1", { section, popularity: 0.1 }), item("t2", { section, popularity: 0.1 })];
    const crowd = Array.from({ length: 12 }, (_, i) => item(`c${i}`, { section: ["national", "world", "business"][i % 3], popularity: 1, sharers: Object.fromEntries(Array.from({ length: 40 }, (_, n) => [`p${i}-${n}`, {}])) }));
    check(`${section}: …nor is it the big picture of its section`, id(sectionOf(compose([...crowd, item("said", { ...quote, section }), ...three]), section)?.lead ?? null) !== "said");
  }
  const speech = event("speech", 2, { ...quote, popularity: 0.1 });
  check("a speech two newsrooms report under a quote leads", leadOf(compose([...speech, item("x")], together(speech))) === "speech-0");
  check("interviews don't, however many print them", K.lead.barredForms.includes("interview") && !K.lead.loneBarredForms.includes("interview"));
  // An outlet's plea for itself is no news at all.
  const plea = item("plea", { flags: { form: "plea" }, popularity: 0.99, sharers: Object.fromEntries(Array.from({ length: 60 }, (_, n) => [`p${n}`, {}])) });
  const e = compose([plea, item("x", { popularity: 0 }), item("y", { popularity: 0 })]);
  check("an outlet's plea doesn't lead, nor is it on the overview, even in the thinnest edition", leadOf(e) !== "plea" && !e.blocks[0].stories.some((s) => id(s.leadUrl) === "plea") && e.blocks.flatMap((b) => [...b.stories, ...b.overflow, ...b.rest]).length === 3, e.blocks);
  // One paper's town is no news of the whole country.
  const local = item("local", { section: "national", filed: { section: "national", country: "DE", by: "local" }, popularity: 0.99 });
  check("a story that is home news only as local news doesn't lead by one report", leadOf(compose([local, item("x", { popularity: 0.1 })])) === "x");
  const both = [local, item("other", { section: undefined })];
  check("…by two it does, like any other", leadOf(compose([...both, item("x")], together(both))) === "local");
}

// ---- a section with nothing strong is a plain list ------------------------------------------------------------------

{
  const top = Array.from({ length: 12 }, (_, i) => item(`t${i}`, { section: ["national", "world", "business"][i % 3], popularity: 0.9 }));
  const row = (over) => Array.from({ length: 6 }, (_, i) => item(`c${i}`, { section: "culture", popularity: 0.3, ageH: 14 + i, ...over }));
  const weak = compose([...top, ...row()]);
  check("a section of yesterday's light stories: a list, no picture", sectionOf(weak, "culture").lead === null && sectionOf(weak, "culture").stories.length === 3);
  check("…fresh ones are worth one", sectionOf(compose([...top, ...row({ ageH: 2 })]), "culture").lead !== null);
  const pair = event("pair", 2, { section: "culture", popularity: 0.05, ageH: 20 });
  check("…two newsrooms are enough at any age it may have", sectionOf(compose([...top, ...row(), ...pair], together(pair)), "culture").lead === pair[0].canonicalUrl);
  const light = { section: "culture", popularity: 0.99, ageH: 1 };
  check("…and go before the most popular story of one", sectionOf(compose([...top, ...row(light), ...pair], together(pair)), "culture").lead === pair[0].canonicalUrl);
  const trace = E.newTrace();
  compose([...top, ...row(), ...pair], together(pair), trace);
  const checks = (name) => trace.stories.find((s) => id(s.story.leadUrl) === name).sectionChecks;
  check("the reason is told", checks("c0").some((c) => c.key === "strong" && !c.ok && c.with.least === K.lead.sectionMinImportance && c.with.count.count === 2) && checks("pair-0").every((c) => c.ok), checks("c0"));
  const quiet = compose(Array.from({ length: 5 }, (_, i) => item(`q${i}`, { popularity: 0, ageH: 7.9 })));
  check("the overview has its best whatever that is worth", quiet.lead !== null);

  // One outlet has all its places already.
  const plenty = Array.from({ length: 12 }, (_, i) => item(`p${i}`, { outletDomain: "viel.example", section: ["national", "world", "business"][i % 3], popularity: 0.95, score: 0.95, ageH: 0.5 }));
  const others = Array.from({ length: 14 }, (_, i) => item(`u${i}`, { section: ["national", "world", "business"][i % 3], popularity: 0.4, score: 0.4 }));
  const plain = Array.from({ length: 5 }, (_, i) => item(`w${i}`, { section: "culture", popularity: 0.1, score: 0.1, ageH: 3 }));
  const full = [item("full-0", { outletDomain: "viel.example", section: "culture", popularity: 0, score: 0, ageH: 12 }), item("full-1", { section: "culture", popularity: 0, score: 0, ageH: 12 })];
  const told = sectionOf(compose([...plenty, ...others, ...plain, ...full], together(full)), "culture");
  check("an outlet with all its places taken still has the picture for what two newsrooms report", told?.lead === full[0].canonicalUrl, told);
}

// ---- explained, and the same with and without -----------------------------------------------------------------------------

{
  let seed = 3;
  const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const pool = Array.from({ length: 90 }, (_, i) => item(`r${i}`, { ageH: random() * 30, popularity: random(), score: random(), outletDomain: `o${Math.floor(random() * 25)}.example`, section: ["national", "world", "business", "culture", "sports", "science"][Math.floor(random() * 6)], ...(random() < 0.1 ? { flags: { form: "interview" } } : {}) }));
  const groups = Array.from({ length: 6 }, (_, g) => pool.slice(g * 4, g * 4 + 1 + Math.floor(random() * 4)));
  const ctx = together(...groups);
  const trace = E.newTrace();
  check("the ranking is the same to the byte whether explained or not", JSON.stringify(compose(pool, ctx)) === JSON.stringify(compose(pool, ctx, trace)));
  const { totalOf } = await import(`${B}/domain/terms.js`).then((m) => ({ totalOf: m.breakdown }));
  check("every importance is the total of its terms, and the one that counted", trace.stories.every(({ members, by }) => by.importance.value === E.importance(members, { now: NOW }) && totalOf(by.importance.terms).value === by.importance.value));
  check("in any order", compose([...pool].reverse(), ctx).id === compose(pool, ctx).id);
}

// ---- what an article is ------------------------------------------------------------------------------------------

check("config.json and DEFAULT_CONFIG agree on the flags and forms", same(configFile.pipeline.storyFlagger, DEFAULT_CONFIG.pipeline.storyFlagger));
check("every form barred from the big picture can be recognised", [...K.lead.barredForms, ...K.lead.loneBarredForms].every((f) => DEFAULT_CONFIG.pipeline.storyFlagger.forms[f] || f === "plea") && flagStory({ url: "https://a.example/@o/1", title: "x", isPlea: true }).form === "plea");
{
  const form = (title, over = {}) => flagStory({ url: "https://a.example/politik/x", title, ...over })?.form;
  const page = (over) => ({ page: { ldTypes: ["NewsArticle"], ldSections: [], breadcrumb: [], metaSections: [], ...over } });
  for (const [title, is, over] of [
    ["Forscherin über Moore: „Wir haben zwanzig Jahre verschlafen“", "interview"], ["Ministerin im Interview: „Das reicht nicht“", "interview"],
    ["Gipfel in Genf", "interview", { teaser: "Ein Gespräch mit der Unterhändlerin über Geduld." }], ["Gipfel", "interview", { url: "https://a.example/interview/gipfel" }],
    ["Wenn die Post nur noch dienstags kommt", "feature"], ["Handwerk: Wenn der Nachwuchs fehlt", "feature"], ["Am Deich", "feature", page({ breadcrumb: ["Reportage"] })],
    ["Offener Brief an den Minister", "appeal"], ["Marktbericht: DAX schließt fester", "digest"], ["Betriebsräte", "digest", { teaser: "Dossier zu den Wahlen" }],
    ["Minister tritt nach Interview zurück", undefined], ["Streit über Rente: „Das ist Betrug“", undefined], ["Ein Gespräch zwischen den Präsidenten ist gescheitert", undefined], ["Regierung beschließt Haushalt", undefined],
    ["Kritik an der Landeschefin: „Sie redet über alles, nur nicht über das Land“", "statement"], ["»Der Hof ist ein Teil unserer Nachbarschaft«", "statement"], ["Einsam sterben | \"Die Würde hört nicht nach dem Tod auf\"", "statement"], ["Verkehr - Ministerin Beispiel: \"E-Autos werden auch 2027 weiter boomen\"", "statement"],
    ["\"Gegenmittel zu Hass und Wut\" - Präsidentin ermutigt zur Dankbarkeit", undefined], ["Verfassungsschutz legt nach: Einstufung „gesichert extrem“", undefined], ["Finnland: \"Höchstwahrscheinlich\" Rakete abgeschossen", undefined], ["Gericht verbietet den Slogan „Alles für alle und noch viel mehr“", undefined],
    ["Parliament passes budget", undefined, page({ ldTypes: ["ReportageNewsArticle"] })],
  ]) check(`"${title}" is ${is ?? "a report"}`, form(title, over) === is, form(title, over));
}
{
  // Public articles nobody had seen when the patterns were written.
  const { items } = read("scripts/fixtures/lead/forms.json");
  const told = items.map((s) => ({ ...s, said: flagStory({ url: s.url, title: s.title, teaser: s.teaser, page: { ldTypes: s.ldTypes, ldSections: s.sections, breadcrumb: [], metaSections: [] } })?.form ?? null }));
  const flagged = told.filter((s) => s.said), right = flagged.filter((s) => s.is);
  check("of what is called an interview, a feature, a digest, at least nine in ten are no reports", flagged.length >= 15 && right.length / flagged.length >= 0.9, { flagged: flagged.length, wrong: flagged.filter((s) => !s.is).map((s) => s.title) });
  check("…at most one report in a hundred is taken for one", (flagged.length - right.length) / told.filter((s) => !s.is).length <= 0.01);
}

console.log(failures.length === 0 ? `lead tests: ${passed} checks passed` : `lead tests: ${failures.length} FAILED, ${passed} passed`);
for (const f of failures) console.log(`  ✗ ${f}`);
process.exit(failures.length === 0 ? 0 : 1);

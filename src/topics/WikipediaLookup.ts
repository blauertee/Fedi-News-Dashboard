import type { NetFacade } from "../platform/net/NetFacade.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { TopicId } from "../domain/taxonomy.js";
import type { TopicsConfig } from "../config/topicsConfig.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { debug } from "../util/debug.js";
import { CooccurrenceStore } from "./CooccurrenceStore.js";
import { KIND_LETTERS, type TopicEntity, type TopicKind } from "./EntityIndex.js";
import { LearnedLinks, openTopicLinker, type TopicLinker } from "./TopicLinker.js";
import { bestSpelling, isHouseStyle, type CoData } from "./tagStatistics.js";

const log = createLogger("wikipedia-lookup");

/** CACHE: how much was asked today, and until when Wikipedia wants to be left alone. */
const BUDGET = { key: "topicLookupBudget", rev: 1 } as const;
interface Budget {
  day: number;
  used: number;
  pausedUntil: number;
}
const DAY_MS = 24 * 60 * 60 * 1000;

/** The slice of an `action=query` answer we read (`formatversion=2`). */
export interface QueryAnswer {
  error?: { code?: string };
  query?: {
    normalized?: { from: string; to: string }[];
    redirects?: { from: string; to: string; tofragment?: string }[];
    pages?: {
      title: string;
      missing?: boolean;
      invalid?: boolean;
      description?: string;
      pageprops?: { wikibase_item?: string; disambiguation?: string };
      langlinks?: { lang: string; title: string }[];
    }[];
  };
}

/**
 * Asks Wikipedia what the tags are that the dictionary doesn't know (docs/
 * TOPICS.md §3.5). Off unless `topics.lookup.enabled`; the topics work without.
 *
 * Its editors have already settled what a word mainly means: a title or
 * redirect leads to one article, or to a page saying that it is ambiguous. That
 * was right for 99 % of the hand-checked tags, and one request settles fifty of
 * them. Asked are only the words themselves, of tags that several stories
 * carry — never an address, never what was read — and each only once in
 * `ttlMs`. Runs after a refresh, within a request budget per run and day;
 * whatever goes wrong, the tag simply stays a topic of its own.
 */
export class WikipediaLookup {
  constructor(
    private readonly net: NetFacade,
    private readonly storage: StorageFacade,
    private readonly now: () => number = Date.now,
  ) {}

  /** Ask about what is unknown and due. Resolves to how many tags were understood; never throws. */
  async learn(): Promise<number> {
    const cfg = getConfig().topics.lookup;
    if (!cfg.enabled) return 0;
    try {
      const budget = await this.budget();
      if (budget.pausedUntil > this.now()) return 0;
      const links = new LearnedLinks(this.storage, this.now);
      const [linker, data] = await Promise.all([openTopicLinker(this.storage), new CooccurrenceStore(this.storage).snapshot()]);
      const due: Question[] = [];
      for (const q of questions(data, linker, getConfig().topics)) if ((await links.get(q.id)) === undefined) due.push(q);
      let understood = 0;
      for (const batch of batches(due, cfg).slice(0, Math.min(cfg.maxRequestsPerRun, cfg.maxRequestsPerDay - budget.used))) {
        budget.used++;
        const answer = await this.ask(batch.language, batch.questions.map((q) => q.title), budget);
        await this.storage.set("CACHE", BUDGET.key, budget, BUDGET.rev);
        if (!answer) break;
        const found = readAnswer(answer, batch.language, batch.questions, linker, cfg.descriptions);
        debug.sample("topicLookup", { language: batch.language, asked: batch.questions.map((q) => q.title), found });
        understood += [...found.values()].filter(Boolean).length;
        await links.add(found);
      }
      if (due.length > 0) log.info("asked wikipedia", { due: due.length, understood });
      return understood;
    } catch (err) {
      log.warn("lookup failed; tags stay as they are", { err: String(err) });
      return 0;
    }
  }

  /** One request; null (and a pause, if it wants one) when it brought nothing. */
  private async ask(language: string, titles: string[], budget: Budget): Promise<QueryAnswer | null> {
    const cfg = getConfig().topics.lookup;
    const query = new URLSearchParams({
      action: "query",
      titles: titles.join("|"),
      redirects: "1",
      prop: "pageprops|description|langlinks",
      ppprop: "wikibase_item|disambiguation",
      lllang: language === "de" ? "en" : "de",
      lllimit: "max",
      format: "json",
      formatversion: "2",
      maxlag: String(cfg.maxlagSeconds),
      origin: "*",
    });
    const pause = (after: string | undefined): null => {
      const seconds = Number(after || NaN);
      const { defaultBackoffMs } = getConfig().net.rateLimit;
      budget.pausedUntil = this.now() + (Number.isFinite(seconds) ? seconds * 1000 : defaultBackoffMs);
      return null;
    };
    try {
      const res = await this.net.scrape({
        url: `${cfg.endpoint.replace("{lang}", language)}?${query.toString()}`,
        responseType: "json",
        timeoutMs: cfg.timeoutMs,
        // Browsers may drop `User-Agent`; Wikimedia reads `Api-User-Agent` instead.
        headers: { Accept: "application/json", "Api-User-Agent": getConfig().app.userAgent },
      });
      if (!res.ok) return pause(res.headers["retry-after"]);
      const answer = (await res.json()) as QueryAnswer;
      return answer.error ? pause(res.headers["retry-after"]) : answer;
    } catch (err) {
      log.warn("wikipedia unreachable", { err: String(err) });
      return pause(undefined);
    }
  }

  private async budget(): Promise<Budget> {
    const day = Math.floor(this.now() / DAY_MS);
    const stored = await this.storage.get<Budget>("CACHE", BUDGET.key, BUDGET.rev);
    if (stored?.day === day) return stored;
    return { day, used: 0, pausedUntil: stored?.pausedUntil ?? 0 };
  }
}

export interface Question {
  id: TopicId;
  title: string;
  language: string;
}

/** The unknown topics worth asking about, most used first. Pure. */
export function questions(data: CoData, linker: TopicLinker, topics: TopicsConfig): Question[] {
  const { minDf, languages } = topics.lookup;
  const known = (id: TopicId): boolean => linker.entity(id) !== undefined;
  return Object.keys(data.df)
    .filter((id) => data.df[id]! >= minDf && !known(id) && !linker.isKeptApart(id) && !isHouseStyle(data, id, known, topics.statistics))
    .sort((a, b) => data.df[b]! - data.df[a]! || (a < b ? -1 : 1))
    .map((id) => {
      const votes: Record<string, number> = {};
      for (const [outlet, n] of Object.entries(data.by[id] ?? {})) {
        const language = data.languages[outlet];
        if (language) votes[language] = (votes[language] ?? 0) + n;
      }
      const language = Object.entries(votes).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
      const spelling = (bestSpelling(data.spelled[id]) ?? id).replace(/[#<>[\]|{}_]/g, " ").trim();
      return {
        id,
        title: spelling.charAt(0).toUpperCase() + spelling.slice(1),
        language: language && languages.includes(language) ? language : languages[0]!,
      };
    });
}

function batches(due: readonly Question[], cfg: TopicsConfig["lookup"]): { language: string; questions: Question[] }[] {
  const byLanguage = new Map<string, Question[]>();
  for (const q of due) (byLanguage.get(q.language) ?? byLanguage.set(q.language, []).get(q.language)!).push(q);
  const out: { language: string; questions: Question[] }[] = [];
  for (const [language, list] of byLanguage) {
    for (let i = 0; i < list.length; i += cfg.batchSize) out.push({ language, questions: list.slice(i, i + cfg.batchSize) });
  }
  return out.sort((a, b) => b.questions.length - a.questions.length);
}

/**
 * What an answer says about each question: the entity, or null when there is no
 * article, it is ambiguous, or the word only leads to a section of something
 * else ("Kandidatur" → a chapter of "Kandidat"). Pure.
 */
export function readAnswer(
  answer: QueryAnswer,
  language: string,
  asked: readonly Question[],
  linker: TopicLinker,
  rules: TopicsConfig["lookup"]["descriptions"],
): Map<string, TopicEntity | null> {
  const next = new Map<string, { to: string; tofragment?: string }>();
  for (const step of [...(answer.query?.normalized ?? []), ...(answer.query?.redirects ?? [])]) next.set(step.from, step);
  const pages = new Map((answer.query?.pages ?? []).map((p) => [p.title, p]));
  const out = new Map<string, TopicEntity | null>();
  for (const { id, title } of asked) {
    let at = title;
    let section = false;
    for (let hops = 0; next.has(at) && hops < 5; hops++) {
      const step = next.get(at)!;
      section ||= Boolean(step.tofragment);
      at = step.to;
    }
    const page = pages.get(at);
    const qid = page?.pageprops?.wikibase_item;
    if (!page || page.missing || page.invalid || !qid || section || page.pageprops?.disambiguation !== undefined) {
      out.set(id, null);
      continue;
    }
    const linked = page.langlinks?.[0]?.title;
    const de = language === "de" ? page.title : linked;
    const en = language === "en" ? page.title : language === "de" ? linked : undefined;
    const names: TopicEntity["names"] = {};
    if (de) names["de"] = withoutBracket(de);
    if (en) names["en"] = withoutBracket(en);
    if (!de && !en) names["any"] = withoutBracket(page.title);
    out.set(id, linker.byQid(qid) ?? { id: de ?? en ?? page.title, qid, names, ...describe(page.description ?? "", rules) });
  }
  return out;
}

/** Kind and broader topic from an article's one-line description ("deutscher Politiker (CDU)"). */
export function describe(
  description: string,
  rules: TopicsConfig["lookup"]["descriptions"],
): { kind: TopicKind; parent: TopicId | null } {
  const rule = rules.find((r) => new RegExp(r.pattern, "i").test(description));
  const kind = Object.values(KIND_LETTERS).find((k) => k === rule?.kind) ?? "subject";
  return { kind, parent: rule?.parent ?? null };
}

const withoutBracket = (title: string): string => title.replace(/\s*\([^)]*\)$/, "");

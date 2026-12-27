import type { NetFacade } from "../platform/net/NetFacade.js";
import { toAppError } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { extractArticle, type NotReadable, type ReadabilityClass, type ReadableArticle } from "./extract.js";

const log = createLogger("article-reader");

/**
 * …and why it couldn't be fetched in the first place. `consent`: the site shows nothing before
 * somebody has agreed to its cookies. `failed`: it refused, or there was no answer.
 */
export type ReadingProblem = NotReadable | "consent" | "offline" | "timeout" | "failed";

export type ReadingResult = { ok: true; article: ReadableArticle } | { ok: false; why: ReadingProblem };

/** Whether trying again may help: the page itself is all right as far as is known. */
export function isPassing(why: ReadingProblem): boolean {
  return why === "offline" || why === "timeout" || why === "failed";
}

/**
 * Reads the article behind an address — when somebody opens it, never before. The page is
 * asked for once, straight from its publisher, as a browser would, without cookies or a word
 * about the user or this app (docs/PRIVACY.md). The last few articles stay in memory, so that
 * going back to one asks nobody; nothing is written to storage.
 */
export class ArticleReader {
  /** By address, the one read last at the end. */
  private readonly kept = new Map<string, ReadableArticle>();

  constructor(
    private readonly net: Pick<NetFacade, "page">,
    /** Mozilla's Readability; replaced in tests. */
    private readonly library: () => Promise<ReadabilityClass> = loadReadability,
  ) {}

  async read(url: string): Promise<ReadingResult> {
    const known = this.kept.get(url);
    if (known) {
      this.keep(url, known);
      return { ok: true, article: known };
    }
    try {
      const page = await this.fetch(url);
      if (typeof page === "string") return this.no(url, page);
      const found = extractArticle(page.html, page.url, await this.library());
      if (typeof found === "string") return this.no(url, found);
      this.keep(url, found);
      return { ok: true, article: found };
    } catch (err) {
      const { kind, message } = toAppError(err);
      log.info("the article couldn't be read", { url, kind, message });
      if (navigator.onLine === false) return { ok: false, why: "offline" };
      return { ok: false, why: kind === "timeout" ? "timeout" : "failed" };
    }
  }

  private async fetch(url: string): Promise<{ html: string; url: string } | ReadingProblem> {
    const { fetchTimeoutMs, maxBytes, pageTypes } = getConfig().reader.article;
    const res = await this.net.page({ url, timeoutMs: fetchTimeoutMs, maxBytes });
    if (res.status === 401 || res.status === 402) return "paywalled";
    if (!res.ok) return "failed";
    const { consentUrlPatterns } = getConfig().pipeline.metadataEnricher;
    if (consentUrlPatterns.some((p) => new RegExp(p, "i").test(res.finalUrl))) return "consent";
    const type = res.headers["content-type"]?.trim().toLowerCase();
    if (type && !pageTypes.some((t) => type.startsWith(t))) return "noText"; // a PDF, a picture, …
    const html = await res.text();
    // Cut off at the limit. An article without its end, and without a word about it, would be worse than none.
    if (new TextEncoder().encode(html).byteLength >= maxBytes) return "tooLarge";
    return { html, url: res.finalUrl || url };
  }

  private no(url: string, why: ReadingProblem): ReadingResult {
    log.info("nothing to read here", { url, why });
    return { ok: false, why };
  }

  private keep(url: string, article: ReadableArticle): void {
    this.kept.delete(url);
    this.kept.set(url, article);
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= getConfig().reader.article.keep) break;
      this.kept.delete(oldest);
    }
  }
}

let loading: Promise<ReadabilityClass> | null = null;

/**
 * Mozilla's Readability is a plain script, as published (public/vendor/readability): it can
 * be neither `import`ed by its name — the dev page has no bundler — nor bundled into the
 * page's code, where every new tab would load it. So it is a file beside the page, which a
 * script element brings in with the first article.
 */
function loadReadability(): Promise<ReadabilityClass> {
  loading ??= new Promise<ReadabilityClass>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = getConfig().reader.article.libraryUrl;
    script.addEventListener("load", () => {
      const { Readability } = globalThis as { Readability?: ReadabilityClass };
      if (Readability) resolve(Readability);
      else reject(new Error("Readability isn't in its file"));
    });
    script.addEventListener("error", () => reject(new Error("Readability couldn't be loaded")));
    document.head.append(script);
  }).catch((err: unknown) => {
    loading = null; // once more with the next article
    throw err;
  });
  return loading;
}

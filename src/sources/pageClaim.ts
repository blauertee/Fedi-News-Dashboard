import type { PageClaim, PreviewCard } from "../domain/models.js";
import type { PageMetadata } from "../pipeline/stages/MetadataEnricher.js";
import { getConfig } from "../config/Config.js";

/**
 * What a page declares itself to be, in the words publishers use for search engines.
 * `og:type=article` alone says little: every CMS writes it over book pages, forms and
 * "About us". Pure; the vocabulary is `pipeline.sources`.
 */

/** Why a page is no story although it calls itself an article, or null. */
export function noNewsPage(meta: PageMetadata): string | null {
  const { encyclopediaGenerators, ogTypes, ldTypes } = getConfig().pipeline.sources.noNewsPages;
  if (new RegExp(encyclopediaGenerators, "i").test(meta.generator ?? "")) return "encyclopedia";
  if (ogTypes.includes(meta.ogType ?? "")) return meta.ogType!;
  // Shops put products beside their articles, newspapers too: only a page without an article is judged by them.
  if (meta.ldTypes.length > 0) return null;
  return meta.pageTypes.find((t) => ldTypes.includes(t)) ?? null;
}

/**
 * - `news`: structured data of a dated news article (`NewsArticle` and its kinds) that
 *   isn't published by a private person — and isn't contradicted by the page's own
 *   head, which calls campaign pages a "website" without any date;
 * - `article`: a dated article of whatever sort;
 * - `page`: no story. It has no date — a news story always has one, an "About us", a form
 *   or a product hasn't — or names a private person as its publisher: a diary.
 */
export function claimOf(meta: PageMetadata): PageClaim {
  const { newsLdTypes } = getConfig().pipeline.sources.claim;
  if (!meta.isDated || meta.publisherType === "Person") return "page";
  const contradicted = meta.ogType === "website" && !meta.hasMetaDate;
  const news = meta.ldTypes.some((t) => newsLdTypes.includes(t));
  return news && !contradicted ? "news" : "article";
}

/**
 * The same from the preview card, for a page only the user's server could read (many
 * outlets refuse everybody else): it notes date, author and publisher from the very
 * same declarations. Undefined where it found none — then nothing vouches for the page.
 */
export function cardClaim(card: PreviewCard | null): PageClaim | undefined {
  if (!card?.publishedAt) return undefined;
  return card.authorName?.trim() && card.providerName.trim() ? "news" : "article";
}

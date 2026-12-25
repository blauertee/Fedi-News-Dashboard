/**
 * Whether a page has something to show in the browser's reader view, judged
 * from its HTML alone. The reader opens a page *instead of* its site, so a wrong
 * "yes" leaves the person in front of "Failed to load article" or three lines
 * of a subscribers-only story with no hint that there is more; a wrong "no"
 * merely shows the normal page. When in doubt it therefore says no.
 */
export type ReaderVerdict = "article" | "tooShort" | "paywalled";

/** Elements whose text isn't running article text. */
const SKIPPED = new Set(["script", "style", "noscript", "template", "svg", "nav", "footer", "aside", "form", "button", "select", "iframe", "figure"]);
/** Tags that end a paragraph even without its closing tag. */
const ENDS_PARAGRAPH = new Set(["p", "div", "section", "article", "main", "ul", "ol", "table", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6"]);

export function readerVerdict(html: string, limits: { minTextChars: number; minParagraphChars: number }): ReaderVerdict {
  // schema.org's flag for subscribers-only stories (what search engines require).
  if (/"isAccessibleForFree"\s*:\s*(?:false|"(?:https?:\/\/schema\.org\/)?false")/i.test(html)) return "paywalled";
  return paragraphChars(html, limits.minParagraphChars, limits.minTextChars) >= limits.minTextChars ? "article" : "tooShort";
}

/**
 * Characters in `<p>`s of at least `minParagraph` characters, counted up to
 * `enough`. One pass over the tags in linear time: pages are remote input, and
 * a regular expression over nested elements could be made to take minutes.
 */
function paragraphChars(html: string, minParagraph: number, enough: number): number {
  const lower = html.toLowerCase();
  const unclosed = new Set<string>();
  let total = 0;
  let paragraph = -1; // characters in the open <p>, -1 outside one
  let pos = 0;
  const finish = (): void => {
    if (paragraph >= minParagraph) total += paragraph;
    paragraph = -1;
  };
  while (total < enough) {
    const lt = html.indexOf("<", pos);
    if (paragraph >= 0) paragraph += visibleLength(html, pos, lt < 0 ? html.length : lt);
    if (lt < 0) break;
    if (lower.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      if (end < 0) break;
      pos = end + 3;
      continue;
    }
    const gt = html.indexOf(">", lt + 1);
    if (gt < 0) break;
    const closing = lower[lt + 1] === "/";
    const name = /^[a-z][a-z0-9]*/.exec(lower.slice(lt + (closing ? 2 : 1), lt + 16))?.[0] ?? "";
    pos = gt + 1;
    if (!closing && SKIPPED.has(name) && !unclosed.has(name)) {
      const end = lower.indexOf(`</${name}`, pos);
      if (end >= 0) pos = end;
      else unclosed.add(name); // never closed: don't search the rest again
      continue;
    }
    if (ENDS_PARAGRAPH.has(name)) {
      finish();
      if (name === "p" && !closing) paragraph = 0;
    }
  }
  finish();
  return total;
}

/** Length of a stretch of text with runs of white space counted once. */
function visibleLength(html: string, from: number, to: number): number {
  let n = 0;
  let space = true;
  for (let i = from; i < to; i++) {
    const isSpace = html.charCodeAt(i) <= 32;
    if (!isSpace || !space) n++;
    space = isSpace;
  }
  return n;
}

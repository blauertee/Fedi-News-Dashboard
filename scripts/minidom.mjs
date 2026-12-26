/**
 * A tiny stand-in for the browser's `DOMParser`, so node tests can run the
 * *real* page harvester (`MetadataEnricher.parsePage`) and pipeline over real
 * page heads without a DOM dependency. It understands just what the pipeline
 * asks of a document: `<html lang>`, `meta` / `link` / `script` / `iframe` elements by tag and
 * attribute selectors (`=`, `^=`, comma lists), `script` text, and
 * `body.textContent`. It is not an HTML parser — the browser checks
 * (`scripts/dev/`) cover the real one.
 */

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", shy: "­", auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß", ndash: "–", mdash: "—", bdquo: "„", ldquo: "“", rdquo: "”", hellip: "…" };

export function decodeEntities(s) {
  return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (m, hex, dec, name) => {
    if (hex || dec) return String.fromCodePoint(Math.min(0x10ffff, parseInt(hex ?? dec, hex ? 16 : 10)));
    return NAMED[name] ?? m;
  });
}

function attributes(source) {
  const out = {};
  for (const m of source.matchAll(/([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const name = m[1].toLowerCase();
    if (!(name in out)) out[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

function element(tag, attrs, text) {
  return {
    tagName: tag.toUpperCase(),
    textContent: text,
    content: attrs.content ?? "",
    getAttribute: (name) => attrs[name.toLowerCase()] ?? null,
    attrs,
  };
}

/** `tag[a="b"][c^="d"]`, comma-separated, as a predicate. */
function matcher(selector) {
  const parts = selector.split(/,(?![^[]*\])/).map((raw) => {
    const s = raw.trim();
    const tag = /^[a-z]+/i.exec(s)?.[0].toLowerCase() ?? "";
    const conds = [...s.matchAll(/\[([\w:-]+)(?:(\^?=)"([^"]*)")?\]/g)].map(([, name, op, value]) => ({ name, op, value }));
    return (el) =>
      (!tag || el.tagName.toLowerCase() === tag) &&
      conds.every(({ name, op, value }) => {
        const v = el.attrs[name];
        if (v === undefined) return false;
        return op === "=" ? v === value : op === "^=" ? v.startsWith(value) : true;
      });
  });
  return (el) => parts.some((p) => p(el));
}

export class MiniDOMParser {
  parseFromString(html) {
    const elements = [];
    const re = /<!--[\s\S]*?-->|<(script|style)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/\1\s*>|<(meta|link|iframe)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
    for (const m of html.matchAll(re)) {
      if (m[1]) elements.push(element(m[1], attributes(m[2]), m[3]));
      else if (m[4]) elements.push(element(m[4], attributes(m[5]), ""));
    }
    const text = decodeEntities(html.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, "").replace(/<[^>]*>/g, ""));
    const querySelectorAll = (sel) => elements.filter(matcher(sel));
    const { lang = "" } = attributes(/<html\b([^>]*)>/i.exec(html)?.[1] ?? "");
    return { documentElement: { lang }, body: { textContent: text }, querySelectorAll, querySelector: (sel) => querySelectorAll(sel)[0] ?? null };
  }
}

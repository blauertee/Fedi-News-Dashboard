/**
 * What is typed into the new tab's field is searched for — unless it is clearly an address. In
 * doubt it is a search: that finds the site as well, while an address that doesn't exist is a
 * dead end.
 *
 * An address is, without a space in it:
 *  - whatever begins with `http://` or `https://`. No other scheme: an extension can't open
 *    `about:` pages, and `javascript:` has no business here;
 *  - a name with a dot whose ending exists (`hasKnownEnding`: the browser knows them all), with
 *    whatever follows: "heise.de/thema", "fritz.box". "node.js" and "z.B." are none.
 *    Where the browser can't tell, only one that says so itself: "www.…", or a path behind it;
 *  - `localhost` and an IPv4 address, for whoever runs something there.
 *
 * A name gets `http://`, as in the address bar: Firefox tries `https` first by itself and falls
 * back only if there is none, which an address with `https://` would keep it from.
 *
 * Returns the address to go to, or null: search for it. (Pure.)
 */
export function typedAddress(text: string, hasKnownEnding: (host: string) => boolean | null): string | null {
  const typed = text.trim();
  if (/\s/.test(typed)) return null;
  if (/^https?:\/\//i.test(typed)) return parsed(typed);
  const [, host = "", , rest = ""] = /^([\p{L}\p{N}.-]+)(:\d{1,5})?([/?#].*)?$/u.exec(typed) ?? [];
  const isHere = /^localhost$/i.test(host) || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
  const isName = /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u.test(host) && !/\.\d+$/.test(host);
  if (!isHere && !(isName && (hasKnownEnding(host) ?? (/^www\./i.test(host) || rest !== "")))) return null;
  return parsed(`http://${typed}`);
}

function parsed(address: string): string | null {
  try {
    return new URL(address).href;
  } catch {
    return null;
  }
}

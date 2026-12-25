/**
 * Fediverse addresses (`user@domain`). People and data sources write them in
 * many shapes — `@user@domain`, `user@domain`, `acct:user@domain`, a profile URL
 * (`https://domain/@user`, `https://domain/users/user`) — and servers answer
 * with addresses relative to themselves (`user` for their own accounts). Every
 * comparison goes through `acctKey`, so the same account is one key however it
 * was written.
 */

const USER = "[A-Za-z0-9_][A-Za-z0-9_.-]*";
const DOMAIN = "[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+";
const ACCT_RE = new RegExp(`^@?(${USER})@(${DOMAIN})$`);
const PROFILE_PATH_RE = new RegExp(`^/(?:@|users/|u/|profile/)(${USER})/?$`);

/**
 * Parse an address or profile URL into `user@domain` (domain lower-cased,
 * user as written), or null if it isn't one. `@user` alone is not enough — the
 * domain is what makes it an address.
 */
export function parseAcct(input: string): string | null {
  const raw = input.trim().replace(/^acct:/i, "");
  const plain = ACCT_RE.exec(raw);
  if (plain) return `${plain[1]}@${plain[2]!.toLowerCase()}`;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      const path = PROFILE_PATH_RE.exec(url.pathname);
      // `https://domain/@user@other` is a remote account shown on `domain`.
      const remote = /^\/@([^/]+@[^/]+)\/?$/.exec(url.pathname);
      if (remote) return parseAcct(remote[1]!);
      if (path) return `${path[1]}@${url.hostname.toLowerCase()}`;
    } catch {
      return null;
    }
  }
  return null;
}

/** `user` (local to `domain`) or `user@x` -> `user@domain` / `user@x`. */
export function qualifyAcct(acct: string, domain: string): string {
  const bare = acct.replace(/^@/, "");
  return bare.includes("@") ? bare : `${bare}@${domain}`;
}

/** The comparison key of an address: qualified and lower-cased. */
export function acctKey(acct: string, domain = ""): string {
  return qualifyAcct(acct, domain).toLowerCase();
}

/** Whether two addresses name the same account (`domain` qualifies bare ones). */
export function sameAcct(a: string, b: string, domain: string): boolean {
  return acctKey(a, domain) === acctKey(b, domain);
}

/** The domain part of a qualified address (`user@domain` -> `domain`). */
export function acctDomain(acct: string): string {
  return acct.slice(acct.lastIndexOf("@") + 1).toLowerCase();
}

/** The user part of an address (`@user@domain` -> `user`). */
export function acctUser(acct: string): string {
  const bare = acct.replace(/^@/, "");
  const at = bare.indexOf("@");
  return at < 0 ? bare : bare.slice(0, at);
}

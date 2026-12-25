# Fedi News Dashboard

A client-side news & video dashboard that **runs on top of one real Fediverse
account**. You log in with ActivityPub OAuth from the first launch, and your
**sources are the accounts you follow** — your whole home timeline or a curated
**list** — with a [Discover](#source-discovery) feature to bootstrap that set from
scratch.

From those sources the app pulls every post and boost, **keeps only items that
resolve to a real news article or video**, enriches each with the article's own
metadata (Open Graph / JSON-LD / IPTC), tags it with an **open, learned set of
[topics](#topics)** harvested from that metadata and arranged into a tree, and
ranks it by **popularity relative to each outlet's own baseline** combined with
**your per-topic interest**. The result is a tile wall that fills in
[progressively](#progressive-loading--ordering), so there's something to read at
once; clicking a tile opens the source (a new tab by default — a richer in-app
reader is a later, extension-only extra).

It has **no backend of its own.** One codebase sits behind two seams — a thin
**capability layer** (cross-origin fetch, OAuth, storage) and a **storage facade** —
so the same app runs as:

1. **a dev static site** — pure HTML/JS, no build step, run in a browser launched
   with web-security disabled so it can make the cross-origin calls; then
2. **a universal browser extension** — the same UI and pipeline with the capability
   layer swapped to real extension APIs, from one source tree across Chrome, Firefox,
   Edge, and other Chromium browsers.

An **Android build via Capacitor** wraps that same bundle in a WebView and ships an
APK (see *Mobile (Android)*, below); it is a packaging step plus four backend
implementations, not a fork.

> **Code layout:** see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how this
> design maps onto the directory structure.
>
> **Installing it for someone:** [docs/INSTALL-FIREFOX.md](docs/INSTALL-FIREFOX.md)
> walks through getting the Firefox extension signed by Mozilla (`make ext-sign`)
> and installing it as another person's new-tab and home page. What the app sends where:
> [docs/PRIVACY.md](docs/PRIVACY.md).

---

## Architecture in one line

The app logic — the whole [pipeline](#data-pipeline) and UI — is **identical across
targets.** Everything platform-specific lives in two seams: the
**[network/transport facade](#network--transport-facade)** (cross-origin requests,
OAuth redirect, and — optionally — embedding blocked pages) and the
**[storage facade](#client-side-storage)**. A target is
then just a set of backends behind those seams, never a rewrite — the dev site and
the extension swap network/OAuth/storage implementations, and the later Android
build adds a third set. Respect the two seams everywhere and the app stays portable
by construction — the end state being a single `make` that emits both the browser
extension and the Android app from the same raw source that, with browser security
lowered, also just runs as a static dev page.

---

## Configuration & localization

Two boot-time foundations keep the app tunable and translatable **by
construction** — no magic numbers or user-facing prose are baked into class logic.
Both are loaded once at startup (`src/main.ts`) before anything is constructed,
then read synchronously everywhere.

**All parameters live in [`public/config.json`](public/config.json).** Every
tunable value — thresholds, caps, timeouts, concurrency, endpoints, the OAuth
scopes, the ranking/topic knobs — is there, **grouped by the module/class that
owns it**, so opening the file reads as a map of the codebase:

```jsonc
{
  "ranking":   { "K_BOOST": 2, "BASELINE_WINDOW": 50, "SHRINKAGE_K": 8, "BETA": 1, "CONVEXITY": 2, "GATE_HIDE_EPS": 0.1 },
  "pipeline":  { "metadataEnricher": { "fetchTimeoutMs": 8000, "mentionCap": 5 } },
  "ui":        { "tile": { "hotThreshold": 0.75, "warmThreshold": 0.6 } },
  "discovery": { "wikidata": { "endpoint": "https://query.wikidata.org/sparql", "cacheTtlMs": 604800000 }, "follow": { "maxBatch": 20 } }
}
```

`src/config/Config.ts` defines the typed `AppConfig` and a `DEFAULT_CONFIG` of
**default settings parameters** — the in-code fallback used when the file is
missing or a key is absent, so the app always runs. `config.json` is merged over
those defaults; classes read values via `getConfig()`.

**All strings live in `public/lang/<bcp-47>.json`** — English
([`en-US.json`](public/lang/en-US.json), the base locale) and German
([`de-DE.json`](public/lang/de-DE.json)). The JSON hierarchy mirrors the
**dialogs/views** that own the text (`login.*`, `settings.*`, `interests.*`,
`tile.*`, `tileWall.*`, `app.*`, …). `src/lang/Strings.ts` types them and exposes
`getStrings()`, `format()` for `{placeholder}` tokens, `plural()` for
count-dependent text (`{ "one": …, "other": … }`, chosen by `Intl.PluralRules`),
and `Intl`-based number / percent / clock / relative-time helpers in the active
locale. The JSON is the single source of truth. **Every locale file has exactly
the keys of `en-US.json`** — `npm test` (`scripts/lang.test.mjs`) fails on a
missing or extra key, a placeholder mismatch, wrong plural categories or an
empty string; at runtime a missing key would still fall back to `en-US`.

**Which language:** the user's stored choice (Settings ▸ Language, or the small
switch on the login screen; "Automatic" by default), else the browser's
preferred languages matched against `i18n.supportedLocales` in config (exact
tag, then language: `de-AT` → `de-DE`), else `i18n.defaultLocale` (`en-US`).
`main.ts` resolves it before anything renders and sets `<html lang>`; changing
it reloads the page. To add a language: drop `public/lang/<tag>.json` with every
key, add the tag to `i18n.supportedLocales`, and (for the extension's store
name/description) `public/ext/_locales/<lang>/messages.json`.

The standalone `file://` build can't `fetch`, so `npm run standalone` inlines
config.json and every lang file (as a `{ tag: strings }` map) as globals the
loaders read first.

> **Adding a parameter or string is a fixed procedure** (extend the type, add the
> default/value, read via `getConfig()`/`getStrings()` — never a literal). It is
> **mandatory for all future work** and documented in [`AGENTS.md`](AGENTS.md).

---

## OAuth-first account model

There is no global "Fediverse login" — auth is per **instance**:

1. Ask the user for their instance domain (a handle like `@me@mastodon.social` or a
   profile address works too — the domain is taken out of it).
2. `POST /api/v1/apps` on that instance → `client_id` / `client_secret` (dynamic
   registration; reused for further attempts for `auth.registrationReuseMs` only, and
   only for the scopes and redirect address it was made with — an old one may be gone
   on the server, and a server refuses scopes the app wasn't registered for).
3. OAuth2 Authorization Code flow with a random **`state`** (checked on return) and
   **PKCE** where supported.
4. Exchange code → access token. Scopes (`auth.scopes`): `read`, plus
   `write:follows` and `write:lists` so [Discover](#source-discovery) can follow
   outlets and file them into a list. The granted scopes are stored with the token;
   older read-only sessions get an "Allow following" sign-in, profile kept.
   A server that refuses these scopes — when the app registers, or with
   `error=invalid_scope` from its authorize page — is asked once more for
   `auth.readOnlyScopes` (`read`): the news work there, following doesn't.
5. Persist token + instance + client creds (see [Client-side storage](#client-side-storage)).

**When it goes wrong, say so plainly.** Failures at the net / auth / API boundary
are typed `AppError`s with a `kind` (`auth`, `signIn`, `network`, `timeout`,
`server`, `rateLimited`, `notFound`, `rejected`, `unknown` —
[`NetErrors.ts`](src/platform/net/NetErrors.ts)), and the UI maps kinds to friendly
text plus the one action that helps ([`statusText.ts`](src/ui/statusText.ts)) —
never a raw `Error.message`. A token exchange that fails after the redirect shows
why on the login screen instead of landing there silently; a token the server
rejects (401/403) turns into a **"Sign in again"** action that re-runs OAuth for the
same instance. Saying no on the server's page, or closing it, ends the attempt with a
message. A feed list that was deleted on the server falls back to the home timeline.

**Logout asks what to keep.** The logout dialog offers *"Keep my interests, hidden
websites and settings on this device"*, ticked by default (the same person signs
back in): the session and cache are wiped, the learned profile stays — except the
feed-source list choice, which belongs to the account. Unticked (someone else will
use the device), the profile is wiped too. Every other open tab reloads to the
login screen.

**Feed source — home timeline or a list.** By default the app reads the user's
home timeline (`/api/v1/timelines/home`); alternatively it can revolve around a
specific Mastodon **list** (`/api/v1/timelines/list/:id`), so the dashboard covers
a curated subset of sources rather than everything the account follows —
[Source discovery](#source-discovery) can populate either. Either way it inherits the
Mastodon preview **card** (`type`/`title`/`description`/`image`/`provider_name`) per
linked item, and curation lives **on the instance**, not inside the app. Fetching is
incremental (`since_id` deltas plus a bounded backfill), so an idle feed loads
[progressively](#progressive-loading--ordering) rather than re-reading the whole
timeline.

We process both **`Create`** (original posts) and **`Announce`** (boosts,
resolving the remote object) so "articles boosted by actors" are included.

---

## Source discovery

The wall is only as good as the accounts it reads. **Discover** (the header button,
the empty wall's *"Find news accounts to follow"*, and — once per sign-in — by itself
when the first load finds no news) fills an empty account with news outlets in a few
clicks, with no hand-maintained list in the code.

1. **Pick the outlets' language** (defaults to the UI language; `de`, `en`, `fr`,
   `es`, `it`, `nl` in `discovery.wikidata.languages`), then optionally a country,
   an outlet type (public broadcasters, radio & TV, newspapers & magazines, online
   news, news agencies — only types present are offered) and a search over name,
   address and description.
2. **Candidates come from two providers** (`discovery/CandidateProvider`; both
   run in parallel, one failing doesn't sink the other):
   - **Wikidata** ([`WikidataClient`](src/discovery/WikidataClient.ts)): many news
     organisations' items carry a **Mastodon address** (P4033) — community-maintained,
     so also open to mistakes and vandalism (see *Impostors* below). One SPARQL query
     per language returns every item that has an address, is of a news-media class
     (P31 in `discovery.wikidata.classes`) or works in investigative journalism (P101;
     ProPublica and Correctiv are only classed as "nonprofit organization") and is in
     that language (P407) or — stating none, as broadcasters often don't — from one
     of its countries (P17), with label, description, website (P856), logo (P154),
     its sitelink count, and whether it is **satire** (class or genre in
     `satireClasses`). Academic journals are left out, and so are outlets published in
     several languages whose country isn't one of this language's (Le Monde states
     English for its English edition; its account posts in French). The query starts from the ~11k items with an address
     (`hint:optimizer "None"`); starting from "everything in Germany" times out.
   - **Publisher-run servers** ([`DirectoryProvider`](src/discovery/DirectoryProvider.ts)):
     ARD's `ard.social`, ZDF's `zdf.social`, heise's `social.heise.de`
     (`discovery.publisherInstances`) — every local account there is the
     publisher's or its staff's, so the server's public profile directory
     (`/api/v1/directory?local=true`) is a list of official accounts. Mastodon has no
     field that tells an editorial desk's account from an editor's own, so where both
     live on one server (`staffAccounts`: heise) an account is listed as an **outlet**
     only if Wikidata has it on something other than a person, or it is marked as
     automated. People (Wikidata: human) and accounts nothing identifies form a
     separate group, *"Journalists"*, below the outlets. This is how
     **tagesschau** is found: its address sits on a Wikidata item with no language or
     country. Which servers count is a fact about who runs them, not a ranking.
3. **Each account is checked on its own server** ([`ProfileLookup`](src/discovery/ProfileLookup.ts)):
   an anonymous `GET /api/v1/accounts/lookup` on the account's home server gives
   followers, the last post day, moved/suspended flags and the profile links the
   server **verified** (Mastodon's own rel="me" check). WebFinger finds the real
   server when the address's domain only delegates. Asking the home servers (spread
   over many hosts, through the scrape pool) instead of the user's server keeps
   Discover from spending the user's API rate limit (300 requests / 5 min) on a list
   of hundreds. At most `discovery.profiles.concurrency` (8) run at once — below the
   scrape pool's size, so the wall's own page fetches still get through — and closing
   the panel ends them. Only public host names are contacted (no IP addresses, no
   `.local` & co.), answers are read up to a size limit, and everything in them is
   shown as plain text. Suspended accounts are dropped, moved ones too if their new
   address is listed; other **moved** ones show where they went
   (Follow follows the new address); no post for `discovery.inactiveAfterDays` (90)
   marks one **inactive** (dimmed, left out of "Follow all"). Results **stream** into
   the panel as they arrive (an async generator; status *"Checking the accounts… 40
   of 153"*).
4. **Order: most followers first**, then notability (Wikidata sitelinks), then name;
   satire carries a *"Satire"* label and comes after the rest. No outlet is ranked by hand; the panel names its sources (*"Sources from
   Wikidata, the free knowledge base, and from servers run by the publishers
   themselves"*, with a link). An outlet that's missing needs a better Wikidata item
   (a Mastodon address and a news class) — or the *"Follow any account"* field, which
   takes any address or profile URL.
5. **Follow in one click; unfollowing asks first** ([`FollowService`](src/discovery/FollowService.ts)):
   the address is resolved on the user's server (`/api/v2/search?resolve=true`,
   falling back to `/api/v1/accounts/lookup`; cached) — only an answer with that very
   address or profile page counts — then `POST /api/v1/accounts/:id/follow`. The button
   shows what the server answered, never a guess; if the answer got lost, the server
   is asked where things stand (`/api/v1/accounts/relationships`). Rows don't re-sort
   while the list is in use, and a click on a row that just moved, or the second half
   of a double-click, does nothing. Whom the user already follows is read once per
   panel (`/api/v1/accounts/:id/following`, at most `discovery.following.maxPages`
   pages), so those rows say *"Following"* without a request each. **"Follow N
   sources at once"** takes the first filtered outlets that aren't followed yet, were
   checked and are active — no satire, no people, no suspiciously new account — at
   most `discovery.follow.maxBatch` (20) per click. It names them, and exactly those
   are followed after a confirmation, one after another with progress and a *Stop*
   button (closing the panel stops it too). A 429 ends it and says when it can
   continue; so do several failures in a row. The summary says how many worked.
6. **Lists: follow first, then add.** In list mode the followed account is also added
   to the wall's list (`POST /api/v1/lists/:id/accounts` — Mastodon only lists
   accounts you follow, so the order matters; a locked account's pending request
   isn't listed); if only that step fails, the row says so. Otherwise the panel offers to put new sources in their own list
   (*"News"*, created once; a list of that title is reused), which Settings can then show alone.
7. **The wall fills at once** ([`SourceSeeder`](src/app/SourceSeeder.ts)): a followed
   account's earlier posts land in the home timeline at most behind the refresh's
   cursor, and the refresh only asks for newer ones. So when the panel closes (or a
   "Follow all" ends) the newly followed accounts' recent posts
   (`/api/v1/accounts/:id/statuses`, no replies, at most `discovery.seed.maxAccounts`
   accounts and `discovery.seed.requestBudget` requests) run through the normal
   pipeline under the refresh lock and are appended to the wall (and posted to the
   other tabs). What a rate limit left over is fetched the next time Discover closes.
   A small server may hold none of an account's earlier posts until somebody there
   follows it — then its next story is the first.

**Impostors.** Anyone can edit Wikidata, so an entry of a well-known outlet can point
at a stranger's account for a while (and a copied list lives up to a week in the
cache). Nothing is followed without a click, the full address is always shown, and
each row says what speaks for it: *"Own server: …"* (the address is on the outlet's
own domain, or on a server the publisher runs — only its owner can create accounts
there) or *"Website confirmed: …"* (the account's server reports the rel="me" check
with the outlet's website; as honest as that server, and as right as the website in
Wikidata, which is why the domain is part of the label). An account younger than
`discovery.newAccountDays` (90) with neither gets a warning and stays out of the
bulk follow. The absence of a mark means nothing: many real outlets have neither.

**Permission.** Following needs the `write:follows` and `write:lists` scopes on top
of `read`; new sign-ins ask for them. A session from before Discover has a read-only
token: the panel says so up front (*"One more step: allow following"*) and a Follow
click points at the button, which signs in again on the same instance — the profile,
settings and wall stay, and Discover reopens afterwards. The app is registered again
because a server refuses scopes the registration didn't name (the cached
registration now remembers its scopes). A 403 from a follow about scopes (a server
granting less) shows the same prompt; one about the account (blocked, not allowed) is
said in its row.

**Cost.** Wikidata: one query per language and label language, ~2–20 s on the public
endpoint (it is often busy; after a 429 nothing is sent until the time it names, and
an older list is used if there is one), plus a small one for whose accounts a staff
server hosts, both cached `discovery.wikidata.cacheTtlMs` (7 days). Publisher directories: one request per
server, cached a day. Profile lookups: one anonymous request per account to its home
server (~150 for German, ~160 for English), cached a day (definite misses 6 h). The
user's server: one request for the own account, a page or two of follows, then two
per follow (resolve + follow, +1 for a list) and one per new account when seeding.
Measured 2026-12-25: German 150 candidates, English 146; all checked 15–20 s after
Wikidata's answer.

**Why not a homepage `rel="me"` sweep (the original plan).** It would have meant
fetching hundreds to thousands of outlet homepages (0.2–2 MB each, some refusing
bots) to find links that are mostly not there. A spot check of 18 major German and
English homepages found a `rel="me"` link on three (tagesschau, ZDF, ProPublica) —
all covered by Wikidata or a publisher directory; Zeit and the Guardian
answered 403. The account's own server already performs that verification and
reports it (`verified_at` on profile fields), which Discover shows. So the sweep was
dropped; outlets missing from Wikidata are best fixed there, where every user gains.

> Coverage: high for German public broadcasters and independent / tech media
> (tagesschau, ZDF, NDR, BR, Deutsche Welle, FAZ, taz, heise, Der Standard,
> netzpolitik.org) and investigative newsrooms (ProPublica, Correctiv), lower for
> large commercial outlets, many of which aren't on the
> fediverse (Spiegel, Zeit, Süddeutsche, the Guardian have no address on Wikidata;
> the BBC's channels stopped posting on their own server). About a third of the English addresses haven't
> posted in 90 days — which is what the "inactive" flag is for.

---

## Network / transport facade

Every HTTPS request — instance API calls, Discover's lookups, article scrapes —
goes through **one async facade**, the twin of the storage facade. It normalizes the
*request* and the *response* (callers don't care that some routes return a real
`Response` and others a plain object) and hosts the cross-cutting concerns; only the
backend underneath changes per target.

```ts
interface NetRequest {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;       // uniform AbortController / native timeout (headers + body)
  rangeBytes?: number;      // cap the download (Range: bytes=0-N)
  responseType?: "text" | "json";
  maxBytes?: number;        // hard cap on what text() reads: streamed + cancelled (fetch) or Range (native)
  readUntil?: (soFar: string) => boolean;  // early stop for a streamed text() (fetch only)
}
interface NetResponse {
  finalUrl: string;         // after redirects — needed for canonical URLs
  status: number; ok: boolean;
  headers: Record<string, string>;   // lower-cased keys (e.g. Link)
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}
interface NetBackend { request(req: NetRequest): Promise<NetResponse>; }
```

**Two backends, not three** — the dev page and the extension run the *same* code:

- **`FetchNetBackend` — dev page *and* browser plugin.** Plain `fetch` already returns
  a real cross-origin `Response` in both; only the *reason* it's allowed differs
  (web-security off vs `host_permissions`), not the API. Thin wrapper: `AbortController`
  for `timeoutMs`, a `Range` header for `rangeBytes`, lower-case the headers, copy
  `response.url` into `finalUrl`.
- **`CapacitorNetBackend` — Android.** The only genuinely different route: the
  WebView's `fetch` is CORS-blocked, so requests go through `CapacitorHttp.request()`
  (native stack, no CORS). Adapt its `{ data, status, headers, url }` onto
  `NetResponse`; `Range` rides as a request header (native honors it, but returns the
  full body if the server ignores it). It also synthesizes `ok` from `status`,
  lower-cases the native header keys, and re-serializes an already-parsed JSON body
  so `text()`/`json()` behave exactly as on the fetch backend.

Selected once at boot by feature-detection (`isNative()` in
[`platform/native/capacitor.ts`](src/platform/native/capacitor.ts), which asks
`Capacitor.isNativePlatform()` → native, else fetch). The existence of the
`Capacitor` global is **not** enough on its own: Capacitor injects it on its web
target too. The global `CapacitorHttp` fetch/XHR patch stays disabled — it would
shadow `fetch` underneath the facade instead of plugging into it.

**The facade earns its keep by centralizing what the rest of the doc needs:**

- **Two independent concurrency pools** in front of `backend.request()`, so API
  calls never queue behind slow article scrapes: `api()`/`request()` (the user's
  instance — `net.apiConcurrency`) and `scrape()` (third-party pages —
  `net.scrapeConcurrency`, plus a **per-host cap** `net.scrapePerHost` so a burst
  of links to one outlet neither hammers it nor hogs the pool).
  [Source discovery](#source-discovery)'s Wikidata query, publisher directories and
  per-account profile lookups go through the scrape pool too.
- **Rate limits, in one place.** Every `api()` response feeds a per-host
  `RateLimitGate`: a 429 closes the host until `X-RateLimit-Reset` (corrected for a
  wrong local clock where the `Date` header is readable, never longer than
  `net.rateLimit.maxBackoffMs`; else
  `Retry-After`, else an exponential backoff), and `X-RateLimit-Remaining` at the
  configured reserve (`net.rateLimit.minRemaining`) closes it pre-emptively so a
  background refresh never drains the user's 300-req/5-min window. While closed,
  `api()` throws `RateLimitedError` **without sending**, so a refresh tick stops
  spending requests instead of queueing them.
- **Auth injection** — a thin `api()` helper reads the `Bearer` token from the
  [storage facade](#client-side-storage) and attaches it, so the token is touched in
  exactly one place.
- **Timeouts, always.** Instance calls (`api()`, `request()`) get
  `net.apiTimeoutMs` (15 s) unless they set their own, and every request with a
  timeout also races a hard deadline (`+ net.deadlineGraceMs`) — a backend that
  ignores its timeout is abandoned and its pool slot freed. A hung call can no
  longer stall the refresh-lock holder and with it every other tab. No answer at
  all surfaces as a typed `NetworkError` (`network` / `timeout`).
- **Defaults** — the `User-Agent` and default timeouts wrap here (Wikidata also
  gets `Api-User-Agent`, which browsers don't strip); Discover's caches, with
  negative TTLs, live in the discovery classes, in the CACHE tier.

One asymmetry to remember: fetch backends can truly stream-abort (`maxBytes` /
`readUntil` cancel the download mid-body), while the native backend relies on
`Range` alone (it turns `maxBytes` into a `Range` header and truncates).

---

## Client-side storage

All persistence goes through **one async facade** that the app and pipeline call
exclusively — they never touch `browser.storage`, IndexedDB, or any native store
directly. `tier` is a first-class argument, so the *active backend* decides where
each tier physically lives and applies its policy (isolate secrets, sync the
profile, never export secrets). This facade is the storage half of the two-seam
architecture: a new target is a new backend, not a rewrite.

```ts
type Tier = "SECRET" | "PROFILE" | "CACHE";

interface StorageBackend {
  get(tier: Tier, key: string): Promise<unknown | null>;
  set(tier: Tier, key: string, value: unknown): Promise<void>;
  delete(tier: Tier, key: string): Promise<void>;
  list(tier: Tier, prefix?: string): Promise<string[]>;
}
```

One backend is chosen once at boot by feature-detection, and the three map exactly
onto the build targets:

- **`DevIndexedDBBackend` — the static CORS dev page.** Every tier in page-origin
  IndexedDB. Zero isolation, dev-only — acceptable *only* because the
  web-security-disabled profile is already unsafe. Never a real account here.
- **`ExtensionBackend` — the browser plugin.** `SECRET` → `storage.local` (a context
  page JS can't reach — that isolation, not encryption, is the real protection;
  optional WebCrypto at rest), `PROFILE` and `CACHE` → IndexedDB (quota-free under
  `unlimitedStorage`). `storage.sync` is deliberately **not** used: its hard caps
  (100 KB total, 8 KB/item, unaffected by `unlimitedStorage`) can't hold the
  learned topic tree — profile portability is via export/import instead.
- **`AndroidBackend` — Capacitor.** Same interface, same split as the extension:
  `SECRET` → `Preferences` (app-private SharedPreferences), `PROFILE`/`CACHE` →
  IndexedDB, which works unchanged in the WebView (so both IDB tiers reuse `IdbKv`
  verbatim). Preferences rather than a Keystore-backed plugin, for the same reason
  the extension uses `storage.local`: under the Android sandbox the store is already
  unreachable by anything but this app, and *that* isolation is the protection.
  It is also the practical choice — `wipeSession`/`exportProfile` need `list()`, and
  most secure-storage plugins cannot enumerate their keys, which would force a
  companion key index just to make logout work. `Preferences.keys()` enumerates.

What each tier holds, and where it routes:

| Tier | Holds | Dev page | Plugin | Android |
|---|---|---|---|---|
| **S — Secrets** | access token, per-instance `client_id`/`secret`, scopes, instance | IndexedDB (dev-grade) | isolated `storage.local` [+WebCrypto] | `Preferences` (app-private) |
| **P — Profile** | learned topic tree + **per-topic affinity `a∈[−1,1]` + lock flags** (learned from opens / "not interested", or set in the dialog), **blocked outlet domains**, the start page's choices (shortcuts, weather town, daily clip, reader view, helper's name, simple mode; the setup steps stay on the device), the user-edited knobs (time span, first-paint share, re-sort and refresh intervals), the header's All / Articles / Videos choice, the UI language, the feed source (home or a list — account-bound) | IndexedDB | IndexedDB | IndexedDB |
| **C — Cache** | items + metadata + scores + read flags, per-outlet baseline **ring buffers**, **tag co-occurrence counts**, follows snapshot | IndexedDB | IndexedDB | IndexedDB |

**Token (tier S).** A cookie can't carry it — no same-origin backend to receive it,
the API wants an `Authorization: Bearer` header, and the secure `HttpOnly` variant is
unreadable by the JS that must send it — so safety comes from an *isolated* store:
page-unreachable in the plugin, app-private under the Android sandbox, explicitly
unsafe on the dev page. Keep instance + client creds + scopes beside it; logout calls
`/oauth/revoke`.

The ranking, learning and topic knobs (`K_BOOST`, `BETA`, `CONVEXITY`,
`GATE_HIDE_EPS`, `SUBSUMPTION_MIN`, …) are *not* in the profile: nobody edits
them per user, they are operational defaults read from `config.json`. The user's
lasting say in the ranking is the per-topic affinity, which is.

**Profile (tier P) is the portable bit** — the user's interests, hidden websites
and settings. Its canonical form is a versioned `profile.json` that Settings
saves and loads ("Back up or move your settings", see below). The plugin keeps
the profile in local IndexedDB rather than `storage.sync`: the learned topic tree
quickly outgrows sync's hard 8 KB-per-item / 100 KB-total caps (which
`unlimitedStorage` can't lift), so automatic cross-device sync is dropped in
favour of the file. (A future *compact-subset* sync — just the small knobs +
blocked-outlet domains, never the tree — could restore it.) Secrets and cache
are never exported or synced.

### Moving to a new computer, or keeping a backup

**Settings → Back up or move your settings → Save my settings to a file**
downloads `fedi-news-settings-<date>.json`: your interests (every topic's
affinity and lock), hidden websites, the settings you changed and your language.
On the other computer (or after a reinstall), sign in, open Settings and choose
**Load settings from a file**. The app checks the file, says what it will
replace, and only then swaps your settings and reloads (every open tab reloads
with it). Your sign-in is never in the file — you sign in on each device — and
neither is the choice between "everyone I follow" and a list, because a list
belongs to one account; that choice stays as it is on the loading device. The
grouping of topics into a tree rebuilds itself from new posts after the move;
your likes, dislikes and locks come along unchanged. Keep the file somewhere
private: it reveals what you read about.

Available on the dev page, the standalone page and the browser extension. **Not
on Android yet:** the WebView can't hand out a downloaded file and the app ships
no file-saving plugin, so the Android build hides both buttons.

How it works (`app/ProfileTransfer.ts`, `ui/ProfileTransferSection.ts`,
`platform/files/FileTransfer.ts`):

```json
{ "app": "fedi-news-dashboard", "format": 1,
  "exportedAt": "2026-12-25T10:00:00.000Z", "appVersion": "0.1.0",
  "entries": { "topics:tree": { "rev": 3, "value": { … } },
               "blockedOutlets": { "rev": 1, "value": ["…"] }, … } }
```

- **Export** copies the portable PROFILE keys (`topics:tree`, `blockedOutlets`,
  `feedKnobs`, `progressiveKnobs`, `backgroundRefresh`, `wallFilter`, `uiLocale`, the outlet
  lists `primarySources`, `regionalOutlets`, `satireSources`, and the start page's `shortcuts`,
  `weatherPlace`, `dailyClip`, `readerView`, `helperName`, `simpleMode`) with the storage
  revision each was written with, skipping any whose revision is stale. Account-bound keys
  (`feedSource`, `setupState`), SECRET and CACHE are never read. The download is a Blob behind
  an `<a download>` — no `window.open`, no new tab.
- **Import validates the whole file before touching anything:** size cap
  (`profileTransfer.maxFileBytes`), JSON, app id, envelope `format` (a newer one
  is refused with "update the app first"), only whitelisted keys (an unknown,
  secret or account-bound key rejects the file), and a strict shape/range check of
  every value (affinities in −1..1, knobs within the clamps Settings uses, a
  supported language). An entry whose revision differs from what this build
  expects is **skipped and named** in the confirmation, and what the device has
  there now is kept — no migration (AGENTS.md Rule 4); if nothing is usable the
  file is refused. A topic tree whose links don't form a proper forest (missing or
  circular parents) is loaded flat; the next refresh regroups it.
- **Apply**, after the confirmation, runs under the refresh lock: in one storage
  transaction, write the entries and delete every other PROFILE key except the
  account-bound and skipped ones (parts missing from the file fall back to
  defaults); then drop the wall cache (it was ranked with the old interests), post
  `profileReplaced` on the wall channel so other tabs reload, and reload. If
  writing fails, or the tab is closed halfway, the previous profile is still there
  untouched.

---

## Data pipeline

```
LOGIN (OAuth, one instance)
   │  home timeline or chosen list   (Create + Announce→resolve, since_id deltas)
   ▼
candidate posts ── dedup by canonical URL, aggregate engagement across sharers
   │
   ▼
FILTER: keep only article|video
        (card.type → native video → link where no card will come → page @type)
   │
   ▼
ENRICH (reverse fetch the linked page): JSON-LD ▸ OG ▸ IPTC
        → title/desc/image/section/tags/type + og:video / twitter:player / VideoObject
   │
   ▼
VIDEO: VideoResolver — playable file or allowlisted player? (card + attachments + page)
   │
   ▼
TAG: normalize the harvested tags into an open topic vocabulary, learn the
     tree from how tags co-occur (no fixed list, no LLM)
   │
   ▼
CLASSIFY: front-page section (JSON-LD ▸ breadcrumb ▸ meta ▸ URL ▸ outlet ▸ tags)
          + flags: opinion, satire, paywalled, live
   │
   ▼
RANK: popularity p = blend(per-outlet zscore, absolute zscore) of ln(1+E) ∈ (0,1)
      score = (p + BETA·boost)·gate   (boost: idf-weighted love; gate: tree-aware hide)
   │
   ▼
RENDER: tile wall (hover-enlarge, fills in progressively) → click → open in new tab (v1)
   │
   ▼
PERSIST: tiers S / P / C — the rendered wall is cached, so reopening repaints instantly
   │
   ▼
REFRESH (every ~10 min, one tab at a time): since_id delta → append new items,
        re-score existing tiles within a per-tick request budget, complete the
        24 h time span if anything is missing, prune > 36 h —
        see "Continuous updates" below
```

### Filtering (articles & videos only)

Most raw posts are discarded here, so the visible tile set is far smaller than the
fetched volume — which is what keeps the
[progressive backfill](#progressive-loading--ordering) tractable. Cheapest signal
first; discard anything matching none:

1. **Mastodon card `type`** (free from the timeline): `video` → video;
   `link`/`rich` → candidate article (confirm in 3) — unless the link's host is
   a video platform (`pipeline.contentFilter.videoHosts`), then a video; `photo`
   → discard.
2. **Native Fediverse video**: a `video`/`gifv` media attachment on a post
   without a link card.
3. **Page metadata** (the reverse fetch): a page that calls itself a video
   (`og:type video.*`) is a video; otherwise JSON-LD decides — an article node
   (`NewsArticle`, `Article`, …) beats a `VideoObject`, so a news story that
   merely embeds a clip **stays an article** (it may still offer the clip, see
   [Inline video](#inline-video)) — else `og:type article`. A link-card page that
   is neither is pruned.
4. **Known video hosts** (no card at all): the link's host is one of
   `videoHosts` or a subdomain of one — matched on the host name, never as a
   substring (a URL merely *containing* "peertube" is not a video).
5. **Picture + link posts**: Mastodon makes no card for a post with an
   attachment, and many outlets post headline, picture and link — some nothing
   else. The post's first link to an article counts as if it had a card: not
   mentions, hashtags, other posts, social networks or the outlet's own appeals
   for donations and subscriptions
   ([`statusLinks`](src/pipeline/statusLinks.ts)). Rule 3 applies unchanged, so a
   page that isn't an article is pruned. If the page can't be read, the post must
   bring a headline-like line and an article-like address, or it is dropped. The
   same story posted with and without a card is one tile; a shortened link takes
   the address and outlet it leads to. A site that answers with its cookie-consent
   page instead of the article proves nothing: a card item stays as its card
   describes it.

**Link posts without a card yet.** Mastodon generates preview cards
asynchronously, so a post fetched seconds after it was written may link out but
carry no card — it fits none of the rules above *yet*. Rather than lose it (a
`since_id` delta never returns the same status again), the refresher remembers
it as **pending card** ([`PendingCardStore`](src/app/PendingCardStore.ts)) and
re-fetches it on later ticks — at most `refresh.pendingCards.maxPerTick` per
tick, charged to the tick's request budget, and at most `maxAttempts` times. Once
the card exists it enters the pipeline like any timeline status; if none came by
the last look, or the post is older than `maxAgeMs`, it is taken by its link as in
rule 5.

### Reverse metadata fetch

Take the URL from the post, fetch the page, parse richest-wins: **JSON-LD**
(`headline`, `articleSection`, `keywords`, `about`; `VideoObject` for videos) ▸
**Open Graph** (`og:*`, `article:section`, `article:tag`) ▸ **IPTC** (rare,
last resort). The card already covers display fields, so this step exists mainly
to recover **section/tags** and confirm type — render from the card immediately,
upgrade the tile when the scrape resolves. Every tag-like signal it finds
(hashtags, `article:tag`/`article:section`, JSON-LD `keywords`/`articleSection`/
`about`, IPTC keywords) is collected raw and handed to the [Topics](#topics) step.

The download is **bounded** (it runs on a weak machine, many pages per cold
start): at most `pipeline.metadataEnricher.maxBytes` (1 MiB of decoded HTML) is
read, and the read **stops early** once `</head>` has been seen *and* a JSON-LD
article/video node is in hand that either carries `articleSection`/`keywords`
itself or comes with a `BreadcrumbList` — everything Open Graph/`<meta>` is in
the head by then. JSON-LD that a CMS emits in the `<body>` (next to the article,
or at the very end) is still caught: without a complete article node the read
continues through the body up to the cap, which holds the whole document of
nearly every news article page while keeping a multi-MB live blog or a
mislabelled binary from stalling the parse. The page is decoded in the charset it
declares (byte-order mark, `Content-Type`, `<meta charset>`) — some German sites still
serve ISO-8859-1. (The native Android bridge can't: it assumes UTF-8.)

### Topics

Publisher tags are inconsistent and endlessly varied, and real interests are
**niche** ("this party", "this league", "this framework"), so there is **no fixed
taxonomy** to map onto. The vocabulary is **open and learned** from the items'
own metadata, and **no LLM** is in the core loop.

**1 — Vocabulary (open).** Each tag harvested by enrichment is folded to a
canonical `TopicId` by [`TagNormalizer`](src/topics/TagNormalizer.ts): case-fold,
strip `#`/punctuation, camelCase multi-word tags, so `social-democrats`,
`Social Democrats` and `#socialDemocrats` all become `socialDemocrats`. Purely
algorithmic; an LLM/embedding merge of semantic near-synonyms (e.g. `SPD` vs
`Sozialdemokraten`) is left as a later option, not a dependency. A tag enters the
vocabulary once its document frequency clears `MIN_TAG_DF` (a noise floor).

**2 — Tree by subsumption (which tags always appear together).** A niche tag is a
**subset** of a general one: a `socialDemocrats` item is almost always *also*
tagged `politics`, but not the reverse. So we learn the hierarchy from
co-occurrence ([Sanderson & Croft subsumption](https://dl.acm.org/doi/10.1145/312624.312671)).
Counting per item — document frequency `df(t)` and pairwise `co(a,b)` — tag **A is
a parent of C** when:

```
P(A | C) = co(A,C) / df(C) ≥ SUBSUMPTION_MIN   // C's items nearly always carry A
df(A) > df(C)                                  // the parent is strictly more common
P(A | C) > P(C | A)                            // and the relation is asymmetric
```

That yields a DAG; a transitive reduction (drop `A→C` when `A→B→C` exists) plus
keeping each child's most specific parent collapses it to a tree. The
[`SEED_TOPIC_ROOTS`](src/domain/taxonomy.ts) (world, politics, business, … —
the old fixed list, now just **seeds**) are inserted as top-level nodes so the
wall is legible from the first post, but the tree stays **open**: any tag past
`ROOT_EMERGENCE_DF` that nothing subsumes becomes its **own emergent root**. The
stream is progressive, so [`TopicHierarchy`](src/topics/TopicHierarchy.ts)
recomputes the tree in **batches** off the accumulated
[`CooccurrenceStore`](src/topics/CooccurrenceStore.ts) rather than per item. The
counts themselves are batched too: tagging an item only adds to an in-memory
delta, written once per pipeline run (counts are additive, so this is exact), and
the store is **bounded** — past `cooccurrence.maxTags` tags / `maxPairs` pairs the
rarest (then oldest) entries are pruned, which is exactly the one-off long tail
that can never clear `MIN_TAG_DF` or a subsumption test anyway.

**3 — Two interest channels that respect the tree.** Each topic stores a single
signed **affinity `a ∈ [−1,1]`** (0 neutral, +1 loved, −1 hidden) in the PROFILE
tree, and [`TopicScorer`](src/topics/TopicScorer.ts) turns it into two
deliberately asymmetric channels (full rationale in [docs/SCORING.md](docs/SCORING.md)):

- **boost** (love) — a weighted **max** over the positive affinities of topics
  that clear the `MIN_TAG_DF` noise floor:
  `boost = β · max_t w(t)·max(0,a_t)^γ ∈ [0,β]`, where `w = specificity × support`.
  *Specificity* (idf, capped at `SPECIFICITY_REF`) damps a loved *broad* root —
  anti-takeover. *Support* (`df/(df+SUPPORT_K)`) damps an *under-attested* tag, so
  a one-off keyword scraped off a single page can't stand in for the subject you
  actually read. Taking the **max** (not a mean) keeps a loved topic immune to
  dilution by a page's stuffed neutral keywords.
- **gate** (hide) — `gate = 1 + min(0, min_t a_eff(t)) ∈ [0,1]`, driven by the
  most-disliked *effective* affinity `a_eff(t) = min(a_t, min over ancestors a)`,
  so hiding a **root** hides its whole subtree. The gate ignores idf, so any
  topic — broad or niche — can pull the score to zero; an item whose gate falls
  under `GATE_HIDE_EPS` is filtered off the wall entirely.

**Interest is learned from behaviour** ([`InterestLearner`](src/topics/InterestLearner.ts))
by a breadth-scaled proportional approach: **opening a tile** moves each of its
topics toward +1 (`a ← a + α·g·s·(1−a)`); the hover **"Not interested"** control
moves them toward −1 (`a ← a − ρ·g·s·(a+1)`). The gain `g = R0/(R0 + df/N)` scales
by how *broad* a tag is (its share of items), so a niche tag learns fast and a
broad root only after sustained disinterest — the breadth correction lives in the
**learning rate**, not the ranking. The split `s = k^(−CREDIT_SPLIT)` shares one
interaction's credit across the item's `k` topics, so a click on a
keyword-stuffed page can't mint a dozen full-strength interests. A topic the user **locks** in the
[Interests dialog](#ui) is skipped by learning. Affinity + lock persist in the
portable PROFILE tree; tiles re-rank on the next
[refresh](#continuous-updates-background-refresh)/reload.

### Ranking

```
E     = favourites_count + K_BOOST * reblogs_count   // summed across distinct sharers
x     = ln(1 + E)                                    // tame the heavy tail (few virals, broad middle, long tail)
p_rel = σ((x - μ̂) / σ̂)                               // z vs per-outlet ring-buffer baseline, shrunk toward the pool
p_abs = σ((x - μ_pool) / σ_pool)                     // z vs the pooled all-outlets baseline (raw virality)
p     = (1 - W_ABS)·p_rel + W_ABS·p_abs   ∈ (0,1)    // normalized popularity
score = (p + β·boost01) · gate                       // boost01, gate ∈ [0,1] (see Topics)
```

`E` sums every distinct status that links the article (a tile keeps all of them);
boosts resolve to the same original status, so each status id is counted **once**.
`E` is not fixed at first sight — engagement keeps federating in, so a tile's
popularity and `score` are recomputed on each [refresh](#continuous-updates-background-refresh).

Each outlet keeps a **ring buffer** of its last `BASELINE_WINDOW` log-engagement
samples keyed by canonical URL: first sight inserts, a refresh **overwrites** the
same item's sample with its matured engagement, so the baseline always reflects
the same items it judges (no age-drift, no double-count). μ/σ are computed over
the buffer and **shrunk** toward the pooled all-outlets baseline by `SHRINKAGE_K`
(a fresh outlet is judged against the pool, then smoothly takes over its own
stats — no `MIN_SAMPLE` cliff), with σ floored at `SIGMA_MIN`. Popularity then
**blends** this outlet-relative sigmoid (`p_rel`, "unusual for this outlet") with
an **absolute** one (`p_abs`, the same engagement z-scored against the pooled
baseline) by `W_ABS`, so a genuinely viral post keeps a floor and a quiet
outlet's modest post can't fully bury it. Because `p ∈ (0,1)`, `boost ≤ β`, and the
gate only suppresses, `score ∈ [0, 1+β]` — interest can promote a niche favourite
above viral noise or hide a topic, but never runs to infinity. This `score`
(ties broken by recency) is exactly what the UI orders by; see
[Progressive loading & ordering](#progressive-loading--ordering) for how a tile
reaches its ranked slot without the wall jumping.

### Continuous updates (background refresh)

The wall isn't a one-shot load — it survives reloads and keeps itself fresh.

- **Instant paint from cache.** The rendered wall is persisted to the CACHE tier
  ([`WallCacheStore`](src/app/WallCacheStore.ts)) and painted on open *before* any
  network — **including day-old tiles**, so there's never a loading screen
  ("rather yesterday's tiles than a spinner"). Stale tiles (source post older than
  `cache.maxItemAgeMs`, 36 h) are dropped only once a refresh has fresher content
  to replace them.
- **Periodic refresh — only when due, only one tab.** A scheduler
  ([`RefreshScheduler`](src/app/RefreshScheduler.ts)) refreshes only when
  `progressive.REFRESH_INTERVAL_MS` (default 10 min; a configurable *Advanced*
  setting) has elapsed since the last **successful** refresh — a timestamp in the
  shared CACHE tier, so it counts refreshes by *any* tab. Reloading, opening the
  start page in more tabs, or switching back to a tab never fetches earlier — also
  when the feed holds no news, or when automatic refreshing is switched off (then
  opening the page refreshes, at most once per default interval);
  hidden tabs don't refresh at all and catch up on becoming visible only if a
  refresh is actually due. A failed refresh backs off for
  `refresh.scheduler.retryMs` instead of retrying on every tab switch.
- **Cross-tab coordination.** The whole cycle runs under one Web Lock
  (`navigator.locks`, taken with `ifAvailable`; an in-tab mutex where the API is
  missing), so with several dashboard tabs open exactly one refreshes. It saves
  the wall cache, then the timestamp, then **broadcasts the delta** (new + re-scored
  items) on a `BroadcastChannel`; the other tabs merge it without touching the
  network. A tab that missed the broadcast (frozen, discarded) sees the newer
  timestamp when it becomes visible and merges from the wall cache instead —
  never re-adding tiles it dismissed. Dismissals are shared too: announced to the
  open tabs and remembered ([`DismissedStore`](src/app/DismissedStore.ts), CACHE,
  `cache.dismissedKeepMs`) for the next ones. The lock and message
  ([`RefreshProtocol`](src/app/RefreshProtocol.ts)) are shared with the Firefox
  extension's background refresher (below).
- **Each tick is two steps sharing one request budget**
  (`refresh.statsUpdater.requestBudget`, default 40 API requests — 13 in the
  background, `refresh.background.requestBudget`; timeline pages
  are capped separately by `pipeline.timelineSource.maxPages`):
  1. **Fetch new items** — [`FeedRefresher`](src/app/FeedRefresher.ts) runs the
     pipeline on a **`since_id` delta**: only statuses newer than the newest one
     the last complete fetch saw (persisted per feed source). The cursor resets
     when the source changes or the wall cache is cold, and a fetch where a later
     page failed keeps what it got (page 1 failing still fails the run) but
     doesn't advance it. When more was posted than one delta fetches (it stops
     after the most recent `pipeline.timelineSource.recentWindowMs`, 3 h — think of
     a night), the skipped stretch is fetched right after (below). Due [pending-card](#filtering-articles--videos-only)
     posts are re-checked first. URLs already on the wall aren't rebuilt or
     re-folded into the baseline (no double-count); only genuinely new articles
     are added, appended to the tail.
  2. **Update existing tiles** — [`StatsUpdater`](src/app/StatsUpdater.ts) is the
     *sole* updater of tiles already shown. Statuses the delta returned for known
     URLs (new sharers, boosts of known posts) update counts for free; the rest
     of the budget re-fetches the **stalest** sharer statuses — visible tiles get
     first call on `visibleShare` of it, the remainder rotates through the reserve,
     so over a few ticks every tile is refreshed and no tick can exceed the
     allowance. It recomputes popularity/`score` (overwriting, never re-folding,
     each refreshed tile's baseline sample) — so a post that gathers favourites or
     boosts after it first appeared climbs the ranking.
- **A day of news, the latest first.** The wall reaches back
  `feed.MIN_TIME_WINDOW_MS` (24 h, "How far back to look" in Settings) and keeps
  stories up to 36 h. The recent stories are shown and saved first; the rest of the
  span — on a first start all of it, after a night away the hours missed — follows
  in small steps (`refresh.poolBackfill`), each saved before the next, at most 12
  timeline pages per run (6 in the background, out of its request budget). A wall
  that is already covered costs nothing extra.
- **Multi-sharer articles.** A tile keeps **all** the statuses that link its
  article with their last observed counts (`sharers`) and sums engagement across
  distinct sharers, so updating *some* sharers in a tick still sums correctly.
  Newly-seen sharers are added, deleted ones (HTTP 404/410) dropped; a transient
  failure keeps the last counts. Boosts resolve to one original status, so each id
  is summed once.
- **New stories: a pill, never a reshuffle.** New and updated scores change the
  correct order, but the wall never reorders under you. When a refresh — this
  tab's, another tab's broadcast, or a cache merge — brings stories that rank onto
  the wall, they're applied in place (changed slots flip) **only while nobody is
  reading**: the page is at the top and the user idle for `ui.wall.idleMs`, or the
  tab is hidden at the top. Otherwise (scrolled down, hovering a tile, a menu or
  dialog open) a **"3 new stories ↑"** pill appears under the header and nothing
  moves; tapping it scrolls to the top and applies them. The same pill — worded
  *"Stories updated: show the latest"* — replaces the old "wall order is out of
  date" banner when the order has drifted far from the ranking or holds aged-out
  tiles: one mechanism, never two competing banners
  ([`wallLogic.decideUpdate`](src/ui/wallLogic.ts), [`UpdatePill`](src/ui/UpdatePill.ts)).
- **Header status.** [`StatusBar`](src/ui/StatusBar.ts) shows *"Updated 5 minutes
  ago"* (live, from the shared last-refresh time, so it's right in every tab), a
  **Refresh** button that goes through the same lock (disabled with progress —
  *"Updating… 3 of 12"* — while it runs; if another tab finishes a refresh while
  it waits, that result is adopted instead of fetching twice), the offline state
  (`navigator.onLine`; coming back online catches up at once), and friendly errors:
  **Sign in again** for a rejected token, **Try again** for network/server
  failures, and a calm *"Paused … trying again at 14:05"* for a rate limit (the
  scheduler waits until the server's reset rather than its usual retry delay).
- **Hang-proof lock holder.** A refresh or "Load older" run holding the lock is
  bounded by `refresh.scheduler.taskTimeoutMs`
  ([`withDeadline`](src/platform/sync/Deadline.ts)): past it the run is abandoned —
  it can no longer write the wall, cursor or timestamp — and the lock is released
  for the other tabs.
- **Settings apply at once.** Changing the feed source or the time span rebuilds
  the wall when the Settings dialog closes (old items and both cursors belong to
  the old feed; other tabs follow the rebuild); the first-paint threshold and
  reconcile interval apply live, the refresh interval restarts the scheduler.
- **Fresh without an open tab (Firefox extension).** The extension's background
  (an MV3 event page) keeps the wall warm so the *next* new tab is already
  current: [`BackgroundRefresher`](src/app/BackgroundRefresher.ts) wakes on one
  `alarms` alarm set for exactly when a refresh falls due (the shared timestamp +
  the interval; a 30-min repeat as fallback), on browser start
  (`runtime.onStartup`, after `refresh.background.startupDelayMinutes`) and when
  the user comes back to the machine (`idle` → active). It runs **the same cycle a
  tab runs** ([`runRefreshCycle`](src/app/RefreshCycle.ts)) on a view-less
  [`HeadlessWall`](src/app/HeadlessWall.ts) built from the wall cache, under the
  same lock (taken with `ifAvailable` — a tab refreshing, loading older or
  rebuilding wins) and the same deadline, writing wall → cursor → timestamp and
  posting the same broadcast, so open tabs merge it and a new tab paints it at
  once and asks for something itself only when its own interval is up. The rules ([`BackgroundPolicy`](src/app/BackgroundPolicy.ts),
  pinned by `scripts/background.test.mjs`): only when due — never more often than
  `refresh.background.minIntervalMs` (30 min) whatever the interval setting — a tab
  opened in between refreshes itself when that is due — with about a third of a tab's
  request budget (nobody is looking at like counts), and
  not at all with the interval at 0 or the *"Keep news up to date in the
  background"* switch (Settings, default on) off; not while signed out, offline,
  or idle for `idleThresholdSeconds` (15 min; Firefox doesn't report a locked
  screen, so locking counts once that time is up). Signing out or turning the
  switch off stops a run in flight: it sends and stores nothing more. Failures are
  quiet — no notifications: a doubling back-off from `retryBaseMs` up to
  `retryMaxMs` (never before a 429's reset), and after a rejected sign-in (401)
  the background stays silent until a refresh succeeds again; the next tab's
  status bar reports whatever is wrong. An event page is suspended after ~30 s
  without extension events or API calls (fetches don't count), so a run in flight
  makes a no-op API call every `keepAliveMs`. Battery saver isn't detectable in
  Firefox extensions (no Battery API), so it isn't considered.
  **Chrome/Edge have no background refresh**: their MV3 service worker has no
  `DOMParser` for the enricher, and an offscreen document can't reach
  `chrome.storage` (where the sign-in lives) — see
  [`src/ext/background.ts`](src/ext/background.ts). There the dashboard tab
  refreshes itself when due, as before.

---

## UI

- **Tile wall**: CSS grid, **at most 4 columns** (the grid width is capped and
  centered so tiles stay a sane size on ultrawide, dropping to 3/2/1 columns as the
  viewport narrows). It starts with the **top `ui.tile.maxVisible` (20) items by
  score**; the rest are held in a **reserve** (still in memory / the wall cache).
- **Endless enough, never jumpy.** At the end of the wall
  ([`WallFooter`](src/ui/WallFooter.ts)) **"Show more stories"** reveals the next
  `ui.wall.showMoreBatch` (12) from the reserve — also automatically as the end
  nears the viewport, up to `ui.wall.autoRevealLimit` (68) tiles, after which it
  waits for a click (no endless doom-scroll). Once the reserve is empty, **"Load
  older stories"** pages further back in the timeline (`max_id` below the oldest
  status the wall covers, at most `pipeline.timelineSource.olderPagesPerClick`
  pages per click, through the same pipeline, refresh lock and deadline) — first
  filling any stretch a refresh skipped since the wall was last covered; the
  results extend the wall at the bottom, ordered after today's stories, and stay
  for `cache.backfillKeepMs` despite their age. When the timeline has nothing
  older, the footer says so: *"You're all caught up."* Both only ever append below
  what's shown.
- **Empty states explain themselves.** No news in the window says *why* ("Nobody
  you follow has shared a news article or video in the last 24 hours") with buttons
  that lead somewhere: look further back, change the time span or list (opens
  Settings at that field), find news accounts to follow (opens
  [Discover](#source-discovery)). A wall emptied by the user's own hiding says so
  too, with *Adjust my interests* and — when blocked websites are the cause —
  *Show hidden websites again*.
  **Hover enlarges** the tile via `transform: scale()` with a raised `z-index` so it
  grows over neighbors without reflowing the grid. Tiles show thumbnail, title,
  outlet, topic chip, popularity indicator, and for a video a large ▶ button
  with its length and host (it plays in the page, see [Inline video](#inline-video));
  a video that can't play here keeps a small ▶ marker and opens the site.
- **Mobile: one tile per row, as a compact row.** At **≤768px** the grid collapses to
  a single column and each tile re-lays out over the same DOM as a Google-News-style
  row — headline left, small square thumbnail right, outlet and topic chips beneath —
  so a phone screen holds ~4 stories instead of 1.5. The badges stack down the
  thumbnail's right edge, the ▶ centres (a video's length moves to the top-right
  corner), and "Not interested" becomes a bar
  across the thumbnail's bottom. Purely a layout change; it lives in
  [`public/styles/responsive.css`](public/styles/responsive.css), imported last so its
  overrides win on source order, and above 768px rendering is unchanged.
- **Dismissing backfills, never shifts.** When a visible tile is dismissed (or an
  outlet blocked), the **best reserve item (rank 21) flips into that exact slot**;
  every other tile stays put. If the reserve is empty the freed slot becomes an
  empty placeholder — the slot is never structurally removed, so nothing repositions.
- **Interest feedback (hover, or always on touch).** On hover a tile reveals a **"Not
  interested"** split-button — on a touchscreen (`hover: none`) it stays visible
  instead, since there is no hover to reveal it with, and the sticky `:hover` scale
  is dropped there for the same reason. Its main part **devalues every topic** on the tile;
  the **▾ caret** opens a dropdown to devalue **one specific topic** or to **block
  the outlet entirely (by domain)**. Blocked domains live in a new PROFILE-tier
  [`BlockedOutletStore`](src/app/BlockedOutletStore.ts) and are filtered out of
  the [pipeline](#data-pipeline) and the cached wall. Opening a tile is the
  positive signal (raises affinity). The dropdown is rendered into `<body>` so the
  tile's `overflow`/hover-`transform` can't clip it.
- **Interests dialog.** The learned topic tree, where each topic has an affinity
  set on a 5-level scale — **Hide · Less · Neutral · More · Love** — plus a 🔒
  **lock** toggle that freezes automatic learning for that topic. Rows show an
  affinity heat-bar; everything (affinity + locks) persists in the PROFILE tree.
- **Reorder & removal animate as a card flip, never a wiggle.** Converging toward
  ranked order and dismissing a tile **swap tile *content* in fixed grid slots**
  (a Y-axis `rotateY` flip — the new item appears to turn in on the tile's
  backside) instead of moving DOM nodes, so the grid never reflows. Removal does a
  forward content-shift and drops only the spare tail node. Honors
  `prefers-reduced-motion` (instant swap). Duration: `ui.tile.flipDurationMs`.
- **Reader (v1): open in new tab.** Clicking a tile opens the source URL in a new
  browser tab; the dashboard stays put. This is the entire reader story for the
  static dev site — it always works and needs nothing special. In Firefox on a
  computer that tab shows an article in the browser's own **reader view** (see
  [Start page](#start-page)).
- **In-app reader (maybe, extension only):** a later, *experimental* enhancement
  for the plugin build could render reading inside the dashboard — either a
  DNR-unblocked `<iframe>` with a right-hand nav rail, or a self-built
  [Reader View](#porting-the-dev-page-to-a-universal-extension) using `@mozilla/readability`
  on the already-fetched HTML. **Skeptical by default:** news sites pour real effort
  into defeating adblockers and content extraction (anti-adblock walls, JS
  framebusting, lazy/obfuscated DOMs, paywalled bodies that never reach the HTML),
  so neither approach will "just work" across outlets. New-tab stays the guaranteed
  fallback regardless.

### Start page

The extension *is* the browser's new-tab page, so it does a start page's jobs too
(`src/startpage/`, all optional, set up under Settings → Start page):

- **My pages** — up to 8 large shortcut buttons (https only, checked strictly),
  opened in the same tab like on any start page. Icons come from the site itself,
  once, when a page is added.
- **Weather** — off until a town is chosen; Open-Meteo (non-commercial use,
  CC BY 4.0), rounded coordinates, fetched with the news at most every two hours.
- **Daily clip** — *tagesschau in 100 Sekunden* or the 20 Uhr edition from the
  official podcast feed, played in the page's own player; opt-in.
- **Reader view** — in Firefox on a computer, articles open in the browser's reader
  view (on by default), falling back to the normal page where the reader has
  nothing to show; closing the tab returns to the page.
- **For the person who helps** — their name for plain messages ("Bitte sagen Sie
  Anna Bescheid"), a record of the setup steps, and a stored simple-mode flag.

None of it costs a request when the page opens. How it works:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#start-page-services); what is sent
where: [docs/PRIVACY.md](docs/PRIVACY.md); the helper's checklist:
[docs/INSTALL-FIREFOX.md](docs/INSTALL-FIREFOX.md#c4-setting-it-up-for-someone--the-helpers-list).

### Inline video

Videos play **on the page**, in a player over the wall — more engaging than a
new tab, and simple: press the big ▶ on a video tile, watch, close.

- **What can play.** `pipeline/VideoResolver.ts` (pure, unit-tested) decides
  from what the pipeline already holds — the card, the attachments, the page's
  `og:video*` / `twitter:player*` / JSON-LD `VideoObject` (harvested by the
  enricher) — and stores a typed `NewsItem.video` (`iframe` | `file`, src,
  poster, size, duration, provider). **A progressive file beats a provider
  player** wherever both are known (no third-party player, no Referer trick,
  plays on every target): a native Mastodon attachment (poster: its
  `preview_url`), a page's mp4 (tagesschau). Otherwise a player from the
  **embed allowlist** (`pipeline.videoResolver.embedRules`): YouTube (always
  rebuilt to `youtube-nocookie.com`), Vimeo (`player.vimeo.com`, `dnt=1`),
  PeerTube `/videos/embed/` on the card's own host, *only* when the card names
  PeerTube (P2P off; that name is the site's own claim, so its player gets a
  tighter `sandbox` without pop-ups, `ui.videoPlayer.anyHostIframeSandbox`), ARTE `/embeds/`, ARD Mediathek `/embed/`, tagesschau
  `~player.html`. Dailymotion (its player answered 403) and ZDF (no embed)
  open on the site. HLS (`.m3u8`) isn't played — Firefox has no native HLS and
  no real source needed it (Mastodon serves mp4); such videos open on the site.
- **Never provider HTML.** The card's oEmbed snippet is parsed into an inert
  document, only the iframe's https `src` is read, matched by exact host + path
  pattern, and the player URL is **rebuilt** from the rule's template with
  whitelisted query parameters. `ui/VideoPlayerDialog.ts` builds the iframe
  itself (`allow`, `sandbox`, `referrerpolicy` from `ui.videoPlayer`) and
  re-checks the URL right before it loads.
- **The player** (`<dialog>` + `showModal`, outside the tile wall, which
  re-renders on every score update): the real aspect ratio (portrait phone
  videos included), full-width on phones, fullscreen; title, outlet and
  description under it, "View post", "Next video" (the next playable video in
  wall order — by itself only in a queue the user started with **"Watch all"**
  under the Videos filter: finite, each video announced with a Stop button, and
  waiting for a click where a provider's player can't say it has ended), and an always-visible **"Video not
  playing? Watch on …"** — a cross-origin frame can't report a refused embed or
  a player-side error. A spinner until the player loads; if that takes longer than
  `ui.videoPlayer.loadTimeoutMs`, a bar above it offers the site while the player
  goes on loading (it stays visible and usable, and the bar goes when it is ready);
  an error removes the player and turns into "can't be played here" with the way
  to the site. ✕, Esc, a click on the backdrop and the browser's Back close it;
  focus returns to the tile's ▶; the player is torn down completely (also on
  logout and wall rebuilds). Playing counts as opening the story for interest
  learning. (Esc can't reach the dialog while the keyboard focus is inside a
  cross-origin player — the other ways still work. Back can take several presses
  if a player added history entries of its own.)
- **Nothing before play.** No player or video file loads until ▶ is pressed,
  and a video tile prefers the poster the instance already serves. A playable
  video on a video platform (`videoHosts`: YouTube, Vimeo) isn't even enriched —
  its page is never fetched, the card and the post's hashtags describe it. Other
  video pages are read like any linked page
  ([docs/PRIVACY.md](docs/PRIVACY.md#3-video-hosts--only-when-you-press-play)).
- **Targets** (`platform/video/EmbedSupport.ts`, chosen in `Bootstrap`).
  YouTube's player refuses to play without a Referer ("Error 153"); an
  extension page sends none. The extension therefore installs, **on the first
  YouTube play** (never at startup), a declarativeNetRequest *session* rule
  that sets `extension.embedReferer` on `sub_frame` requests to
  `youtube-nocookie.com/embed/`, scoped to the dashboard tab (`tabIds`) and to
  frames of its own page (`initiatorDomains`), and removes it when the player
  closes (permission
  `declarativeNetRequestWithHostAccess`: no install warning, acts only where
  host access exists). The dev page sends its origin (`referrerpolicy
  strict-origin`). A `file://` page can't, so YouTube isn't offered there.
  ARD Mediathek's player admits only web parents (`frame-ancestors *`), so the
  Chrome-family extension opens it on the site (Firefox plays it). Android
  plays files but no provider iframes (their own links could navigate the
  WebView away) — those open in a Custom Tab.
- **The wall filter** — All / Articles / Videos in the header — only hides:
  nothing is refetched or dropped, the reserve and "Show more" follow it, an
  empty slice explains itself ("No videos right now" → Show everything), and the
  choice is remembered on the device (PROFILE `wallFilter`). "Articles" are the
  stories to read (an article with a clip included), "Videos" the ones to watch
  here (video tiles and articles whose clip plays on this target; one that only
  opens its site is under "All").

---

## Progressive loading & ordering

Opening the app on an idle feed pulls many missed posts via pagination, so a
complete, correctly-ranked wall takes a while — but the user must see something
immediately. (On a return visit the **cached wall paints instantly**; the steps
below are the *cold-start* path, and background
[refreshes](#continuous-updates-background-refresh) keep it current thereafter.)
Two constraints shape the approach:

- **No count primitive.** Mastodon exposes no total/unread count for timelines or
  lists (markers exist only for home/notifications, and give a *position*, not a
  count), so you can't know how big the backfill will get. **Bound it:** fetch a
  recent window (time-boxed or page-capped) first, complete the last day behind it
  in bounded steps, and offer **"Load older"** for the rest (built: a persisted per-source `max_id` cursor, bounded pages per click,
  a clear end state), using the locally stored `since_id` (lists have no server
  marker) as the lower bound for refreshes. Don't try to fetch "everything since
  last online."
- **Score-sorted order + progressive arrival = reordering,** and the cardinal rule
  is: never reorder what the user is currently looking at.

Approach:

1. **Skeleton first paint** — a fixed screenful of placeholder tiles (not one per
   missed post, which is unknowable) for immediate perceived progress. (Not
   built: the wall repaints instantly from the `WallCacheStore` cache instead.)
2. **Rank-and-show the first page immediately** — render tiles from the preview card,
   upgrade with topic/score as enrichment resolves. Fills the first screen fast.
3. **Freeze the visible region.** Background backfill lands in the not-yet-seen tail
   or behind an "N new stories ↑" pill (built); late higher-ranked arrivals are
   never spliced in above someone who is reading.
4. **Stable layout.** Fixed `aspect-ratio` tiles (size known before images load) +
   `content-visibility`/`contain` + the browser's `overflow-anchor` scroll anchoring
   keep the wall from jumping when content is added.
5. **Append, don't insert;** use a FLIP animation for any unavoidable movement so it
   reads as intentional, not wild.

Moving-target caveat: `score` is never final (popularity keeps federating in, the
per-outlet baseline keeps improving), so there's no single "done" global sort —
stabilize the visible region and rank the tail.

### Three ranks per tile (and reconciliation)

Each post tracks three distinct things:

- **score** — its computed value (`p + BETA·r`, popularity plus interest response).
- **UI rank** — where it currently sits on the wall (its displayed position).
- **global rank** — where its current score says it *should* sit among all loaded
  items.

Because the visible region is frozen, **UI rank deliberately lags global rank** —
that's the whole point (no jumping). The drift between the two is the signal.

**Reconciliation.** Rather than a disruptive full re-sort, the reconcile loop runs
periodically (`RECONCILE_INTERVAL_MS`, ~30 s) and swaps only the **few tiles whose
UI rank diverges most from their global rank**, animated via FLIP — converging the
wall toward correct order in small, calm, bounded steps. Swaps per tick are capped
(`RECONCILE_CAP`), and any tile currently hovered/enlarged is skipped.

**Update pill.** Background [refreshes](#continuous-updates-background-refresh)
can move scores faster than the calm reconcile keeps up — and stale tiles count as
maximally out of place. When the mean UI-vs-global drift crosses
`REORDER_DIVERGENCE_PER_TILE`, the update pill offers *"Stories updated — show the
latest"*; one tap re-sorts the wall in place and drops aged-out tiles. A drifted
order is never rebuilt on its own — only new stories are, and only while nobody is
reading (see [Continuous updates](#continuous-updates-background-refresh)).

---

## Porting the dev page to a universal extension

Target **Manifest V3** (MV2 is disabled on Chrome since Oct 2024; Firefox supports
MV3). The dashboard page and pipeline don't change — porting means **selecting the
extension backends** for the two seams and adding a little MV3 plumbing. Write
against `browser.*` with **`webextension-polyfill`** (runs on Chrome too) and emit
**per-browser builds**, since the manifest and some DNR details differ.

**The seams are already solved by the facades:**

- **Network →** `FetchNetBackend`. In your dashboard (an extension *page*), plain
  `fetch` is cross-origin-allowed for anything in `host_permissions` — the same code
  as the dev page, now legitimate instead of security-disabled. (Content scripts
  can't fetch cross-origin, but the dashboard isn't one.)
- **Storage →** `ExtensionBackend` (`SECRET`→`storage.local`, `PROFILE`+`CACHE`→IndexedDB;
  `storage.sync` avoided — its hard quota can't hold the topic tree).
- **OAuth redirect →** `browser.identity.launchWebAuthFlow` (Chrome + Firefox);
  register its identity URL as the per-instance `redirect_uri`. Per-instance
  `client_secret`s now live in isolated extension storage, not page source.

**MV3 specifics the facades don't cover:**

- **No DOM in the Chrome service worker** → article HTML is parsed in the
  dashboard page; the background refresh runs only in Firefox, whose MV3 event page
  keeps DOM access (an offscreen document would be Chrome's route — not taken, see
  [Continuous updates](#continuous-updates-background-refresh)). Service workers also lose in-memory state on idle, so
  anything that must survive goes through the storage facade, never module globals.
- **Manifest differs per browser:**
  ```jsonc
  // Chrome     "background": { "service_worker": "bg.js", "type": "module" }
  // Firefox    "background": { "scripts": ["bg.js"], "persistent": false }
  ```
  Add `browser_specific_settings.gecko.id` (Firefox); declare `host_permissions`,
  `identity`, `storage`, `declarativeNetRequest` (+ `offscreen` on Chrome); bundle all
  code (MV3 bans remote code) under a strict CSP — which is also what keeps the token
  isolated.
- **In-app reader (optional, experimental).** To read *inside* the dashboard instead
  of opening a new tab: strip framebusting headers via `declarativeNetRequest`
  `modifyHeaders` (Chrome; Firefox can use DNR or its retained blocking `webRequest`)
  to embed the live page, and/or render a `@mozilla/readability` + **DOMPurify** Reader
  View over the already-fetched HTML. Both are best-effort against anti-adblock and
  paywalls (the wall Ground News hits too) — **new-tab stays the baseline.**

**Start page.** The extension page is the browser's **new-tab page**
(`chrome_url_overrides.newtab`, Chrome and Firefox) and, in Firefox, the **home page**
(`chrome_settings_overrides.homepage`, Firefox-only in the build); a fresh install opens
it once and the toolbar button stays. Because it is opened constantly, startup does no
network work of its own: the cached wall paints straight from storage, the refresh
protocol alone decides whether to fetch, the user's lists load only when Settings opens,
and the sign-in page never grabs the focus (the address bar keeps it). Host permissions
are revocable by the user — the page checks them at startup and on every change and
offers to ask again (`platform/ext/HostAccess.ts`).

**Packaging.** One source tree → per-browser zips (`make ext-zip`). For Firefox the
chosen route is **unlisted (self-distribution) signing** on AMO: `make ext-sign` builds,
lints, archives the source, proves it rebuilds byte-identically, submits, and downloads
the signed `.xpi` — see [docs/INSTALL-FIREFOX.md](docs/INSTALL-FIREFOX.md), with the
privacy policy in [docs/PRIVACY.md](docs/PRIVACY.md). Public store listings (Chrome Web
Store, AMO listed, Edge Add-ons) remain possible from the same zips.

---

## Mobile (Android)

**Built.** `make apk` produces an installable APK: Capacitor wraps the same web
bundle in a WebView, and four backends behind the existing seams make it a real
client rather than a hosted web page. The guardrails below were the point — because
they were respected, the port was those four backends plus a packaging step, not a
rewrite. They still bind all future work.

### Building it

```bash
make android      # web assets only -> dist-android/www
make apk          # debug APK       -> build/fedi-news-debug.apk
make apk-release  # release APK, signed if a keystore is configured
adb install -r build/fedi-news-debug.apk
```

`make android` needs nothing but Node. **The Gradle step needs a JDK and an Android
SDK** (`ANDROID_HOME` or `ANDROID_SDK_ROOT`) — so `apk` *skips itself with a notice
and still succeeds* when neither is present, which is why plain `make` keeps working
on a Node-only machine.

The `android/` project is **committed**, because two files in it are hand-edited: the
deep-link `<intent-filter>` in `app/src/main/AndroidManifest.xml`, and the version +
optional signing wiring in `app/build.gradle`. Everything generated (`build/`,
`.gradle/`, `local.properties`, the copied web assets) is gitignored. Release signing
is opt-in via `android/keystore.properties` or the `ANDROID_KEYSTORE*` environment
variables; with neither, `assembleRelease` still succeeds and emits an unsigned APK.
Signing material never enters the repo.

### What the target adds

- **Network** → `CapacitorNetBackend` over `CapacitorHttp` (see
  [Network facade](#network--transport-facade)).
- **Storage** → `AndroidBackend`: `Preferences` for tier S, IndexedDB for P and C
  (see [storage](#client-side-storage)).
- **OAuth** → `CapacitorAuthFlow`: the authorize page opens in a **Chrome Custom Tab**
  (never the app's own WebView, which would tear the app down and which instances
  rightly distrust), the instance redirects to the app's custom scheme
  (`auth.androidRedirectUri` in `config.json`, which must match the manifest's
  intent-filter byte for byte), and the `?code` returns through `appUrlOpen` — or
  through the launch URL when the deep link cold-started the app. PKCE stays on, and
  `server.androidScheme` **must** be `https`: `crypto.subtle` is only available on a
  secure origin, and without it the S256 challenge cannot be derived.
- **Opening articles** → an `Opener` seam. `window.open` / `target="_blank"` inside a
  WebView either does nothing or navigates the app away, destroying the wall, so the
  tile click and the "view post" link both route through `Opener` — a new tab on the
  web, a Custom Tab on Android.

The web bundle imports **no** `@capacitor/*` package: like `webext.ts` does for
`chrome.*`, [`platform/native/capacitor.ts`](src/platform/native/capacitor.ts) reads
the bridge lazily off `globalThis`. The dev page has no bundler and resolves bare
specifiers through an import map listing only `tslog`, so a static Capacitor import
anywhere reachable from `main.ts` would break it. The packages are still real
dependencies — Capacitor discovers plugins from `package.json` and Gradle compiles
them from `node_modules` — they are simply never imported by the JS. Don't "clean
them up".

### The guardrails (still binding)

- **Never call third-party `fetch()` directly from app code.** Always go through the
  network/capability facade. Android's WebView enforces CORS just like a web page, so
  the mobile build supplies cross-origin fetch via a **native HTTP bridge**
  (CapacitorHttp patches `fetch`/`XHR` to native libraries, bypassing CORS) — a
  drop-in *third* network backend alongside dev and extension. This only works if
  cross-origin access was an interface, not a scattering of direct calls.
- **Don't let extension-only APIs leak into app logic.** `chrome.storage`,
  `declarativeNetRequest`, and `identity.launchWebAuthFlow` must stay behind the
  capability/[storage](#client-side-storage) interfaces so
  Android can substitute: Keystore-backed secure storage for tier S, a deep-link /
  Custom-Tab OAuth flow, etc.
- **Keep OAuth redirect-agnostic and PKCE-capable.** A mobile app is a public client
  that can't hold a secret, and its redirect is a custom scheme / app link, not an
  extension identity URL. Don't assume `launchWebAuthFlow`; keep PKCE on.
- **Don't make the reader depend on DNR.** A WebView has no `declarativeNetRequest`,
  so header-stripping isn't available there. Since v1 is new-tab (→ a Custom Tab on
  Android) and the optional reader is `@mozilla/readability` over fetched HTML (which
  the native bridge can supply), this is already fine — just never let DNR become
  load-bearing.
- **Keep the build a portable static bundle.** No hard reliance on the extension
  runtime or extension-page-only assumptions, so Capacitor can copy the same web
  assets unchanged.
- **Mind the bridge for big payloads.** Capacitor warns that moving large data
  native→web over the bridge can be costly — which is another reason the head-only /
  `Range`-capped fetching already planned is the right habit.

Net: respect the capability-layer and storage-facade boundaries everywhere, and the
Android target stays a few backend implementations away — not a rewrite.

**Build target.** One `make` emits the browser extension *and* the Android APK from a
single source tree — the same raw code that, with browser security lowered, runs
directly as a static page. That static page stays the everyday development and
functionality-checking surface while coding; the extension and Android builds are just
packaging steps over identical logic.

---

## Running it

Three ways, same app:

- **Dev server (live edit):** `npm run dev` — `tsc --watch` plus a static server
  on `http://localhost:8080`. This is the everyday surface; ES modules and the
  tslog importmap load over `http://`.
- **Standalone file (no server):** `make` — bundles the TypeScript and CSS into a
  single self-contained **`build/index.html`** you open straight from disk
  (*File ▸ Open*). Bundling is what makes this work: browsers block
  `type="module"` imports and importmaps from a `file://` origin, so everything
  is inlined into one classic script + one stylesheet. `make MINIFY=1` for a
  smaller file, `make check` to type-check, `make clean` to remove the output.

  > Same caveat as the dev page: cross-origin calls (OAuth, timelines, article
  > scrapes) still need the browser launched with web-security disabled. For the
  > full OAuth round-trip, `http://localhost` is friendlier than `file://`
  > (instances want a real redirect origin); `file://` is ideal for working on
  > the UI and pipeline offline.

- **Firefox extension, installed for real:** `make ext-sign` → a Mozilla-signed
  `.xpi` in `dist-ext/signed/` that release Firefox installs permanently via
  *Install Add-on From File*; it becomes the new-tab and home page. Step by step,
  including the one-time Mozilla API key: [docs/INSTALL-FIREFOX.md](docs/INSTALL-FIREFOX.md).
  `make ext-lint` runs Mozilla's linter on the Firefox build.
- **Android app:** `make apk` → `build/fedi-news-debug.apk`, then
  `adb install -r build/fedi-news-debug.apk`. Unlike the two above, this one has no
  CORS caveat at all — the native HTTP bridge isn't subject to it. Needs a JDK and an
  Android SDK; see [Mobile (Android)](#mobile-android).

### Debugging with real data

`npm run debug` is a dependency-free CLI that drives a real, logged-in page over
the Chrome DevTools Protocol so you can inspect **live data from the terminal** —
real statuses, preview cards, harvested metadata tags, pruned candidates, ranked
items, the learned topic tree, and the log stream — for tuning topics/ranking
against actual feeds. Seed a read-scoped token to run headless:

```bash
npm run debug -- login --instance mastodon.social --token YOUR_READ_TOKEN
npm run debug -- samples meta 5     # harvested tags feeding the topic normalizer
npm run debug -- items 20           # current ranked items
npm run debug -- open               # headed; stream logs live
```

The debug surface (`window.__fedi`) is **dev-only** — present only on
`localhost`, never in the extension or standalone builds. Full guide:
[docs/DEBUG.md](docs/DEBUG.md).

No instance at hand? `scripts/dev/verify-wall.mjs` drives the dev page in headless
Chrome with a seeded cache and a **stubbed network** (a fake instance and news
pages answered over CDP) and checks the wall end to end — show more, load older to
the end state, the 401 / 5xx / 429 header states, both empty states, the update
pill and auto-apply, logout, and a settings rebuild — saving screenshots at 1280px
and 390px (see [docs/DEBUG.md](docs/DEBUG.md#browser-checks-without-an-instance)).
`scripts/dev/verify-i18n.mjs` does the same for languages: German and English
browsers, the language switch and the stored choice, the German wall, dialogs,
error and empty states (checking nothing overflows or gets cut off), and the
standalone and extension builds coming up in German.
`scripts/dev/verify-profile.mjs` saves the settings to a file and loads it back, and
`scripts/dev/verify-discover.mjs` finds, follows and lists news sources against a
stubbed Wikidata, publisher server and instance — both in German and English, wide
and narrow.
`scripts/dev/verify-firefox.mjs --firefox <path>` checks the Firefox build in a real,
headless Firefox (release tarball, throwaway profile): install, new tab and home page,
the login, a seeded wall painting without network, the refresh only when due, the
host-permission banner, and no CSP violations or errors; with `--video` also inline
playback in the extension page on a seeded wall of real videos (no video-host request
before play, YouTube's Referer rule and header as sent, every provider reaching
playback, teardown — `--offline` skips the parts that need the network).
`scripts/dev/verify-video.mjs` does the same in Chrome — the resolver tables through the
real `DOMParser`, the dev page (play buttons, filter, player dialog in English and
German at 1280px and 390px, every provider playing) and the Chrome extension build.
`scripts/dev/verify-start-page.mjs --firefox <path>` checks the start page in a real
Firefox: no request with shortcuts, weather and the clip in place, reader view and its
fallbacks, setup through Settings with Firefox's consent prompt, the clip and the queue.
`scripts/dev/verify-bg-firefox.mjs` checks the Firefox background refresh against a
local stub instance.

---

## Roadmap

The phased plan (Phase 1 static dev page → Phase 2 extension → Phase 3 later),
including the dynamic-topics work, lives in **[ROADMAP.md](ROADMAP.md)**.

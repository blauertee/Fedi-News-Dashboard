# Installing Fedi News in Firefox (Windows 11)

This guide is for putting the dashboard on a PC, your own or another person's, so that it simply
**is** the start page there: every new tab and the home button show it, with a search field and, if wanted, the most visited sites above the news, for as long as the user leaves it so in Firefox's settings. It runs in ordinary release Firefox, stays installed across restarts and
updates, and needs **no Firefox setting weakened, no server and no background
program** — just one add-on file.

How that works: release Firefox only installs add-ons that Mozilla has signed.
Mozilla signs add-ons for *self-distribution* ("unlisted") for free, without
publishing them anywhere: you upload the build, Mozilla's automatic checks
run, and you get back a signed `.xpi` file that you install from disk. One
command here does the whole round trip.

- **Part A** — one-time setup on your machine (≈ 15 minutes)
- **Part B** — making a signed release (`make ext-sign`, each time)
- **Part C** — on the PC it is for (install, first sign-in, later updates)
- **Part D** — optional automatic updates
- **Part E** — fallbacks, and why other routes were not taken

What the add-on sends where is in [PRIVACY.md](PRIVACY.md).

---

## Part A — one-time setup

You need this repository checked out, Node.js (a current LTS — 22 or 24 — is
best; see the note in B.1), `git`, `zip`/`unzip`, and a free Mozilla account.

1. **Create a Mozilla account.** Go to <https://addons.mozilla.org/>, click
   **Log in**, and create an account with your email address (or sign in if
   you already have a Firefox/Mozilla account). Confirm the email.
2. **Turn on two-step authentication.** Mozilla requires it for add-on
   developers. Open <https://accounts.firefox.com/settings>, find
   **Two-step authentication**, and set it up with an authenticator app.
   **Save the backup codes** somewhere safe — losing both the phone and the
   codes means losing the account.
3. **Open the Developer Hub once:** <https://addons.mozilla.org/en-US/developers/>.
   Sign in (now with the second step). If it asks you to read and accept the
   **Firefox Add-on Distribution Agreement** and the review policies, or to
   pick a display name, do so — signing doesn't work until this is done.
4. **Create your API key** at exactly this page:
   <https://addons.mozilla.org/en-US/developers/addon/api/key/>
   Click **Generate new credentials**. You get two values:
   - **JWT issuer** — looks like `user:12345678:123`
   - **JWT secret** — a long random string, **shown only once**
5. **Save them in a file called `.env.amo`** in the repository's top folder
   (next to `package.json`):

   ```
   WEB_EXT_API_KEY=user:12345678:123
   WEB_EXT_API_SECRET=paste-the-long-secret-here
   ```

   The file is gitignored, so it never gets committed. Treat it like a
   password: anyone with it can upload add-ons in your name. (You can instead
   export the two variables in your shell; the script checks the environment
   first.) If the secret ever leaks, revoke it on the same page and generate a
   new one.

That's all the setup. Nothing about this links to the repository on GitHub —
the repository can stay private.

---

## Part B — making a signed release

### B.1 Run it

From the repository folder, with everything committed:

```bash
make ext-sign
```

What it does, step by step (it prints each step):

1. **Credentials** — reads `.env.amo` (or the environment). Without them it
   stops and points back to Part A.
2. **Tools** — installs Mozilla's `web-ext` 10.10.0 into `tools/web-ext/` on
   first use (pinned there with its own lockfile, so the app's own `npm ci`
   never pulls it in). *Node.js note:* web-ext's dependencies ask for Node.js
   22 or newer. Node 21 worked in testing (lint and dry run), but if web-ext
   misbehaves, update Node.js first.
3. **Source state** — refuses to run with uncommitted changes. Mozilla gets
   the source of exactly the commit that is built, and their reviewers must be
   able to rebuild it identically.
4. **Version** — every upload to Mozilla needs a **new, higher version
   number**; an old number is rejected forever, even if that upload failed
   review. The script keeps a record of every version it has sent in
   [`release/firefox-versions.json`](../release/firefox-versions.json) (committed,
   so it works on any machine and survives `make clean`) and stops early if
   `package.json`'s version isn't higher. To bump it:

   ```bash
   npm version patch --no-git-tag-version   # 0.9.11 → 0.9.12
   # and the same number in src/app/version.ts (npm test compares them),
   # and a word on what is new in docs/CHANGELOG.md
   git commit -am "chore(release): 0.9.12"
   ```

5. **Build** — `dist-ext/firefox/`, never minified (Mozilla's reviewers read it).
6. **Lint** — runs the same add-on linter Mozilla runs on upload. It must
   report 0 errors. It currently reports one `UNSAFE_VAR_ASSIGNMENT`
   *warning*: a place where markup is built from an `innerHTML` template. What is
   interpolated there is escaped or our own (a project rule), and warnings do not
   block signing.
7. **Source archive** — `dist-ext/signed/fedi-news-dashboard-<version>-source.zip`:
   `git archive` of the commit plus a `REVIEWER-BUILD.md` with the exact build
   environment and commands. Mozilla requires the source for bundled code.
8. **Reproducibility check** — unpacks that archive into an empty temporary
   folder, runs `npm ci` and the build there, and requires the result to be
   byte-identical to what will be uploaded. If this fails, a reviewer would
   reject the upload, so it stops here.
9. **Submit** — `web-ext sign --channel=unlisted` uploads the build and the
   source archive, then waits (up to 30 minutes, `--approval-timeout-min=N`)
   for Mozilla's signature and downloads it.
10. **Result** — the signed file lands in **`dist-ext/signed/`** (e.g.
    `fedi_news_dashboard-0.9.12.xpi`), the version is added to
    `release/firefox-versions.json`, and the next steps are printed.

Then **commit the version record** (the script prints the command). The next
`make ext-sign` refuses to run until you do — that's deliberate.

`make clean` never deletes `dist-ext/signed/`. Still, keep a copy of each
signed `.xpi` somewhere safe: it can't be recreated without a new version.

### B.2 Try it first without sending anything

```bash
make ext-sign SIGN_ARGS=--dry-run
# or: node scripts/sign-firefox.mjs --dry-run
```

Does every step except the upload — no credentials needed. Add
`--allow-dirty` to try it with uncommitted changes (the reproducibility check
then reports the expected differences instead of failing).

### B.3 What to expect

Usually Mozilla's automatic validation passes and the version is signed within
a few minutes; the script downloads it and you're done. Mozilla's own wording
is that it "can take up to 24 hours", and unlisted add-ons can be picked for
**manual review** at any time, before or after signing.

**If it lands in manual review** (the script stops after its wait with
"accepted the upload … but has not signed it yet"):

- Nothing is wrong with your setup. The version is recorded as `submitted`
  (its number is used up); commit the record.
- Mozilla emails the account when the review is done, or if a reviewer has a
  question — answer it from the Developer Hub. The source archive and
  `REVIEWER-BUILD.md` are already attached for them.
- Once approved, download the signed file from the version's page:
  `https://addons.mozilla.org/en-US/developers/addon/fedi-news-dashboard@blauertee.github.io/versions`
  (or Developer Hub → *My Add-ons* → the add-on → versions) and save it into
  `dist-ext/signed/` yourself.
- If it is rejected, the email says why. Fix it, bump the version, run again.

### B.4 Troubleshooting

| Message | Meaning / fix |
| --- | --- |
| `No Mozilla API credentials` | `.env.amo` missing or misnamed keys — see A.5. |
| `401` / `Incorrect authentication credentials` | Wrong or revoked key/secret; generate new ones (A.4). Also check the computer's clock — the key is used to sign a short-lived token, and a clock that is minutes off is rejected. |
| something about the agreement / developer profile | Visit the Developer Hub once in a browser and accept what it asks (A.3). |
| `Version … already exists` | Bump the version (B.1 step 4). |
| `Duplicate add-on ID` | Someone else on AMO already owns `fedi-news-dashboard@blauertee.github.io`. Change `gecko.id` in `public/ext/manifest.firefox.json` to an email-style ID of your own (e.g. `fedi-news@your-domain.example`). Do this **before** the first install: a different ID is a different add-on, with its own data and a new sign-in redirect address. |
| `The rebuild differs` | Something in the build isn't reproducible from the commit (an uncommitted or gitignored input). The list names the files. |
| lint `ERROR` lines | Mozilla would reject the upload; fix those first (`make ext-lint` shows them). |

---

## Part C — on the PC of the person you set it up for

Firefox's labels are quoted in English; on a German Firefox they read:

| English | German |
| --- | --- |
| the add-ons page (`Ctrl`+`Shift`+`A` in both) | Add-ons-Verwaltung |
| Install Add-on From File… | Add-on aus Datei installieren… |
| Add / Allow | Hinzufügen / Erlauben |
| Access your data for all websites | Auf Ihre Daten für alle Websites zugreifen |
| Required data collection: … authentication information | Benötigte Datenerhebung: … Authentifizierungs-Informationen |
| Your new tab has changed. / Keep Changes | Ihre Startseite für neue Tabs hat sich geändert. / Änderungen beibehalten |
| Pin to Toolbar | An Symbolleiste anheften |
| Settings → Home (newer: Home and startup) | Einstellungen → Startseite |
| New windows (older: Homepage and new windows) | Neue Fenster (Startseite und neue Fenster) |
| New tabs | Neue Tabs |
| Firefox Home (Default) | Firefox-Startseite (Standard) |
| Read and modify browser settings | Browser-Einstellungen lesen und verändern |
| Access browsing history | Zugriff auf die Chronik |
| Open previous windows and tabs | Vorherige Fenster und Tabs öffnen |

### C.1 Install (once)

1. Copy the signed `.xpi` from `dist-ext/signed/` to the PC (USB stick, email
   attachment, cloud drive — anything). Use the **signed** file, not
   `dist-ext/firefox.zip`.
2. In **Firefox** (the normal release version; nothing to change in its
   settings): open the menu **☰** → **Add-ons and themes** (or press
   `Ctrl`+`Shift`+`A`).
3. Click the **gear icon** ⚙ next to "Manage Your Extensions" → **Install
   Add-on From File…** → pick the `.xpi` → **Open**.
4. Firefox asks **"Add Fedi News Dashboard?"** It lists:
   - **Access your data for all websites** — needed to read the news pages the
     posts link to (title, picture, summary). Keep it.
   - **Required data collection: … authentication information** — Firefox's
     wording for "this add-on signs in to an account": the sign-in with the
     user's own Mastodon server. Nothing goes to the developer; see
     [PRIVACY.md](PRIVACY.md#the-data-collection-label-firefox-shows-at-install).

   Click **Add**. If Firefox then offers to **pin** it or to allow it in
   private windows, pinning is fine; private windows are not needed.
5. The dashboard opens in a new tab by itself (only on this first install).

### C.2 New tabs and the home page

With the installation the dashboard is the **new-tab page** and the **home page**
(the page new windows and the start of Firefox show). The install prompt
does not mention that; Firefox tells the user the first time each is seen:

- the first new tab shows **"Your new tab has changed."** → click **Keep Changes**;
- the first time the home page opens, **"Your homepage has changed."** → **Keep Changes**.

The other button there, **Manage New Tabs** or **Manage Homepage**, opens Firefox's
settings at the right place. By itself it changes nothing: under **Settings → Home**
there is a choice for **New windows** and one for **New tabs**, each with "Firefox Home"
and "Extension (Fedi News Dashboard)". Either can be given back to Firefox on its own, and
taken up again, at any time; the add-on stays installed and its toolbar button keeps
working. The choice survives restarts and updates of the add-on. (Removing the add-on and installing it anew starts from the beginning.)

The setup says the same in its first step, and so does Settings → *Display* on the page.
**Show the current setting** there makes Firefox ask for the permission "Read and modify
browser settings"; it is only used to show which page is set for the two. The page can't change them
itself, nor open Firefox's settings: no extension can. It gives the address to paste, `about:preferences#home`.

**What a new tab shows.** At the top the **date** and, once a town is set, its **weather**; a click there shows the days ahead. Below it a **search field**: it searches with the engine set in Firefox, in the same tab, and opens
what is typed if it is an address. Then one line offers the **most visited sites**; *Show my most visited sites here*
("Meine meistbesuchten Seiten hier zeigen") makes Firefox ask for "Access browsing history", and then the same sites stand there as in Firefox's own new tab, without paid
ones. The ✕ beside it dismisses the offer for good. To pin, rename or remove a site, type `about:newtab` into the address bar: that is Firefox's own new tab, and ours follows it. Both can be switched on and off
in the first step of the setup and in Settings → *Display*. Field and sites work before the sign-in, too. The page behind the toolbar button has neither; date and weather stand in its top line.

Private windows keep Firefox's own page unless the add-on is allowed there. After "Keep Changes", new tabs open
with the cursor in the address bar as usual, so typing a web address or a
search still works straight away.

To have the dashboard come up when Firefox **starts**, leave it chosen for **New
windows**, and in **Settings → General → Startup** leave "Open previous
windows and tabs" **off** (otherwise Firefox restores the old tabs instead).

The **toolbar button** (the blue icon) sits in the toolbar next to the
address bar. It opens the page with nothing but the news: the tab that has it if there is one; pressed in a new tab, that tab; else another. If it ever disappears, click
the puzzle-piece icon → the ⚙ next to Fedi News → **Pin to Toolbar**.

### C.3 First sign-in

On the dashboard, type the user's Mastodon server (e.g. `mastodon.social`;
their full handle, `@name@mastodon.social`, works too), click **Continue to sign-in**
("Weiter zur Anmeldung"), log in on the server's page that pops up and approve the access (reading, plus
following and managing lists — for finding sources, and for following topics if that is
switched on). The window closes and
a short **setup** ("Einrichten") comes up, step by step; *Continue later* ("Später
weitermachen") leaves it for now; it goes on in Settings → *Simple mode*. Meanwhile the first edition is put together. From
then on every new tab shows the page straight away as it was, and fetches new posts
only when the refresh
interval (10 minutes by default) has passed. While Firefox is open the add-on
also refreshes in the background, every 30 minutes (not while nobody is
at the computer), so the first edition after a while is ready at once;
Settings → "Keep up to date in the background" turns that off.

If the account doesn't follow any news outlets yet, the second step of the setup leads to
**Find news sources** ("Nachrichtenquellen finden"); once the setup is left with the page
still empty, that opens by itself (not in simple mode): pick the language,
click **Follow** ("Folgen") next to the outlets the user reads — or
**Follow … sources at once** ("… Quellen auf einmal folgen") after narrowing by
country or type; it lists the names first — and close the panel. Their latest
stories are on the page right away, or with their next posts if your server
didn't know the account yet. The list comes from Wikidata, which anyone can
edit: look at the address under the name before following. It's always there under
**Sources** ("Quellen") at the top.

If a notice at the top ever says **"Stories are missing their pictures
and summaries"** (German: "Bei den Nachrichten fehlen Bilder und
Zusammenfassungen"), the website permission from C.1 was switched off (e.g. in
the add-on's settings). Click **Allow access** ("Zugriff erlauben") and confirm in
Firefox's prompt; the notice disappears. In simple mode the button is behind **What you can do** ("Was Sie tun können").

### C.4 Setting it up, step by step

Written for whoever sets it up for another person; for yourself it is the same list.

Everything here is optional, takes ten minutes, and is done once. The **setup** after
signing in goes through it in this order; every step can be skipped or changed later in
**Settings** ("Einstellungen"), and Settings → *Simple mode* → **Open the setup again**
brings the list back.

1. **Sign in** (C.3) and **follow the news sources** the person actually reads
   (**Sources** / "Quellen").
2. **Languages of stories** ("Sprachen der Meldungen"). Suggested is the page's own; tick the
   others the person reads, or *All languages*. It holds once you press *Next*, strictly:
   what others share in another language isn't shown either. How many stories that leaves
   out, and which, is under Settings → *News*.
3. **Main sources** ("Leitquellen"), up to three: when several outlets report the same
   event, theirs is the article shown, and what they report counts for more on the
   overview. They are chosen among the outlets in the news of the last day.
   In the settings the same window (*Sources* → *Main sources and satire*) has the outlets that are **satire**. Look
   there once if the person follows a satire show: outlets are mostly known, shows mostly not.
4. **Weather** ("Wetter"). Type the town, **Search**; Firefox asks whether the add-on
   may send the **location** — click **Allow**. Then pick the right town from the
   matches. Only a rounded position is stored and sent
   ([PRIVACY.md](PRIVACY.md#5-the-weather-service--only-if-you-choose-a-town)). A click on the
   weather at the top shows the coming hours and days.
5. **Your region** ("Ihre Region"), if a section with news from the area is wanted. Type the town —
   a village will do, and the weather's stands there already —, **Search**, and pick it: the page shows
   which state or canton it is in and fetches the names of the places there, which may take a few
   minutes ([PRIVACY.md](PRIVACY.md#6-your-region--only-if-you-enter-a-town)). Nobody has to wait: the page says when they are there, with a button
   for the edition that has the section. It takes at least three stories besides those in the overview, so it helps to
   follow a paper or broadcaster from there. Without a town there is no such section. Later: Settings → *Sources*.
6. **Text size** ("Schriftgröße"). *Large* and *Very large* scale the whole page. Look at
   it together on that screen. Light or dark is under Settings → *Display*.
7. **Extras** ("Zusätzliches"), three switches:
   - **Open articles in reader view** ("Artikel in der Leseansicht öffnen") is already on:
     articles open as large, plain text in Firefox's reader. Show the person **once** that
     closing the tab (`Ctrl`+`W` or the ✕) brings them back. The reader's **Text and layout**
     button sets the text size; Firefox remembers it. Pages without readable text — and
     stories for subscribers only — open normally by themselves.
   - **Keep up to date in the background** ("Im Hintergrund aktuell halten") is on, too.
   - **Follow topics automatically** ("Themen automatisch abonnieren") is off. Switched on,
     the page follows a hashtag on the person's Mastodon account when they have read a lot
     about a topic over weeks, says so once with *Undo*, and shows a few more stories on
     it. It takes months to become sure. It is quicker to ask the person what they like to
     read about and to set those topics to *Much more* ("Viel mehr") under **Interests**
     ("Interessen"). Agree on it with them: it changes something on their account
     ([PRIVACY.md](PRIVACY.md#1-your-mastodon-server--the-one-you-sign-in-to)). What is
     followed, and why, is listed under Settings → *Topics*.
8. **Finish: simple mode** ("Einfacher Modus"), last, if a plainer page is wanted: it takes Sources and Interests out of the
   top line and leaves text size and appearance in the settings; the rest is
   behind *All settings* ("Alle Einstellungen"). It is a tidier page, not a lock.
9. Open a new tab and check: the page and the weather are there straight away. Show the
   person **"Show n new stories"** ("… neue Meldungen anzeigen") — nothing on the page
   changes until it is pressed or the page is opened after a break — and **Save**
   ("Merken").
10. **Save a backup:** Settings → *Back up and sign out* → **Save to a file**. It contains all of
   the above (but not the sign-in), so a new computer is set up by loading it. On the
   new computer Firefox asks for the location permission again: Settings →
   *Reading and weather* → **Allow**.

### C.5 Updating later

Make a new signed release (Part B, with a higher version), copy the new `.xpi`
over and install it **the same way as in C.1** (Install Add-on From File). It
replaces the old version in place: **the sign-in, interests, hidden websites,
settings and saved stories are all kept.** An update may fetch the news and the weather anew
once, so the first page takes a little longer; what is new is in
[CHANGELOG.md](CHANGELOG.md). Firefox only asks again if a new
version needs new permissions that come with a warning. (The weather's location
permission is optional and asked for only when a town is searched.) (The ones added so far
don't: `declarativeNetRequestWithHostAccess` for playing videos on the page,
`alarms` and `idle` for the background refresh, `search` and `publicSuffix` for the search field
in new tabs. The most visited sites need one that does, so it is asked for only when somebody wants them.)

*Uninstalling* (Add-ons → … → Remove) deletes all of the add-on's data; it takes a
new sign-in then.

---

## Part D — optional: automatic updates

Without this, nothing ever updates by itself (C.5 is the way). With it, that
Firefox checks a small file on the web once a day and installs newer
signed versions automatically.

It needs a **public HTTPS address** for two things: an `updates.json` file and
the `.xpi` files. A private GitHub repository can't serve them (its files need
a login), so use a **separate small public repository** that only holds
releases — e.g. `fedi-news-releases`, with GitHub Pages turned on, giving
`https://<you>.github.io/fedi-news-releases/updates.json`.

1. Sign with the URL baked in:

   ```bash
   make ext-sign SIGN_ARGS="--update-url=https://<you>.github.io/fedi-news-releases/updates.json"
   # or set FEDI_UPDATE_URL=… in your environment / shell profile
   ```

   This writes `gecko.update_url` into the manifest (the reviewer README
   includes the same flag, so the rebuild still matches) and creates
   `dist-ext/signed/updates.json` with an entry for this version: its download
   link (by default the same folder as `updates.json`; change with
   `--xpi-base-url=…`) and the file's SHA-256 hash.
2. Upload the new `.xpi` and the `updates.json` to the releases repository
   (the script prints the exact names). It never uploads anything itself.
3. Install that `.xpi` on the PC once by hand (C.1). From then on, each new
   release only needs step 1 + 2. Keep using the same `--update-url` for every
   release, and keep the older entries in `updates.json` (the script merges into
   the local file; copy the current one from the releases repo into
   `dist-ext/signed/` first if you work from another machine).

**The permanence caveat.** An installed copy keeps checking the `update_url`
of the version it has, until a newer version with a different (or no)
`update_url` is installed. So pick an address you can keep for years. If it
goes away, updates silently stop — nothing breaks, and installing a newer
`.xpi` by hand still works. Only Mozilla-signed files for this add-on's ID are
ever accepted as updates, so a lost address can't be used to push someone
else's code. That's also why it's **off by default**: decide once, on purpose.

---

## Part E — fallbacks and rejected routes

### If Mozilla signing doesn't work out: Microsoft Edge Add-ons

Edge is preinstalled on every Windows 11 PC and runs the **Chrome build**
unchanged (`dist-ext/chrome.zip` from `make ext-zip`). Microsoft's store is
free for developers (Partner Center account), and a listing can be set to
**Hidden** — not findable by search, installable only via its direct link.
Edge then updates it from the store automatically. The Chrome build opens from its
toolbar button only: it claims neither new tabs nor the home page, because
in these browsers undoing that switches the whole extension off.
The trade-off: a store review per update, and the news are read in Edge.

Listing the add-on **publicly** on addons.mozilla.org would also work and
gives free automatic updates, but makes it public and needs a full listing
(description, screenshots, privacy policy) and review.

### Rejected

- **Temporary add-on** (`about:debugging` → "Load Temporary Add-on"): removed
  every time Firefox closes.
- **Unsigned add-on with `xpinstall.signatures.required = false`**: release
  Firefox ignores that setting (only Developer Edition, Nightly, ESR and
  unbranded builds honour it), and turning off signature checks is exactly the
  kind of weakened security this setup avoids.
- **Firefox ESR + enterprise policies** (forcing an add-on in via
  `policies.json`): needs admin rights, a different Firefox, and policy
  management on that PC — far more than one file, and harder to
  undo.
- **A local helper program or local server** (to fetch pages or serve the
  dashboard): a background process to install, start and keep alive on
  someone else's PC — the extension needs none.

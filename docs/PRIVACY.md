# Privacy

**Short version:** Fedi News Dashboard has no server of its own. It talks to
**your Mastodon (or other Fediverse) server**, with your permission, and reads
the **public web pages your timeline links to**. Everything it learns about you
— your interests, hidden websites, settings, the saved wall — stays in your
browser. The developer receives nothing: no account data, no usage
statistics, no crash reports, no analytics, no ads.

This describes the browser extension (Firefox, Chrome/Edge). The Android app
and the standalone page work the same way.

## What stays on your device

Stored only in the browser's storage for this extension (or the app's private
storage on Android), never sent anywhere:

- the address of your server and the sign-in token for it;
- the app registration your server issued to this device;
- your learned interests (the topic tree), hidden websites, language and
  settings;
- the saved wall of stories, refresh cursors and per-website statistics used
  for ranking.

Signing out deletes the token and the saved wall; you choose whether your
interests and settings are kept on the device. Uninstalling the extension
deletes everything.

## What leaves your device, and to whom

### 1. Your Mastodon server — the one you sign in to

- **Signing in.** The extension registers itself with your server as an app
  (name "Fedi News Dashboard", its website, and a redirect address that belongs
  to the extension), then opens **your server's own sign-in page**. You type
  your password there, never into the extension. The access it asks for is
  **reading** (`read`) plus **following accounts and managing lists**
  (`write:follows`, `write:lists`) — the latter only so that Discover (below)
  can follow the news sources you pick. It can't post, delete, send messages
  or change your profile. (Sign-ins from before Discover were read-only; the
  extension asks again only when you want to follow from Discover.)
- **Using it.** With that token it reads your home timeline (or the list you
  picked), your lists (only when Settings or Discover is opened), and the
  current favourite/boost counts of posts on your wall. In Discover it reads
  whom you follow, looks up the accounts you choose, follows or unfollows them
  **only when you click**, adds them to a list if you asked for that, and reads
  their latest posts to fill your wall. On sign-out it asks the server to
  revoke the token.
- Your server sees what it sees for any Mastodon app: your account, your IP
  address, when you refresh, and that you use this app (its registered name,
  and the `User-Agent` "FediNewsDashboard/…" where the browser allows it). Nothing the extension sends adds to
  what your server already holds about you.

### 2. The websites your timeline links to

To show a story's title, picture and summary, the extension downloads the
start of the linked page (at most 1 MiB) and reads the information the site
publishes for link previews. Story pictures are loaded from where the site
hosts them.

- Those sites see a request from your IP address (with the app's
  `User-Agent` where the browser allows setting it) for a page **they
  published and someone on your timeline shared**. The extension sends **no
  cookies** with these page requests and no information about you or your
  Mastodon account. Pictures are ordinary image loads, handled under your
  browser's normal cookie and tracking protection.
- Which pages are fetched depends on your timeline, not on your browsing: the
  extension never looks at the websites you visit.
- Opening a story opens the site in a normal tab — an ordinary visit, under
  your browser's normal privacy settings.

### 3. When you open Discover (finding news sources to follow)

Nothing of this happens on its own on the new-tab page: only when Discover is
opened (by you, or once right after signing in when your page is still empty).

- **Wikidata** (`query.wikidata.org`, run by the Wikimedia Foundation) is asked
  for news outlets with a Mastodon address in the **language you picked**. The
  query contains that language and nothing about you; Wikidata sees your IP
  address and the app's name. A second, equally anonymous query asks which
  accounts on heise's server belong to people. The answers are kept on the
  device for a week.
- **Servers run by publishers** (`ard.social`, `zdf.social`, `social.heise.de`)
  are asked for their public list of accounts.
- **Each listed account's own Mastodon server** is asked for that account's
  public profile (followers, latest post). These requests carry no account
  information and no cookies; the servers see your IP address. Answers are kept
  for a day. The accounts' pictures are loaded from there as well (or an
  outlet's logo from Wikimedia Commons), without saying which page asked. Closing Discover ends the requests.
- An address you type into *"Follow any account"* is looked up the same way
  (on that account's server), and on your own server when you follow it.
- Searching and filtering the list happens on your device.

### 4. Coming in later versions (not in this one)

- **Watching videos inline** will load the player of the video's host
  (e.g. YouTube in its privacy-enhanced "nocookie" mode, or a PeerTube server)
  when you choose to play a video, which lets that host see the play.

This document will be updated when those arrive.

### 4. Firefox and Mozilla

Like every Firefox add-on, Firefox itself checks with Mozilla
(addons.mozilla.org) about add-ons it has installed — for blocklist and
signature updates. If the owner switched on self-hosted automatic updates
([INSTALL-FIREFOX.md](INSTALL-FIREFOX.md#part-d--optional-automatic-updates)),
Firefox also fetches that update file once a day. Both are browser behaviour,
not the extension's, and carry no data from the extension.

### Nobody else

There is no developer server, no analytics or telemetry, no error reporting,
no advertising, and no code loaded from anywhere: everything the extension
runs is in the package Mozilla reviewed.

## Permissions, and why

| Permission | Why |
| --- | --- |
| Access your data for all websites (`<all_urls>`) | To read the linked news pages (titles, pictures, summaries), which can be on any site. Without it stories still appear, just without those details — a notice offers to allow it again. It is never used to read or change the pages you visit. |
| `storage`, `unlimitedStorage` | To keep your sign-in, interests and the saved wall on your device. |
| `identity` | To show your server's sign-in page in a window and receive its answer. |
| New tab page, home page | So the dashboard is what you see when you open a new tab or press Home. Firefox asks you to keep or undo this. |

## The data-collection label Firefox shows at install

Since 2025 Firefox shows, at installation, the categories of personal data an
add-on declares it "collects". Mozilla's definition is broad: data
"transferred, shared, or handled outside of the add-on or the local
browser". This extension declares exactly one required category,
**authentication information** (`authenticationInfo` in the manifest), so
Firefox shows "The developer says this extension collects: authentication
information".

Why not "none": signing in sends the app registration and the sign-in code to
your server, and every request afterwards carries your access token — that is
authentication information leaving the browser, even though it only ever goes
to the server that issued it, and never to the developer. When unsure, the
honest choice is to declare it rather than claim nothing leaves the device.

Why nothing else: the extension does not transmit your browsing activity,
the content of websites you visit, your interactions, search terms, location,
or messages. It *receives* posts from your server and *downloads* public
pages; what you click and what you hide is processed only on your device.
Discover adds no category: its queries name an outlet language, never you, and
the follows it sends go to your own server with the token already declared. If
a later version adds something that falls under another category, the
declaration — and Firefox's prompt on update — will say so.

## Contact

Questions about this extension go to the person who installed it for you, or
to the project's maintainer.

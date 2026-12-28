# Privacy

**Short version:** Fedi News Dashboard has no server of its own. It talks to
**your Mastodon (or other Fediverse) server**, with your permission, and reads
the **public web pages your timeline links to**. Everything it learns about you
— your interests, hidden websites, settings, saved stories, what you read — stays in your
browser. The developer receives nothing: no account data, no usage
statistics, no crash reports, no analytics, no ads.

This describes the browser extension (Firefox, Chrome/Edge). The Android app
and the standalone page work the same way; where the app differs, [it says so](#the-android-app).

## What stays on your device

Stored only in the browser's storage for this extension (or the app's private
storage on Android), never sent anywhere:

- the address of your server and the sign-in token for it;
- the app registration your server issued to this device;
- your learned interests (the topic tree), hidden websites, language and
  settings;
- if "Follow topics automatically" is switched on: which hashtags were followed for you,
  and which stories were on your screen and which of them you opened (without their
  addresses, for at most 180 days; deleted when it is switched off or you sign out);
- if "Explain the ranking" is switched on (it is off by default): for the last three
  editions, how each story was ranked — its address and headline, the favourite and boost
  counts, the accounts that posted it (not those a hashtag brought), and what your interests
  added; and for the last 3,000 posts of your timeline, by their number, which account boosted
  them. It is deleted when you switch it off or sign out, and is not part of the settings file;
- the stories you saved, your main and regional sources, the languages stories may be in,
  what to do with stories that were only boosted, text size and look;
- the town for the weather (its name and a rounded position, never the exact one),
  and which setup steps are done;
- the news themselves: the pool of stories, the current edition and the last few, the
  stories you read lately or sent away, where you were on the page, refresh cursors and
  per-website statistics used for ranking;
- notes on which websites are news sources: how many of the accounts you follow shared a
  website's stories and on which days (each account as a short scrambled code, not by name),
  what its pages say they are, and to which few websites the accounts you follow link most —
  those accounts by their address. Worked out on your device from the posts it reads anyway, faded
  after weeks, never in a saved file, deleted when you sign out.

What you type into the search field of a new tab, and the list of your most visited sites shown there (both only in
Firefox, [section 8](#8-a-new-tab-in-firefox-the-search-field-and-your-most-visited-sites)), are **not** stored, only whether you want to see them.

Signing out deletes the token, the editions and the list of what you read; you
choose whether your interests, saved stories and settings are kept on the device. Uninstalling the extension
deletes everything. (If you have them deleted, a random number stays behind: it keeps
another open tab from writing the old settings back, and says nothing about you.)

If you use **Settings → Back up and sign out → Save to a file**, your interests, hidden
websites, saved stories, language and settings — the weather town
included — are written to a file in your downloads — on
your device, where you put it; nothing is uploaded. The file never contains
your sign-in, your server's address or the list of what you read. Treat it as private: it
shows what you like to read about.

## What leaves your device, and to whom

### 1. Your Mastodon server — the one you sign in to

- **Signing in.** The extension registers itself with your server as an app
  (name "Fedi News Dashboard", its website, and a redirect address that belongs
  to the extension), then opens **your server's own sign-in page**. You type
  your password there, never into the extension. The access it asks for is
  **reading** (`read`) plus **following accounts and hashtags and managing lists**
  (`write:follows`, `write:lists`) — the latter only so that Discover (below)
  can follow the news sources you pick, and hashtags if you switch that on. It can't post, delete, send messages
  or change your profile. (Sign-ins from before Discover were read-only; the
  extension asks again only when you want to follow from Discover. A server that
  doesn't offer the second part is asked for reading only.)
- **Using it.** With that token it reads your home timeline (or the list you
  picked), your lists (only when Settings or Discover is opened), your account's
  name and how many accounts it follows (only when Settings or the setup is opened), and the
  current favourite/boost counts of posts in your news. In Discover it reads
  whom you follow, looks up the accounts you choose, follows or unfollows them
  **only when you click**, adds them to a list if you asked for that, and reads
  their latest posts to fill your page. On sign-out it asks the server to
  revoke the token.
- **Following hashtags — only if you switch it on** ("Follow topics automatically", off by
  default). Then, at most once a day and as part of a refresh, the extension may ask your
  server which account is signed in, which hashtags it follows, and how much is posted
  under a hashtag you seem to care about; and it **follows a hashtag without asking you
  each time**, at most one every three days and six in all. It tells you on the page,
  once, with a button that takes it back. It unfollows only what it followed itself.
  Your server thereby learns that this account follows that hashtag — in effect, that
  the topic interests you — and nothing about what you read or how it was worked out.
  Followed hashtags are visible to you and the people who run your server; they are
  not on your public profile and aren't passed on to other servers. When posts come in
  through such a hashtag, your server is also asked whether you follow their authors.
  Switching it off unfollows them all. Signing out leaves them followed if you keep your
  settings on the device, and unfollows them if you have the settings deleted.
- **When.** Only when a refresh is due — by default every 10 minutes at most
  while a news tab is open, and in **Firefox** also in the background while
  the browser is open, every 30 minutes at most, so a new tab shows recent news
  straight away. The background refresh makes the same kinds of requests a tab
  would, but fewer (it checks a third as many posts for new likes), never while
  you are away from the computer (15 minutes without mouse or keyboard) or
  offline, and can be switched off in Settings ("Keep up to date in the
  background") — a refresh that is running then stops asking for anything
  further, as it does when you sign out. The Chrome/Edge extension has no
  background refresh.
- Your server sees what it sees for any Mastodon app: your account, your IP
  address, when you refresh, and that you use this app (its registered name,
  and the `User-Agent` "FediNewsDashboard/…" where the browser allows it). Apart
  from the accounts you follow in Discover, and the hashtags if you switched that on,
  nothing the extension sends adds to what your server already holds about you.

### 2. The websites your timeline links to

To show a story's title, picture and summary, the extension downloads the
start of the linked page (at most 1 MiB) and reads the information the site
publishes for link previews. Story pictures are loaded from where the site
hosts them, each time the page is shown (your browser keeps copies where the
site allows it).

- Those sites see a request from your IP address (with the app's
  `User-Agent` where the browser allows setting it) for a page **they
  published and someone on your timeline shared**. The extension sends **no
  cookies** with these page requests and no information about you or your
  Mastodon account. Pictures are ordinary image loads, handled under your
  browser's normal cookie and tracking protection.
- Which pages are fetched depends on your timeline, not on your browsing: the
  extension never looks at the websites you visit. (If you let a new tab show your most visited
  sites, that list is shown and used for nothing else.) Pages of encyclopedias, shops, petition
  platforms, archives and social networks aren't fetched. If you limit the page to certain
  languages (Settings → News → Languages of stories), the pages of stories that are clearly
  in another language aren't fetched: about half of those. The others have to be opened to
  find out, or because their link preview names a language you chose. The choice itself
  is stored on your device and sent to nobody.
- In Firefox the background refresh (above) reads these pages too, so a site can
  see such a request while no news tab is open. Pictures and videos are never
  loaded in the background.
- Some posts link through a link shortener (`dlvr.it`, `bit.ly`, …). The link is
  then opened as posted, so the shortener's service sees the same kind of
  request before passing it on to the article — or to wherever else it leads:
  that isn't known before it is opened.
- Opening a story opens the site in a normal tab — an ordinary visit, under
  your browser's normal privacy settings. In Firefox on a computer, articles open
  in the **reader view**. That is Firefox's own feature: Firefox itself loads the
  page (with that site's cookies, like any visit) and shows its text; nothing is
  sent to us or to anyone else. To notice pages the reader can't show, the
  extension reads that one page itself as well when you click (without cookies, at
  most 1 MiB). Reader view can be switched off in Settings.

### 3. Video hosts — only when you press play

Videos play on the page itself, in a player that covers it. **No video or player is
loaded until you open a video.** Before that, a video shows only its picture, from your Mastodon server's copy when it has one.

For a **YouTube or Vimeo** video that can play here, nothing at all is contacted
before you press play — not even the video's page — so they can't tell that the
video was on your page.
The other places in the table below are websites like any other your timeline
links to: the start of the video's page is read for its summary, as section 2
describes (and its picture, if your server has no copy).

When you press play, the player of that one video is loaded from its host,
exactly as if you had opened the video on a website that embeds it:

| Where the video is | What is contacted when you press play |
| --- | --- |
| YouTube | `www.youtube-nocookie.com` — YouTube's "privacy-enhanced mode" (by YouTube's own description, views there don't shape what YouTube recommends to you). Never `youtube.com` itself. |
| Vimeo | `player.vimeo.com`, with Vimeo's "do not track" setting (`dnt=1`) |
| PeerTube | the PeerTube server that hosts the video, with peer-to-peer sharing **off** (so other viewers never see your IP address) |
| ARTE | `www.arte.tv` (its embed player) |
| ARD Mediathek | `www.ardmediathek.de` (its embed player) |
| tagesschau, and video files posted to Mastodon | the video file itself (e.g. `tagesschau-progressive.ard-mcdn.de`, or your Mastodon server's media), played by the browser's own player — no third-party player at all |

If a video file no longer exists there, the player tries the next place it is known
from: the server it was first posted on, then the player in the table above, if the
post or page names one. Nobody but the first is contacted while that works.

That host then sees your IP address, that this video is being played, and
whatever its own player does from there (for example YouTube's or Vimeo's own
statistics about the play). The extension sends nothing about you or your
Mastodon account. When you close the player, it is removed completely — it
doesn't keep running or loading in the background.

**The one header the extension sets.** YouTube's player refuses to play unless
it is told which app embeds it (the `Referer` header), and a browser extension
has no web address of its own to send. So, only when a YouTube video is about
to play, the extension adds a temporary rule for its own tab that sends the
app's name written as an address (`https://fedi-news-dashboard/`) as that
header — the same for every user, so it identifies the app, never you. The rule
is removed when the player closes. It only ever applies to a YouTube player
that the dashboard page itself shows: not to other tabs, and not to websites you
visit in the same tab afterwards.
That is why the extension asks for the `declarativeNetRequestWithHostAccess`
permission (see below).

Other videos (Dailymotion, ZDF, sites not on the list above) aren't played in
the page; they open on their website, like a story.

### 4. When you open Discover (finding news sources to follow)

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
- The account pictures and logos in the list are ordinary image loads, from
  those servers or from Wikimedia Commons.
- Searching and filtering the list happens on your device.

Which topics a story is about is worked out **on your device**, with a dictionary
that comes with the extension. (The code can also ask Wikipedia about words that
dictionary doesn't know — words news outlets put on their stories, never what you
read. This is switched off, and there is no setting that turns it on; if that ever
changes, this page will say so first.)

### 5. The weather service — only if you choose a town

The weather is **off** until someone enters a town in the setup or in Settings. Then
**Open-Meteo** (`open-meteo.com`, run by OpenMeteo GmbH) is involved:

- **Once, when you search for the town**, its name is sent to Open-Meteo's place
  search. In Firefox the browser first asks for your permission ("location").
- **After that**, at most every two hours and only together with a news refresh,
  the forecast is fetched for the town's position **rounded to about 11 km**. The
  name isn't sent again. Open-Meteo sees that rough position and your IP address
  (so: roughly where a user lives), but nothing about you, your account or your
  news. It is the town you typed — the extension never asks the computer where it is.
  The request is the same every time: the coming eight days for that position, by
  hour (temperature, what it feels like, chance of rain, clouds and rain, gusts,
  daylight) and by day (highest and lowest temperature, chance of rain, clouds and rain).
- **Clicking the weather contacts nobody.** The view it opens is part of the
  extension and shows the forecast fetched last, whatever its age. Open-Meteo doesn't learn that, or
  how often, you look at it. Only the credit "Weather data: Open-Meteo" is a link: it
  opens that website in a tab, without your town in the address.
- Official severe-weather warnings are **not** part of it: the service has none, and
  the extension asks no other. What the view says about storm, frost or freezing
  rain is read from the forecast.
- By its own privacy notice Open-Meteo uses no cookies or tracking and deletes its
  server logs, which can contain coordinates, after 90 days.

Choosing "Turn weather off" deletes the town and the saved forecast. You can also
withdraw the permission in Firefox (Add-ons → Fedi News Dashboard → Permissions
and data): nothing is sent from then on.

### 6. Your region — only if you enter a town

There is no section for a region until someone enters a town or village in the setup or under
Settings → *Sources* → *Your region*. Then two services are asked, once:

- **Open-Meteo's place search** gets the **name of the town** you typed, when you press *Search*, to
  find out which state, province or canton it is in. In Firefox the browser asks for the same permission as for
  the weather. (It is the service the weather uses; if the weather's town is the same, it has seen
  it before.)
- **Wikidata** (`query.wikidata.org`, run by the Wikimedia Foundation) is asked for the names of
  the places in that region, when you confirm it. It learns **which region** was asked for — the
  number of a state or canton with hundreds of thousands of people —, your IP address and the
  app's name. **Not your town**, nothing about your account, your sources or what you read. In Firefox
  this needs the same permission for the location; without it, or once it is withdrawn, nothing is asked.

The names are kept on this device and used there: whether a story is from your region is
decided by comparing words, and nobody is asked about any story. They are fetched again after half a
year, or if they are missing — after a settings file was loaded, or when the service was too busy —,
and then together with a news refresh, never by opening a tab. *Remove* deletes region and names.
Your region is part of the settings file, as the town for the weather is.

Which outlets are satire, and which country a place belongs to, the extension knows from files it brings along
(built from Wikidata before it was published). It asks nobody about an outlet or a story.

### 7. Firefox and Mozilla

Like every Firefox add-on, Firefox itself checks with Mozilla
(addons.mozilla.org) about add-ons it has installed — for blocklist and
signature updates. If whoever installed it switched on self-hosted automatic updates
([INSTALL-FIREFOX.md](INSTALL-FIREFOX.md#part-d--optional-automatic-updates)),
Firefox also fetches that update file once a day. Both are browser behaviour,
not the extension's, and carry no data from the extension.

### 8. A new tab in Firefox: the search field and your most visited sites

- **Searching.** While you type, nothing is sent to anybody; there are no suggestions. When you press Enter, the extension hands
  the text to Firefox, and Firefox opens the results of **the search engine you have set in Firefox** — the same as typing it into the
  address bar. That engine then sees your search as it always does. The extension sends it nothing itself, has no engine of its
  own, earns nothing from it, and keeps no trace of what you searched for. If what you typed is an address, that website is opened instead.
- **Your most visited sites** are shown only if you say so and Firefox's question ("Access browsing history") is
  answered with *Allow*. The extension then asks Firefox for the list Firefox's own new tab shows, each time a new tab opens, and shows
  it. The list stays in that tab: it is **not stored, not in the settings file, not sent to anybody**, and has no
  influence on which news you see. The little pictures come with it from Firefox; none is fetched from a website. Paid tiles, which Firefox may
  have in its list, are left out. The extension doesn't read your history: it has no permission for that, only for this list.
- Both can be switched off in *Settings → Display*. Switching the sites off gives the permission back; you can also withdraw it on the
  add-on's *Permissions* page in Firefox.

### Nobody else

There is no developer server, no analytics or telemetry, no error reporting,
no advertising, and no code loaded from anywhere: everything the extension
runs is in the package Mozilla reviewed.

## The Android app

- **Opening an article.** A phone's browser has no reader view the app could ask for, so the app shows articles
  itself. When you open a story — never before —, it asks the publisher's website for that one page, as a browser would when
  you open it: directly, over your connection, with the page's address and what any browser on a phone says about
  itself (a fixed text, the same on every phone: neither its model nor the app's name). **No cookies are sent or kept**, nothing
  about you, your account or what you read. What the page would load beside its text — trackers, adverts, fonts, videos — is not
  loaded; none of its scripts run. The **pictures** of the article are loaded from where the publisher keeps them,
  without saying who asks. The last eight articles stay in memory until you close the app; nothing of them is stored.
- Stories the app knows to be for subscribers only, videos it can't play, and every link in an article open in your
  phone's **browser**, over the app: an ordinary visit, with that browser's own cookies and settings. *Settings → Reading
  and weather → Open articles in reader view*, switched off, does the same for all articles.
- **Other pages the app reads** (section 2) get the same: no cookies, no name of the app. The name goes only to your own Mastodon
  server and to Wikidata. A YouTube player (section 3) is told `https://localhost` as the page it is on, the address every app of this kind has.
- **A file with your settings** is written where you say in Android's own "Save as …" window. The app has no access to your
  other files, and asks for no permission but the internet.
- **Android's backup gets nothing of the app**, neither the one in your Google account nor what is copied when you move to a new phone: not
  the sign-in, not your timeline or what you have read, and **not your settings, interests, sources and saved stories either**. Android can
  only take or leave the files of an app, and all of these are in the same ones. On a new phone you sign in again; for the rest there is the
  file with your settings, which holds these and neither the sign-in nor what you have read.
- There is no background refresh: the app asks for news only while it is open.

## Permissions, and why

| Permission | Why |
| --- | --- |
| Access your data for all websites (`<all_urls>`) | To read the linked news pages (titles, pictures, summaries), which can be on any site, and in Discover the public profiles of news accounts on other servers. Without it stories still appear, just without those details — a notice offers to allow it again. It is never used to read or change the pages you visit. |
| `storage`, `unlimitedStorage` | To keep your sign-in, interests, settings and the news on your device. |
| `identity` | To show your server's sign-in page in a window and receive its answer. |
| `declarativeNetRequestWithHostAccess` | Only to let YouTube videos play on the page: while one is playing, the dashboard tab sends YouTube's player the app's web address as `Referer` (section 3). It can only act on sites the extension already has access to, which is why Firefox and Chrome show no extra warning for it. It never blocks, reads or changes anything else. |
| `alarms` (Firefox) | To wake the background refresh when the next refresh is due, instead of keeping it running. |
| `idle` (Firefox) | To skip the background refresh while you're away from the computer. Only "active / away" is read, nothing else. |
| `browserSettings` (Firefox, **optional**) | Not asked for at installation. Only when you press *Show the current setting* in the setup or in *Settings → Display*: to show whether new tabs and the home page are this page. Firefox calls it "Read and modify browser settings"; the extension reads these two settings, sends them nowhere and changes none. You can say no, and take it back on the add-on's *Permissions* page. |
| `search` (Firefox) | For the search field in a new tab: to hand what you typed to the search engine set in Firefox, and to show that engine's name in the field (section 8). Firefox shows no line for it at installation. |
| `publicSuffix` (Firefox) | To tell an address from something to search for: Firefox says whether a name can end like that ("heise.de" can, "node.js" can't). It works inside Firefox, asks nobody and learns nothing about you. No line at installation either. |
| `topSites` (Firefox, **optional**) | Not asked for at installation. Only when you press *Show my most visited sites here* in a new tab, or switch them on in the setup or in *Settings → Display*. Firefox calls it "Access browsing history", the same words as for the whole history; this permission gives only the list of most visited sites. Switched off, it is given back. |
| New tab page, home page (Firefox) | Not a permission: the extension enters its page for both when it is installed, and Firefox's install prompt doesn't say so. Firefox asks the first time you see each. You can give either back at any time in Firefox under *Settings → Home*, and keep the extension. With both given back it appears nowhere by itself, only when you press its button. The background refresh is a separate switch (*Settings → News*). |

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

Firefox's add-ons page words the same declaration as "Share authentication
information with extension developer". That wording is fixed by Firefox for
every extension; here the information goes to your own server, and the developer
receives nothing.

**Location is declared as optional.** The weather sends a town's name once and then
its rough position, which is Mozilla's category *location* (`locationInfo`). As
the feature is off until someone wants it, the category is listed under
`optional`: Firefox doesn't show it at installation, doesn't ask again when an
existing installation updates, and asks at the moment you search for a town. If you
say no, nothing is sent and the weather stays off.

Why nothing else: the extension does not transmit your browsing activity,
the content of websites you visit, your interactions, search terms,
or messages, and your location only as just described. (A search from a new tab is made by
Firefox with your own search engine when you press Enter; the list of most visited sites
never leaves the tab. Section 8.) It *receives* posts from your server and *downloads* public
pages; what you click and what you hide is processed only on your device.

Playing a video doesn't change that. Pressing play loads that video's player
or file from its host, as embedding it on any web page would — a request you
make, for content the host published, not data the extension collects or
passes on. The extension sends the host nothing about you: the only thing it
adds is the fixed app address as YouTube's `Referer`, which is the same for
everyone. Discover adds no category either: its queries name an outlet
language, never you, and the follows it sends go to your own server with the
token already declared. The same is true of hashtags followed automatically: what is read
stays on the device, the follow goes to the user's own server. So the declaration stays at authentication information
(required) and location (optional). If a later version adds something that falls under another category, the
declaration — and Firefox's prompt on update — will say so.

## Contact

Questions about this extension go to the project's maintainer.

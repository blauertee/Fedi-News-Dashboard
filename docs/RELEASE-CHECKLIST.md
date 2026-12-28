# Before publishing — a checklist

What only whoever publishes it can do or see: signing, a real account, a real Windows
computer. Everything that a fake server and a headless browser can show is covered by
`npm test` and `scripts/dev/` ([DEBUG.md](DEBUG.md#browser-checks-without-an-instance)).

Tick each line only when what stands behind the arrow was seen. If something else
happens, note the time, what was on the screen, and the version (the add-ons page shows
it).

## 1. Sign and install

- [ ] Create a Mozilla account with two-step sign-in, accept the distribution agreement,
      and make an **API key** ([INSTALL-FIREFOX.md, part A](INSTALL-FIREFOX.md#part-a--one-time-setup))
      → two values in `.env.amo`, which `git status` doesn't list.
- [ ] `node scripts/sign-firefox.mjs --dry-run` on a clean checkout → "0 errors", and the
      rebuild is byte-identical.
- [ ] `make ext-sign` → a signed file in `dist-ext/signed/`, the version in
      `release/firefox-versions.json`; commit that record, and keep a copy of the file.
- [ ] Install the signed file in ordinary Firefox on the Windows computer
      ([part C](INSTALL-FIREFOX.md#part-c--on-the-pc-of-the-person-you-set-it-up-for)) → the
      page opens by itself once; a new tab and the home button show it; after a restart of
      Firefox it is still there.
- [ ] Open the **first new tab** → the page, and Firefox's panel "Your new tab has changed". *Manage New
      Tabs* → Firefox's settings; choose "Firefox Home" for **New tabs** → the next new tab is Firefox's own, at once. The
      home button still shows the news. Choose the add-on again → new tabs show the news.
- [ ] In a new tab type an address straight away → it goes into the empty address bar.
- [ ] **Updated from 0.9.10** (install the new file over it) → Firefox asks nothing; the next new tab has the search field, the home
      button, too. Where new tabs had been given back to Firefox before, they still are Firefox's.
- [ ] **The search field**, before signing in and after: it names the search engine set in Firefox. Type two words, Enter → that engine's
      results in the same tab; Back → the new tab. Type an address (a newspaper's, the router's) → it opens. Set another engine in Firefox → the next new tab names that one.
- [ ] **Most visited sites**: the line under the field → *Show my most visited sites here* → Firefox asks for the browsing history; refuse →
      one sentence; allow → the same sites, names and pictures as in Firefox's own new tab (open `about:newtab` beside it), no paid one among them and none Firefox only suggests.
      Pin one there, remove another → the next new tab follows. The middle button and Ctrl with a click open a site in another tab.
- [ ] On the real screen, also at 125 % and 150 %: the headline of the first story is on the screen without scrolling; edition and lists stand in one line at the
      top, date and weather in the middle above the field, with room around them; a click on the weather opens it. The field is easy to find with the mouse. Scroll down, choose another section → it begins below the tabs.
- [ ] The button in the toolbar, pressed in a new tab → the page without field and sites, in that tab, as it was in 0.9.10.
- [ ] Settings → *Display*: both switched off → a new tab has only date, weather and the news below the line at the top; the add-on's *Permissions* page no longer has the history.
- [ ] Give back **New windows**, too, and restart Firefox → Firefox's own page. The button in the toolbar opens the news;
      pressed from another tab it goes back to it, without a second one.
- [ ] The first step of the setup → *Show the current setting* → Firefox asks. Refuse → one sentence; allow →
      both lines are right, and follow when something is changed in Firefox's settings. Its menu names are the ones in the text.

## 2. With a real account

Use an account of your own first. Its server sees every one of these steps.

- [ ] **Sign in** → the server's own page asks for reading, following and managing lists;
      afterwards the setup comes up, and the first edition appears within about a minute.
- [ ] Refuse the permission once → a sentence that says so; the sign-in can be tried again.
- [ ] **Find news sources**, German → a list with names, addresses and pictures; *Follow* on
      one outlet → "Following" there, and the account is followed on the server's own page.
- [ ] *Follow several at once* with three to five outlets → each is followed, and their latest
      stories reach the page with *Show n new stories* or the next edition.
- [ ] *Unfollow* one of them → gone on the server's page too.
- [ ] Open a dozen stories, main sources chosen → the overview and the sections
      look sensible; no story twice; no satire or comment at the top.
- [ ] **Satire.** Follow a satire outlet on Mastodon itself, not through "Find news sources", and mark nothing (Der
      Postillon posts several times a day) → its stories stand under *More news* only, each with "Satire" beside its name; never on
      the overview, under *Germany* or as a large picture, also after a day. Settings → *Sources* → *Main sources and
      satire* has it ticked. Untick it, close → the word is gone; tick it again. The same for a satire show
      you follow (the page can't know most of them): tick it.
- [ ] Settings → *News* → *Languages of stories* → only German (the setup has asked, too), close
      the settings → a new edition, and no headline in another language on any tab, also after
      a day with boosts from others.
- [ ] There, *See them* → the stories left out, with their language. Look for German ones among
      them: each is a mistake worth noting, with its address. Choose *All languages* once →
      they are back in the next edition.
- [ ] With an account that follows **people as well as outlets** — a personal one, a few hundred
      follows: go through every tab of an edition → news only. No encyclopedia, shop, petition
      or music video; the videos are those of outlets; nothing with a content warning shows its
      picture. The story at the top is one an evening news programme would have, too.
      Whatever isn't news is worth noting, with its address and who shared it.
- [ ] With an account that follows **only outlets**, "Find news sources" never opened on that
      device: every outlet it follows is on the page within a day, also those whose website
      can't be read (zeit.de). Settings → *Sources* → *What isn't shown* → *Look*: no outlet
      stands there as "Not shown at the moment".
- [ ] Settings → *News* → *Shared posts (boosts)* → *Everything*, close → blogs and videos turn up as
      well, and what still doesn't are encyclopedias, shops and archives. *None of it* → nothing that nobody
      you follow published. Back to *Only from news sources*.
- [ ] There, an article from last month or last year that somebody shared today → far down, with its own date,
      not today's time; never at the top.
- [ ] **Region.** Without one set there is no such tab. Settings → *Sources* → *Your region*: type a small
      village → what is found names the right state or canton; pick it → "Saved" within a minute, or that the names
      of the places will follow. Close the settings → a new edition; with a paper or broadcaster from
      there among the sources, *Region* has stories from there and no others. For each that isn't: *Explain the
      ranking* says which place was taken for one; worth noting. *Remove* → the tab is gone.
- [ ] The same once more with a town in a **large** state, and the settings closed at once → the page says that the names of the
      places are still being fetched; a minute or two later, without touching anything, that they are there → *Show new edition* → the tab.
      With no source from the area it says instead that there are too few stories: once per edition, not again after a reload or in a new tab.
      Settings → *Sources* → *Your region* always says how many it takes.
- [ ] Read the button below *In this edition* on the overview: it names the next section, home news by the country.
- [ ] **Which sections there are.** With outlets only: home, *World* and four to six subjects, each with four stories or more
      besides those on the overview; the next day mostly the same ones, always in the same order. Go through each: does a reader look for
      these stories under that name? No crime, accident, court case or politics under a subject; those are under the country's name or
      *World*, and those aren't full of police reports. For each that is wrong: *Explain the ranking* says what named the section; worth noting.
- [ ] No article from last week or before is among the stories a section shows at first; behind the line at its end one says "from …", with the year.
- [ ] No outlet's plea for subscriptions or donations, nor news of its own members, on the overview, large, or among the videos — with an article behind it or without. Behind the line there is
      nothing under this rule that is real news about somebody else's donations or members.
- [ ] **More news** ("Vermischtes") has a large picture, too, no more than four or five stories of one outlet above its line, and holds what belongs nowhere else: stories one can't say a section for. No strike, no
      trial, no border dispute among them that its paper files under business or politics.
- [ ] **The line at the end of a long section** ("World: 34 more stories") → press it: the next thirty stand below the others, the line says how many are left, nothing above moves.
      Pressed to the end → the line is gone. Open a new tab → still open. Scroll far down first and do it again → the same place.
- [ ] **The tabs** with all sections, in a wide window, a narrow one and on a phone → one line; what doesn't fit fades at the edge;
      the arrow there, a finger, or the arrow keys lead to the rest; the current one is always in view.
- [ ] Open yesterday's edition from the line under the date → its own sections, also one there isn't today.
- [ ] **The story at the top**, twice: with many newsrooms followed, it is one that several of them report
      ("Also in …"); with **three or four sources only**, it is a story one would put there, not simply the newest.
      No sport, no interview, nothing older than eight hours.
- [ ] **Names.** Go through the outlets' names on all tabs → each is what the outlet calls itself; no "Blogger", no company,
      no programme ("Die Nachrichten"). Whatever reads oddly is worth noting, with its address.
- [ ] **A settings file on another computer** (Firefox, a region set) → Settings → *Sources* → *Your region* says that a permission is
      missing; *Allow* → the names of the places are fetched.
- [ ] Most sections have a large picture at their top; one of light stories from yesterday is a plain
      list. If one with news of the day hasn't: *Explain the ranking* says below the conditions which one failed.
- [ ] Right after the first sign-in, on such an account: while the day is still loading the bar says
      "Earlier stories are still being added", never "Up to date"; a minute or two later, "Show the full
      edition".
- [ ] A story from an outlet that doesn't tag (for example derstandard.at or Deutschlandfunk) with
      a well-known name in the headline → its menu, *More like this* → the message names that
      topic, and *Interests* lists it.
- [ ] Leave it for a day with normal use → no "signed out", no error; new editions in the
      morning and the evening.

### Following topics automatically

- [ ] Settings → *Topics* → switch it on → "None so far"; nothing changes on the account.
- [ ] In *Interests*, set a narrow topic that is in the news and that your sources write as a
      hashtag to *Much more* (for example Raumfahrt or Klimawandel) → after two or three days
      of use (the page has to have seen some 300 stories first), "Newly followed: #…" on the
      page, once, and the hashtag is on the server's list of followed hashtags. If nothing comes: the topic may bring too little on that
      server; `npm run debug -- samples hashtags` on the dev page says why.
- [ ] After some days → *On your topics* on the overview, each story marked "via #…", from
      outlets you recognise.
- [ ] *Undo* or *Unfollow* → gone from the server's list as well. A hashtag you follow
      yourself is never touched.
- [ ] Switch it off → everything the page followed is gone from the server's list.

## 3. On the real Windows computer

- [ ] **Left open overnight** with the page in a tab, the computer asleep → in the morning,
      on coming back to the tab: today's date and a new edition within a few seconds, or
      yesterday's with a line that says so; never an empty page.
- [ ] **Woken up**: with the page open in a tab, put the computer to sleep in the evening, wake it
      after five in the morning → "Ihre Morgenausgabe wird zusammengestellt …", then this
      morning's edition by itself, without yesterday's in between. If the Wi-Fi takes longer than
      about ten seconds: "Das ist noch die Ausgabe von gestern Abend. Neue Meldungen werden gerade
      geholt."; hands off, and within a few minutes the new one takes its place, once. The same
      with a click or a turn of the wheel meanwhile → the page stays, and the button offers the news.
- [ ] **Started without a connection** (Wi-Fi off, then start Firefox) → the last edition at
      once, with "No internet connection"; Wi-Fi on → the line goes and news can be asked for,
      without a click.
- [ ] **Two tabs** → a story read in one is grey in the other once that was in the background; a
      new edition made in one is in the other when it is shown again; hiding a website in one
      holds for the next edition in both.
- [ ] **Scaling 125 % and 150 %** (Windows Settings → Display) with the text size *Large* and *Very
      large* → nothing cut off, no sideways scrolling, the tabs can all be reached; the settings
      and the player fit on the screen.
- [ ] **A video** of each kind there is (a broadcaster's file, YouTube, ARD Mediathek) → plays
      with sound in the page; *Close*, Esc and Back end it.
- [ ] **Reader view** → an article opens as plain text; closing the tab leads back.
- [ ] **Weather** → Firefox asks for the location once; the town's temperature at the top.
      Click it → now, the next parts of the day, seven days; *Schließen*, Esc and Back lead
      back to where one was. With the text size *Very large* it is still there, if only as a symbol.
      Compare it with a forecast you trust, above all rain "nachts".
- [ ] **An update** (from 0.9.1 on, once a second version is signed) → the page says that it is
      putting the edition together, then shows it; the weather is back, interests, saved stories
      and earlier editions are still there.
- [ ] **Simple mode** → only *Saved* and *Settings* at the top; *All settings* leads to
      everything else.
- [ ] **A backup** (Settings → *Back up and sign out*) → a file in the downloads; loaded on
      another computer it brings interests, sources, text size and saved stories.
- [ ] **Sign out**, keeping the settings → the sign-in page in every open tab; hashtags stay
      followed; signed in again, everything is as before.
- [ ] **Sign out**, deleting the settings → the sign-in page; hashtags the page followed are gone
      from the server's list; the next sign-in starts with the setup.

## 4. On a real phone

What a computer can show of the Android app is checked by `verify-phone` and `verify-reader` ([DEBUG.md](DEBUG.md#the-android-app-without-a-phone)):
the app's own code in a desktop Chrome, with a stand-in for everything native. **The WebView, the native parts and the browser's
tab over the app have been seen by nobody until somebody does this.** `make apk` (needs Node 22, a JDK 21 and an Android SDK), then
`adb install -r build/fedi-news-debug.apk`. A phone with Android 15 or later and a camera in the screen is the hardest case; one with Android 10 to 14 as well, if there is one.

- [ ] **It starts** → the sign-in, with the phone's clock legible above it, in light and in dark mode.
- [ ] **Sign in** → the server's page opens in a browser tab over the app; after *Authorise* the app is back by itself, with the setup.
- [ ] Sign in once more, and close that tab instead → "Die Anmeldung wurde nicht abgeschlossen" after a second or two. Once
      more: go to another app and back meanwhile (as for a code from an authenticator) → the page is still there and works.
- [ ] End the app while the server's page is open (swipe it away), then press *Authorise* → the app starts and is signed in.
- [ ] **The first edition** comes, with pictures. Umlauts in all headlines.
- [ ] **Open an article** of ten outlets → text with pictures, or a sentence and *Im Browser öffnen*. Never an empty page, never a
      page of the website itself in the app. Note those that fail, with the sentence. Zeit, Guardian and derstandard.at are known to.
- [ ] In one: a link in the text → the browser opens over the app; back → the article, where it was. The letters at the top → three sizes; the
      last is still there with the next article, and after the app was ended.
- [ ] **Flight mode**, open an article → says that there is no connection; flight mode off, *Noch einmal versuchen* → there.
- [ ] **Back**, by gesture and by button if the phone has any: out of an article, a window over a window, a story's menu, the menu at the top, the
      player, the setup → each closes one thing. From *Sport* → the view before, at last the overview; from there → the home screen. Open the app again
      → it stands as it was.
- [ ] **Hold it sideways**, both ways round → nothing under the camera or the buttons at the side; one line at the top, gone after a
      bit of reading, back with a move up. Turn it in the middle of a section and of a long article → the same story, the same paragraph.
- [ ] Push the **tabs** along with a finger, both ways up → they follow and fade at the end; the one chosen is in sight. At the end of a section press "… weitere
      Meldungen" → they stand below, sideways in two columns; turn the phone there → the same story. New stories meanwhile → the button is in the line, or below the tabs.
- [ ] Every window sideways: settings (all pages), interests, saved, the weather, *Warum sehe ich das?*, news sources → the last line can be
      reached, *Schließen* always. With the **keyboard** open in *Interessen* and in the town's search: the field stays in sight.
- [ ] **Videos**: a file (tagesschau), YouTube, ARD Mediathek, Vimeo, ARTE → play with sound in the app, sideways on the whole screen, without clock and buttons;
      these are back afterwards. In YouTube's player tap its logo and *Share* → nothing happens; the app stays. If YouTube shows an error (153): note it, *Auf
      YouTube ansehen* below must work.
- [ ] **The settings' file**: *Einstellungen → Sichern und abmelden → In einer Datei speichern* → Android asks where; the file is there and
      isn't empty. Cancel once → nothing is said. *Aus einer Datei laden* → that file, and one from a computer.
- [ ] **Weather and region** → a town is found; the forecast and the section come.
- [ ] Dark in the app, light on the phone (and the reverse) → clock and symbols at the top can be read either way.
- [ ] **A day in the pocket**: open it in the morning → a new edition within some seconds.
- [ ] **TalkBack** on → the menu button, the tabs and the reading view's buttons are named.
- [ ] An article, from the reports below it another, from there **Back** → the first one, where it was left.
- [ ] **No backup**: move to another phone with Android's own transfer, or `adb shell bmgr backupnow de.jakobheinrich.fedinews` → "Backup is not allowed"; on the new phone the
      app starts with the sign-in and knows nothing.
- [ ] No cookies: `chrome://inspect` on a computer → the app → Application → Cookies → none after a day (videos aside).

## 5. Then

- [ ] Remove the test account's traces (hashtags, followed outlets) if they aren't wanted.
- [ ] Write down what was found, with the version. A fix needs a **new, higher version**: Mozilla
      accepts each number once.
- [ ] If all of it holds: version 1.0.0.

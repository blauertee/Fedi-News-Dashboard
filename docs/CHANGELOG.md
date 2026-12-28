# What is new

In plain words, for whoever uses the page or looks after it. How things work and why:
[ARCHITECTURE.md](ARCHITECTURE.md).

## 0.9.11

**New, in Firefox**

- **A new tab begins with a search field.** It searches with the search engine you have set in Firefox, in the same tab, and opens an address if that is what you type. Nothing is
  sent while you type. The address bar works as before and has the cursor. The home page is the same page.
- **Your most visited sites can stand below it:** the ones Firefox's own new tab shows, with their names and pictures, without paid ones and Firefox's suggestions. One line offers it;
  Firefox then asks for access to your browsing history. The list is only shown, never stored and never sent. Dismissed, the offer doesn't come back.
- **Date and weather stand in the middle above the search,** where a browser has its logo. A click on them shows the weather of the days ahead.
- **The news begin below that,** still on the first screen. Edition and lists stand in one quiet line at the top. Another section opens right below the tabs, without going back up to the search.
- Search and sites work before you have signed in, and can be switched off in the setup and in *Settings → Display*.
- **The button in the toolbar opens the page as it was,** with nothing but the news. Pressed in a new tab, that tab becomes it.

The Android app and the extension in Chrome and Edge are as before.

**When you update from 0.9.10**

- Firefox asks nothing. Where you have given new tabs or the home page back to Firefox, they stay Firefox's. Everything else stays, too.

## 0.9.10

**Better**

- **New tabs and the home page are your choice, and the page says so.** In Firefox the first step of the setup tells you that new tabs and
  the home page show the news since the installation, and how to give either one back in Firefox's settings while the extension stays. It
  also shows what is set now, if you allow it to look. The same stands in *Settings → Display*. Firefox doesn't let an extension ask first, or change this itself.
- **The button in the toolbar goes to the page that is already open**, instead of opening a second one.
- **In Chrome and Edge the extension leaves new tabs alone.** It opens from its button. Undoing the change there would have switched off the whole extension.

**When you update from 0.9.9**

- New tabs and the home page stay as they are set in Firefox. The setup has a new first step; opened again from the settings, it starts from the beginning. Everything else stays.

## 0.9.9

**Fixed**

- **A town or village you typed is no longer thrown away.** "Next" in the setup and "Done" in the region window used to pass over text that was never searched. Now they search it right then and ask you to pick from the list — or empty the field to skip. Enter searches, too; nothing is sent while you type.

## 0.9.8

**Better**

- **An outlet's advert for itself is no news, with an article behind it either.** A page that asks you to support the outlet, sells its subscription or tells
  of its own members waits behind the line at the end of its section: not on the overview, never large. News about other people's donations and members stays news.
- **That there are too few stories from your region is said once per edition**, no longer with every reload and every new tab. What it takes for a
  section stands in *Settings → Sources → Your region*.

**Repaired**

- **Empty brackets behind a name**, as in "franceinfo []".

**When you update from 0.9.7**

- The news is fetched anew once, so the first edition takes a little longer. Everything else stays.

## 0.9.7

**Better**

- **In German the last section is called "Vermischtes"**, as in a newspaper, no longer "Weitere Meldungen". In English it stays *More news*.
- **Old articles don't stand among the day's news.** If somebody shares an article from last month, it waits behind the line at the end
  of its section and says its date, with the year: "from April 18, 2021". The limit is a week. On a quiet day one in ten stories used to be older than that.
- **No outlet's request for support is news.** Posts that ask for subscriptions, members or donations and lead to no article aren't on the overview,
  never large and not among the videos.
- **What somebody said, and nothing else, doesn't open the page.** If a headline is only a quote, it is mostly an interview. It is large
  only if two newsrooms report it.
- **Local papers' stories are home news.** What a paper has under one of its towns used to stand under *More news*. Now it is in the section of
  your country, after the news that matters to the whole of it. If the town is in your region, it still is in *Your region*.
- **No outlet fills *More news* any more.** Like every section it shows a few stories of each at first; the others are behind the line.
- **What a story is about has to be clear before it decides the section.** If a website doesn't say where a story belongs, one topic among
  many was enough: an essay about parents stood under *Business*, because it mentions the railway. Now the topics have to agree, one in the headline
  counts more than the others, and a company's name alone doesn't make business news. If it isn't clear, the story stands under *More news*.
- **More stories find their section by their headline.** Long German words are understood by their parts ("Reisebusunfall" is an accident), and
  a headline about the government or an election is news of the country, even if nothing else is known of the story. *More news* gets hardly
  shorter by that, as others left their wrong places for it.
- **Links through other services count for no country.** Stories by way of youtu.be, redd.it or a bridge to Bluesky passed for news from Belgium, Italy or
  Guyana.
- Discrimination, human rights, poverty and welfare belong to *Politics* now, and drugs to *Justice*. If you hide or like one of these, that applies to
  them, too.

**Repaired**

- **The same article twice in a section.** It happened when a website had given it a second address.
- **A region that was set, and no word about its missing section after a reload.** The page says each time you open it that your region is still being set up, or that there are
  too few stories from there; and in plainer words.

**Gone**

- **The name to ask for when something is wrong**, in the setup and the settings. The page says what to do instead, and the texts are
  written for whoever uses it, set up by themselves or by somebody else. The name is deleted from this device.

**The Android app is still a preview.** It has these changes, too, and still nobody has used it on a real phone.

**When you update from 0.9.6**

- The news is fetched anew once, so the first edition takes a little longer. If you had switched on *Explain the ranking*, the notes on editions made before are
  gone. In the setup, should you open it again, the steps are open once more; what you chose in them holds.
- What you have read and saved, the editions of the last days, your interests, sources, region and settings stay.

## 0.9.6

**New**

- **The sections follow the news.** Next to home news, *World* and your region there were always the same four. Now there are
  those that today's stories are about: *Technology*, *Health*, *Environment*, *Education* and others, beside *Business*, *Science*,
  *Culture* and *Sports*. A subject with fewer than four stories has no section, there are eight at most besides your region, and their
  order is always the same. An earlier edition keeps the sections it had.
- **"More news" is a section like the others.** It has a big picture, too, and holds only what belongs nowhere else. It used to
  be filled up with whatever a full section had no room for.
- **Nothing falls off the page any more.** A section shows its best stories, and says at its end how many more there are: "World: 34
  more stories". Press the line, and the next thirty stand below the others; it says how many are left. They stay open for as long as you can look at that edition.
  On a normal day more than half of all stories used to be nowhere on the page.

**New: the Android app is back, as a preview**

- **It has not been used on a real phone yet**, only tried on a computer that pretended to be one. Try it if you are curious, and
  don't rely on it: signing in, videos or the camera cut-out may still be wrong on your phone. The browser extension is the one to use every day.
- It has everything the page has learned since it was last built: editions, sections, videos, the region, the weather, the
  setup.
- **Articles open in the app**, as plain text with their pictures. Adverts and offers to subscribe are left out where the page sets them apart. Three text sizes (the letters at the top),
  saving, the browser one tap away, and below the text what other outlets wrote about it. If a page can't be shown that way — for subscribers, a
  video, a page that asks about cookies first — it says so in a sentence, over a button to the browser. In the settings it can be switched off.
- **Held sideways** the phone's width is used: the picture stands beside the text, stories in two columns. One slim line
  at the top has everything; it goes while you read on and comes back with the first move up. A video has the
  whole screen. Turned round, page and article stay where you are.
- YouTube, Vimeo, ARD Mediathek and ARTE play in the app, no longer only plain video files.
- The settings can be saved to a file and loaded from one.

**Better**

- **Fewer stories without a section.** If a website doesn't say where a story belongs, what it is about decides. Politics,
  crime and accidents stand under home news or *World*, depending on where they happened, also if only the first lines say so, or if
  the website's address doesn't name a country. If there is no section for a subject today, a story stays where its outlet puts it: a strike under
  *Business*.
- **"Your region" holds what is about your region.** If one of several outlets has an event under its region that has nothing to do with it,
  such as advice of the European Central Bank, it stands elsewhere now. And politics of Saxony-Anhalt no longer pass for news of Saxony.
- **What two newsrooms report can lead the overview**, whatever it is about. It took three before, so that a story in two
  papers could lose to one paper's piece on something else.
- **The tabs stay on one line**, however many there are. Where they don't fit, push them sideways, or press the small arrow at the edge. With
  many of them, *Check for news* moves to the line at the very top.
- **On a narrow window there is one line at the top** instead of three: date and edition, the weather, and a menu with
  *Sources*, *Interests*, *Saved* and *Settings*. *Check for news* is its first entry and says there whether all is up to date.
- **The videos are called *Videos*.** The tab was called *Watch*, in German "Anschauen", which told nobody what was there.
- When you look for a town for the weather, the one in your own country stands first, as it does for your region, also if there are
  dozens of the same name.
- The ranking explained says how a story came into its section, and why its subject has none today.
- **Clearer topics under *Settings → Topics*.** "Society" was a drawer for everything: school, church, work, Christmas,
  families. *Education*, *Work* and *Religion* are topics of their own now, and so is *Weather*, which was a part of
  *Environment*. *Entertainment* belongs to *Culture*.
- **A newspaper's name is no culture.** Outlets put names such as "NDR Info" on their stories, and those counted as stories
  about culture whatever they were about.

**Repaired, in the Android app**

- *Back* closes what is on top, then goes back a view, and leaves the app from the overview. From an article opened out of another it leads back to where you
  were in that one.
- Closing the server's sign-in page ends the attempt with a sentence, instead of "Connecting …" for ever.
- No button lies under the clock, the camera or the bar at the bottom any more.
- No cookies. Websites could set them, and got them back the next time; the app was never meant to do that.
- Nothing of the app goes into Android's backup any more. That had the sign-in in it, what you read and your timeline. To take your
  settings to a new phone, save them to a file.
- Without a connection the app says so, and tries again. Headlines of some older websites have their umlauts.

**When you update from 0.9.5**

- The news and the current edition are fetched anew once, and the earlier editions of the last days are gone. What you have read and saved, your
  interests, sources and settings stay.
- Everything you chose for a topic stays, and what you like counts as before. But hiding a topic hides what belongs to it, and
  that has changed for a few:
  - **If you hid "Society"**, church, school, work and Christmas are shown again: only what is called "Society" itself stays
    hidden. Hide *Religion*, *Education*, *Work* or *Christmas* if you don't want to see those.
  - **If you hid "Environment"**, the weather is shown again; it has a topic of its own.
  - **If you hid "Culture"**, entertainment such as games and series is hidden as well, and newspapers and broadcasters as a
    topic are not any more. If you hid only "Entertainment", nothing changes: other culture stays.
  - What you hid or liked under *World* and *Opinion* stays as it is.

## 0.9.5

**Repaired**

- **A region that was set, and no section for it.** The page has to fetch the names of the region's places first, which
  takes a minute or more for a large one. If the settings were closed before that, nothing more was said. Now the page says
  what it is waiting for, and then offers the edition with the section: *Show new edition*. If there are too few stories
  from there, it says that, too, and what helps.
- **"{country}" on the button to the next section.** The button below *In this edition* names the country, as the tab always
  did. As long as nobody knows which country is yours, the section is called *Home news*.
- When you look for your town, the one in your own country stands first, not a namesake overseas.
- More of the region's small towns are recognized by their name alone, once the names are fetched the next time.

## 0.9.4

**New**

- **Satire never passes for news.** The page knows some 140 satire outlets in many countries, from the free knowledge base Wikidata.
  Their stories say "Satire", stand under *More news* only and are never large, also if you never told the
  page anything. *Settings → Sources → Main sources and satire*: tick one it doesn't know, or untick one that is no satire.

- **"Your region" means your region.** The section used to hold whatever any website called regional,
  wherever that was. Now it is there only once you have said where you live: *Settings → Sources → Your
  region*, or in the setup. The name of a village is enough; the page finds out which state, province or
  canton it is in and recognises its towns and villages in the news. Without a town there is no such
  section, and the stories stand where they belong otherwise.
- **Home news of any country.** The section for home news is called after the user's country, and holds
  its news: from Vienna, Austrian politics is home and German politics is in *World*.

**Better**

- **What most newsrooms report stands at the top.** If at least two report the same event, that
  decides; only otherwise importance does. A story stays there for eight hours at most, sport never
  leads the overview, and interviews, features, open letters and round-ups give way to reports. A main
  source's story has a head start, but no longer leads automatically.
- **No big picture for its own sake.** A section with nothing strong is a plain list.
- **Crime, accidents and the weather are no culture any more.** They stand under home news or *World*, or among the
  remaining stories.
- **Outlets are called what they call themselves**, "Ars Technica" instead of "Arstechnica". The page takes that from their
  own pages and accounts.
- **No adverts under *Watch*:** an outlet's prize draws and its Advent calendar are left out, as its appeals for
  subscriptions were before.
- The ranking explained says why a story counts as from your region, and what a section's big picture takes.

**When you update from 0.9.3**

- The news and the current edition are fetched anew once. Everything else stays, also outlets you had marked
  as regional; they count again as soon as a region is set. **Set one if you want to keep the section.**
- The page no longer comes with lists of outlets made by hand: regional papers, names, what they write about. It
  recognises that by what they write and what they say about themselves.
- If you use Firefox and load a settings file on another computer, Firefox asks once more before the names of
  your region's places are fetched: *Settings → Sources → Your region → Allow*.

## 0.9.3

**New**

- **News, not everything people share.** With an account that follows people as well as
  outlets, the page showed encyclopedia articles, shops, blogs and music videos among the news.
  It now works out from what your own sources post which websites are news sources, and what
  somebody merely passed on (a boost) appears only if a news source published it. *Settings →
  News → Shared posts (boosts)* changes that to nothing at all, or everything.
- **What isn't shown, and why.** *Settings → Sources → What isn't shown* lists the accounts and
  websites whose stories are left out, those first of which nothing appears at all. What the
  accounts you follow post themselves is always there, unless it is a shop, an encyclopedia or
  the like, or a private video.
- **Pictures behind a warning stay hidden.** If a post marks its picture as sensitive or has a
  content warning, the page shows the story without the picture, and never large.

**Better**

- **The story at the top** is the one most news sources report, not simply the latest.
- **Old articles don't pass for news.** If somebody shares an article from last year, it counts as
  that old and shows that date, as long as its page says when it was published.
- **Every section has its big picture** as long as one of its stories may have it, also if that story's outlet
  is on the page often already.
- **Outlets that post shortened links** are recognized as news sources like the others.
- **After the first sign-in** the page says that earlier stories are still being added, and
  then offers the full edition. Before, it claimed to be up to date.
- Reports of one event under different headlines are found to be the same story more often.

**When you update from 0.9.2**

- The news and the current edition are fetched anew once. Interests, saved stories, sources and
  settings stay.
- With an account that follows people as well as outlets there are fewer stories than before: about
  a quarter less on the two days it was tried with, nearly all of it no news. On the first day the page still knows little
  about your sources; a story that only came as a boost may be missing although it is news. *What
  isn't shown* names it, and making its outlet a main source brings it back.

## 0.9.2

**New**

- **Explain the ranking.** For whoever wants to know why a story stands where it does:
  *Settings → Display → Explain the ranking*. Every story then has its key numbers on its picture,
  and a line above the stories says what they mean. A click on them shows under "Why am I seeing
  this?" how the numbers came about, step by step. "Ranking of this edition" lists all stories
  that were up for selection, and says of those that aren't on the page why not: read already,
  in another language, too old, no room left, and so on.
- It is off until you switch it on, and it changes nothing about which stories you see. What it
  notes stays on this device, isn't part of the settings file, and is deleted when you switch it
  off. In simple mode the page shows none of it.

**When you update from 0.9.1**

- Nothing is fetched anew, and nothing looks different until you switch it on. An edition made
  before that shows numbers worked out afterwards, and says so.

## 0.9.1

**New**

- **Languages of stories.** *Settings → News → Languages of stories* limits the page to the
  languages you want to read. Then no story in another language appears anywhere, also not when
  somebody you follow shares one. The settings say how many stories that leaves out, and which.
  Until you choose, all languages are shown; the setup asks for it.
- **The weather at a glance, and more on a click.** Clicking the weather at the top shows it for
  now, the next parts of the day and seven days, on the page itself. No other website is opened,
  and nobody is asked for it.
- **Topics for stories nobody tagged.** About four in ten stories come without any topic from
  their publisher. They now get theirs from the headline, so that "More like this", "Less like
  this" and hidden topics work for them as well.

**Better**

- **In the morning, after the computer has slept,** the page waits a moment for the network and
  then shows the morning edition by itself. Before, yesterday's could come back, with the news
  behind a button. If the network takes longer, yesterday's edition says that news are being
  fetched, and gives way to the new one as long as you haven't touched the page.
- **The weather no longer disappears** where there is little room at the top, for example with
  very large text: it gets shorter, down to its symbol.
- **Rain that comes only at night** is told in the list of days, as such.
- **After an update** the page says that it is putting your edition together, not that there are no
  news, and has the weather back first.

**When you update from 0.9.0**

- The news, the current edition and the forecast are fetched anew once; that takes a little longer
  than usual. Earlier editions, saved stories, interests and settings stay.
- All languages stay on until you choose. In the setup the new step is open.

## 0.9.0

The first version meant for everyday use: a front page in editions, made of what the news
sources one follows on Mastodon publish; sections, videos, "What happened next", interests,
saved stories, simple mode, weather, reader view, a setup checklist, following topics
automatically, and settings that can be backed up. It was never sent to Mozilla.

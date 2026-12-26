# What is new

In plain words, for whoever uses the page or looks after it. How things work and why:
[ARCHITECTURE.md](ARCHITECTURE.md).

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

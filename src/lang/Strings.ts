import { deepMerge } from "../util/merge.js";

/**
 * Every user-facing string in the app, grouped by the dialog / view that owns
 * it so the hierarchy in `lang/<bcp-47>.json` reads as a map of the UI. There is
 * no in-code copy of the prose: the JSON files are the single source of truth,
 * loaded at boot (see `loadStrings`). Every locale file carries exactly the keys
 * of the base locale (`en-US.json`) — `scripts/lang.test.mjs` enforces it — and
 * a key missing at runtime falls back to the base locale's text.
 *
 * Strings may contain `{placeholder}` tokens — fill them with `format`. A value
 * that depends on a count is a `Plural` — pick and fill it with `plural`.
 * See the project `AGENTS.md` for the rule on adding new strings.
 */

/** A `Intl.PluralRules` category. */
export type PluralCategory = "zero" | "one" | "two" | "few" | "many" | "other";

/**
 * A count-dependent string: one text per plural category the locale uses
 * (English and German: `one` + `other`; `other` is always required). Each form
 * may use `{count}` and the key's other placeholders.
 */
export type Plural = Partial<Record<PluralCategory, string>> & { other: string };

export interface Strings {
  /** App shell: document title and what the page says when nothing could be loaded. */
  app: {
    documentTitle: string;
    skip: string;
    loadFailed: string;
  };
  /** ui/Masthead.ts — the top line. */
  top: {
    /** `{edition}` `{time}` */
    editionLine: string;
    /** `{date}` `{edition}` `{time}` */
    editionButton: string;
    /** `{place}` `{temperature}` */
    weatherNow: string;
    /** `{temperature}` */
    weatherTomorrow: string;
    actionsLabel: string;
    /** The button that shows them where there is no room for a row of words. */
    menu: string;
    sources: string;
    interests: string;
    saved: string;
    settings: string;
  };
  /** ui/Masthead.ts — is there anything new? */
  update: {
    check: string;
    checking: string;
    upToDate: string;
    /** `{time}` */
    noneNew: string;
    /** `{count}` */
    showNew: Plural;
    /** `{count}` */
    showNewShort: Plural;
    /** The very first edition: the rest of the day is still being fetched. */
    filling: string;
    /** …and is there: the button to the edition with all of it, and its short form. */
    showComplete: string;
    showCompleteShort: string;
    /** `{time}` `{count}` */
    newEditionNote: Plural;
  };
  /** The front page as editions (ui/editionLogic.ts, ui/frontPageModel.ts). */
  edition: {
    names: {
      morning: string;
      midday: string;
      evening: string;
    };
    namesInline: {
      morning: string;
      midday: string;
      evening: string;
    };
    /** `{edition}` (from `namesInline`) */
    composing: string;
    composingHint: string;
    /** `{edition}` (from `namesInline`) */
    end: string;
    /** What comes after the end, whatever the time of day. */
    next: string;
    short: string;
    listTitle: string;
    /** `{time}` */
    stand: string;
    shown: string;
    day: {
      today: {
        morning: string;
        midday: string;
        evening: string;
      };
      yesterday: {
        morning: string;
        midday: string;
        evening: string;
      };
      weekday: {
        /** `{weekday}` */
        morning: string;
        /** `{weekday}` */
        midday: string;
        /** `{weekday}` */
        evening: string;
      };
    };
    from: {
      today: {
        morning: string;
        midday: string;
        evening: string;
      };
      yesterday: {
        morning: string;
        midday: string;
        evening: string;
      };
      /** `{date}` */
      older: string;
    };
    /** `{from}` */
    viewingPast: string;
    /** `{from}` — kept although it is old, because nothing newer could be fetched */
    stale: string;
    /** `{from}` — kept for the moment, while the news for the edition that is due are being fetched */
    overdue: string;
    toCurrent: string;
  };
  /**
   * The views of an edition: full names, tab names, the way from one to the next. The subjects among the sections have
   * no words here: they are called what the topic dictionary calls them, and stand in the general sentences. Read all through ui/viewNames.ts.
   */
  view: {
    tabsLabel: string;
    /** Fills `{country}` as long as nobody knows which country the user is at home in. */
    homeNews: string;
    names: {
      overview: string;
      /** `{country}` — here and in the tabs */
      national: string;
      world: string;
      region: string;
      videos: string;
      more: string;
    };
    tabs: {
      overview: string;
      national: string;
      world: string;
      region: string;
      videos: string;
      more: string;
    };
    finished: string;
    /** `{name}` */
    finishedName: string;
    /** The page opened, and every story of the overview has been read. */
    overviewRead: string;
    contents: string;
    alreadyInOverview: string;
    goTo: {
      /** `{section}`, a name without an article: "Weiter: Wirtschaft", "Weiter: Deutschland" */
      section: string;
      videos: string;
      more: string;
    };
    endOf: {
      /** `{section}` */
      section: string;
      videos: string;
      more: string;
    };
    /** `{title}` */
    upNext: string;
    backToOverview: string;
    /** The line at the end of a section that has more stories than it shows; a press shows them. */
    rest: {
      /** `{section}` `{count}` */
      section: Plural;
      /** On "More news". `{count}` */
      more: Plural;
    };
    allFinished: string;
  };
  /** ui/FrontPage.ts — blocks only the overview has. */
  overview: {
    followUps: string;
    /** `{title}` */
    youRead: string;
    /** The block of stories that followed hashtags brought. */
    yourTopics: string;
    /** `{tag}` — on each of them. */
    viaTag: string;
  };
  /** ui/StoryCard.ts — one story. */
  story: {
    time: {
      /** `{time}` */
      today: string;
      yesterday: string;
      /** An article that is no news any more: `{date}` */
      old: string;
    };
    read: string;
    save: string;
    saved: string;
    /** `{title}` */
    saveLabel: string;
    /** `{title}` */
    savedLabel: string;
    options: string;
    menu: {
      more: string;
      less: string;
      /** `{outlet}` */
      block: string;
      why: string;
    };
    /** `{outlets}` — a list from `Intl.ListFormat` */
    alsoAt: string;
    /** `{outlets}` */
    alsoAtMore: string;
    /** `{title}` `{duration}` */
    playLabel: string;
    /** `{title}` — when its length isn't known */
    playLabelPlain: string;
    flag: {
      satire: string;
      opinion: string;
      paywalled: string;
    };
    hidden: string;
    undo: string;
    /** `{title}` */
    undoLabel: string;
  };
  /** ui/Toast.ts — the answer to an action. */
  toast: {
    /** `{topic}` */
    moreOf: string;
    /** `{topic}` */
    lessOf: string;
    /** Without a topic worth naming. */
    more: string;
    less: string;
    /** `{outlet}` */
    blocked: string;
    firstSaved: string;
    removed: string;
    undone: string;
    /** Something couldn't be stored, so it was taken back. */
    notKept: string;
    /** Where the setup goes on. */
    setupLater: string;
  };
  /** ui/WhyDialog.ts — "Why am I seeing this?" */
  why: {
    title: string;
    /** `{tag}` */
    tag: string;
    /** `{account}` */
    postedBy: string;
    /** `{outlets}` — two or more */
    alsoAt: string;
    /** `{outlet}` */
    alsoAtOne: string;
    interest: string;
    /** `{title}` */
    follows: string;
    overview: string;
    showPost: string;
  };
  /** ui/RankingPanel.ts, ui/RankingDialog.ts — "Explain the ranking": an optional look at the numbers, for whoever wants to know. */
  ranking: {
    setting: string;
    settingHint: string;
    table: string;
    tableHint: string;
    tableOpen: string;
    control: string;
    loading: string;
    notRecorded: string;
    notRecordedPast: string;
    noEdition: string;
    gone: string;
    groups: {
      place: string;
      attention: string;
      popularity: string;
      interests: string;
      score: string;
      importance: string;
      selection: string;
      time: string;
      facts: string;
    };
    place: {
      label: string;
      /** `{view}` */
      lead: string;
      /** `{view}` `{at}` `{of}` */
      row: string;
      /** Behind the line at the view's end (`view.rest`). `{view}` `{at}` `{of}` */
      rest: string;
      /** `{view}` `{block}` `{at}` `{of}` */
      block: string;
      none: string;
      reason: string;
      under: string;
      readInstead: string;
      byImportance: string;
      byScore: string;
      /** `{rank}` `{of}` */
      rank: string;
      /** On a story whose subject has no section in this edition; `{section}` */
      noSection: string;
      /** …and which stands in another for that; follows it. `{section}` */
      instead: string;
    };
    placeWhy: {
      lead: string;
      leadCovered: string;
      leadFresh: string;
      leadRule: string;
      leadNone: string;
      sectionLead: string;
      videoLead: string;
      followUp: string;
      topics: string;
    };
    orders: {
      importance: string;
      personal: string;
    };
    measures: {
      importance: string;
      personal: string;
    };
    uses: {
      top: string;
      below: string;
      both: string;
      neither: string;
    };
    omitted: {
      expired: string;
      hidden: string;
      excluded: string;
      dismissed: string;
      blocked: string;
      language: string;
      tagGone: string;
      read: string;
      member: string;
      tagLimit: string;
      tagRepeat: string;
      tagFlagged: string;
      tagOld: string;
      tagAlone: string;
      boosted: string;
      unknownSource: string;
      unknownVideo: string;
      noStory: string;
    };
    attention: {
      stranger: string;
      /** `{favourites}` `{boosts}` */
      counts: string;
      /** `{time}` */
      readAt: string;
      direct: string;
      /** `{accounts}` */
      boostedBy: string;
      boostIncluded: string;
      arrivalUnknown: string;
      /** `{count}` */
      more: Plural;
      total: string;
      points: string;
      posted: string;
      published: string;
      publishedHow: string;
      note: string;
    };
    readout: {
      /** `{facts}` */
      label: string;
      recomputed: string;
      units: {
        /** `{value}` */
        minute: string;
        /** `{value}` */
        hour: string;
        /** `{value}` */
        day: string;
      };
      legendLabel: string;
      short: {
        event: string;
        /** `{value}` */
        importance: string;
        /** `{value}` */
        personal: string;
        /** `{value}` */
        rank: string;
        /** `{value}` */
        favourites: string;
        /** `{value}` */
        boosts: string;
        /** `{value}` */
        popularity: string;
        /** `{value}` */
        interest: string;
        /** `{value}` */
        dislike: string;
        /** `{value}` */
        age: string;
        /** `{value}` */
        freshness: string;
        /** `{value}` */
        coverage: string;
        primary: string;
        newsroom: string;
        unwarned: string;
      };
      long: {
        event: string;
        /** `{value}` */
        importance: string;
        /** `{value}` */
        personal: string;
        /** `{value}` `{of}` */
        rank: string;
        /** `{value}` */
        favourites: string;
        /** `{value}` */
        boosts: string;
        /** `{value}` */
        popularity: string;
        /** `{value}` */
        interest: string;
        /** `{value}` */
        dislike: string;
        /** `{value}` */
        age: string;
        /** `{value}` */
        freshness: string;
        /** `{value}` */
        coverage: string;
        primary: string;
        newsroom: string;
        unwarned: string;
        lead: string;
        leadCovered: string;
        leadFresh: string;
        sectionLead: string;
        leadNone: string;
        fewPosts: string;
      };
      legend: {
        importance: string;
        personal: string;
        rank: string;
        favourites: string;
        boosts: string;
        popularity: string;
        interest: string;
        freshness: string;
        recomputed: string;
      };
    };
    terms: {
      favourites: string;
      boosts: string;
      delivering: string;
      points: string;
      usualForOutlet: string;
      usualForAll: string;
      ownShare: string;
      comparedWith: string;
      againstOutlet: string;
      againstAll: string;
      nothingToCompare: string;
      noReactions: string;
      strangers: string;
      popularity: string;
      interest: string;
      dislike: string;
      noDislike: string;
      hashtagCap: string;
      base: string;
      coverage: string;
      sharers: string;
      primary: string;
      noPrimary: string;
      freshFor: string;
      age: string;
      ageCounted: string;
      local: string;
      bestPopularity: string;
      score: string;
      bestScore: string;
      subtotal: string;
    };
    how: {
      /** `{weight}` `{boosts}` */
      boosts: string;
      /** `{log}` */
      points: string;
      /** `{count}` `{mean}` `{sd}` */
      usualForOutlet: string;
      /** `{count}` `{mean}` `{sd}` */
      usualForAll: string;
      /** `{count}` `{others}` `{rest}` */
      ownShare: string;
      /** `{mean}` `{sd}` */
      comparedWith: string;
      /** `{share}` `{value}` */
      againstOutlet: string;
      /** `{share}` `{value}` */
      againstAll: string;
      nothingToCompare: string;
      delivering: string;
      noReactions: string;
      /** `{over}` */
      freshFor: string;
      strangers: string;
      /** `{weight}` `{value}` */
      popularity: string;
      /** `{weight}` `{value}` */
      bestPopularity: string;
      /** `{max}` */
      interest: string;
      /** `{topic}` `{limit}` */
      dislike: string;
      noDislike: string;
      base: string;
      /** `{weight}` `{count}` */
      coverage: string;
      /** `{weight}` `{count}` */
      sharers: string;
      /** `{entry}` */
      primary: string;
      noPrimary: string;
      /** `{age}` `{half}` */
      age: string;
      ageCounted: string;
      local: string;
      bestScore: string;
    };
    remarks: {
      lessThanUsual: string;
      asUsual: string;
      moreThanUsual: string;
      /** `{count}` */
      fewPosts: string;
      /** `{value}` */
      comparisonMoved: string;
    };
    whatIf: {
      title: string;
      /** `{span}` */
      older: string;
      mostPopular: string;
    };
    notAsked: {
      undatedArticle: string;
    };
    interests: {
      noTopics: string;
      allNeutral: string;
      unknown: string;
      /** `{spelling}` */
      fromTag: string;
      /** `{spelling}` */
      fromTitle: string;
      /** `{spelling}` */
      fromTeaser: string;
      tagNote: string;
      /** `{affinity}` `{weight}` `{value}` */
      liked: string;
      /** `{affinity}` */
      rare: string;
      /** `{affinity}` */
      disliked: string;
      /** `{affinity}` `{topic}` */
      dislikedVia: string;
      neutral: string;
      likedHow: string;
    };
    results: {
      points: string;
      popularity: string;
      score: string;
      personal: string;
      importance: string;
    };
    checks: {
      event: string;
      notLocal: string;
      /** `{sections}` */
      barred: string;
      /** Above what the big picture of a section takes besides. */
      sectionTitle: string;
      /** `{age}` */
      recent: string;
      /** `{count}` `{least}` */
      strong: string;
      title: string;
      yes: string;
      no: string;
      unread: string;
      single: string;
      plain: string;
      steady: string;
      newsroom: string;
      unwarned: string;
      /** `{sections}` `{count}` */
      section: string;
      picture: string;
      /** `{age}` */
      fresh: string;
    };
    selection: {
      /** `{count}` */
      lead: string;
      carried: string;
      /** `{step}` */
      sections: string;
      /** `{step}` `{value}` */
      best: string;
      relaxed: string;
      barred: {
        newsroom: string;
        plain: string;
        single: string;
        old: string;
        plea: string;
        outlet: string;
        section: string;
        carried: string;
        sameStory: string;
        rank: string;
      };
      /** `{measure}` */
      around: string;
      self: string;
      /** `{reason}` */
      notLead: string;
      others: string;
      preferred: {
        plain: string;
        source: string;
        picture: string;
        popularity: string;
        newest: string;
      };
      loosened: string;
      /** `{cap}` `{actual}` `{limit}` */
      loosenedTo: string;
      caps: {
        topOutlet: string;
        topSection: string;
        topSections: string;
        carried: string;
        sectionOutlet: string;
        sectionBig: string;
        videoOutlet: string;
        share: string;
      };
    };
    time: {
      composed: string;
      frozen: string;
      then: string;
      now: string;
      nowNote: string;
      reactions: string;
      failed: string;
    };
    facts: {
      section: string;
      sectionNone: string;
      sectionPage: string;
      /** `{how}` — one of these, made more precise by the topics */
      sectionNarrowed: string;
      sectionBy: {
        url: string;
        politics: string;
        news: string;
        mixed: string;
        keywords: string;
        outlet: string;
        tags: string;
        topics: string;
        words: string;
        local: string;
        others: string;
      };
      /** Why it counts as from the user's region; `{place}` */
      regionBy: {
        title: string;
        address: string;
        tags: string;
        outlet: string;
      };
      language: string;
      languageUnknown: string;
      languageWords: string;
      languagePage: string;
      flags: string;
      live: string;
      form: {
        interview: string;
        feature: string;
        appeal: string;
        digest: string;
        plea: string;
        statement: string;
      };
      outlet: string;
      article: string;
      openArticle: string;
      openPost: string;
    };
    list: {
      /** `{count}` */
      count: Plural;
      /** `{count}` */
      dropped: Plural;
      /** `{top}` `{below}` */
      legend: string;
      sort: string;
      ascending: string;
      descending: string;
      /** `{count}` */
      more: Plural;
      title: string;
      outlet: string;
      age: string;
      favourites: string;
      boosts: string;
      popularity: string;
      bonus: string;
      score: string;
      importance: string;
      section: string;
      place: string;
      unknown: string;
    };
  };
  /** ui/SavedDialog.ts — stories kept, and stories read. */
  saved: {
    title: string;
    tabSaved: string;
    tabRead: string;
    remove: string;
    /** `{title}` */
    removeLabel: string;
    emptySaved: string;
    emptyRead: string;
    today: string;
    yesterday: string;
  };
  /** ui/WeatherDialog.ts, ui/weatherText.ts — what a click on the weather in the top line shows. */
  weather: {
    /** `{place}` */
    title: string;
    /** The accessible name of the weather in the top line. `{summary}` (what it says) `{place}` */
    open: string;
    /** `{temperature}` */
    feelsLike: string;
    /** Where the place's clocks differ. `{time}` */
    localTime: string;
    /** The two lists, for screen readers. */
    partsLabel: string;
    daysLabel: string;
    today: string;
    tomorrow: string;
    /** In the list of the coming parts of the day. */
    part: {
      morning: string;
      afternoon: string;
      evening: string;
      night: string;
    };
    partTomorrow: {
      morning: string;
      afternoon: string;
      evening: string;
      night: string;
    };
    /** Read out in place of the drop. `{chance}` */
    rainChance: string;
    /** `{chance}` — the same for the night after a day */
    rainChanceNight: string;
    /** `{chance}` — on screen, beside the drop: rain that comes only at night */
    atNight: string;
    /** `{temperature}` — read out, on screen the two stand side by side. */
    high: string;
    /** `{temperature}` */
    low: string;
    condition: {
      clear: string;
      clearNight: string;
      partlyCloudy: string;
      cloudy: string;
      fog: string;
      drizzle: string;
      rain: string;
      showers: string;
      snow: string;
      freezingRain: string;
      thunderstorm: string;
    };
    /** The phrases fill `{when}` in `outlook`: German begins a sentence with them, English ends one. */
    when: {
      morning: string;
      afternoon: string;
      evening: string;
      night: string;
    };
    whenTomorrow: {
      morning: string;
      afternoon: string;
      evening: string;
      night: string;
    };
    /** The one sentence (startpage/weather/outlook.ts). */
    outlook: {
      /** `{when}` */
      freezingRain: string;
      /** `{when}` */
      thunderstorm: string;
      /** `{when}` `{speed}` — "70 km/h" */
      gusts: string;
      /** `{when}` */
      rain: string;
      /** `{when}` */
      snow: string;
      /** `{when}` */
      rainEnds: string;
      /** `{when}` */
      snowEnds: string;
      /** `{when}` */
      frost: string;
      staysRainy: string;
      staysSnowy: string;
      staysDry: string;
      /** `{weekday}` */
      colder: string;
      /** `{weekday}` */
      warmer: string;
      colderTomorrow: string;
      warmerTomorrow: string;
    };
    /** `{time}` */
    asOf: string;
    /** `{weekday}` `{time}` */
    asOfDay: string;
    /** Under a forecast that hasn't been renewed for hours. */
    old: string;
    /** …and under one with gaps. */
    partial: string;
    changeTown: string;
  };
  /** ui/Notice.ts */
  notice: {
    /** The technical part of a message, and the button that fixes it. */
    whatToDo: string;
  };
  /** ui/HashtagSettings.ts, ui/hashtagText.ts, app/HashtagFeature.ts — hashtags followed for the user. `{tag}` throughout. */
  hashtags: {
    label: string;
    hint: string;
    list: string;
    none: string;
    /** `{opened}` */
    reason: Plural;
    /** Follows `reason` after a space. */
    reasonWeeks: Plural;
    reasonExplicit: string;
    stop: string;
    stopLabel: string;
    never: string;
    neverLabel: string;
    neverNote: string;
    leaving: string;
    allowAgain: string;
    allowAgainLabel: string;
    stopAll: string;
    problem: {
      permission: string;
      unsupported: string;
      listFeed: string;
    };
    /** The line on the page: newly followed, because it is read or was asked for. */
    followed: string;
    followedExplicit: string;
    /** …or given up, and why. */
    left: {
      faded: string;
      flood: string;
      silent: string;
      hidden: string;
      replaced: string;
    };
    undo: string;
    followAgain: string;
    /** Answers to the two buttons. */
    stopped: string;
    stopLater: string;
    followedAgain: string;
    failed: string;
  };
  /** ui/FrontPage.ts — nothing to show. */
  empty: {
    title: string;
    text: string;
    findSources: string;
    lookBack: string;
    allHidden: string;
    showHidden: string;
    otherLanguages: string;
    showLanguages: string;
    /** Every story was left out by `settings.shared`. */
    noNewsSources: string;
    showShared: string;
  };
  /** ui/FediLogin.ts + App.beginLogin status */
  login: {
    title: string;
    intro: string;
    instanceLabel: string;
    instancePlaceholder: string;
    instanceHint: string;
    submit: string;
    next: string;
    missingInstance: string;
    /** `{instance}` */
    connecting: string;
  };
  /** ui/languagePicker.ts — the language select on the login screen and in Settings. */
  language: {
    label: string;
    /** The "follow the browser" option. `{language}` — the language that gives today. */
    auto: string;
    /** Under the picker: what happens on a change. */
    hint: string;
  };
  /** ui/SettingsDialog.ts */
  settings: {
    title: string;
    close: string;
    textSize: string;
    textSizeNormal: string;
    textSizeLarge: string;
    textSizeXLarge: string;
    theme: string;
    themeAuto: string;
    themeLight: string;
    themeDark: string;
    /** In simple mode: the button to all the others. */
    all: string;
    allText: string;
    /** The list of pages, for screen readers. */
    nav: string;
    groups: {
      display: string;
      news: string;
      sources: string;
      topics: string;
      extras: string;
      simple: string;
      account: string;
    };
    saved: string;
    feedSource: string;
    feedSourceHint: string;
    feedHome: string;
    /** `{title}` */
    feedList: string;
    /** Which languages stories may be in; the name of the setting and of its window. */
    languages: string;
    languagesHint: string;
    /** In the window where they are chosen. */
    languagesWhen: string;
    languagesAll: string;
    languagesSome: string;
    /** `{count}` — under a language */
    languageCount: Plural;
    /** `{count}` */
    languagesHidden: Plural;
    languagesLook: string;
    languagesLookLabel: string;
    /** What becomes of stories nobody the user follows posted, but somebody boosted. Three choices, each with a sentence. */
    shared: string;
    sharedShort: string;
    sharedHint: string;
    sharedNews: string;
    sharedNewsHint: string;
    sharedNone: string;
    sharedNoneHint: string;
    sharedAll: string;
    sharedAllHint: string;
    /** Whose stories the page leaves out because of where they come from (page "Sources"). */
    leftOut: string;
    leftOutCount: Plural;
    leftOutNone: string;
    leftOutLook: string;
    leftOutLookLabel: string;
    span: string;
    spanHint: string;
    /** `{count}` */
    spanHours: Plural;
    refresh: string;
    refreshHint: string;
    /** `{count}` */
    refreshMinutes: Plural;
    refreshNever: string;
    background: string;
    backgroundHint: string;
    /** Until the server has said how many. */
    followed: string;
    /** `{count}` */
    followedCount: Plural;
    findSources: string;
    primary: string;
    primaryHint: string;
    regional: string;
    regionalHint: string;
    /** The row in the settings, and the window behind it, for both. */
    primaryAndSatire: string;
    primaryAndSatireHint: string;
    satire: string;
    satireHint: string;
    /** `{names}` */
    satireNames: string;
    choose: string;
    /** `{name}` — "Leitquellen" */
    chooseLabel: string;
    chosenNone: string;
    hidden: string;
    hiddenHint: string;
    hiddenNone: string;
    showAgain: string;
    /** `{name}` */
    showAgainLabel: string;
    openInterests: string;
    interestsHint: string;
    simple: string;
    simpleHint: string;
    openSetup: string;
    openSetupHint: string;
    openSetupButton: string;
    logout: string;
    /** `{instance}` */
    logoutHint: string;
    /** `{instance}` `{account}` */
    logoutHintAs: string;
  };
  /** The window in which main sources and those of the region are ticked. */
  pick: {
    hiddenStoriesTitle: string;
    hiddenStoriesText: string;
    /** `{outlet}` `{language}` */
    hiddenStoryFrom: string;
    languageUnknown: string;
    leftOutText: string;
    leftOutAll: Plural;
    /** `{hidden}` `{all}` */
    leftOutSome: string;
    leftOutNoArticles: string;
    empty: string;
    done: string;
  };
  /** ui/BrowserPagesSettings.ts — new tabs and the home page (Firefox on a computer), in the setup and the settings. */
  browserPages: {
    title: string;
    hint: string;
    /** Under Firefox's own names for the two. */
    newTabs: string;
    home: string;
    thisPage: string;
    notThisPage: string;
    show: string;
    /** Quotes the permission as Firefox words it. */
    showHint: string;
    denied: string;
    /** Firefox's menus and choices, as it calls them. */
    change: string;
    address: string;
    copy: string;
    copyLabel: string;
    copied: string;
    button: string;
  };
  /** ui/StartBlock.ts — above the news in a new tab: a field for a search, the sites visited most (Firefox on a computer). */
  newTab: {
    /** What the button in the field is called. */
    search: string;
    /** In the empty field, and its name, where Firefox doesn't say which search engine it uses. */
    placeholder: string;
    /** `{engine}` — the user's search engine, as Firefox calls it */
    placeholderWith: string;
    searchFailed: string;
    /** What the row of sites is called. */
    sites: string;
    showSites: string;
    /** Beside that button: what Firefox does when it is pressed. */
    showSitesHint: string;
    dontShowSites: string;
    /** In place of the offer: where it can still be changed. */
    notShown: string;
    denied: string;
    /** Allowed, but Firefox has no list yet. */
    noSites: string;
    /** The two switches (ui/StartBlockSettings.ts), in the settings and the setup. */
    searchSetting: string;
    searchSettingHint: string;
    sitesSetting: string;
    sitesSettingHint: string;
  };
  /** ui/SetupView.ts — for whoever sets the page up. */
  setup: {
    title: string;
    intro: string;
    later: string;
    next: string;
    skip: string;
    change: string;
    /** `{step}` */
    changeLabel: string;
    done: string;
    skipped: string;
    steps: {
      browserPages: string;
      sources: string;
      languages: string;
      sharedPosts: string;
      primarySources: string;
      town: string;
      region: string;
      textSize: string;
      extras: string;
      simpleMode: string;
    };
    sourcesText: string;
    languagesText: string;
    sharedText: string;
    primaryText: string;
    textSizeText: string;
    extrasText: string;
    finishText: string;
    finishButton: string;
    finishOther: string;
  };
  /** ui/InterestsDialog.ts */
  interests: {
    title: string;
    hint: string;
    search: string;
    chosen: string;
    learned: string;
    others: string;
    /** Low → high (match `ui.interests.levels`). */
    level: {
      hide: string;
      less: string;
      normal: string;
      more: string;
      love: string;
    };
    /** `{topic}` */
    lessOf: string;
    /** `{topic}` */
    moreOf: string;
    reset: string;
    /** `{topic}` */
    resetLabel: string;
    showAll: string;
    empty: string;
    none: string;
  };
  /** ui/VideoPlayerDialog.ts — the inline video player. */
  video: {
    /** Accessible name of the dialog. */
    dialogLabel: string;
    close: string;
    fullscreen: string;
    /** On the main one of the videos. */
    watch: string;
    /** `{title}` */
    upNext: string;
    last: string;
    /** `{duration}` — "3:26 min" */
    minutes: string;
    loading: string;
    /** Label in front of the "watch on the site" button under the picture. */
    notPlaying: string;
    /** `{site}` — the provider (YouTube, PeerTube, …) or the outlet's domain. */
    openOnSite: string;
    viewPost: string;
    next: string;
    /** Shown instead of the player when it couldn't load. */
    failedTitle: string;
    /** `{site}` */
    failedText: string;
    /** ui/watchQueue.ts — play every video on the page, one after another. */
    playAll: string;
    /** `{number}` of `{total}` */
    queuePosition: string;
    /** Over the next title, between two videos. */
    queueGapTitle: string;
    queueStop: string;
    queueNow: string;
    queueDone: string;
  };
  /** ui/statusText.ts — failures, by error kind (platform/net/NetErrors.ts). */
  /** ui/ReadingView.ts: an article in the app itself. */
  reading: {
    /** What the view is called, for a screen reader. */
    label: string;
    back: string;
    openBrowser: string;
    /** The same in the bar of a narrow window. */
    openBrowserShort: string;
    textSize: string; // {step}, {of}
    loading: string;
    /** Heading over other outlets' articles on the same event. */
    also: string;
    /** Why there is no text: one sentence, above "Open in browser". */
    problem: {
      paywalled: string;
      media: string;
      noText: string;
      tooLarge: string;
      consent: string;
      offline: string;
      timeout: string;
      failed: string;
    };
  };
  errors: {
    /** `{instance}` */
    auth: string;
    signIn: string;
    /** `{instance}` */
    network: string;
    /** `{instance}` */
    timeout: string;
    /** `{instance}` */
    server: string;
    /** `{instance}` `{time}` */
    rateLimited: string;
    /** `{instance}` */
    notFound: string;
    /** `{instance}` */
    rejected: string;
    unknown: string;
    offline: string;
    signInAgain: string;
    tryAgain: string;
  };
  /** ui/LogoutDialog.ts */
  logout: {
    title: string;
    /** `{instance}` */
    body: string;
    question: string;
    keep: string;
    keepHint: string;
    delete: string;
    deleteHint: string;
    cancel: string;
    confirm: string;
  };
  /** ui/ProfileTransferSection.ts — saving the settings to a file and loading them back. */
  profileTransfer: {
    heading: string;
    hint: string;
    exportButton: string;
    importButton: string;
    /** `{fileName}` */
    exportDone: string;
    /** Where the user has just said where to: Android. */
    exportDoneChosen: string;
    exportFailed: string;
    confirmTitle: string;
    /** `{date}` — when the file was saved, already formatted */
    confirmIntro: string;
    partInterests: string;
    /** `{count}` hidden websites in the file */
    partBlockedSites: Plural;
    /** The same part without a count (in the list of left-out parts). */
    partBlockedSitesPlain: string;
    partSaved: string;
    partSettings: string;
    partLanguage: string;
    confirmKept: string;
    /** Heading over the list of parts the file has from another app version (they stay as they are here). */
    confirmSkipped: string;
    confirmWarning: string;
    confirmCancel: string;
    /** While the settings are being replaced (it may wait for a running refresh). */
    importRunning: string;
    confirmReplace: string;
    importDone: string;
    errorTooLarge: string;
    errorNotJson: string;
    errorNotProfile: string;
    errorNewerFormat: string;
    errorDamaged: string;
    errorNothingUsable: string;
    errorRead: string;
    errorWrite: string;
  };
  /** ui/DiscoverPanel.ts — finding and following news sources. */
  discover: {
    title: string;
    intro: string;
    languageLabel: string;
    countryLabel: string;
    countryAll: string;
    categoryLabel: string;
    categoryAll: string;
    /** Outlet types (`DiscoverCategory` in config). */
    category: {
      publicBroadcaster: string;
      broadcast: string;
      press: string;
      online: string;
      agency: string;
    };
    searchLabel: string;
    searchPlaceholder: string;
    /** Status while the candidate list is fetched. */
    loadingSources: string;
    /** `{done}` `{total}` — account checks while results stream in. */
    checking: string;
    /** `{count}` — sources in the list (no filter active). */
    shown: Plural;
    /** `{count}` of `{total}` — sources matching the filters. */
    shownFiltered: Plural;
    noResults: string;
    noSources: string;
    loadFailed: string;
    /** Wikidata asked us to wait (HTTP 429). `{time}` */
    loadBusy: string;
    retry: string;
    partial: string;
    /** `{count}` */
    followers: Plural;
    /** `{ago}` — a relative time ("2 days ago"). */
    lastPost: string;
    lastPostToday: string;
    inactive: string;
    /** `{acct}` */
    moved: string;
    /** The account's own server couldn't be asked about it. */
    unknown: string;
    /** Created recently and nothing confirms it. */
    newAccount: string;
    /** `{domain}` — the outlet's website and the account link to each other. */
    verified: string;
    /** `{domain}` */
    verifiedTitle: string;
    /** `{domain}` — the account is on the outlet's own server. */
    ownServer: string;
    /** `{domain}` */
    ownServerTitle: string;
    /** Label of satirical outlets. */
    satire: string;
    satireTitle: string;
    /** Heading and explanation of the group below the outlets. */
    peopleTitle: string;
    peopleNote: string;
    follow: string;
    /** `{name}` — the Follow button's accessible name. */
    followName: string;
    following: string;
    requested: string;
    unfollowTitle: string;
    /** Asked in the row before unfollowing. */
    unfollowConfirm: string;
    unfollowYes: string;
    working: string;
    /** `{count}` — follow the first matching, not yet followed, active outlets (capped). */
    followAll: Plural;
    /** `{count}` — followed by their names. */
    followAllConfirm: Plural;
    /** Ends a running "Follow all". */
    stop: string;
    confirmYes: string;
    confirmNo: string;
    /** `{done}` `{total}` */
    followingProgress: string;
    /** `{count}` — after following; the pool is being filled. */
    followedSummary: Plural;
    /** `{count}` — of a "Follow all", the ones that failed (each row says why). */
    followAllFailed: Plural;
    /** `{instance}` `{time}` */
    rateLimited: string;
    /** `{name}` — following or unfollowing failed */
    followFailed: string;
    /** `{name}` */
    unfollowFailed: string;
    /** `{instance}` `{name}` — the user's server doesn't allow this one. */
    followRefused: string;
    /** `{name}` — followed, but not in the list the pool reads / asked for. */
    listFailed: string;
    /** `{acct}` */
    notFound: string;
    permissionTitle: string;
    /** `{instance}` */
    permissionText: string;
    permissionButton: string;
    /** The sign-in for it was refused, closed or failed. */
    permissionFailed: string;
    /** `{title}` — the list the pool reads (list mode). */
    listNote: string;
    /** `{title}` */
    listCreate: string;
    listCreateHint: string;
    /** Title of the list Discover creates. */
    newListTitle: string;
    addTitle: string;
    addLabel: string;
    addPlaceholder: string;
    addButton: string;
    addInvalid: string;
    sourceNote: string;
    sourceLink: string;
  };
  /** ui/regionPicker.ts — the region the user is at home in. */
  region: {
    title: string;
    /** Beside the button in the settings; `hint` is what the window behind it says. */
    rowHint: string;
    hint: string;
    townLabel: string;
    search: string;
    searching: string;
    choose: string;
    noMatch: string;
    /** After "Next" or "Done" with text that was not picked: shown above the matches. */
    pickOne: string;
    failed: string;
    declined: string;
    /** A region is set, but the browser's consent to ask for its places is missing. */
    needsConsent: string;
    allow: string;
    notAllowed: string;
    fetching: string;
    saved: string;
    savedLater: string;
    /** What it takes for a section; `{count}` */
    sectionFrom: Plural;
    /** app/FrontPageController.ts — on the front page, to whoever has set a region and doesn't see its section. */
    onPage: {
      /** The names of its places aren't there yet: they are being asked for, or a refresh will. */
      waiting: string;
      /** They are here now, but this edition was made before. */
      ready: string;
      show: string;
      /** `{region}` `{count}` */
      few: Plural;
      fewHelp: string;
    };
    /** `{place}` `{region}` */
    match: string;
    /** `{place}` `{detail}` `{region}` */
    matchDetail: string;
    /** `{region}` `{place}` */
    current: string;
    clear: string;
    cleared: string;
  };
  /** The start page's own jobs: startpage/*, ui/StartPageStrip.ts, ui/StartPageSettings.ts, ui/plainStatus.ts. */
  startPage: {
    /** Settings block: shown for a moment after a change. */
    saved: string;
    /** …when the weather service hasn't answered yet. */
    savedLater: string;
    weather: {
      title: string;
      hint: string;
      townLabel: string;
      search: string;
      searching: string;
      choose: string;
      noMatch: string;
      /** After "Next" with text that was not picked: shown above the matches. */
      pickOne: string;
      failed: string;
      /** The person said no when the browser asked about sending the location. */
      declined: string;
      /** A town is set, but the browser's consent is missing. */
      needsConsent: string;
      allow: string;
      /** `{place}` */
      current: string;
      turnOff: string;
      /** The provider's licence asks for this text, as a link, next to the weather. */
      attribution: string;
    };
    reader: {
      label: string;
      hint: string;
      /** Where that is the app's own view (Android). */
      hintApp: string;
    };
    /** ui/plainStatus.ts — for the person reading, not for a technician. */
    status: {
      /** `{since}` */
      nothingNewSince: string;
      nothingNew: string;
      waiting: string;
      signIn: string;
      tooLong: string;
      /** `{edition}` */
      offline: string;
      offlineNothing: string;
      /** `{hour}` — "5 PM"; the phrases fill `{since}` */
      sinceToday: string;
      /** `{hour}` */
      sinceYesterday: string;
      /** `{weekday}` `{hour}` */
      sinceWeekday: string;
      /** `{date}` */
      sinceDate: string;
      /** The phrases fill `{edition}` */
      editionToday: {
        night: string;
        morning: string;
        midday: string;
        afternoon: string;
        evening: string;
      };
      editionYesterday: {
        night: string;
        morning: string;
        midday: string;
        afternoon: string;
        evening: string;
      };
      /** `{weekday}` */
      editionWeekday: string;
      /** `{date}` */
      editionDate: string;
    };
  };
  /** The front page's notice (app/FrontPageController.ts) — the extension lost its "read websites" permission. */
  hostAccess: {
    title: string;
    /** The same in simple mode, for the person reading. */
    picturesMissing: string;
    body: string;
    /** The button that asks the browser for the permission again. */
    grant: string;
    /** Shown under the text after the user said no in the browser's prompt. */
    declined: string;
  };
}

/**
 * The locale whose file is complete and that every other locale falls back to
 * for a missing key. Structural (the parity test in `scripts/lang.test.mjs`
 * holds every locale to its key set), not a tunable — which locale the user
 * *gets* by default is `i18n.defaultLocale` in config.
 */
export const BASE_LOCALE = "en-US";

let current: Strings | null = null;
let currentLocale = BASE_LOCALE;

/**
 * The active strings. Throws if called before `loadStrings` resolves — the
 * bootstrap awaits loading before any view renders, so in practice it's ready.
 */
export function getStrings(): Strings {
  if (!current) throw new Error("strings not loaded — call loadStrings() at boot");
  return current;
}

/** The BCP-47 tag of the loaded locale (the base locale if the requested one failed). */
export function getLocale(): string {
  return currentLocale;
}

/**
 * Load `locale` over the base locale (deep-merged, so a missing key falls back
 * to the base text). Call once at boot. The standalone `file://` build can't
 * `fetch`, so the build inlines every locale file as a `{ tag: strings }` map in
 * `globalThis.__APP_STRINGS__`, which is read first. A locale that can't be
 * loaded falls back to the base locale; the base locale failing is fatal.
 */
export async function loadStrings(locale = BASE_LOCALE, baseDir = "./lang"): Promise<Strings> {
  const injected = (globalThis as Record<string, unknown>)["__APP_STRINGS__"] as
    | Record<string, unknown>
    | undefined;
  const read = async (tag: string): Promise<unknown> =>
    injected ? injected[tag] ?? null : fetchJson(`${baseDir}/${tag}.json`);

  const base = await read(BASE_LOCALE);
  if (!base) throw new Error(`strings load failed: base locale ${BASE_LOCALE} missing`);
  let data: unknown = base;
  let loaded = BASE_LOCALE;
  if (locale !== BASE_LOCALE) {
    const localized = await read(locale).catch(() => null);
    if (localized) {
      data = deepMerge(base, localized);
      loaded = locale;
    }
  }
  current = data as Strings;
  currentLocale = loaded;
  return current;
}

/**
 * Substitute `{key}` tokens in a template with values from `params`. Numbers
 * are written the active locale's way (`1,234` / `1.234`).
 */
export function format(template: string, params: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => {
    if (!(key in params)) return `{${key}}`;
    const value = params[key]!;
    return typeof value === "number" ? formatNumber(value) : value;
  });
}

/**
 * Pick the plural form of `forms` for `count` by the active locale's rules
 * (`Intl.PluralRules`) and fill it: `{count}` with the count, plus `params`.
 * A category the locale file doesn't supply falls back to `other`.
 */
export function plural(
  forms: Plural,
  count: number,
  params: Record<string, string | number> = {},
): string {
  const category = pluralRules().select(count);
  return format(forms[category] ?? forms.other, { count, ...params });
}

/** A number in the active locale's notation. */
export function formatNumber(n: number): string {
  return new Intl.NumberFormat(currentLocale).format(n);
}

/** A number with exactly so many decimals ("0,40"), so that a column of them lines up. `signed`: with a plus, too. */
export function formatDecimal(n: number, digits = 2, signed = false): string {
  return new Intl.NumberFormat(currentLocale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    signDisplay: signed ? "exceptZero" : "auto",
  }).format(n);
}

/** A length of time in short ("25 Min.", "3,5 Std."), or in `units` of one's own ("{value} h"). */
export function formatSpan(ms: number, units?: { minute: string; hour: string; day: string }): string {
  const minutes = Math.max(0, ms) / 60_000;
  const [value, unit, digits]: [number, "minute" | "hour" | "day", number] = minutes < 59.5 ? [minutes, "minute", 0] : minutes < 72 * 60 ? [minutes / 60, "hour", 1] : [minutes / (24 * 60), "day", 0];
  const own = units && { value: new Intl.NumberFormat(currentLocale, { maximumFractionDigits: digits }).format(value) };
  if (own) return format(units[unit], own);
  return new Intl.NumberFormat(currentLocale, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: digits }).format(value);
}

/** A 0..1 share as a whole percentage in the active locale (`42%` / `42 %`). */
export function formatPercent(share: number): string {
  return new Intl.NumberFormat(currentLocale, { style: "percent", maximumFractionDigits: 0 }).format(share);
}

/**
 * A video length as a player shows it — `4:37`, `1:08:24` — with the digits
 * in the active locale's numbering system.
 */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = new Intl.NumberFormat(currentLocale, { minimumIntegerDigits: 2, useGrouping: false });
  const one = new Intl.NumberFormat(currentLocale, { useGrouping: false });
  return h > 0 ? `${one.format(h)}:${two.format(m)}:${two.format(s)}` : `${one.format(m)}:${two.format(s)}`;
}

let times: { key: string; format: Intl.DateTimeFormat } | null = null;

/** The time of day as people write it: "8:05", "8:05 AM" — the hour without a leading zero. `timeZone`: another place's. */
export function formatTime(at: number, timeZone?: string): string {
  // Making a formatter takes far longer than using it, and a page has hundreds of times on it. The computer's own zone may change.
  const key = `${currentLocale} ${timeZone ?? new Date().getTimezoneOffset()}`;
  if (times?.key !== key) times = { key, format: new Intl.DateTimeFormat(currentLocale, { hour: "numeric", minute: "2-digit", ...(timeZone ? { timeZone } : {}) }) };
  return times.format
    .formatToParts(at)
    .map((p) => (p.type === "hour" ? p.value.replace(/^0(?=\d)/, "") : p.value))
    .join("");
}

/** The day with its weekday ("Freitag, 25. Dezember", "Friday, December 25"). */
export function formatDay(at: number): string {
  return new Intl.DateTimeFormat(currentLocale, { weekday: "long", day: "numeric", month: "long" }).format(at);
}

/** The same where there is hardly any room ("So., 27.12.", "Sun, 12/27"). */
export function formatDayShort(at: number): string {
  return new Intl.DateTimeFormat(currentLocale, { weekday: "short", day: "numeric", month: "numeric" }).format(at);
}

/** Names in a row ("taz, FAZ und WDR"). */
export function formatList(names: readonly string[]): string {
  return new Intl.ListFormat(currentLocale, { type: "conjunction" }).format(names);
}

/** Whole degrees without the unit's letter ("9°"), for a glance. */
export function formatDegrees(celsius: number): string {
  // Celsius is the only scale here; "9 °C" twice in one line says it twice.
  return `${new Intl.NumberFormat(currentLocale, { maximumFractionDigits: 0 }).format(celsius)}°`;
}

/** The speed of the wind ("65 km/h"). */
export function formatSpeed(kmh: number): string {
  return new Intl.NumberFormat(currentLocale, { style: "unit", unit: "kilometer-per-hour", maximumFractionDigits: 0 }).format(kmh);
}

/** A clock time (hours and minutes) in the active locale. */
export function formatClock(at: number): string {
  return new Intl.DateTimeFormat(currentLocale, { hour: "2-digit", minute: "2-digit" }).format(at);
}

/** The hour alone, as people say it ("17 Uhr", "5 PM"). */
export function formatHour(at: number): string {
  // German pads the hour ("06 Uhr") even when asked not to; nobody says it that way.
  return new Intl.DateTimeFormat(currentLocale, { hour: "numeric" })
    .formatToParts(at)
    .map((p) => (p.type === "hour" ? p.value.replace(/^0(?=\d)/, "") : p.value))
    .join("");
}

/** The day of the week ("Montag"). */
export function formatWeekday(at: number): string {
  return new Intl.DateTimeFormat(currentLocale, { weekday: "long" }).format(at);
}

/** A day without its year ("3. Dezember", "December 3"). */
export function formatDate(at: number): string {
  return new Intl.DateTimeFormat(currentLocale, { day: "numeric", month: "long" }).format(at);
}

/** A day with its year ("3. Dezember 2024", "December 3, 2024"), where it may be long ago. */
export function formatFullDate(at: number): string {
  return new Intl.DateTimeFormat(currentLocale, { dateStyle: "long" }).format(at);
}

/** A calendar date with clock time in the active locale ("25 Dec 2026, 10:00"). */
export function formatDateTime(at: number): string {
  return new Intl.DateTimeFormat(currentLocale, { dateStyle: "medium", timeStyle: "short" }).format(at);
}

/**
 * A relative time in the active locale — `-5, "minute"` → "5 minutes ago" /
 * "vor 5 Minuten", `-1, "day"` → "yesterday" / "gestern".
 */
export function formatRelative(value: number, unit: Intl.RelativeTimeFormatUnit): string {
  return new Intl.RelativeTimeFormat(currentLocale, { numeric: "auto" }).format(value, unit);
}

let rules: { locale: string; rules: Intl.PluralRules } | null = null;
function pluralRules(): Intl.PluralRules {
  if (rules?.locale !== currentLocale) {
    rules = { locale: currentLocale, rules: new Intl.PluralRules(currentLocale) };
  }
  return rules.rules;
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`strings load failed: HTTP ${res.status} for ${url}`);
  return res.json();
}

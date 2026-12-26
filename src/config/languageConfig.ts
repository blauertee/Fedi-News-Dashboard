/**
 * The `pipeline.language` slice of the config: which language a story is in
 * (docs/ARCHITECTURE.md, "The language of a story"). Typed and defaulted here
 * because the slice is long; `Config.ts` puts it in its place and
 * `public/config.json` carries the values in force.
 *
 * Languages are named by their lower-case primary subtag ("de", never "de-AT").
 */

export interface LanguageConfig {
  /** Taking the word lists apart, and looking at a refresh's new stories, is done in slices of this (ms). */
  sliceMs: number;
  /** pipeline/languageDetector.ts — from the words of a text. */
  detector: {
    /** Characters looked at; more says nothing new. */
    maxChars: number;
    /** Letters a text needs to be judged by its script. */
    minLetters: number;
    /** Share of the letters another script must have for the text to be in it. */
    scriptShare: number;
    /**
     * Languages per Unicode script (or several written together, "Han|Hiragana"),
     * the one meant without other signs first. Latin isn't here: there the words decide.
     */
    scripts: Record<string, string[]>;
    /** Languages of a script told apart by letters only they use. RegExp per language, case-insensitive. */
    scriptLetters: Record<string, string>;
    /** Languages in `scripts` that are written in Latin letters as well. */
    alsoLatin: string[];
    /**
     * Common words per language, the most frequent first — everyday words, then
     * those of the news. How words are spelled in a language is learned from the
     * same lists. In lower case, without apostrophes ("d", "l", "qu").
     */
    words: Record<string, string>;
    /** Chance of a listed word: `listedShare / (place + listedOffset)`. */
    listedShare: number;
    listedOffset: number;
    /** Chance of a word another language lists, but this one doesn't. */
    foreignWord: number;
    /** How much less to be expected a language is than the others (nats). */
    prior: Record<string, number>;
    /** What the spelling of an unlisted word weighs beside a listed word (0…1), and the most it may (nats). */
    spellingWeight: number;
    spellingMax: number;
    /** The same for a capitalised word of up to `nameMaxChars` letters that doesn't begin the text: mostly names, which say little. */
    nameWeight: number;
    nameMaxChars: number;
    /** What an unseen letter counts, and how much the letters before it have to say about the next. */
    smoothing: number;
    backoff: number;
    /** How much likelier (nats) the best language must be than the next for the answer to count. */
    minLead: number;
    /** … and to count as certain. */
    certainLead: number;
  };
  /** pipeline/storyLanguage.ts — from everything known about a story. */
  story: {
    /** Subtags that are another name for a language. */
    aliases: Record<string, string>;
    /** Subtags that mean "no particular language". */
    noLanguage: string[];
    /** A directory or subdomain that names a language ("/de/", "en."). RegExp; the first group that matches is the subtag. */
    urlPattern: string;
    /** … which only these are taken for: "uk", "ca" or "be" in an address is a country. */
    urlLanguages: string[];
    /** What the article declares holds unless the words are this far ahead (nats) in another language. */
    overruleLead: number;
    /** Where it declares nothing, what each sign weighs beside the words (nats): about how much likelier it makes the language it names. */
    weights: {
      url: number;
      status: number;
      /** The language the post's own words are in. */
      post: number;
      /** How far a language the detector has no words of starts behind the best one that it has. */
      unknownWords: number;
    };
    /** … and how far ahead the best language must be then. */
    minLead: number;
  };
}

export const DEFAULT_LANGUAGE: LanguageConfig = {
  sliceMs: 12,
  detector: {
    maxChars: 600,
    minLetters: 3,
    scriptShare: 0.25,
    scripts: {
      Cyrillic: ["ru", "uk", "bg", "sr", "mk", "be", "kk", "mn"],
      Greek: ["el"],
      Arabic: ["ar", "fa", "ur", "ps", "ckb"],
      Hebrew: ["he", "yi"],
      Hangul: ["ko"],
      "Han|Hiragana|Katakana": ["zh", "ja"],
      Thai: ["th"],
      Devanagari: ["hi", "mr", "ne"],
      Bengali: ["bn"],
      Tamil: ["ta"],
      Telugu: ["te"],
      Gujarati: ["gu"],
      Gurmukhi: ["pa"],
      Malayalam: ["ml"],
      Kannada: ["kn"],
      Sinhala: ["si"],
      Georgian: ["ka"],
      Armenian: ["hy"],
      Ethiopic: ["am", "ti"],
      Khmer: ["km"],
      Lao: ["lo"],
      Myanmar: ["my"],
      Tibetan: ["bo"],
    },
    scriptLetters: { uk: "[іїєґ]", be: "[ў]", sr: "[ђћ]", mk: "[ѓќѕ]", fa: "[پچژگ]", ja: "[\u3040-\u30ff]" },
    alsoLatin: ["sr", "kk", "ckb"],
    words: {
      de: "der die und in den von zu das mit sich des auf für ist im dem nicht ein eine als auch es an werden aus er hat dass sie nach wird bei einer um am sind noch wie einem über einen so zum war haben nur oder aber vor zur bis mehr durch man sein wurde sei hatte kann gegen vom können schon wenn habe seine ihre ihr dann unter wir soll ich eines jahr zwei jahren diese dieser wieder keine uhr seiner will zwischen immer millionen was sagte gibt alle seit muss wurden beim doch jetzt drei waren ihrer ohne sollen neue neuen neuer neues ab damit bereits da ersten erste weil ihren denn mehrere viele etwa müssen steht kein könnte heute während wegen menschen deutschland deutsche deutschen deutscher regierung land stadt polizei leben welt tag woche wochen tagen zeit geld kinder frau frauen mann männer weiter wollen kommt geht macht warum wer hier dabei darf sollte würde anderen selbst große großen zeigt bleibt krieg wahl gericht prozess streit angriff brand tote verletzte unfall streik kritik kosten preise wirtschaft gesetz bundesregierung präsident fordert warnt droht plant prüft trifft stirbt verliert gewinnt sieg spiel trainer weihnachten kommentar interview euch uns mir mich du ihm ihn diesem dieses worden zurück erstmals nächste alles nichts beste gute mal ja nein wetter regen schnee sturm hitze straße verkehr bahn zug auto flug flughafen haus wohnung wohnungen miete schule schulen lehrer schüler universität forscher forschung studie wissenschaft gesundheit krankenhaus ärzte arzt klinik pflege rente rentner steuer steuern haushalt schulden bank unternehmen firma arbeit arbeitsplätze jobs lohn gewerkschaft minister ministerin kanzler bundestag bundesrat partei parteien koalition opposition abgeordnete stimmen mehrheit umfrage grenze flüchtlinge migration armee soldaten waffen raketen drohnen frieden waffenruhe verhandlungen treffen gipfel abkommen sanktionen vorwürfe ermittlungen verdacht täter opfer festnahme festgenommen urteil verurteilt klage haft mord feuer feuerwehr rettung explosion hilfe spenden schutz sicherheit gefahr risiko folgen ursache grund frage antwort lösung zukunft geschichte erinnerung buch film musik kunst fußball mannschaft verein tor meister niederlage rekord ergebnis familie eltern mutter vater sohn tochter junge mädchen freund hund tier tiere natur klima umwelt energie strom wasser luft wald meer berg essen küche rezept tipps wichtigste wichtig möglich deutlich weniger mindestens rund fast knapp laut trotz seitdem nachdem zufolge offenbar zudem dennoch sowie sogar einfach endlich vielleicht besonders montag dienstag mittwoch donnerstag freitag samstag sonntag januar februar märz april mai juni juli august september oktober november dezember",
      en: "the of and to in a is that for it on was with as he be at by this have from or had not are but what all were when we there can an your which their said if do will each about how up out them then she many some so these would other into has more her two like him see time could no make than first been its who now people my made over did down only way find use may long day get new after before says us year years more why most through back off should against under between during while where being because just his you our they i me also still any last amid police government court war president world man men woman women children city state party minister death killed dead dies attack fire shot found home house health week month deal plan calls call set wants against report study show shows win wins won game season team market prices company tax law rights power million billion former top best big next old high another one three don t s re ve ll didn isn here help need work life look latest live news let going even every around weather rain snow storm heat road traffic train car flight airport home rent school schools teachers students university researchers research study science hospital doctors care pension taxes budget debt bank business workers jobs strike union chancellor parliament senate vote votes voters majority poll border refugees migrants army soldiers weapons missiles drones peace truce talks meeting summit agreement sanctions allegations investigation suspect victims arrested sentenced guilty trial prison murder explosion blast rescue aid support safety risk future history book film movie music art football club goal match defeat record result family parents mother father son daughter friend dog animals nature climate environment energy water sea food recipe tips important possible least nearly despite reportedly officials announced warns warned claims expected leaves takes makes gets wins loses faces monday tuesday wednesday thursday friday saturday sunday january february march april june july august september october november december",
      fr: "de la le et les des en un du une que est pour qui dans a par plus pas au sur ne se ce il sont l d qu c n s j avec elle son être on aux ou leur ses été mais comme nous ont cette vous fait même ces sa si entre deux après sans aussi peut tout tous dont faire être contre leurs encore où très depuis ils bien sous avant ans première premier autres autre toujours était avait ainsi peu selon alors jusqu trois lors pourquoi comment quand quel quelle nouveau nouvelle nouveaux nouvelles france français française gouvernement président ministre pays monde vie jour jours année années femmes femme hommes homme enfants police guerre mort morts procès justice loi projet marché prix santé ville état politique élection gauche droite face pendant dès donc ni mes notre votre vers chez moins faut va sera seront veut doit doivent peuvent annonce appelle affaire crise accord mise grand grande petit fin noël parce rien non oui lundi mardi mercredi jeudi vendredi samedi dimanche janvier février mars avril mai juin juillet août septembre octobre novembre décembre dernier dernière dernières selon jeunes école enquête santé travail argent milliards justice tribunal condamné accusé attaque feu victimes climat histoire film livre musique match équipe victoire face hausse baisse direct",
      es: "de la que el en y a los se del las un por con no una su para es al lo como más o pero sus le ha me si sin sobre este ya entre cuando todo esta ser son dos también fue había era muy años hasta desde está mi porque qué sólo solo han yo hay vez puede todos así nos ni parte tiene él uno donde bien tiempo mismo ese ahora cada e vida otro después te otros aunque esa eso hace otra gobierno tan durante siempre día tanto ella tres sí dijo sido gran país según menos mundo año antes estado contra primera primer nueva nuevo nuevos nuevas quién cómo cuál guerra muerte mujeres mujer hombre hombres niños ciudad presidente ministro ley justicia juez tribunal derecha izquierda elecciones españa español española madrid trabajo salud vivienda pide anuncia tras ante cuatro casi mejor mayor estos estas estar hacer ver ir sea nuestro navidad millones euros nunca nada lunes martes miércoles jueves viernes sábado domingo enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre últimos última semana mes empresa empresas dinero mercado precio precios ataque muertos víctimas policía juicio condena acusa clima historia película libro música partido equipo victoria",
      it: "di e il la che in un a per è una non del le con si da i della sono al come dei più nel ma anche alla l gli delle ha lo o dell se d su questo questa ci cui dal ed sul nella degli essere stato stata suo sua anni all fatto due hanno c dopo solo prima perché chi quando molto tra fra era tutti tutto dalla loro ancora senza così quello quella già poi dove cosa ai contro alle sulla nell sui nei dai sulle fare può stati state c sempre parte ogni questi queste mentre secondo nuovo nuova nuovi nuove primo guerra governo presidente ministro stati uniti italia italiano italiana italiani paese paesi persone vita anno giorno giorni donne donna uomo uomini bambini città polizia processo legge giustizia tribunale elezioni destra sinistra casa lavoro salute meglio peggio pure mai niente nulla ne né vi quanto quali quale perciò abbiamo sarà verso tre milioni euro natale morto morte ucciso storia mondo lunedì martedì mercoledì giovedì venerdì sabato domenica gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre settimana mese mesi ultimi ultima cose foto buon grande grandi piccolo azienda soldi mercato prezzi attacco morti vittime inchiesta clima film libro musica partita squadra vittoria finalmente insieme",
      nl: "de van het een en in is dat op te zijn met voor niet aan er om ook als dan maar bij nog uit door over ze zich hij heeft of was worden naar tot die ik je hebben al wordt kan deze meer wel geen zij werd wat zo moet hun haar na veel onder nu we moeten kunnen mensen jaar twee andere waar tussen tegen waren zou toch zal wij omdat eerste nieuwe zonder mijn dit eens heel alleen toen hoe zelf weer hier gaat komt maken worden goed staat jaren dag tijd steeds nederland nederlandse regering kabinet minister politie oorlog land stad vrouw vrouwen man mannen kinderen wereld leven dood doden vuur aanval verkiezingen rechter wet miljoen miljard volgens vanaf waarom wie alle niets iets altijd nooit vandaag gisteren morgen week weken maand kerst sinds grote groot kleine nieuw ons onze jullie u hem wil willen mag laat zien krijgt blijft maandag dinsdag woensdag donderdag vrijdag zaterdag zondag januari februari maart april mei juni juli augustus september oktober november december",
      pt: "de a o que e do da em um para é com não uma os no se na por mais as dos como mas foi ao ele das tem à seu sua ou ser quando muito há nos já está eu também só pelo pela até isso ela entre era depois sem mesmo aos ter seus quem nas me esse eles estão você tinha foram essa num nem suas meu às minha têm numa pelos elas havia seja qual será nós tenho lhe deles essas esses pelas este dele anos ano dois sobre contra após ainda onde porque são governo presidente ministro país mundo vida dia mulher mulheres homem homens crianças cidade polícia guerra morte mortos lei justiça tribunal eleições esquerda direita brasil portugal português portuguesa nova novo novos novas primeira primeiro grande maior melhor vai vão pode podem fazer diz milhões euros sempre nunca nada tudo todos cada outro outra outros hoje ontem natal saúde trabalho segunda terça quarta quinta sexta sábado domingo janeiro fevereiro março abril maio junho julho agosto setembro outubro novembro dezembro semana mês",
      pl: "w i na z się nie do to że jest o a po jak za od co dla ale czy przez ze są tym już jego oraz być tak może który które która ich był tylko jej ma było przed tego po pod też także lub będzie bardzo nad jako ten ta te przy gdy kiedy sobie by nas mnie mu bez więc roku lat lata czas ludzi tej więcej dwa trzy we go można jeszcze kto nam wszystko wszystkich teraz gdzie między wojna wojny rząd rządu prezydent premier minister polska polski polskie polsce polskiej ukraina rosja rosji kraj świat świata życie życia dzień dni kobiety kobiet dzieci miasto policja sąd sądu prawo wybory wyborach śmierć nowy nowa nowe pierwszy pierwsza milion milionów złotych euro dlaczego nigdy zawsze dziś wczoraj święta mają mogą chce musi będą została został według wobec poniedziałek wtorek środa czwartek piątek sobota niedziela stycznia lutego marca kwietnia maja czerwca lipca sierpnia września października listopada grudnia",
      tr: "ve bir bu da de için ile çok o ne en daha gibi olarak olan var kadar sonra değil ama mi mı ise her şey ki ben sen biz siz onlar oldu olduğu olduğunu etti eden kendi yok nasıl neden niye bütün tüm ya veya iki üç ilk yeni son büyük küçük önce göre karşı arasında üzerinde içinde türkiye türk cumhurbaşkanı bakan bakanı hükümet devlet ülke dünya hayat gün yıl yılda yılında saat zaman kadın kadınlar erkek çocuk çocuklar insan insanlar şehir polis savaş ölüm öldü mahkeme yasa seçim seçimi sağlık iş çalışma milyon milyar lira dedi açıkladı istedi yaptı geldi olacak edecek ediyor oluyor bugün dün yarın hiç hep artık tarafından nedeniyle ardından pazartesi salı çarşamba perşembe cuma cumartesi pazar ocak şubat mart nisan mayıs haziran temmuz ağustos eylül ekim kasım aralık",
      sv: "och i att det som en på är av för med den till inte om ett de har jag var han men så från vi kan när du sig hon nu eller vad mot efter skulle vid ska då alla andra bara mer där ut upp än blir hade blev under också hans hur år dem mycket detta denna här över mellan utan finns många ingen man någon sedan få kommer går måste nya nytt ny första två tre sverige svenska svensk regeringen regering minister statsminister polisen polis krig kriget land landet stad världen livet liv dag dagar tid människor kvinna kvinnor barn död döda döden lag domstol val valet miljoner kronor varför vem aldrig alltid idag igår jul enligt sina sin sitt vill får gör säger ser stor stora nej ja mig oss er deras varit bli göra",
      da: "og i at det er en til på af for med den som de ikke der har et var jeg han men fra om vi kan sig så hun eller når efter blev skal over ved nu hvor også bliver alle ud op mod end mere havde være hvad ham hans under dem du år kun andre denne dette her meget mange mellem uden været siden kommer får går må ny nye nyt første to tre danmark danske dansk regeringen regering minister statsminister politiet politi krig krigen land landet by verden livet liv dag dage tid mennesker kvinde kvinder børn død døde døden lov domstol valg valget millioner kroner hvorfor hvem aldrig altid dag går jul ifølge sine sin sit vil gør siger ser stor store nej ja mig os jer deres blive gøre noget nogen ingen af",
      no: "og i det er på at en til som for med av den har ikke de et om var jeg han men fra vi kan seg så hun eller når etter ble skal over ved nå hvor også blir alle ut opp mot enn mer hadde være hva ham hans under dem du år bare andre denne dette her mye mange mellom uten vært siden kommer får går må ny nye nytt første to tre norge norske norsk regjeringen regjering minister statsminister politiet politi krig krigen land landet by verden livet liv dag dager tid mennesker kvinne kvinner barn død døde døden lov domstol valg valget millioner kroner hvorfor hvem aldri alltid dag jul ifølge sine sin sitt vil gjør sier ser stor store nei ja meg oss dere deres bli gjøre noe noen ingen",
      cs: "a v se na je to že s z do o i ve pro za by ale k jako po od co tak jsou byl jeho podle si než které který která bylo ze už u byla nebo jen při bude jsem být může až před také jak má proti ještě po kde když mezi více jejich let roce rok první dva tři nový nová nové česká české český česko vláda prezident ministr válka války policie soud země svět život lidé lidí ženy děti město den dnes proč kdo není",
      sk: "a v na sa je to že s z do o i vo pre za by ale k ako po od čo tak sú bol jeho podľa si než ktoré ktorá ktorý bola zo už u nebol alebo len pri bude som byť môže až pred tiež má proti ešte keď medzi viac ich nech roku rokov rok prvý dva tri nový nová nové slovenská slovenský slovenské slovensko vláda prezident minister vojna vojny polícia súd zeme svet život ľudia ľudí ženy deti mesto deň dnes prečo kto nie je tu ktorí chce",
      ro: "de și în a la cu pe o că nu un din este mai care să se pentru sunt au fost ce sau dar ca are prin după fi lui ei al ale cel mai lor până între când dacă doar era fără două ani anul cum despre foarte asupra primul nou nouă noi românia guvernul președintele ministrul război poliția țară lume viață oameni femei copii zi azi de ce iar",
      ca: "de la que i el en a un és per les del amb no una els al es com més ha però són o seu seva això va aquest aquesta dels ser pel ja si també quan entre sense sobre fins on hi han tots anys any dos molt perquè des contra nou nova govern president ministre catalunya barcelona guerra vida dones homes ciutat policia llei justícia avui ara fer només els ens",
      fi: "ja on ei että se oli hän mutta ovat ole kun mukaan myös kuin joka sen vain hänen jos niin tai mitä sekä jo voi nyt ne vuoden vuonna vuotta kaksi suomi suomen hallitus presidentti pääministeri poliisi sota sodan maailman elämä naiset lapset kaupunki uusi uuden ensimmäinen miksi miten kuka ovat olla tämä tämän siitä mitään enemmän ennen jälkeen aikana kanssa",
      hu: "a az és hogy nem is egy ez de van volt meg azt már csak mint el még szerint ki után vagy lesz ha minden lett új magyar magyarország kormány elnök miniszter háború rendőrség bíróság ország világ élet emberek nők gyerekek város nap ma miért hogyan ki mi két három első millió forint ellen között miatt lehet kell nincs több évvel év",
    },
    listedShare: 0.12,
    listedOffset: 2,
    foreignWord: 0.00008,
    prior: { ca: 2, cs: 1, sk: 1, ro: 2, fi: 2, hu: 2 },
    spellingWeight: 0.35,
    spellingMax: 3,
    nameWeight: 0.1,
    nameMaxChars: 9,
    smoothing: 0.4,
    backoff: 4,
    minLead: 3,
    certainLead: 8,
  },
  story: {
    aliases: { nb: "no", nn: "no", gsw: "de", nds: "de", iw: "he", in: "id", ji: "yi", cmn: "zh", yue: "zh", deu: "de", ger: "de", eng: "en", fra: "fr", fre: "fr", spa: "es", ita: "it" },
    noLanguage: ["und", "mul", "zxx", "mis", "xx", "unk"],
    urlPattern: "^https?://(?:[^/]+/([a-z]{2})(?:-[a-z]{2})?(?:/|$)|(?:www\\.)?([a-z]{2})\\.[^./]+\\.)",
    urlLanguages: ["de", "en", "fr", "es", "it", "nl", "pt", "pl", "tr", "sv", "da", "cs", "ro", "fi", "hu", "ru", "ar", "fa", "he", "zh", "ja", "ko"],
    overruleLead: 20,
    weights: { url: 6, status: 3, post: 1.5, unknownWords: 1 },
    minLead: 2,
  },
};

/**
 * The hand-made part of the topic dictionary. Everything here overrules what
 * `build.mjs` derives from Wikidata, Wikipedia and IPTC, and is meant to stay
 * small: a line is worth it when a tag news sites use a lot goes wrong or falls
 * in two. Read the audit `build.mjs --audit` prints after changing anything.
 */

/**
 * The IPTC's top subjects → the root of our tree they are, and so everything under them
 * (docs/TOPICS.md §3.4). A root is what a general reader would accept as the name of a section.
 * Below the top only what isn't the same for a reader: technology is no science, the media are culture.
 *
 * `""`: no root, and what is under it has no broader topic. "Society", "lifestyle and leisure" and "human
 * interest" (in the IPTC's German: "Vermischtes") hold what has nothing in common for a reader; and
 * a feast says when something happens, not what it is about.
 *
 * What isn't here any more must go from `domain/taxonomy.ts` as well, and the other way round.
 */
export const BRANCH = {
  "01000000": "culture", // arts, culture, entertainment and media
  "02000000": "justice", // crime, law and justice
  "03000000": "disaster", // disaster, accident and emergency incident
  "04000000": "business", // economy, business and finance
  "05000000": "Ausbildung", // education
  "06000000": "environment",
  "07000000": "health",
  "08000000": "", // human interest
  "09000000": "Arbeit (Sozialwissenschaften)", // labour
  10000000: "", // lifestyle and leisure
  11000000: "politics", // politics and government
  12000000: "Religion",
  13000000: "science", // science and technology
  14000000: "", // society
  15000000: "sports",
  16000000: "conflict", // conflict, war and peace
  17000000: "Wetter", // weather
  20000587: "politics", // society > fundamental rights
  20000775: "politics", // society > discrimination
  20000799: "politics", // society > social condition: poverty, homelessness
  20000817: "politics", // society > welfare
  20001340: "health", // lifestyle and leisure > wellness > mental wellbeing
  20000225: "technology", // economy > products and services > computing and information technology
  20000304: "culture", // economy > products and services > media and entertainment industry
  20000690: "", // religion > religious festival and holiday
  20000756: "technology", // technology and engineering
};

/**
 * Wikidata item → the short id the topic has always had (else its id is an article's title), with the name
 * it is shown under. Ids are in the users' stored interests: they stay, also where the topic is no root any more.
 */
export const SHORT_IDS = {
  Q7163: ["politics", "Politik", "Politics"],
  Q159810: ["business", "Wirtschaft", "Business"],
  Q11016: ["technology", "Technik", "Technology"],
  Q336: ["science", "Wissenschaft", "Science"],
  Q12147: ["health", "Gesundheit", "Health"],
  Q2572474: ["environment", "Umwelt", "Environment"],
  Q11042: ["culture", "Kultur", "Culture"],
  Q349: ["sports", "Sport", "Sports"],
  Q105985: ["justice", "Justiz", "Justice"],
  Q180684: ["conflict", "Krieg und Konflikte", "War and conflict"],
  Q3839081: ["disaster", "Unglücke", "Disasters"],
  // Topics, but no roots: a place, a form, and two that are no subject of their own.
  Q16502: ["world", "Welt", "World"],
  Q173799: ["entertainment", "Unterhaltung", "Entertainment"],
  Q3962655: ["opinion", "Meinung", "Opinion"],
  Q8425: ["society", "Gesellschaft", "Society"],
};

/** Two items that are one topic in the news: the left one becomes the right one. */
export const SAME = {
  Q110999040: "Q15860072", // full-scale invasion → Russo-Ukrainian war
  Q7942: "Q125928", // global warming → climate change
  Q43619: "Q2572474", // natural environment → Umwelt
  Q2653450: "Q8434", // Bildung → education
  Q2695280: "Q11016", // Technik → technology
  Q7204: "Q48214", // Middle East → Naher Osten
  Q29520: "Q148", // China, the region → the country
  Q3960: "Q408", // Australia, the continent → the country
  Q17387315: "Q82595", // "Bundesliga" in general → the football one
  Q188728: "Q456632", // privacy → Datenschutz
  Q3510521: "Q189900", // computer security → information security
  Q741490: "Q19835007", // autonomous car → autonomous driving
  Q1081491: "Q2736", // football, the family of sports → association football
  Q1414440: "Q11424", // "Filme" → film
  Q16144339: "Q11424", // cinema, the art → film
  Q25324: "Q144", // the dog family → dog
  Q13189320: "Q105985", // justice, the virtue → Justiz
  Q4830453: "Q159810", // a business → business
  Q43015: "Q159810", // finance → business
  Q9592: "Q1841", // Catholic Church, twice
  Q82069695: "Q84263196", // the virus → the disease
  Q9366: "Q95", // Google, the search engine → the company
  Q132020: "Q15281614", // the first Xbox → the brand
  Q22890: "Q27", // Ireland, the island → the country
  Q3995: "Q47588", // Basque Country, the autonomous community → the region
  Q310522: "Q1759318", // Bundesamt für Verfassungsschutz → Verfassungsschutz
};

/**
 * Spellings Wikipedia leaves open, or sends elsewhere, although in news they
 * mean one thing. By Wikidata item or by the title of the German article.
 */
export const NAMES = {
  Q16502: ["de:Ausland", "de:International", "en:World", "en:World news", "en:International", "de:Internationales", "de:Weltgeschehen"],
  Q7163: ["fr:Politique", "es:Política", "it:Politica", "en:Policy"],
  Q159810: ["de:Wirtschaft", "de:Ökonomie", "en:economy", "en:Business", "fr:Économie", "es:Economía", "it:Economia", "de:Wirtschaft & Finanzen", "de:Finanzen", "en:Finance"],
  Q11016: ["de:Technik", "de:Technologie", "en:Tech", "fr:Technologie", "fr:Techno", "es:Tecnología", "it:Tecnologia", "de:Tech", "fr:Numérique", "de:Digitales", "de:Digital", "de:Netzwelt"],
  Q336: ["fr:Science", "fr:Sciences", "es:Ciencia", "it:Scienza", "de:Wissen", "de:Forschung", "en:Research"],
  Q12147: ["fr:Santé", "es:Salud", "it:Salute"],
  Q2572474: ["fr:Environnement", "es:Medio ambiente", "it:Ambiente", "en:environment", "de:Natur und Umwelt", "de:Umwelt", "de:Öko"],
  Q11042: ["es:Cultura", "es:Culturas", "it:Cultura", "fr:Culture", "de:Kultur & Medien"],
  Q349: ["fr:Sport", "fr:Sports", "es:Deportes", "es:Deporte", "it:Sport"],
  Q173799: ["en:Media & Entertainment", "fr:Divertissement"],
  Q3962655: ["de:Meinung", "de:Meinungen", "de:Kommentar", "de:Kolumne", "de:Kolumnen", "de:Gastbeitrag", "de:Leitartikel", "en:Opinion", "en:Column", "en:Editorial", "es:Opinión", "fr:Opinion", "fr:Opinions", "fr:Tribune", "it:Opinioni", "de:Gastkommentar"],
  Q8425: ["de:Gesellschaft", "fr:Société", "es:Sociedad", "it:Società", "de:Gesellschaft & Politik", "de:Soziales"],
  Q105985: ["de:Justiz", "en:Justice", "fr:Justice", "es:Justicia", "it:Giustizia", "en:judiciary", "de:Recht und Justiz", "de:Justiz & Kriminalität", "fr:Justice et faits divers"],
  Q180684: ["de:Konflikt", "de:Konflikte", "en:conflict", "en:conflicts", "de:Krisen & Konflikte", "de:Kriege und Konflikte"],
  Q3839081: ["de:Katastrophe", "de:Unglück", "de:Unglücke", "en:disaster", "en:disasters"],
  Q484000: ["de:Drohne", "de:Drohnen", "en:drone", "en:drones"],
  Q145: ["de:Großbritannien", "fr:Royaume-Uni", "es:Reino Unido"],
  Q30: ["en:US", "en:America", "es:EEUU"],
  Q11424: ["de:Film", "de:Filme", "de:Kinofilme", "en:movies", "en:films", "en:film", "fr:Cinéma", "es:Cine", "it:Cinema"],
  Q7889: ["en:games", "en:gaming", "en:video games", "de:Gaming", "de:Games", "de:Videospiele"],
  Q15860072: ["de:Russlands Krieg gegen die Ukraine", "de:Krieg gegen die Ukraine", "de:Krieg in der Ukraine", "de:Russisch-Ukrainischer Krieg", "de:Ukrainekonflikt", "en:war in Ukraine", "en:Ukraine war", "fr:Guerre en Ukraine", "es:Guerra en Ucrania"],
  Q22687: ["de:Bank", "de:Banken", "en:banks", "en:banking"],
  Q571: ["de:Buch", "de:Bücher", "en:books", "fr:Livres", "es:Libros"],
  Q7569: ["de:Kinder", "de:Kind", "en:children", "en:kids", "fr:Enfants"],
  Q198: ["en:war", "de:Krieg", "fr:Guerre", "es:Guerra"],
  Q11451: ["de:Agrar", "de:Agrarpolitik", "fr:Agriculture"],
  Q1420: ["en:Cars", "de:Autos"],
  Q428148: ["de:Regulierung"],
  Q294362: ["de:ÖV", "de:Nahverkehr", "de:Öffentlicher Nahverkehr", "de:ÖPNV"],
  Q26398: ["de:Öffentlich-rechtliche Sender", "de:Öffentlich-Rechtliche", "de:öffentlichrechtlichesender"],
  Q289: ["de:TV", "de:Fernsehen", "de:Fernseher", "en:TV", "en:TVs", "en:televisions", "fr:Télévision", "es:Televisión"],
  Q48214: ["de:Nahost", "de:Naher Osten", "en:Middle East", "fr:Moyen-Orient", "fr:Proche-Orient", "fr:Proche et Moyen-Orient", "es:Oriente Medio"],
  Q312: ["en:Apple", "de:Apple"],
  Q8434: ["fr:Éducation", "es:Educación", "it:Istruzione", "de:Bildung"],
  Q177626: ["es:Migración", "fr:Migrations", "en:migrants"],
  Q8461: ["fr:Racisme", "es:Racismo", "it:Razzismo"],
  Q204481: ["fr:Extrême droite", "es:Extrema derecha", "en:far right", "de:Rechtsradikalismus"],
  Q11660: ["fr:Intelligence artificielle", "es:Inteligencia artificial", "it:Intelligenza artificiale", "fr:IA", "es:IA"],
  Q638: ["fr:Musique", "es:Música", "it:Musica"],
  Q7937: ["fr:Climat", "es:Clima"],
  Q125928: ["fr:Réchauffement climatique", "es:Cambio climático", "it:Cambiamento climatico"],
  Q7252: ["es:Feminismos", "es:Feminismo", "fr:Féminisme"],
  Q631425: ["de:Sicherheitslücke", "de:Sicherheitslücken", "en:vulnerabilities"],
  Q5916: ["en:Space", "de:Weltraum", "de:Raumfahrt", "en:spaceflight", "fr:Espace"],
  Q35535: ["fr:Police"],
  Q189900: ["de:Cybersecurity", "de:Cyber Security", "de:IT-Sicherheit", "de:IT-Security", "de:Datensicherheit", "en:Cybersecurity"],
  Q84263196: ["de:Corona", "de:Coronavirus", "en:coronavirus", "en:covid"],
  Q1899: ["en:Kiev"],
  Q41323: ["en:college football", "en:American football"],
  "Gewerkschaft der Polizei": ["de:GdP"],
  "Streaming Media": ["de:Streaming", "en:streaming"],
  Q309: ["fr:Histoire", "es:Historia"],
  Q11033: ["de:Medien", "en:media", "fr:Médias"],
  "Abschiebung (Recht)": ["de:Abschiebung", "de:Abschiebungen", "en:deportation", "en:deportations"],
  "Kirche (Organisation)": ["de:Kirche", "de:Kirchen"],
  "Arbeit (Sozialwissenschaften)": ["de:Arbeit", "de:Arbeitswelt", "fr:Travail"],
  "Gesetzliche Rentenversicherung (Deutschland)": ["de:Rente", "de:Renten", "de:Rentenversicherung"],
  "Kongress der Vereinigten Staaten": ["en:congress", "de:US-Kongress"],
  "The Wall Street Journal": ["de:WSJ", "en:WSJ"],
  "Wolodymyr Selenskyj": ["en:Zelensky", "en:Zelenskyy", "fr:Zelensky", "de:Selenskyj"],
  "Autonomes Fahren": ["en:autonomous vehicles", "en:self-driving cars", "en:autonomous cars"],
  "Waffenruhe": ["de:Waffenstillstand", "en:ceasefire", "en:truce"],
  "MIM-104 Patriot": ["en:Patriot", "de:Patriot"],
  "Gesetz über digitale Dienste": ["de:DSA", "en:DSA"],
  "Vorratsdatenspeicherung": ["de:VDS"],
  "Sanktion": ["en:Sanctions"],
  "Kampfflugzeug": ["de:Kampfjet", "de:Kampfjets", "en:fighter jets"],
  "Stefan Oster": ["de:Bischof Stefan Oster"],
  Q487292: ["en:Allianz", "de:Allianz SE"], // "de:Allianz" is open
  Q170611: ["de:Techno", "en:Techno"], // the music; to French newsrooms "Techno" is technology
  Q43: ["de:Türkei"],
  Q15: ["de:Africa"],
};

/** Keys that must stay unresolved: ambiguous in the news, whatever Wikipedia's readers click. */
export const OPEN = [
  "de:ICE", "en:ice", "de:ct", "de:Tag", "de:Leben", "de:Leute", "de:Test", "de:Personal", "de:Retro", "de:Nippes", "de:Deals", "en:Deals",
  "de:Alert", "en:Alert", "en:TC", "en:WC", "fr:Main", "es:Main", "en:Column", "es:Fronteras", "de:Fronteras", "en:Fronteras", "de:Muse", "en:Muse", "en:Social", "de:Bürgermeister", "de:Rüstung", "de:Bezahldienst", "de:Eltern",
  "de:Traum", "de:Träume", "de:Rat", "de:Rechte", "de:Berliner", "en:brand", "en:Phones", "de:Hauptbahnhof", "de:Main", "de:Speicher",
  "de:Verdrängung", "de:Prozess", "de:Unwetter", "en:interceptors", "de:Kongress", "en:Long", "en:Short", "en:Time", "en:Day", "de:Zukunft", "de:Kandidatur", "de:Ostdeutschland", "de:Wahlkreis",
  "de:Widerstand", // against somebody, hardly ever in ohms
  "de:Allianz", // of states more often than the insurance company
];

/** Broader topic → the topics (by id, i.e. their article's title in the German Wikipedia) that belong there. "": none. */
export const PARENTS = {
  technology: [
    "Internet", "Smartphone", "Smart Home", "Internet der Dinge", "Cyberangriff", "Informationssicherheit", "Künstliche Intelligenz", "Betriebssystem",
    "Open Source", "Programmierung", "Hardware", "Anwendungssoftware", "Digitalisierung", "Verschlüsselung", "Cloud Computing", "Roboter", "Big Tech",
    "Starlink", "Raspberry Pi", "Linux-Distribution", "Grafikprozessor", "Wearable Computing", "Soziale Medien", "Exploit", "Rechenzentrum",
    "Personal Computer", "Notebook", "Robotaxi", "Autonomes Fahren", "IPhone", "Heimkino", "Blu-ray Disc", "E-Book", "IP-Adresse", "Firewall",
    "Chaos Communication Congress", "Chaos Computer Club", "Datenpanne", "Gadget", "Smartwatch", "Telefon", "Livestreaming", "Informationstechnik",
    "Consumer Electronics Show", "Bundesamt für Sicherheit in der Informationstechnik", "Sicherheitslücke", "Hacker", "Darknet",
  ],
  politics: [
    "Netzpolitik", "Datenschutz", "Datenschutz-Grundverordnung", "Vorratsdatenspeicherung", "Europäische Union", "Vereinte Nationen", "NATO",
    "Rechtsextremismus", "Verfassungsschutz", "Migration", "Einwanderung", "Asyl", "Asylbewerber", "Flüchtling", "Innenpolitik", "Bundesregierung",
    "Landespolitik", "Energiepolitik", "Energiewende", "Kommunalpolitik", "Verkehrspolitik", "Steuer", "Sanktion", "Kongress der Vereinigten Staaten",
    "Presidency of Donald Trump", "Sicherheitsrat der Vereinten Nationen", "Medienstaatsvertrag", "Parteiverbot", "Protest", "Jugendschutz",
    "Neonazismus", "Nationalsozialismus", "Islamismus", "Bundesnetzagentur", "Zivilgesellschaft", "Äußere Sicherheit", "Sicherheit", "Steuerreform", "Rundfunkabgabe", "Exportkontrolle",
    "Gesetz über digitale Dienste", "Klimaschutz", "Antifa", "Grundrechte", "Donald Trump", "Wladimir Wladimirowitsch Putin", "Ursula von der Leyen",
    "Abschiebung (Recht)", "Pete Hegseth", "Björn Höcke", "Charles III.", "Jared Kushner", "Politisches System der Europäischen Union", "Regulation", "Wahl",
    "Landesparlament", "Grundsicherung", "MeToo",
  ],
  business: [
    "Elon Musk", "Jensen Huang", "DAX", "Aktie", "Bank", "Insolvenz", "Halbleiterindustrie", "Automobil", "Verkehr", "Landwirtschaft", "Ölpreis", "Strompreis",
    "Wohnungsmarkt", "Investition", "Inflation", "Bargeld", "Immobilie", "Geld", "Verbraucher", "Verbraucherschutz", "Lebensmittel", "Einzelhandel",
    "Unternehmen", "Genossenschaft", "Erdgas", "Energie", "Handel", "Konsum", "Kryptowährung", "Automobilindustrie", "Gastronomie", "Wirtschaft Deutschlands",
    "Generalversammlung", "Wirtschaftswissenschaft", "Fahrrad", "Tourismus", "Bergbau", "Erdgasspeicher",
  ],
  conflict: [
    "Russisch-Ukrainischer Krieg", "Krieg", "Waffenruhe", "Weihnachtsfrieden (Erster Weltkrieg)", "Marschflugkörper", "Unbemanntes Luftfahrzeug",
    "Luftwaffe (Bundeswehr)", "Armee", "Gleitbombe", "MIM-104 Patriot", "General Dynamics F-16", "Ukrainische Luftstreitkräfte", "Hisbollah", "Hamas",
    "Nahostkonflikt", "Frieden", "Aufrüstung", "Rüstungsindustrie", "Bundeswehr", "Militär", "Institute for the Study of War", "Hybrider Krieg", "Abfangjäger",
    "Glawnoje Raswedywatelnoje Uprawlenije", "Cyberkrieg", "Anti-aircraft warfare", "Militäreinsatz", "Kampfflugzeug",
  ],
  culture: [
    "Film", "Journalismus", "Öffentlich-rechtlicher Rundfunk", "Kino", "Buch", "Dokumentation", "Clint Eastwood", "Talkshow", "Rundfunk", "Fernsehen",
    "Fotografie", "Rezension", "Interview", "Netzkultur", "Sprache", "Kölner Philharmonie", "Satire", "entertainment", "Streaming Media", "Radio",
  ],
  science: ["Raumfahrt", "Internationale Raumstation", "Starship", "SpaceX", "NASA", "Mars (Planet)", "Raumfahrer", "Astronomie", "Geschichte", "Psychologie", "Genetik", "Mond", "Supermond"],
  health: ["COVID-19", "MERS-CoV", "Gesundheitssystem", "Ernährung", "Pflege", "Pflegeheim", "Arbeitsunfähigkeitsbescheinigung", "Robert Koch-Institut", "Medizin"],
  justice: [
    "Verbrechen", "Kriminalität", "Staatsanwaltschaft", "Gericht", "Polizei", "Bundespolizei (Deutschland)", "Epstein-Akten", "Computerkriminalität",
    "Gefährder", "Jeffrey Epstein", "Festnahme", "Strafgerichtsbarkeit", "Attentat", "Recht", "Bundesverfassungsgericht", "Bundesgerichtshof", "Gefängnis",
    "Drogenschmuggel", "Urheberrecht", "Sabotage", "Straftat", "Droge", "Anschlag", "Häusliche Gewalt", "Polizei Berlin",
  ],
  environment: ["Tierschutz", "Klimawandel", "Klima", "Natur", "Tier", "Ökologie", "Wolf"],
  Wetter: ["El Niño", "Starkregen", "Schnee", "Winter", "Unwetter"],
  Religion: ["Evangelische Kirche in Deutschland", "Glauben", "Gottesdienst", "Bischof"],
  Droge: ["Kokain"],
  Weihnachten: ["Weihnachtsmarkt", "Weihnachtsbaum", "Weihnachtsmann"],
  entertainment: ["Computerspiel", "Spiel", "Nintendo", "Xbox (Marke)", "Podcast", "Harry Potter", "Disney+", "Netflix", "Home Box Office", "Roblox", "Twitch", "Oscar"],
  sports: ["Ski", "Schiedsrichter", "Wintersport", "Leichtathletik"],
  disaster: ["Unfall", "Brand", "Explosion", "Feuerwehr", "Stromausfall"],
  Krim: ["Krim-Brücke"],
  Ukraine: ["Krim", "Donezbecken"],
  "": ["Öffentlichkeit", "Alltag", "Förderverein", "Newsbeat", "Rhein", "Elbe", "Haus", "Verbot", "Archiv", "Bericht (Journalismus)", "Region", "Personalien", "Säule", "Brücke", "Mensch"],
};

// ---- reading topics out of headlines (docs/TOPICS.md §10) ----

/**
 * Topics too general to be read out of a text: "a man", "the government", "a
 * family" or "more money" in a headline says nothing about what it is about. As a
 * tag they still count, somebody chose them. The audit names candidates.
 */
export const GENERAL = `
Alltag | Alpha | Altbundespräsident | Alter | Ambulanz (stationäre Einrichtung) | Animation | Anklage | Anwendungssoftware | Arbeit (Sozialwissenschaften) | Arbeitgeber
Arbeitnehmer | Arbeitsplatz | Armee | Arzt | Aufruhr | Aufstand | Auktion | Auslandsaufenthalt | Auszeichnung (Ehrung) | Automobil | Außenminister | Bahnhof | Ballon | Ballsaal
Bar (Lokal) | Bauernhof | Baumgarten (Familienname) | Baustelle | Bauwerk | Befragung | Bemerkung | Benchmark | Beratung | Berg | Bericht (Journalismus) | Berichtswesen
Berufsleben | Berufung (Recht) | Beschluss (deutsches Recht) | Beschäftigung | Block (Familienname) | Blockbuster | Board of Directors | Breakdance | Bruderschaft | Brücke | Büro
Category:Intergovernmental elections | Chronologie | College | Community (Fernsehserie) | Computer | Computing | Cult | Customer-Relationship-Management | Daten | Datensicherung
Debatte | Dekodierer | Denken | Denkmal | Depot (Militär) | Design | Deutsche Sprache | Dialog | Diplomatie | Diskussion | Dividenden (Walzer) | Doppelspitze | Download | Drama
Dumping | E-Mail | Earnings | Eating | Ehe | Einkauf | Einkauf (Konsum) | Einkommen | Einschränkung | Eisenbahn | Eklat | Englische Sprache
Entschuldigung | Erde | Erhaltung | Erholung | Ermittlung | Erwachsener Mensch | Erwerbstätigkeit | Essay | Euro | Exekutive | Exercise | Exploit | Export | Fahrzeug | Faktencheck
Familie | Fansite | Feiertag | Felsenkeller | Ferien | Fest | Festival | Festplatte | Feuer | Finale (Wettkampf) | Finanzdienstleistung | Finanzierung | Flucht | Fluss | Forschung
Forschung und Entwicklung | Forschungseinrichtung | Frau | Freispruch | Freizeit | Frequently Asked Questions | Freundschaft | Frieden | Frisur | Förderverein | Füllstand | Gadget
Garbage | Gas | Gattung (Musik) | Geburt | Geburtstag | Gedenktag | Gegenwind | Geld | Gemeinde | Café | Heiliger Abend | Gemeinschaft | Generalsekretär | Generalstab | Generalversammlung | Geographie
Gericht | Gerichtsverhandlung | Geschichte | Gewalt | Glauben | Glossary of meteorology | Graduation | Grenze | Großmacht | Hack | Haftbefehl | Handel | Handelsschiff
Hauptversammlung | Haus | Hausverbot | Heil | Helden | Herbst | Hobby | Hochschule | Hochzeit | Hoffnung | Human Interest | Häuser | Härte | Identifikator | Impact (1949) | Import
Industrie | Infrastruktur | Innenstadt | Innovation | Instinkt | Internet | Internetzugang | Invasion (Militär) | Inventar | Investition | Jagd | Jahresabschluss | Jugend | Junge
Kamera | Kandidat | Karriere | Kaufhaus | Kind | Kindheit | Klage | Klausur (Prüfung) | Kleidung | Kleine Kammer | Kognition | Kohlenstoffmonoxid | Kommerz | Kommunalverwaltung
Kommunikation | Konföderation (Polen-Litauen) | Konsum | Kontroverse | Korn (Foto) | Kosten | Kosten finanzieller Anspannung | Krankheit | Krieg | Krise | Kritik | Kuppelproduktion
Kündigung | Königreich | Landesregierung | Landgericht | Landkreis | Landratsamt | Lastkraftwagen | Lauffeuer | Lebensstil | Leerstand | Legitimität | Lehrer | Leise rieselt der Schnee
Lesen | Liebe | Liste von Baumaschinen und Baugeräten | Livestreaming | Loan | Luxusgut | Macho | Management | Manager (Wirtschaft) | Mann | Maria | Marine | Massenmedien | Mauer
Meer | Meisterschaft (Sport) | Mensch | Menschheit | Messe (Wirtschaft) | Metal | Militär | Militärbasis | Ministerpräsident | Missing Link | Misshandlung | Monopol
Moore (Familienname) | Motivation | Musikinstrument | Mustermesse | Mutter | Nachrichtenticker | Nachruf | Nahrung | National-Bank | Natur | Nebenwirkung | Neuzeit
Nichtregierungsorganisation | November | Obsession | Odyssee | Offizieller | Park | Parlament | Parteitag | Parteivorsitzender | Patient | Peace Talks (novel) | Periodikum
Personal Computer | Personalwesen | Pfarrer | Pflanze | Picdump | Political candidate | Politische Partei | Poller | Predigt | Problem | Produktivität | Projektassistenz
Prominenz | Proof of Concept | Proton | Prva iskra | Prävention | Prüfung | Prüfverfahren | Psyche | Radar | Recht | Reform | Regierung | Regierungschef | Regisseur | Regular Season
Regulation | Reiche | Reichtum | Reise | Rekord | Reparatur | Retrospektive | Revolution | Rezension | Richter | Ringen | Ritual | Rollfeld | Roman | Ruhestand | Rundfunk
Rücktritt | Sachtext | Safety | Samtgemeinde | Schauspieler | Schiff | Schmieden | Schmuck | Schulnote | Seemann | Selbstbeteiligung | Senat | Senior | Shelly | Show | Sicherheit
Sicherheitskräfte | Signal | Software | Solidarität | Sommer | Sortir | Sozialer Status | Sozialministerium | Spaß | Spiel | Sportstätte | Sprache | Sprint | Staatsanwaltschaft
Staatsoberhaupt | Staatsschutz | Stadt- und Gemeindewerke | Stern | Stock | Stoff (Chemie) | Strafe | Straftat | Strafzettel | Straße | Streifenwagen | Streit | Streitkräfte
Student | Studium | Säugling | Tageslicht | Tails | Talk (Mineral) | Tatsache | Tatsachen | Teenager | Telegramm | Therapie | Tod | Tonaufnahme | Tracking | Tradition | Transport
Trauer | Trauma (Medizin) | Universität | Unternehmen | Urlaub | Urteil (Recht) | Value system | Veranstaltungsort | Verbot | Verbraucher | Verbrechen | Vereidigung | Verfassung
Vergleich (Recht) | Verhandlung | Verlag | Versicherung (Kollektiv) | Verwaltung | Veto | Viren | Volkszählung | Wachstum (Biologie) | Wahl | Wahrheit | Weltcup | Wiedergabeliste
Winter | Wissenschaftliche Publikation | Wochenende | World Wide Web | Zahl | Zahlung | Zeitfenster | Zeitlohn | Zeitschrift | Zeremonie | Zollstock (Messgerät) | Zug (Schienenverkehr)
Zugangsdaten | Zunder | Öffentlichkeit | Überkapazität | Übersetzung (Linguistik) | Abschreckung | Abstimmung | Aktionär | Diktatur
`.trim().split(/\s*[|\n]\s*/);

/** Spellings that are fine as a tag and mostly mean something else in a sentence: "the Bund pays", "Paul Bild", "strikes on Kyiv". */
export const NOT_IN_TEXT = [
  ..."Alexa | Arrow | Bank | Bild | Bodo | Bund | Cinnamon | Co | Daube | Der Astronaut | Dr | Essen | Hesse | Jahreswechsel | La | Link | Max Hopp | Netze | Neuer | Noris | Office | Predator | Rhein | Serie | Serien | Staaten | Telegram | Web | Weihnachtswaffenruhe | Wolf".split(" | ").map((w) => `de:${w}`),
  ..."abuse | abuses | aid | application | board | brand | breaking | cash | Christmas ceasefire | Christmas truce | country | cross-country | drive | drowning | getaway | hesse | impact | investigation | kreis | La | link | main | march | may | monitoring | plant | plants | polish | rallies | rally | rallying | Rep | share | shares | steel | stock | stocks | strike | strikes | union | unions | western | westerns".split(" | ").map((w) => `en:${w}`),
];

/** "Israeli proposals" are about Israel. As tags these words are open (a language? a cuisine?), so they only count in a headline. Topic → its adjectives. */
export const ADJECTIVES = {
  Afghanistan: "de:afghanisch", Armenien: "de:armenisch", Australien: "de:australisch en:Australian en:Australians", Bayern: "de:bayerisch", Belarus: "de:belarussisch",
  Belgien: "de:belgisch en:Belgian", Brasilien: "de:brasilianisch en:Brazilian", Bulgarien: "de:bulgarisch", Deutschland: "en:German", Dänemark: "de:dänisch en:Danish",
  Estland: "de:estnisch", Finnland: "de:finnisch en:Finnish", Frankreich: "de:französisch en:French", Georgien: "de:georgisch", Griechenland: "de:griechisch en:Greek",
  Indien: "de:indisch en:Indian", Irak: "de:irakisch en:Iraqi", Iran: "de:iranisch en:Iranian", Irland: "de:irisch en:Irish", Israel: "de:israelisch en:Israeli",
  Italien: "de:italienisch en:Italian", Japan: "de:japanisch en:Japanese", Kanada: "de:kanadisch en:Canadian", Kroatien: "de:kroatisch", Kuba: "de:kubanisch en:Cuban",
  Lettland: "de:lettisch", Libanon: "de:libanesisch en:Lebanese", Litauen: "de:litauisch", Mexiko: "de:mexikanisch en:Mexican", Niederlande: "de:niederländisch en:Dutch",
  Nordkorea: "de:nordkoreanisch", Norwegen: "de:norwegisch en:Norwegian", Pakistan: "de:pakistanisch en:Pakistani", "Palästina (Staat)": "de:palästinensisch en:Palestinian",
  Philippinen: "de:philippinisch", Polen: "de:polnisch en:Polish", Portugal: "de:portugiesisch", Rumänien: "de:rumänisch", Russland: "de:russisch en:Russian en:Russians",
  Sachsen: "de:sächsisch", "Saudi-Arabien": "de:saudisch", Schottland: "de:schottisch en:Scottish", Schweden: "de:schwedisch en:Swedish", Schweiz: "de:schweizerisch en:Swiss",
  Serbien: "de:serbisch en:Serbian", Slowakei: "de:slowakisch", Spanien: "de:spanisch en:Spanish", Syrien: "de:syrisch en:Syrian", Südkorea: "de:südkoreanisch",
  Tschechien: "de:tschechisch en:Czech", Türkei: "de:türkisch en:Turkish", Ukraine: "de:ukrainisch en:Ukrainian en:Ukrainians", Ungarn: "de:ungarisch en:Hungarian",
  Venezuela: "de:venezolanisch en:Venezuelan", "Vereinigte Staaten": "de:amerikanisch", "Vereinigtes Königreich": "de:britisch en:British", "Volksrepublik China": "de:chinesisch en:Chinese",
  Ägypten: "de:ägyptisch en:Egyptian", Österreich: "de:österreichisch en:Austrian",
};

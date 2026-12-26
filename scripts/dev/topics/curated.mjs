/**
 * The hand-made part of the topic dictionary. Everything here overrules what
 * `build.mjs` derives from Wikidata, Wikipedia and IPTC, and is meant to stay
 * small: a line is worth it when a tag news sites use a lot goes wrong or falls
 * in two. Read the audit `build.mjs --audit` prints after changing anything.
 */

/** Wikidata item → the app's own root topic (`domain/taxonomy.ts`), with the name it is shown under. */
export const ROOTS = {
  Q16502: ["world", "Welt", "World"],
  Q7163: ["politics", "Politik", "Politics"],
  Q159810: ["business", "Wirtschaft", "Business"],
  Q11016: ["technology", "Technik", "Technology"],
  Q336: ["science", "Wissenschaft", "Science"],
  Q12147: ["health", "Gesundheit", "Health"],
  Q2572474: ["environment", "Umwelt", "Environment"],
  Q11042: ["culture", "Kultur", "Culture"],
  Q349: ["sports", "Sport", "Sports"],
  Q173799: ["entertainment", "Unterhaltung", "Entertainment"],
  Q3962655: ["opinion", "Meinung", "Opinion"],
  Q8425: ["society", "Gesellschaft", "Society"],
  Q105985: ["justice", "Justiz", "Justice"],
  Q180684: ["conflict", "Krieg und Konflikte", "War and conflict"],
  Q3839081: ["disaster", "Unglücke", "Disasters"],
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
  Q11016: ["de:Technik", "de:Technologie", "en:Tech", "fr:Technologie", "es:Tecnología", "it:Tecnologia", "de:Tech", "fr:Numérique", "de:Digitales", "de:Digital", "de:Netzwelt"],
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
  Q43: ["de:Türkei"],
  Q15: ["de:Africa"],
};

/** Keys that must stay unresolved: ambiguous in the news, whatever Wikipedia's readers click. */
export const OPEN = [
  "de:ICE", "en:ice", "de:ct", "de:Tag", "de:Leben", "de:Leute", "de:Test", "de:Personal", "de:Retro", "de:Nippes", "de:Deals", "en:Deals",
  "de:Alert", "en:Alert", "en:TC", "en:WC", "fr:Main", "es:Main", "en:Column", "es:Fronteras", "de:Fronteras", "en:Fronteras", "de:Muse", "en:Muse", "en:Social", "de:Bürgermeister", "de:Rüstung", "de:Bezahldienst", "de:Eltern",
  "de:Traum", "de:Träume", "de:Rat", "de:Rechte", "de:Berliner", "en:brand", "en:Phones", "de:Hauptbahnhof", "de:Main", "de:Speicher",
  "de:Verdrängung", "de:Prozess", "de:Unwetter", "en:interceptors", "de:Kongress", "en:Long", "en:Short", "en:Time", "en:Day", "de:Zukunft", "de:Kandidatur", "de:Ostdeutschland", "de:Wahlkreis",
];

/** Broader topic → the topics (by id, i.e. their article's title in the German Wikipedia) that belong there. "": none. */
export const PARENTS = {
  technology: [
    "Internet", "Smartphone", "Smart Home", "Internet der Dinge", "Cyberangriff", "Informationssicherheit", "Künstliche Intelligenz", "Betriebssystem",
    "Open Source", "Programmierung", "Hardware", "Anwendungssoftware", "Digitalisierung", "Verschlüsselung", "Cloud Computing", "Roboter", "Big Tech",
    "Starlink", "Raspberry Pi", "Linux-Distribution", "Grafikprozessor", "Wearable Computing", "Soziale Medien", "Exploit", "Rechenzentrum",
    "Personal Computer", "Notebook", "Robotaxi", "Autonomes Fahren", "IPhone", "Heimkino", "Blu-ray Disc", "E-Book", "IP-Adresse", "Firewall",
    "Chaos Communication Congress", "Chaos Computer Club", "Datenpanne", "Gadget", "Smartwatch", "Telefon", "Livestreaming", "Informationstechnik",
    "Consumer Electronics Show", "Bundesamt für Sicherheit in der Informationstechnik", "Sicherheitslücke",
  ],
  politics: [
    "Netzpolitik", "Datenschutz", "Datenschutz-Grundverordnung", "Vorratsdatenspeicherung", "Europäische Union", "Vereinte Nationen", "NATO",
    "Rechtsextremismus", "Verfassungsschutz", "Migration", "Einwanderung", "Asyl", "Asylbewerber", "Flüchtling", "Innenpolitik", "Bundesregierung",
    "Landespolitik", "Energiepolitik", "Energiewende", "Kommunalpolitik", "Verkehrspolitik", "Steuer", "Sanktion", "Kongress der Vereinigten Staaten",
    "Presidency of Donald Trump", "Sicherheitsrat der Vereinten Nationen", "Medienstaatsvertrag", "Parteiverbot", "Protest", "Jugendschutz",
    "Neonazismus", "Bundesnetzagentur", "Zivilgesellschaft", "Äußere Sicherheit", "Sicherheit", "Steuerreform", "Rundfunkabgabe", "Exportkontrolle",
    "Gesetz über digitale Dienste", "Klimaschutz", "Antifa", "Grundrechte", "Donald Trump", "Wladimir Wladimirowitsch Putin", "Ursula von der Leyen",
    "Abschiebung (Recht)", "Pete Hegseth", "Björn Höcke", "Charles III.", "Jared Kushner", "Politisches System der Europäischen Union", "Regulation", "Wahl",
  ],
  business: [
    "Elon Musk", "Jensen Huang", "DAX", "Aktie", "Bank", "Insolvenz", "Halbleiterindustrie", "Automobil", "Verkehr", "Landwirtschaft", "Ölpreis", "Strompreis",
    "Wohnungsmarkt", "Investition", "Inflation", "Bargeld", "Immobilie", "Geld", "Verbraucher", "Verbraucherschutz", "Lebensmittel", "Einzelhandel",
    "Unternehmen", "Genossenschaft", "Erdgas", "Energie", "Handel", "Konsum", "Kryptowährung", "Automobilindustrie", "Gastronomie", "Wirtschaft Deutschlands",
    "Generalversammlung", "Wirtschaftswissenschaft",
  ],
  conflict: [
    "Russisch-Ukrainischer Krieg", "Krieg", "Waffenruhe", "Weihnachtsfrieden (Erster Weltkrieg)", "Marschflugkörper", "Unbemanntes Luftfahrzeug",
    "Luftwaffe (Bundeswehr)", "Armee", "Gleitbombe", "MIM-104 Patriot", "General Dynamics F-16", "Ukrainische Luftstreitkräfte", "Hisbollah", "Hamas",
    "Nahostkonflikt", "Frieden", "Aufrüstung", "Rüstungsindustrie", "Bundeswehr", "Militär", "Institute for the Study of War", "Hybrider Krieg", "Abfangjäger",
    "Glawnoje Raswedywatelnoje Uprawlenije", "Cyberkrieg", "Anti-aircraft warfare",
  ],
  culture: [
    "Film", "Journalismus", "Öffentlich-rechtlicher Rundfunk", "Kino", "Buch", "Dokumentation", "Clint Eastwood", "Talkshow", "Rundfunk", "Fernsehen",
    "Fotografie", "Deutsche Presse-Agentur", "Rezension", "Interview", "Religion", "Netzkultur", "Sprache", "Kölner Philharmonie", "Satire", "The Wall Street Journal", "Newsbeat",
  ],
  science: ["Raumfahrt", "Internationale Raumstation", "Starship", "SpaceX", "NASA", "Mars (Planet)", "Raumfahrer", "Astronomie", "Geschichte", "Psychologie", "Genetik"],
  health: ["COVID-19", "MERS-CoV", "Droge", "Ernährung", "Pflege", "Pflegeheim", "Arbeitsunfähigkeitsbescheinigung", "Robert Koch-Institut", "Medizin"],
  society: [
    "Stefan Oster", "Universität", "Internationale Rotkreuz- und Rothalbmond-Bewegung", "Weihnachten", "Weihnachtsmarkt", "Weihnachtsansprache", "Leo XIV.", "Papst", "Einsamkeit", "Glauben", "Evangelische Kirche in Deutschland", "Frauenhaus",
    "Feiertag", "Ausbildung", "Familie", "Kind", "Rassismus", "Nationalsozialismus", "Islamismus", "Tradition", "Alltag", "Jugend", "Ehrenamt", "Bier",
  ],
  justice: [
    "Verbrechen", "Kriminalität", "Staatsanwaltschaft", "Gericht", "Polizei", "Bundespolizei (Deutschland)", "Epstein-Akten", "Computerkriminalität",
    "Gefährder", "Jeffrey Epstein", "Festnahme", "Strafgerichtsbarkeit", "Attentat", "Recht", "Bundesverfassungsgericht", "Bundesgerichtshof", "Gefängnis",
    "Drogenschmuggel", "Urheberrecht", "Sabotage",
  ],
  environment: ["El Niño", "Tierschutz", "Starkregen", "Schnee", "Regen", "Wetter", "Winter", "Klimawandel", "Klima", "Natur", "Tier", "Ökologie"],
  entertainment: ["Computerspiel", "Spiel", "Nintendo", "Xbox (Marke)", "Podcast", "Harry Potter", "Disney+", "Netflix", "Home Box Office", "Roblox", "Twitch", "Oscar"],
  sports: ["Ski", "Schiedsrichter", "Wintersport", "Leichtathletik"],
  disaster: ["Unfall", "Brand", "Explosion", "Feuerwehr"],
  Krim: ["Krim-Brücke"],
  Ukraine: ["Krim", "Donezbecken"],
  "": ["Rhein", "Elbe", "Haus", "Verbot", "Archiv", "Bericht (Journalismus)", "Region", "Personalien", "Säule", "Brücke", "Mensch"],
};

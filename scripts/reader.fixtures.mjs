/**
 * What the sanitiser of the reading view (src/reader/sanitize.ts) is tried with, shared by the
 * node test (scripts/reader.test.mjs, with a small tree builder of its own) and the browser
 * check (scripts/dev/verify-reader.mjs, with the browser's real parser).
 */

export const BASE = "https://news.example/politik/artikel-1.html";
const PNG = `data:image/png;base64,${"iVBORw0KGgoAAAANSUhEUgAA".repeat(40)}`;

/** Sanitised content as one line, to be compared: tags with the few values they may carry. */
export function written(nodes) {
  return nodes
    .map((n) => {
      if (typeof n === "string") return n.replace(/\s+/g, " ");
      const { tag, children, ...values } = n;
      const attrs = Object.entries(values).map(([k, v]) => ` ${k}=${v}`).join("");
      return `<${tag}${attrs}>${written(children)}${["img", "br", "hr"].includes(tag) ? "" : `</${tag}>`}`;
    })
    .join("");
}

const TAGS = new Set("p h2 h3 h4 ul ol li dl dt dd blockquote pre hr figure figcaption table caption thead tbody tfoot tr th td a em strong code sub sup q cite s small mark abbr br img".split(" "));
const VALUES = { a: ["href"], img: ["src", "alt", "width", "height"], td: ["colspan", "rowspan"], th: ["colspan", "rowspan"], ol: ["start"] };

/** Whatever went in: what must never come out. Empty if all is well. */
export function breaches(nodes, path = "") {
  return nodes.flatMap((n) => {
    if (typeof n === "string") return [];
    const at = `${path}/${n.tag}`;
    const { tag, children, ...values } = n;
    const wrong = [];
    if (!TAGS.has(tag)) wrong.push(`${at}: tag`);
    for (const [k, v] of Object.entries(values)) {
      if (!VALUES[tag]?.includes(k)) wrong.push(`${at}: ${k}`);
      if (k === "href" && !/^https?:\/\//.test(v)) wrong.push(`${at}: href ${v}`);
      if (k === "src" && !/^(?:https?:\/\/|data:image\/(?:png|jpe?g|gif|webp|avif);base64,)/.test(v)) wrong.push(`${at}: src ${String(v).slice(0, 60)}`);
      if (["width", "height", "colspan", "rowspan", "start"].includes(k) && !(Number.isInteger(v) && v > 0)) wrong.push(`${at}: ${k} ${v}`);
    }
    return [...wrong, ...breaches(children, at)];
  });
}

/** Well-formed markup, hostile or untidy, and what has to be left of it. */
export const CASES = [
  // ---- code in all its hiding places
  { name: "a script goes with its content", html: "<p>Vor</p><script>alert(1)</script><p>Nach</p>", want: "<p>Vor</p><p>Nach</p>" },
  { name: "event attributes", html: '<p onclick="alert(1)" onmouseover="alert(2)">Text</p>', want: "<p>Text</p>" },
  { name: "a picture that runs code when it fails", html: '<p>A</p><img src="x.jpg" onerror="alert(1)">', want: "<p>A</p><figure><img src=https://news.example/politik/x.jpg></figure>" },
  { name: "a javascript: link keeps its words only", html: '<p><a href="javascript:alert(1)">Hier</a></p>', want: "<p>Hier</p>" },
  { name: "…also in disguise", html: '<p><a href=" jAvAsCrIpT:alert(1)">eins</a> <a href="java&#9;script:alert(1)">zwei</a> <a href="\u0001javascript:alert(1)">drei</a></p>', want: "<p>eins zwei drei</p>" },
  { name: "vbscript, data, blob, file, intent", html: '<p><a href="vbscript:x">a</a><a href="data:text/html,<script>x</script>">b</a><a href="blob:https://news.example/1">c</a><a href="file:///etc/passwd">d</a><a href="intent://x#Intent;end">e</a></p>', want: "<p>abcde</p>" },
  { name: "an address of the app itself is no web page", html: '<p><a href="de.jakobheinrich.fedinews://oauth?code=1">Anmelden</a></p>', want: "<p>Anmelden</p>" },
  { name: "frames, objects, embeds, applets", html: '<p>A</p><iframe src="https://evil.example">Ihr Browser kann keine Rahmen.</iframe><object data="x.swf"><p>Fallback</p></object><embed src="x"><applet code="x">b</applet>', want: "<p>A</p>" },
  { name: "a frame with its page in an attribute", html: '<iframe srcdoc="&lt;script&gt;alert(1)&lt;/script&gt;"></iframe><p>B</p>', want: "<p>B</p>" },
  { name: "SVG and MathML, with what they carry", html: '<svg onload="alert(1)"><script>alert(1)</script><a href="javascript:alert(1)"><text>X</text></a></svg><math><mtext>Y</mtext></math><p>C</p>', want: "<p>C</p>" },
  { name: "styles: neither sheets nor attributes nor classes", html: '<style>p{position:fixed}</style><p style="position:fixed;inset:0;background:url(https://evil.example)" class="dlg" id="app">D</p>', want: "<p>D</p>" },
  { name: "a form keeps its text, not its fields", html: '<form action="https://evil.example"><p>Ihre Meinung</p><input name="password" type="password"><button>Senden</button><select><option>x</option></select><textarea>y</textarea></form>', want: "<p>Ihre Meinung</p>" },
  { name: "meta, link, base, title", html: '<meta http-equiv="refresh" content="0;url=https://evil.example"><link rel="stylesheet" href="https://evil.example/x.css"><base href="https://evil.example/"><p>E</p>', want: "<p>E</p>" },
  { name: "templates and noscript", html: "<p>F</p><template><p>versteckt</p></template><noscript><p>ohne</p></noscript>", want: "<p>F</p>" },
  { name: "comments", html: "<p>G<!-- <script>alert(1)</script> --></p>", want: "<p>G</p>" },
  { name: "an element nobody knows is let go of", html: '<p>H <x-popup onclick="alert(1)">bleibt</x-popup></p>', want: "<p>H bleibt</p>" },
  { name: "markup written as text stays text", html: "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>", want: "<p><script>alert(1)</script></p>" },
  { name: "hidden parts", html: '<p>I</p><div hidden><p>weg</p></div><div aria-hidden="true"><p>Anzeige</p></div>', want: "<p>I</p>" },

  // ---- pictures
  { name: "a picture written into the page", html: `<p>J</p><img src="${PNG}">`, want: `<p>J</p><figure><img src=${PNG}></figure>` },
  { name: "…not as SVG, nor as HTML", html: `<p>K</p><img src="data:image/svg+xml;base64,${"PHN2Zz4=".repeat(100)}"><img src="data:text/html;base64,${"PHN2Zz4=".repeat(100)}">`, want: "<p>K</p>" },
  { name: "…nor a tiny one, a placeholder", html: '<p>L</p><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">', want: "<p>L</p>" },
  { name: "a javascript: picture", html: '<p>M</p><img src="javascript:alert(1)">', want: "<p>M</p>" },
  { name: "a counter of one pixel", html: '<p>N</p><img src="https://tracker.example/p.gif" width="1" height="1"><img src="https://tracker.example/q.gif" height="1"><img src="https://tracker.example/r.gif" width="1">', want: "<p>N</p>" },
  { name: "of several sizes the smallest that is large enough", html: '<img src="/k.jpg" srcset="/a.jpg 400w, /b.jpg 1300w,/c.jpg 2600w" alt="Ein Boot" width="1300" height="700">', want: "<figure><img src=https://news.example/b.jpg alt=Ein Boot width=1300 height=700></figure>" },
  { name: "sizes with other addresses in them", html: '<img src="/k.jpg" srcset="javascript:alert(1) 2000w, data:text/html,x 3000w">', want: "<figure><img src=https://news.example/k.jpg></figure>" },
  { name: "sizes nobody can mean", html: '<img src="/k.jpg" width="99999999" height="-3">', want: "<figure><img src=https://news.example/k.jpg></figure>" },
  { name: "a figure with its caption", html: '<figure><div><a href="/gross.jpg"><picture><source srcset="/x.webp"><img src="/k.jpg"></picture></a></div><figcaption>Am <b>Hafen</b></figcaption></figure>', want: "<figure><img src=https://news.example/k.jpg><figcaption>Am <strong>Hafen</strong></figcaption></figure>" },

  // ---- links
  { name: "links are made whole", html: '<p><a href="../wirtschaft/2" target="_blank" rel="opener" ping="https://evil.example" download>Mehr</a></p>', want: "<p><a href=https://news.example/wirtschaft/2>Mehr</a></p>" },
  { name: "a link within the page leads nowhere here", html: '<p>Siehe <a href="#fuss">unten</a> und <a href="https://news.example/politik/artikel-1.html#2">Teil 2</a></p>', want: "<p>Siehe unten und Teil 2</p>" },
  { name: "mail and telephone keep their words", html: '<p><a href="mailto:a@b.example">schreiben</a> <a href="tel:110">anrufen</a></p>', want: "<p>schreiben anrufen</p>" },

  // ---- boxes that lead elsewhere
  { name: "an offer to subscribe, all of it one link", html: '<p>P</p><article><a href="https://shop.example/abo" aria-label="Probeabo"><div><img src="/abo.jpg"></div><div><p><span>3 Monate für nur 15 Euro</span> Die Wochenzeitung</p><div><p>Jetzt kennenlernen.</p><span><ul><li>Frei Haus</li><li>Mit App</li></ul></span></div><p>Ausprobieren</p></div></a></article>', want: "<p>P</p>" },
  { name: "another article, announced in the middle of this one", html: '<p>Q</p><a href="/politik/anderer-artikel"><h3>Fähren fallen aus</h3><p>Bis Dienstag fährt nichts.</p></a><p>R</p>', want: "<p>Q</p><p>R</p>" },
  { name: "…but a paragraph that is a link keeps its words", html: '<a href="/politik/2"><p>Die Gemeinde will ihn wieder aufbauen.</p></a>', want: "<p>Die Gemeinde will ihn wieder aufbauen.</p>" },
  { name: "…a picture to be opened larger its caption", html: '<a href="/bilder/turm-gross.JPG?w=2000"><img src="/turm.jpg"><p>Der Turm am Morgen</p><p>Foto: Bote</p></a><a href="#bild2"><img src="/zwei.jpg"><p>Der Strand</p><p>Foto: Bote</p></a><a href="/galerie/3"><figure><img src="/drei.jpg"><figcaption>Der Hafen</figcaption></figure></a>', want: "<figure><img src=https://news.example/turm.jpg></figure><p>Der Turm am Morgen</p><p>Foto: Bote</p><figure><img src=https://news.example/zwei.jpg></figure><p>Der Strand</p><p>Foto: Bote</p><figure><img src=https://news.example/drei.jpg><figcaption>Der Hafen</figcaption></figure>" },
  { name: "…a mark to jump to, around a chapter, the chapter", html: '<a name="kapitel2"><h2>Der Sturm</h2><p>Er kam um drei.</p></a>', want: "<h2>Der Sturm</h2><p>Er kam um drei.</p>" },
  { name: "…and a link nobody closed, with half the article in it, the article", html: `<a href="/thema/helgoland"><p>${"Satz um Satz. ".repeat(40).trim()}</p><p>${"Noch ein Satz. ".repeat(40).trim()}</p></a>`, want: `<p>${"Satz um Satz. ".repeat(40).trim()}</p><p>${"Noch ein Satz. ".repeat(40).trim()}</p>` },

  // ---- order
  { name: "headings start one below the headline", html: "<h1>Eins</h1><h2>Zwei</h2><h6>Sechs</h6>", want: "<h2>Eins</h2><h2>Zwei</h2><h4>Sechs</h4>" },
  { name: "loose text in boxes becomes paragraphs", html: "<div>Eins <b>fett</b></div><div>Zwei<br><br>Drei<br>Vier</div>", want: "<p>Eins <strong>fett</strong></p><p>Zwei</p><p>Drei<br>Vier</p>" },
  { name: "empty paragraphs go", html: "<p> </p><p><br></p><p>O</p><ul><li></li></ul>", want: "<p>O</p>" },
  { name: "lists, in each other", html: '<ol start="3"> <li>eins<ul><li>zwei</li></ul></li> </ol>', want: "<ol start=3><li><p>eins</p><ul><li>zwei</li></ul></li></ol>" },
  { name: "quotes", html: '<blockquote cite="javascript:alert(1)"><p>„Ja.“</p>Antje Broders</blockquote>', want: "<blockquote><p>„Ja.“</p><p>Antje Broders</p></blockquote>" },
  { name: "a table", html: '<table onclick="x"><tbody><tr><th scope="row">Höhe</th><td colspan="2" rowspan="99999" bgcolor="red">18 m</td></tr></tbody></table>', want: "<table><tbody><tr><th>Höhe</th><td colspan=2>18 m</td></tr></tbody></table>" },
  { name: "code keeps its lines", html: "<pre><code>a = 1\nb = 2</code></pre>", want: "<pre><code>a = 1 b = 2</code></pre>" },
];

/** Markup meant to confuse a parser. What comes out differs from one to the next; that it is harmless mustn't. */
export const QUIRKS = [
  '<p title="</p><script>alert(1)</script>">x</p>',
  "<scr<script>ipt>alert(1)</scr</script>ipt>",
  '<img src="x" onerror=alert(1)//><p>y</p>',
  "<svg><style><!--</style><img src=x onerror=alert(1)>--></style></svg>",
  "<math><mtext><table><mglyph><style><!--</style><img title=\"--&gt;&lt;img src=1 onerror=alert(1)&gt;\">",
  '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>',
  "<form><math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)>",
  '<a href="https://x.example/&quot; onmouseover=&quot;alert(1)">z</a>',
  "<table><td><a href=javascript:alert(1)><p>u</table>",
  "<isindex type=image src=1 onerror=alert(1)><plaintext><script>alert(1)</script>",
  "<body onload=alert(1)><frameset onload=alert(1)><p>w</p>",
  "\u0000<p>\u0000<a href=\"\u0000javascript:alert(1)\">v</a></p>",
  "<div>".repeat(3000) + "tief<script>alert(1)</script>" + "</div>".repeat(3000),
];

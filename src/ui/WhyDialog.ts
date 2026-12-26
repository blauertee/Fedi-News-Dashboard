import type { StorySnapshot } from "./editionPage.js";
import { format, formatList, getStrings } from "../lang/Strings.js";
import { httpUrl } from "../util/url.js";
import { button, el } from "./dom.js";
import { createDialog, type DialogParts } from "./dialog.js";
import { icon } from "./icons.js";
import { showOverlay } from "./overlays.js";

/** "Why am I seeing this?": what brought a story onto the page, in sentences, and the post it came with. */
export class WhyDialog {
  private readonly parts: DialogParts;

  constructor(
    root: HTMLElement,
    private readonly onOpenExternal: (url: string) => void,
  ) {
    this.parts = createDialog(root, "why-dialog", getStrings().why.title, { size: "s" });
  }

  open(story: StorySnapshot, onOverview: boolean): void {
    const list = el("ul", "why");
    list.append(...reasons(story, onOverview).map((r) => el("li", "", r)));
    this.parts.body.replaceChildren(el("p", "why__story", story.title), list);
    const post = story.postUrl ? httpUrl(story.postUrl) : null;
    if (post) {
      const show = button("btn btn--text why__post", getStrings().why.showPost, () => {
        this.parts.dialog.close();
        this.onOpenExternal(post);
      });
      show.append(icon("out", true));
      const row = el("div", "dlg__actions");
      row.append(show);
      this.parts.body.append(row);
    }
    showOverlay(this.parts.dialog);
  }
}

/** Only what is known for certain; exported for the tests. */
export function reasons(story: StorySnapshot, onOverview: boolean): string[] {
  const s = getStrings().why;
  const outlets = story.members.map((m) => m.outlet);
  const lines: string[] = [];
  if (story.follows !== undefined) lines.push(format(s.follows, { title: story.follows }));
  if (story.viaTag) lines.push(format(s.tag, { tag: story.viaTag }));
  if (story.postedBy) lines.push(format(s.postedBy, { account: `@${story.postedBy}` }));
  if (outlets.length === 1) lines.push(format(s.alsoAtOne, { outlet: outlets[0]! }));
  if (outlets.length > 1) lines.push(format(s.alsoAt, { outlets: formatList(outlets) }));
  if (onOverview && story.follows === undefined && !story.viaTag) lines.push(s.overview);
  else if (story.liked) lines.push(s.interest);
  return lines;
}

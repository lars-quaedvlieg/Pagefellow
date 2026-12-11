import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, Prec, StateField } from "@codemirror/state";
import { EditorView, keymap, showTooltip, type Tooltip } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { openLink } from "./context";
import { isEditing } from "./interaction";
import { safeHref } from "@/lib/safe-href";

/**
 * Links. Reading, a click follows one. Editing, a click edits it like any text (its Markdown
 * shows); Ctrl/⌘ + click, Ctrl/⌘ + Enter, or "Open" on the card above the cursor follow it.
 */
export function links(): Extension {
  return [followOnClick, Prec.high(keymap.of([{ key: "Mod-Enter", run: openAtCursor }])), cursorCard];
}

/** Whether a click on a link follows it: always when reading, with Ctrl/⌘ held while editing. */
export const clickFollows = (event: MouseEvent, view: EditorView) =>
  !view.state.facet(EditorView.editable) || event.ctrlKey || event.metaKey;

/** The link at `pos` in the Markdown: where it starts, and where it leads (if that's safe to follow). */
function linkAt(state: EditorState, pos: number): { from: number; href: string } | null {
  for (const side of [-1, 1] as const) {
    for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side); node; node = node.parent) {
      if (node.name === "Image") return null; // its URL is a picture, not a place to go
      const isLink = node.name === "Link" || node.name === "Autolink" || (node.name === "URL" && !isPartOfLink(node));
      if (!isLink) continue;
      const url = node.name === "URL" ? node : node.getChild("URL");
      const href = url && safeHref(state.sliceDoc(url.from, url.to));
      return href ? { from: node.from, href } : null;
    }
  }
  return null;
}

const isPartOfLink = (url: SyntaxNode) => ["Link", "Autolink", "Image"].includes(url.parent?.name ?? "");

const follow = (view: EditorView, href: string, newTab = false) => view.state.facet(openLink)(href, { newTab });

/** The link under the pointer: a rendered link's text, or (precisely under it) a link's Markdown. */
function linkUnder(event: MouseEvent, view: EditorView): { href: string } | null {
  const rendered = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-href]") : null;
  if (rendered) return { href: rendered.dataset.href! };
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
  return pos === null ? null : linkAt(view.state, pos);
}

const followOnClick = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0 || !clickFollows(event, view) || !linkUnder(event, view)) return false;
    event.preventDefault(); // the click follows the link: don't put the cursor in it
    return true;
  },
  click(event, view) {
    const link = clickFollows(event, view) && linkUnder(event, view);
    if (!link) return false;
    event.preventDefault();
    // Reading, Ctrl/⌘ + click opens a new tab, as browsers do; editing, it's how you follow at all.
    follow(view, link.href, !view.state.facet(EditorView.editable) && (event.ctrlKey || event.metaKey));
    return true;
  },
});

const openAtCursor = (view: EditorView) => {
  const link = linkAt(view.state, view.state.selection.main.head);
  if (link) follow(view, link.href);
  return link !== null;
};

/** While the cursor is in a link: a card above it with where it leads, and "Open". */
const cursorCard = StateField.define<{ from: number; href: string; tooltip: Tooltip } | null>({
  create: () => null,
  update(card, tr) {
    const { main } = tr.state.selection;
    const link = isEditing(tr.state) && main.empty ? linkAt(tr.state, main.head) : null;
    if (!link) return null;
    if (card?.from === link.from && card.href === link.href) return card; // the same card: no redraw
    return { ...link, tooltip: { pos: link.from, above: true, create: (view) => ({ dom: cardFor(view, link.href) }) } };
  },
  provide: (field) => showTooltip.from(field, (card) => card?.tooltip ?? null),
});

function cardFor(view: EditorView, href: string): HTMLElement {
  const card = document.createElement("div");
  card.className = "cm-link-card";
  const target = card.appendChild(document.createElement("span"));
  target.className = "cm-link-card-target";
  target.textContent = href;
  const open = card.appendChild(document.createElement("button"));
  open.type = "button";
  open.textContent = "Open";
  open.title = "Ctrl + Enter, or Ctrl + click the link";
  open.addEventListener("mousedown", (event) => event.preventDefault()); // keep the cursor where it is
  open.addEventListener("click", () => follow(view, href));
  return card;
}

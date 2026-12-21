import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { unescaped } from "@/lib/unescaped";

/**
 * An image's size and caption, written as Obsidian does: the size after a `|` at the end of the
 * alt text — `|50%` of the page's width, `|300` px wide, `|300x200` — and the caption as the
 * image's title. `![A chart|50%](/.files/chart.png "Loss over a day")`.
 */
export interface Figure {
  alt: string; // what it shows, for screen readers: without the size
  width: string | null; // a CSS length: "50%", "300px"
  height: string | null;
  caption: string | null;
}

const SIZE = /\|\s*(?:(\d{1,4})(?:\s*x\s*(\d{1,4}))?|(\d{1,3})\s*%)\s*$/;

/** The alt text without its size, and the size as CSS lengths. */
export function sizeOf(alt: string): Pick<Figure, "alt" | "width" | "height"> {
  const match = SIZE.exec(alt);
  if (!match) return { alt, width: null, height: null };
  const [, width, height, percent] = match;
  return {
    alt: alt.slice(0, match.index).trimEnd(),
    width: percent ? `${Math.min(Number(percent), 100)}%` : `${width}px`,
    height: height ? `${height}px` : null,
  };
}

/** A link title as written — `"…"`, `'…'` or `(…)` — as its text. */
export const titleText = (title: string) => title.slice(1, -1).replace(/\\(.)/g, "$1");

/** The parts of an `Image` node: where its alt text and title are. */
function imageParts(node: SyntaxNode) {
  const [open, close] = node.getChildren("LinkMark"); // `![` and `]`
  const title = node.getChild("LinkTitle");
  const end = node.lastChild?.name === "LinkMark" ? node.lastChild : null; // `)`
  return { alt: close ? { from: open.to, to: close.from } : null, title, end };
}

/** What an image node shows: its alt, size and caption. */
export function figureOf(state: EditorState, node: SyntaxNode): Figure {
  const { alt, title } = imageParts(node);
  return {
    ...sizeOf(alt ? unescaped(state.sliceDoc(alt.from, alt.to)).replace(/\s+/g, " ") : ""), // (wrapped onto more lines, one line)
    caption: title ? titleText(state.sliceDoc(title.from, title.to)) || null : null,
  };
}

/** The alt text with `size` instead of whatever size it had ("" for none: as wide as it is). */
export function withSize(alt: string, size: string): string {
  const bare = sizeOf(alt).alt;
  return size ? `${bare}|${size}` : bare;
}

/** The image alone on the line at `pos` (block images are), if any. */
function imageOnLine(state: EditorState, pos: number): SyntaxNode | null {
  const line = state.doc.lineAt(pos);
  let found: SyntaxNode | null = null;
  syntaxTree(state).iterate({
    from: line.from,
    to: line.to,
    enter: (ref) => {
      if (ref.name === "Image") found = ref.node;
      return !found;
    },
  });
  return found;
}

/** Sets the size of the image on the line at `pos` ("" for none). */
export function setImageSize(view: EditorView, pos: number, size: string) {
  const node = imageOnLine(view.state, pos);
  const alt = node && imageParts(node).alt;
  if (!alt) return;
  view.dispatch({ changes: { ...alt, insert: withSize(view.state.sliceDoc(alt.from, alt.to), size) }, userEvent: "input" });
}

/** Selects the caption of the image on the line at `pos` to type over — first adding one if it has none. */
export function editCaption(view: EditorView, pos: number) {
  const node = imageOnLine(view.state, pos);
  if (!node) return;
  const { title, end } = imageParts(node);
  if (title) return view.dispatch({ selection: { anchor: title.from + 1, head: title.to - 1 } });
  if (!end) return;
  const placeholder = "Caption";
  view.dispatch({
    changes: { from: end.from, insert: ` "${placeholder}"` },
    selection: { anchor: end.from + 2, head: end.from + 2 + placeholder.length },
    userEvent: "input",
  });
}

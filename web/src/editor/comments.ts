import { type Extension, Facet, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, showTooltip, type Tooltip, WidgetType } from "@codemirror/view";
import { anchorAt, type Anchor } from "./anchors";

/**
 * Comments in the editor: their text highlighted (following it through edits, like any range),
 * a "Comment" button on a selection, and a click on highlighted text opening its thread. Where
 * comments come from and how they're shown beside the page is the app's (components/comments).
 */
export function comments(): Extension {
  return [placed, commentButton, openOnClick];
}

export interface CommentHandlers {
  comment(anchor: Anchor): void; // start a thread on this text
  open(thread: string): void;
  canStart(): boolean; // whether "Comment" shows on a selection (a guest, where a share doesn't allow it: no)
}

export const commentHandlers = Facet.define<CommentHandlers, CommentHandlers>({
  combine: (values) => values[0] ?? { comment() {}, open() {}, canStart: () => true },
});

/** A thread's text in the page, now. */
export interface Placed {
  thread: string;
  from: number;
  to: number;
  replacement?: string; // a suggestion: what the text would become
}

/** Puts threads on their text (replacing what was there); the editor keeps them on it as the text changes. */
export const placeComments = StateEffect.define<Placed[]>();

/** The thread being looked at, drawn stronger (null: none). */
export const activateThread = StateEffect.define<string | null>();

const highlight = (thread: string, active: boolean, suggestion: boolean) =>
  Decoration.mark({
    class: ["cm-comment", active && "cm-comment-active", suggestion && "cm-suggested"].filter(Boolean).join(" "),
    attributes: { "data-thread": thread },
  });

const isWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_]/u.test(char);

/**
 * What a suggestion really changes: how much of the start and the end of its original and its
 * replacement are the same, in whole words. So a sentence added to a paragraph is shown as just
 * that sentence, not the paragraph struck through and written again.
 */
export function sharedEdges(original: string, replacement: string): { start: number; end: number } {
  let start = 0;
  while (start < original.length && original[start] === replacement[start]) start++;
  if (isWord(original[start - 1]) && (isWord(original[start]) || isWord(replacement[start]))) while (isWord(original[start - 1])) start--;
  const most = Math.min(original.length, replacement.length) - start;
  let end = 0;
  while (end < most && original[original.length - 1 - end] === replacement[replacement.length - 1 - end]) end++;
  const before = (text: string) => text[text.length - end - 1];
  if (isWord(original[original.length - end]) && (isWord(before(original)) || isWord(before(replacement))))
    while (end > 0 && isWord(original[original.length - end])) end--;
  return { start, end };
}

/** A suggestion's new text, like a tracked change: after the text it would replace (struck through), or, lines of
 *  its own, below that line. */
class Inserted extends WidgetType {
  constructor(
    readonly text: string,
    readonly thread: string,
    readonly active: boolean,
    readonly lines: boolean,
  ) {
    super();
  }

  eq(other: Inserted) {
    return other.text === this.text && other.thread === this.thread && other.active === this.active && other.lines === this.lines;
  }

  toDOM() {
    const inserted = document.createElement(this.lines ? "div" : "ins");
    inserted.className = ["cm-suggested-insert", this.lines && "cm-suggested-lines", this.active && "cm-comment-active"]
      .filter(Boolean)
      .join(" ");
    inserted.dataset.thread = this.thread;
    inserted.textContent = this.lines ? this.text.replace(/^\n+|\n+$/g, "") : this.text;
    return inserted;
  }

  ignoreEvent() {
    return false; // a click opens its thread, like one on the text it replaces
  }
}

const placed = StateField.define<{ placed: Placed[]; active: string | null; decorations: DecorationSet }>({
  create: () => ({ placed: [], active: null, decorations: Decoration.none }),
  update(value, tr) {
    let { placed, active } = value;
    // Text typed right at a comment's edges stays outside it (as Pagefellow keeps it, too).
    if (tr.docChanged) placed = placed.map((p) => ({ ...p, from: tr.changes.mapPos(p.from, 1), to: tr.changes.mapPos(p.to, -1) }));
    for (const effect of tr.effects) {
      if (effect.is(placeComments)) placed = effect.value;
      if (effect.is(activateThread)) active = effect.value;
    }
    if (placed === value.placed && active === value.active) return value;
    const marks = placed
      .filter((p) => p.from < p.to || (p.replacement && p.from === p.to)) // a suggestion may only add
      .flatMap((p) => {
        const on = p.thread === active;
        const mark = p.from < p.to ? [highlight(p.thread, on, p.replacement !== undefined).range(p.from, p.to)] : [];
        if (!p.replacement) return mark;
        const lines = p.replacement.includes("\n");
        const at = lines ? tr.state.doc.lineAt(p.to).to : p.to; // lines go below the line
        return [...mark, Decoration.widget({ widget: new Inserted(p.replacement, p.thread, on, lines), side: 1, block: lines }).range(at)];
      });
    return { placed, active, decorations: Decoration.set(marks, true) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

/** Where each thread's text is now. */
export const placedComments = (view: EditorView) => view.state.field(placed).placed;

const putAway = StateEffect.define<null>();

/** "Comment" above a selection — until it's clicked, or the selection goes. */
const commentButton = StateField.define<Tooltip | null>({
  create: () => null,
  update(tooltip, tr) {
    const { main } = tr.state.selection;
    if (main.empty || tr.effects.some((effect) => effect.is(putAway)) || !tr.state.facet(commentHandlers).canStart()) return null;
    if (!tr.selection && !tr.docChanged) return tooltip; // the same selection: the same button (or none)
    return { pos: main.head, above: main.head === main.from, create: (view) => ({ dom: buttonFor(view) }) };
  },
  provide: (field) => showTooltip.from(field),
});

function buttonFor(view: EditorView): HTMLElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "cm-comment-button";
  button.textContent = "Comment";
  button.addEventListener("mousedown", (event) => event.preventDefault()); // keep the selection
  button.addEventListener("click", () => {
    const { from, to } = view.state.selection.main;
    view.dispatch({ effects: putAway.of(null) });
    view.state.facet(commentHandlers).comment(anchorAt(view.state.sliceDoc(), from, to));
  });
  return button;
}

const openOnClick = EditorView.domEventHandlers({
  click(event, view) {
    const marked = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-thread]") : null;
    if (marked) view.state.facet(commentHandlers).open(marked.dataset.thread!);
    return false; // the click still does what it does (puts the cursor there, when editing)
  },
});

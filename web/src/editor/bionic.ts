import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Range } from "@codemirror/state";
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

/**
 * Bionic reading: the start of each word in bold, so the eye can skim. Only drawn, never put in
 * the page's Markdown; only in running text — code, math, links and headings stay as they are.
 * Turned on in the settings (`settings.ts`).
 *
 * The open-source implementation (text-vide, MIT) returns HTML, and the editor needs positions;
 * so the rule is ours, the same as text-vide's middle setting: about half of each word.
 */
export const bionicReading: Extension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state))
        this.decorations = build(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const bold = Decoration.mark({ class: "cm-bionic" });

// The whole drawn part (not only what's on screen): bold text is wider, so it's there before it scrolls in.
function build(view: EditorView): DecorationSet {
  const { from, to } = view.viewport;
  const marks: Range<Decoration>[] = boldParts(view.state, from, to).map(([start, end]) => bold.range(start, end));
  return Decoration.set(marks);
}

/** How many letters of a word of `length` are bold. */
const boldLength = (length: number) => (length <= 3 ? 1 : Math.ceil(length / 2));

// A word has a letter; digits, accents and apostrophes between letters may belong to it ("H2O", "café", "don't").
const WORD = /[\p{L}\p{M}\p{Nd}]*\p{L}(?:[\p{L}\p{M}\p{Nd}]|['’](?=\p{L}))*/gu;

/** The words in `text` (offsets), each with where its bold start ends. */
export function words(text: string): { from: number; to: number; boldTo: number }[] {
  return Array.from(text.matchAll(WORD), (match) => {
    const letters = Array.from(match[0]); // by character, so none is cut in half
    const bold = letters.slice(0, boldLength(letters.length)).join("").length;
    return { from: match.index, to: match.index + match[0].length, boldTo: match.index + bold };
  });
}

// Running text, and what inside it keeps its own look (headings are bold already, so not running text).
const PROSE = new Set(["Paragraph", "Task"]);
const NOT_PROSE = new Set([
  "InlineCode",
  "InlineMath",
  "Link",
  "Image",
  "Autolink",
  "URL",
  "HTMLTag",
  "Entity",
  "StrongEmphasis",
  "TaskMarker",
]);

/** The bold starts of the words in the page's running text between `from` and `to` (whole lines). */
export function boldParts(state: EditorState, from: number, to: number): [number, number][] {
  from = state.doc.lineAt(from).from;
  to = state.doc.lineAt(to).to;
  const prose: { from: number; to: number }[] = [];
  const skip: { from: number; to: number }[] = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (NOT_PROSE.has(node.name)) {
        skip.push({ from: node.from, to: node.to });
        return false;
      }
      if (PROSE.has(node.name)) prose.push({ from: Math.max(node.from, from), to: Math.min(node.to, to) });
    },
  });
  // Both lists run in document order, so one pass through `skip` does.
  const parts: [number, number][] = [];
  let next = 0;
  for (const range of prose) {
    for (const word of words(state.sliceDoc(range.from, range.to))) {
      const [wordFrom, wordTo] = [range.from + word.from, range.from + word.to];
      while (next < skip.length && skip[next].to <= wordFrom) next++;
      if (next < skip.length && skip[next].from < wordTo) continue;
      parts.push([wordFrom, range.from + word.boldTo]);
    }
  }
  return parts;
}

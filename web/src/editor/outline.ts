import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState, Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { startsWithTitle } from "@/lib/pages";

/** A heading in the page, for its outline ("On this page"). */
export interface Heading {
  level: number; // 1–6
  text: string; // as it reads: no `#`, emphasis marks or link targets
  from: number; // where it starts in the document
  line: number; // its line, 1-based (for `#L12` addresses)
}

const LEVEL = /^(?:ATXHeading|SetextHeading)(\d)$/;
// Syntax inside a heading that isn't its words.
const MARKS = new Set(["HeaderMark", "EmphasisMark", "CodeMark", "LinkMark", "URL", "LinkTitle", "StrikethroughMark", "MathMark"]);

/** The page's headings in order — not its title (a `#` heading at the very top) and nothing inside code. */
export function headingsOf(state: EditorState): Heading[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state);
  const headings: Heading[] = [];
  tree.iterate({
    enter(node) {
      const level = LEVEL.exec(node.name)?.[1];
      if (!level) return;
      const marks: [number, number][] = [];
      node.node.cursor().iterate((inner) => {
        if (!MARKS.has(inner.name)) return;
        marks.push([inner.from, inner.to]);
        return false;
      });
      let text = "";
      let at = node.from;
      for (const [from, to] of marks) {
        text += state.sliceDoc(at, Math.max(at, from));
        at = Math.max(at, to);
      }
      text = (text + state.sliceDoc(at, node.to)).replace(/\s+/g, " ").trim();
      if (text) headings.push({ level: Number(level), text, from: node.from, line: state.doc.lineAt(node.from).number });
      return false;
    },
  });
  const titled = startsWithTitle(state.sliceDoc(0, Math.min(state.doc.length, 2000)));
  return titled && headings[0]?.level === 1 ? headings.slice(1) : headings;
}

/** Calls `onChange` with the headings whenever they change (typing, or the parser catching up). */
export function headingsListener(onChange: (headings: Heading[]) => void): Extension {
  let last = "";
  return EditorView.updateListener.of((update) => {
    if (!update.docChanged && syntaxTree(update.startState) === syntaxTree(update.state)) return;
    const headings = headingsOf(update.state);
    const key = JSON.stringify(headings);
    if (key !== last) {
      last = key;
      onChange(headings);
    }
  });
}

/** How far down the window a position's line is (px; it may be an estimate far from what's drawn). */
export const topOf = (view: EditorView, pos: number) => view.documentTop + view.lineBlockAt(pos).top;

/** Scrolls so `pos`'s line is at the top of the window, below the top bar. */
export const scrollToTop = (view: EditorView, pos: number, margin: number) =>
  view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: margin }) });

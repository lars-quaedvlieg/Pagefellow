import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

/**
 * Typing ``` (or ~~~) to open a code block also adds its closing fence on the next line. An
 * open fence would otherwise turn the rest of the page into code until it's closed (that's how
 * Markdown reads it), and the whole rest of the page would show as source while you type.
 */
export const closeFences = EditorView.inputHandler.of((view, from, to, text) => {
  if ((text !== "`" && text !== "~") || from !== to) return false;
  const line = view.state.doc.lineAt(from);
  if (from !== line.to) return false; // typed at the end of the line
  // Exactly three: the keystroke that makes it a fence. Inside a quote, the closing gets the `> ` too.
  const fence = /^([ \t>]*)(```|~~~)$/.exec(line.text + text);
  if (!fence || insideCode(view.state, line.from)) return false; // there, it would close a block
  view.dispatch({
    changes: [
      { from, insert: text },
      { from: line.to, insert: `\n${fence[1]}${fence[2]}` },
    ],
    selection: { anchor: from + 1 }, // after the opening fence: ready for the language
    userEvent: "input.type",
  });
  return true;
});

function insideCode(state: EditorState, pos: number): boolean {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent) {
    if (node.name === "FencedCode" || node.name === "CodeBlock") return true;
  }
  return false;
}

import { type EditorState, Facet, Transaction } from "@codemirror/state";
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { titleTextAt } from "./title-icon";

/**
 * Called when the person is done with the page's title: they changed it, and then the cursor left
 * its line, the editor lost focus, or it closed. The page's address follows its title then — not
 * while it's typed, when the page would move with every save.
 */
export const titleDone = Facet.define<() => void, (() => void) | null>({ combine: (values) => values[0] ?? null });

/** The `# Title` line's text and where it is; null without one. */
function titleLine(state: EditorState) {
  const at = titleTextAt(state);
  return at === null ? null : state.doc.lineAt(at);
}

export const watchTitle = ViewPlugin.fromClass(
  class {
    changed = false; // the person changed the title since they were last done with it

    constructor(readonly view: EditorView) {}

    update(update: ViewUpdate) {
      // Theirs only (typing, pasting, undo): not changes from the file (an agent, the Rename dialog).
      const theirs = update.transactions.some((tr) => tr.docChanged && tr.annotation(Transaction.userEvent) !== undefined);
      if (theirs && titleLine(update.startState)?.text !== titleLine(update.state)?.text) this.changed = true;
      if (!this.changed || !(update.selectionSet || update.focusChanged)) return;
      const line = titleLine(update.state);
      const head = update.state.selection.main.head;
      if (!update.view.hasFocus || !line || head < line.from || head > line.to) this.done();
    }

    done() {
      this.changed = false;
      this.view.state.facet(titleDone)?.();
    }

    destroy() {
      if (this.changed) this.done(); // the page closes, or another opens
    }
  },
);

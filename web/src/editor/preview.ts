import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, StateField } from "@codemirror/state";
import { type DecorationSet, EditorView } from "@codemirror/view";
import { citations, citesAnything, libraryField } from "./citations";
import { blockPortals } from "./context";
import { interaction, isEditing, trackInteraction } from "./interaction";
import { links } from "./links";
import { pageMacros, type Macros, type PageMacros } from "./math";
import { decorate } from "./render-rules";

/**
 * Live preview: the page is its Markdown, rendered — except where the cursor is, which shows the
 * Markdown for editing. This module decides when the page is redrawn and where the cursors
 * count; `render-rules.ts` says how each kind of Markdown is drawn, `interaction.ts` what the
 * person is doing, `links.ts` how links behave.
 *
 * Ideas borrowed (MIT): ProseMark (reveal by syntax node), Atomic Editor (hold still while the
 * mouse is down, so a click doesn't shift text under the pointer).
 */
export function livePreview(): Extension {
  return [trackInteraction, citations(), preview, links()];
}

// ---- The decorations ---------------------------------------------------------------------

interface Preview {
  decorations: DecorationSet;
  macros: PageMacros;
}

const preview = StateField.define<Preview>({
  create: (state) => build(state, null),
  update(value, tr) {
    if (tr.state.field(interaction).pointerDown) return { ...value, decorations: value.decorations.map(tr.changes) };
    const changed =
      tr.docChanged ||
      tr.selection ||
      tr.reconfigured || // editable or not
      tr.startState.field(interaction) !== tr.state.field(interaction) ||
      syntaxTree(tr.startState) !== syntaxTree(tr.state) || // the parser caught up
      // The sources changed, and the page cites some (redrawing others would also undo a `#L` line's highlight).
      (tr.startState.field(libraryField, false) !== tr.state.field(libraryField, false) && citesAnything(tr.state));
    return changed ? build(tr.state, value.macros) : value;
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

/** The macros the page defines with `\gdef`, for every formula on it. */
export const macrosOf = (state: EditorState): Macros => state.field(preview, false)?.macros.macros ?? {};

function build(state: EditorState, previousMacros: PageMacros | null): Preview {
  const tree = ensureSyntaxTree(state, state.doc.length, 200) ?? syntaxTree(state);
  const macros = pageMacros((from, to) => state.sliceDoc(from, to), tree, previousMacros);
  const cursors = isEditing(state) ? state.selection.ranges : []; // nobody editing: everything renders
  return { decorations: decorate(state, tree, cursors, macros.macros, state.facet(blockPortals)), macros };
}

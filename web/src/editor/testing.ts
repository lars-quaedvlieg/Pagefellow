import { commonmarkLanguage, markdown } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type EditorStateConfig } from "@codemirror/state";
import { markdownExtensions } from "./markdown";

/**
 * For tests: a page in the editor with all of its Markdown read, however busy the machine. The
 * editor reads for 20 ms as a state is made and goes on in the background, and a state keeps
 * showing what had been read when it was made. So: read the rest, and take the state after it.
 */
export function pageState(doc: string, { selection, extensions = [] }: Pick<EditorStateConfig, "selection" | "extensions"> = {}) {
  const state = EditorState.create({
    doc,
    selection,
    extensions: [markdown({ base: commonmarkLanguage, extensions: markdownExtensions }), extensions],
  });
  ensureSyntaxTree(state, doc.length, 5000);
  return state.update({}).state;
}

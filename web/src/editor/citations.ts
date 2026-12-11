import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type EditorState, Facet, StateEffect, StateField, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { getLibrary, subscribeLibrary, type SourceLibrary } from "@/sources/store";
import { citedIn, type Cited } from "./citation-syntax";
import { inLiteral } from "./slash";

/**
 * Citations in the editor: the library (`sources/store.ts`) as editor state, so citations redraw when
 * it changes (`preview.ts`), in every editor — the page, its columns, comments — and the menu that
 * typing `[@` opens: the sources, found by key, author, year or title, and "Add a source…".
 */

const libraryChanged = StateEffect.define<SourceLibrary>();

export const libraryField = StateField.define<SourceLibrary>({
  create: () => getLibrary(),
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(libraryChanged)) return effect.value;
    return value;
  },
});

/** Passes each new library to the editor (after the change that brought it, never inside another editor's update). */
const librarySync = ViewPlugin.fromClass(
  class {
    private readonly stop: () => void;
    private gone = false;
    constructor(view: EditorView) {
      this.stop = subscribeLibrary(() =>
        queueMicrotask(() => {
          if (!this.gone && view.state.field(libraryField) !== getLibrary()) view.dispatch({ effects: libraryChanged.of(getLibrary()) });
        }),
      );
    }
    destroy() {
      this.gone = true;
      this.stop();
    }
  },
);

export const citations = (): Extension => [libraryField, librarySync];

/** The library an editor draws with (an editor without `citations()`: none). */
export const libraryOf = (state: EditorState): SourceLibrary | null => state.field(libraryField, false) ?? null;

/** Whether the page has any citation (`@word` in a sentence counts: a new source may be that word). */
export function citesAnything(state: EditorState): boolean {
  let found = false;
  syntaxTree(state).iterate({
    enter(node) {
      if (found) return false;
      if (node.name === "Citation" || node.name === "NarrativeCitation") found = true;
    },
  });
  return found;
}

/** The keys the page cites now, in order (for its references). */
export const citedOf = (state: EditorState): Cited[] =>
  citedIn(ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state), (from, to) => state.sliceDoc(from, to));

/** Calls `onChange` with the keys the page cites whenever they change (typing, or the parser catching up). */
export function citedListener(onChange: (cited: Cited[]) => void): Extension {
  let last = "";
  return EditorView.updateListener.of((update) => {
    if (!update.docChanged && syntaxTree(update.startState) === syntaxTree(update.state)) return;
    const cited = citedOf(update.state);
    const key = JSON.stringify(cited);
    if (key !== last) {
      last = key;
      onChange(cited);
    }
  });
}

// ---- The menu --------------------------------------------------------------------------------

/** What the menu asks of the page around the editor: the person's (a guest adds no sources). */
export interface CiteHandlers {
  addSource(typed: string, cite: (key: string) => void): void; // the Add source dialog; `cite` puts the new key in
}

export const citeHandlers = Facet.define<CiteHandlers, CiteHandlers | null>({ combine: (values) => values[0] ?? null });

const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** Sources whose key, authors, year or title have every word typed. */
function matching(library: SourceLibrary, typed: string) {
  const words = fold(typed)
    .split(/[\s:.,_-]+/)
    .filter(Boolean);
  return [...library.sources.values()]
    .map((source) => ({ source, label: library.labels.get(source.id ?? "")! }))
    .filter(({ source, label }) => {
      const about = fold([source.id, ...(source.author ?? []).map((n) => n.family ?? n.literal), label.year, source.title].join(" "));
      return words.every((word) => about.includes(word));
    })
    .sort((a, b) => a.label.names.localeCompare(b.label.names) || a.label.year.localeCompare(b.label.year));
}

/** `@` typed in a citation (`[@…`, `[see @…`, `; @…`) lists the sources; in a sentence (`as @so…`), only once what's typed finds one. */
export function citationCompletions(context: CompletionContext): CompletionResult | null {
  const typed = context.matchBefore(/(?:^|[\s([;-])@[\w:.#$%&+?<>~/-]*$/u);
  if (!typed || inLiteral(context.state, context.pos)) return null;
  const at = typed.from + typed.text.indexOf("@");
  const query = context.state.sliceDoc(at + 1, context.pos);
  const line = context.state.doc.lineAt(at);
  const inBrackets = /\[[^\]]*$/.test(context.state.sliceDoc(line.from, at));
  if (!inBrackets && !query) return null;
  const library = libraryOf(context.state);
  if (!library) return null;
  const found = matching(library, query);
  if (!inBrackets && found.length === 0) return null;
  const options: Completion[] = found.slice(0, 50).map(({ source, label }) => ({
    label: source.id ?? "",
    displayLabel: `${label.names}, ${label.year}`,
    detail: source.title,
    type: "source",
    apply: source.id ?? "",
  }));
  const handlers = context.state.facet(citeHandlers);
  if (inBrackets && handlers) {
    options.push({
      label: query || "add",
      displayLabel: "Add a source…",
      detail: "a DOI, an arXiv link or a web address",
      type: "add-source",
      boost: -99,
      apply: (view, _, from, to) =>
        handlers.addSource(query, (key) => {
          // Where the typed key still is; else wherever the cursor is now.
          const there = view.state.sliceDoc(from, to) === query;
          const range = there ? { from, to } : { from: view.state.selection.main.head, to: view.state.selection.main.head };
          view.dispatch({ changes: { ...range, insert: key }, selection: { anchor: range.from + key.length } });
          view.focus();
        }),
    });
  }
  return { from: at + 1, options, filter: false };
}

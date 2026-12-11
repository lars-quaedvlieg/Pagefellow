import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  search,
  searchKeymap,
  SearchQuery,
  setSearchQuery,
} from "@codemirror/search";
import { type EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap, ViewPlugin } from "@codemirror/view";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * Find in page (Ctrl+F). The editor only draws what's on screen, so the browser's own find
 * would miss the rest of a long page; this searches the whole page (its Markdown). The page
 * stays rendered while you search; Escape puts the cursor at the match.
 */
export const findInPage: Extension = [
  search({
    top: true,
    createPanel(view) {
      const dom = document.createElement("div");
      dom.className = "cm-find not-prose";
      const root = createRoot(dom);
      // Never drawn synchronously: this runs inside the editor's update, and a synchronous React
      // render would also run the app's pending effects, whose dispatches the editor refuses
      // mid-update (that crashed the app). Opened by a key press, the bar is still drawn before
      // the next key arrives (React draws a key press's updates in a microtask), and it selects
      // its field when drawn, so nothing typed right after Ctrl+F is lost.
      const render = (state: EditorState) => root.render(<FindBar view={view} state={state} />);
      render(view.state);
      return {
        dom,
        top: true,
        update: (update) => render(update.state),
        destroy: () => queueMicrotask(() => root.unmount()), // later: closing can happen inside a click on the bar
      };
    },
  }),
  keymap.of(searchKeymap.filter((binding) => ["Mod-f", "F3", "Mod-g", "Shift-F3", "Shift-Mod-g"].includes(binding.key ?? ""))),
  // Ctrl+F anywhere on the page (reading, or focus elsewhere), for exactly as long as the editor lives.
  ViewPlugin.define((view) => {
    const onKey = (event: KeyboardEvent) => {
      const ctrlF = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "f";
      if (!ctrlF || event.defaultPrevented) return; // inside the editor, its own key binding has it
      event.preventDefault();
      openSearchPanel(view);
    };
    window.addEventListener("keydown", onKey);
    return { destroy: () => window.removeEventListener("keydown", onKey) };
  }),
];

const MAX_COUNTED = 1000;

/** How many matches there are, and which one is selected (1-based; 0: none). */
function matches(state: EditorState, query: SearchQuery): { total: number; current: number } {
  if (!query.valid) return { total: 0, current: 0 };
  const { from, to } = state.selection.main;
  let total = 0;
  let current = 0;
  const cursor = query.getCursor(state);
  for (let match = cursor.next(); !match.done && total < MAX_COUNTED; match = cursor.next()) {
    total++;
    if (match.value.from === from && match.value.to === to) current = total;
  }
  return { total, current };
}

/** Selects the first match from `from` on (wrapping around), as a browser's find does while you type. */
function selectFrom(view: EditorView, query: SearchQuery, from: number) {
  let match = query.getCursor(view.state, from).next();
  if (match.done) match = query.getCursor(view.state).next();
  if (match.done) return;
  const { from: start, to: end } = match.value;
  view.dispatch({
    selection: { anchor: start, head: end },
    effects: EditorView.scrollIntoView(start, { y: "center" }),
    userEvent: "select.search",
  });
}

function FindBar({ view, state }: { view: EditorView; state: EditorState }) {
  const query = getSearchQuery(state);
  const { total, current } = matches(state, query);
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => field.current?.select(), []); // ready to type once drawn

  const search = (text: string) => {
    const next = new SearchQuery({ search: text, literal: true });
    view.dispatch({ effects: setSearchQuery.of(next) });
    if (next.valid) selectFrom(view, next, view.state.selection.main.from);
  };

  return (
    <div className="flex items-center gap-1 border-b bg-background/95 py-1.5 backdrop-blur">
      <Input
        ref={field}
        main-field="true" // the field CodeMirror focuses when Ctrl+F is pressed again
        aria-label="Find in page"
        placeholder="Find in page"
        value={query.search}
        onChange={(event) => search(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            (event.shiftKey ? findPrevious : findNext)(view);
          }
          if (event.key === "Escape") {
            event.preventDefault();
            closeSearchPanel(view);
          }
        }}
        className="h-8 max-w-xs"
      />
      <span role="status" aria-label="Matches" className="min-w-20 px-2 text-xs text-muted-foreground tabular-nums">
        {query.search && (total ? `${current || "–"} of ${total}${total >= MAX_COUNTED ? "+" : ""}` : "No matches")}
      </span>
      <Button variant="ghost" size="icon-sm" aria-label="Previous match" onClick={() => findPrevious(view)} disabled={!total}>
        <ChevronUp />
      </Button>
      <Button variant="ghost" size="icon-sm" aria-label="Next match" onClick={() => findNext(view)} disabled={!total}>
        <ChevronDown />
      </Button>
      <Button variant="ghost" size="icon-sm" aria-label="Close find" onClick={() => closeSearchPanel(view)} className="ml-auto">
        <X />
      </Button>
    </div>
  );
}

import { autocompletion } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { commonmarkLanguage, markdown } from "@codemirror/lang-markdown";
import { syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { Annotation, type ChangeSet, EditorState, type Extension, Transaction } from "@codemirror/state";
import { EditorView, keymap, placeholder, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { classHighlighter, tagHighlighter, tags } from "@lezer/highlight";
import { boldItalicKeys } from "./bold-italic";
import { citationCompletions, citeHandlers, type CiteHandlers } from "./citations";
import { closeFences } from "./close-fences";
import { fenceMenu } from "./fence-config";
import { commentHandlers, comments, type CommentHandlers } from "./comments";
import { blockPortals, drawPage, openLink, type DrawPage, type OpenLink } from "./context";
import { findInPage } from "./find";
import { fileUploads, uploading, type FileUploads } from "./uploads";
import { latexCompletions, latexPreview } from "./latex-completion";
import { markdownExtensions } from "./markdown";
import { linkLookups, pasteLinks, type LinkLookups } from "./paste-links";
import type { Portals } from "./portals";
import { livePreview } from "./preview";
import { slashHandlers, slashMenu, type SlashHandlers } from "./slash";
import type { PageSync } from "./sync";
import { tabKey } from "./tab-key";
import { titleDone, watchTitle } from "./title-done";
import { iconHandlers, titleIcon, type IconHandlers } from "./title-icon";

// Markdown's own tokens, on top of classHighlighter's (`tok-keyword`, … for code in fences).
const markdownHighlighter = tagHighlighter([
  { tag: tags.processingInstruction, class: "tok-mark" }, // `**`, `#`, `>`, `$` while they show
  { tag: tags.monospace, class: "tok-monospace" },
  { tag: tags.strikethrough, class: "tok-strikethrough" },
]);

/** Markdown as a read-only page, drawn like any page: its blocks into `portals`, its links followed by `open`. */
export function readOnlyPage(parent: HTMLElement, text: string, portals: Portals, open: OpenLink, extra: Extension = []): EditorView {
  return new EditorView({
    parent,
    state: EditorState.create({
      doc: text,
      extensions: [
        markdown({ base: commonmarkLanguage, extensions: markdownExtensions, codeLanguages: languages }),
        syntaxHighlighting(classHighlighter),
        syntaxHighlighting(markdownHighlighter),
        EditorView.lineWrapping,
        EditorView.editable.of(false),
        EditorState.readOnly.of(true),
        livePreview(),
        blockPortals.of(portals),
        openLink.of(open),
        drawPage.of(drawColumn), // columns in it
        extra,
      ],
    }),
  });
}

/** A column: a read-only page of its own, drawn like the page around it, its blocks and links too. */
const drawColumn: DrawPage = (parent, text, around) =>
  readOnlyPage(
    parent,
    text,
    around.state.facet(blockPortals),
    around.state.facet(openLink),
    // The page around measures its widgets' heights: tell it when a column's changes (an image loading).
    EditorView.updateListener.of((update) => update.heightChanged && around.requestMeasure()),
  );

/** Everything a page's editor is made of, apart from what can change while it's open. */
export function pageEditor({
  portals,
  open,
  comment,
  uploads,
  slash,
  links,
  icon,
  cite,
  onTitleDone,
}: {
  portals: Portals;
  open: OpenLink;
  comment: CommentHandlers;
  uploads: FileUploads;
  slash: SlashHandlers;
  links: LinkLookups;
  icon: IconHandlers;
  cite: CiteHandlers | null; // adding a source from the `[@` menu (a guest: none)
  onTitleDone: () => void; // the address follows the title then
}): Extension {
  return [
    markdown({ base: commonmarkLanguage, extensions: markdownExtensions, codeLanguages: languages }),
    syntaxHighlighting(classHighlighter),
    syntaxHighlighting(markdownHighlighter),
    history(),
    boldItalicKeys, // before the default keys, whose Ctrl+I selects the line
    keymap.of([...defaultKeymap, ...historyKeymap]), // `markdown()` adds list-aware Enter and Backspace
    tabKey,
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ "aria-label": "Page" }),
    placeholder("Write something…"),
    livePreview(),
    closeFences,
    findInPage,
    comments(),
    commentHandlers.of(comment),
    uploading(),
    fileUploads.of(uploads),
    pasteLinks(),
    linkLookups.of(links),
    titleIcon(),
    iconHandlers.of(icon),
    watchTitle,
    titleDone.of(onTitleDone),
    blockPortals.of(portals),
    openLink.of(open),
    drawPage.of(drawColumn),
    // The pop-up menus: "/" for what can go in the page, "\" for LaTeX commands in math, "@" for sources,
    // a live block's name after ``` and its settings inside it.
    autocompletion({
      override: [slashMenu, latexCompletions, citationCompletions, fenceMenu(liveBlocks)],
      icons: false,
      tooltipClass: () => "cm-menu",
      maxRenderedOptions: 60,
      addToOptions: [latexPreview],
    }),
    slashHandlers.of(slash),
    cite ? citeHandlers.of(cite) : [],
    keepLit, // a `#L` line stays lit through redraws
  ];
}

/** The live blocks the person may add (a guest: none). */
const liveBlocks = (state: EditorState) => state.facet(slashHandlers)?.connectors() ?? [];

const fromFile = Annotation.define<boolean>();

/** Hands the person's edits to `sync` (not the changes it brings in from the file). */
export const syncedWith = (sync: PageSync): Extension =>
  EditorView.updateListener.of((update) => {
    for (const tr of update.transactions) if (tr.docChanged && !tr.annotation(fromFile)) sync.edited(tr.changes);
  });

/** Changes from the page's file: into the text, but not into undo history. */
export const applyFromFile = (view: EditorView, changes: ChangeSet) =>
  view.dispatch({ changes, annotations: [fromFile.of(true), Transaction.addToHistory.of(false)] });

/** Scrolls to a line and lights it up briefly (`#L12` addresses) — or the block that shows it. */
export function showLine(view: EditorView, number: number) {
  const line = view.state.doc.line(Math.min(Math.max(number, 1), view.state.doc.lines));
  view.dispatch({ effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
  lit.set(view, { pos: line.from, since: Date.now() });
  requestAnimationFrame(() => light(view, true));
}

// The line a `#L` address lit up, while it's lit. The editor redraws a line's element (its classes
// with it) when anything about the page changes, often just as it opens (comments, the sources
// arriving): so the light goes back on after each redraw, where its animation had got to.
const lit = new WeakMap<EditorView, { pos: number; since: number }>();
const LIT_FOR = 2400; // ms: the `line-target` animation (index.css)

/** What shows the line at `pos`: the line itself, or the block widget it's drawn in. */
function shownAt(view: EditorView, pos: number): HTMLElement | null {
  const { node, offset } = view.domAtPos(view.lineBlockAt(pos).from);
  const at = node === view.contentDOM ? node.childNodes[offset] : node;
  return (at instanceof Element ? at : at?.parentElement)?.closest<HTMLElement>(".cm-line, .cm-content > div") ?? null;
}

function light(view: EditorView, restart: boolean) {
  const target = lit.get(view);
  if (!target) return;
  const elapsed = Date.now() - target.since;
  if (elapsed > LIT_FOR) return void lit.delete(view);
  const element = shownAt(view, target.pos);
  if (!element || (!restart && element.classList.contains("line-target"))) return;
  element.classList.remove("line-target");
  void element.offsetWidth; // restart the animation…
  element.style.animationDelay = `-${elapsed}ms`; // …where it had got to
  element.classList.add("line-target");
}

const keepLit = ViewPlugin.fromClass(
  class {
    update(update: ViewUpdate) {
      const target = lit.get(update.view);
      if (!target) return;
      if (update.docChanged) target.pos = update.changes.mapPos(target.pos);
      update.view.requestMeasure({ key: keepLit, read: () => null, write: (_, view) => light(view, false) });
    }
  },
);

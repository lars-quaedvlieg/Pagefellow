import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { useMe } from "@/me";
import { followTitle, getLinkTitle, getPage, problemOf, savePage, uploadFile, type Page, type PageLink, type Thread } from "@/api";
import { DrawnView } from "@/blocks/BlockView";
import { IconPicker } from "@/components/IconPicker";
import { TableSizePicker } from "@/components/TableSizePicker";
import { useConnectors } from "@/connectors/context";
import { useLatest } from "@/hooks/use-latest";
import { useOpenLink } from "@/hooks/use-open-link";
import { resolve, type Anchor } from "@/editor/anchors";
import type { Cited } from "@/editor/citation-syntax";
import { citedListener, citedOf, type CiteHandlers } from "@/editor/citations";
import { bionicReading } from "@/editor/bionic";
import { activateThread, placeComments, placedComments, sharedEdges, type CommentHandlers, type Placed } from "@/editor/comments";
import type { OpenLink } from "@/editor/context";
import { insertFiles, type FileUploads } from "@/editor/uploads";
import { headingsListener, headingsOf, scrollToTop, topOf, type Heading } from "@/editor/outline";
import type { LinkLookups } from "@/editor/paste-links";
import { Portals } from "@/editor/portals";
import { applyFromFile, pageEditor, showLine, syncedWith } from "@/editor/setup";
import { insertTable, type SlashHandlers } from "@/editor/slash";
import { PageSync, type SaveStatus } from "@/editor/sync";
import { Drafts } from "@/offline/drafts";
import { offline } from "@/offline/store";
import type { IconHandlers } from "@/editor/title-icon";
import { iconChange, iconOf } from "@/lib/front-matter";
import { PAGE_TEXT } from "@/lib/page-text";
import { isBlank, relativeLink } from "@/lib/pages";
import { lineOfHash, pageOfAddress } from "@/router";
import { useSettings } from "@/settings";
import { useSourcesUi } from "@/sources/SourcesUi";

const editability = new Compartment();
const editableIf = (editable: boolean) => [EditorView.editable.of(editable), EditorState.readOnly.of(!editable)];
const bionic = new Compartment();
const bionicIf = (on: boolean) => (on ? bionicReading : []);
const outline = new Compartment();
const icons = new Compartment();
const citing = new Compartment();
const TOP_BAR = 64; // px the sticky top bar (and a little air) covers at the top of the window

interface Props {
  page: Page; // the editor starts from it; later versions are merged in (see `editor/sync.ts`)
  editable: boolean;
  onStatus: (status: SaveStatus | null) => void; // null: no page being edited
  threads: Thread[]; // comments, highlighted on their text
  activeThread: string | null;
  onComment: (anchor: Anchor) => void; // "Comment" on a selection
  canComment: boolean; // whether "Comment" shows on a selection
  onOpenThread: (thread: string) => void; // a click on commented text
  onPlaced: (positions: ReadonlyMap<string, number | null>) => void; // where each thread's text is (null: gone)
  onHeadings: (headings: Heading[]) => void; // the page's headings, for its outline, whenever they change
  onCited: (cited: Cited[]) => void; // the sources it cites, for its references, whenever they change
  onIcon: (icon: string | null) => void; // the page's icon, whenever it changes
  pages: PageLink[]; // every page, for links from the "/" menu
  actions: RefObject<EditorActions | null>; // filled while the editor is open: what the top bar can ask of it
}

/** What the rest of the app can ask of an open page's editor. */
export interface EditorActions {
  scrollTo(pos: number): void; // a heading to the top of the window
  reveal(pos: number): void; // a place in the text to the middle of the window
  topOf(pos: number): number; // how far down the window a position is (px)
  pickIcon(at: DOMRect): void; // the page's icon picker, beside `at`
}

// Files go to Pagefellow; a failure says why.
const uploads: FileUploads = {
  upload: (file, options) => uploadFile(file, options).then((stored) => stored.url),
  failed: (message) => toast.error(`Couldn't add ${message}`), // "chart.png: That isn't an image Pagefellow can show…"
};

/**
 * A page as a live-preview Markdown editor (see `editor/preview.ts`): rendered, with the
 * Markdown showing where the cursor is. Edits save by themselves (`editor/sync.ts`). Code,
 * diagrams and connectors are React views drawn into the editor through portals.
 */
export function PageEditor({
  page,
  editable,
  onStatus,
  threads,
  activeThread,
  onComment,
  canComment,
  onOpenThread,
  onPlaced,
  onHeadings,
  onCited,
  onIcon,
  pages,
  actions,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [portals] = useState(() => new Portals());
  const blocks = useSyncExternalStore(portals.subscribe, portals.snapshot);
  const open = useOpenLink(page.path);
  // The editor keeps this object; it always calls the latest props.
  const connectors = useConnectors();
  const { guest } = useMe(); // one who may edit: live blocks aren't theirs to add (Pagefellow refuses them)
  const [tableAt, setTableAt] = useState<{ at: number; rect: DOMRect } | null>(null); // "/table": its size being picked
  const [iconAt, setIconAt] = useState<DOMRect | null>(null); // the icon being picked, beside this
  const sources = useSourcesUi(); // the person's: adding a source from the `[@` menu
  const latest = useLatest({ onComment, canComment, onOpenThread, pages, connectors, guest, path: page.path, sources });
  const [comment] = useState<CommentHandlers>(() => ({
    comment: (anchor) => latest.current.onComment(anchor),
    open: (thread) => latest.current.onOpenThread(thread),
    canStart: () => latest.current.canComment,
  }));
  const view = useRef<EditorView | null>(null);
  const [slash] = useState<SlashHandlers>(() => ({
    pickImages: (at) => {
      const input = Object.assign(document.createElement("input"), { type: "file", accept: "image/*,.json,.html", multiple: true }); // pictures, Plotly figures (fig.write_json), explainers
      input.addEventListener("change", () => view.current && void insertFiles(view.current, Array.from(input.files ?? []), at));
      input.click(); // still inside the key press or click that chose it, so the browser lets it open
    },
    pickFiles: (at) => {
      const input = Object.assign(document.createElement("input"), { type: "file", multiple: true }); // anything
      input.addEventListener(
        "change",
        () => view.current && void insertFiles(view.current, Array.from(input.files ?? []), at, { anyFile: true }),
      );
      input.click();
    },
    pickTableSize: (at) => {
      const box = view.current?.coordsAtPos(at);
      if (box) setTableAt({ at, rect: new DOMRect(box.left, box.top, 0, box.bottom - box.top) });
    },
    pickIcon: (at) => {
      const box = view.current?.coordsAtPos(at);
      if (box) setIconAt(new DOMRect(box.left, box.top, 0, box.bottom - box.top));
    },
    pages: () => latest.current.pages.filter((p) => p.path !== latest.current.path),
    linkTo: (path) => relativeLink(latest.current.path, path),
    connectors: () => (latest.current.guest ? [] : [...latest.current.connectors.values()].map(({ name, title }) => ({ name, title }))),
  }));
  // A pasted URL's name: a hub page's title (linked as pages link to each other), else the web page's.
  const [links] = useState<LinkLookups>(() => ({
    page: (url) => {
      const path = pageOfAddress(url);
      const found = path !== null && latest.current.pages.find((p) => p.path === path);
      return found ? { href: relativeLink(latest.current.path, found.path) + url.hash, title: found.title } : null;
    },
    title: (url) => getLinkTitle(url).then((found) => found.title),
  }));
  const [icon] = useState<IconHandlers>(() => ({ pick: setIconAt }));
  const [cite] = useState<CiteHandlers | null>(() =>
    sources ? { addSource: (typed, onAdded) => latest.current.sources?.addSource({ typed, onAdded }) } : null,
  );
  const { bionicReading } = useSettings();
  const editor = useEditor(host, page, { editable, bionicReading }, portals, open, comment, slash, links, icon, cite);
  useLayoutEffect(() => {
    view.current = editor?.view ?? null; // for the "/" menu's handlers, made before the editor
  }, [editor]);

  // The page's file changed (the app reloaded it): the sync reads it and merges it in.
  useEffect(() => editor?.sync.fileChanged(page.version), [editor, page.version]);
  useEffect(() => editor?.view.dispatch({ effects: editability.reconfigure(editableIf(editable)) }), [editor, editable]);
  useEffect(() => editor?.view.dispatch({ effects: bionic.reconfigure(bionicIf(bionicReading)) }), [editor, bionicReading]);
  useSaveStatus(editor?.sync, onStatus);
  useSaveBeforeLeaving(editor?.sync);
  useLineTargets(editor?.view);
  useHighlights(editor?.view, threads, activeThread, onPlaced);
  useEffect(() => {
    if (!editor) return;
    editor.view.dispatch({ effects: outline.reconfigure(headingsListener(onHeadings)) });
    onHeadings(headingsOf(editor.view.state));
  }, [editor, onHeadings]);
  useEffect(() => {
    if (!editor) return;
    editor.view.dispatch({ effects: citing.reconfigure(citedListener(onCited)) });
    onCited(citedOf(editor.view.state));
  }, [editor, onCited]);
  useEffect(() => {
    if (!editor) return;
    const iconIn = (state: EditorState) => iconOf(state.doc.sliceString(0, 8000)); // front matter is at the top, and short
    editor.view.dispatch({ effects: icons.reconfigure(EditorView.updateListener.of((u) => u.docChanged && onIcon(iconIn(u.state)))) });
    onIcon(iconIn(editor.view.state));
  }, [editor, onIcon]);
  useImperativeHandle<EditorActions | null, EditorActions | null>(
    actions,
    () =>
      editor && {
        scrollTo: (pos) => scrollToTop(editor.view, pos, TOP_BAR),
        reveal: (pos) => editor.view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "center" }) }),
        topOf: (pos) => topOf(editor.view, pos),
        pickIcon: setIconAt,
      },
    [editor],
  );

  return (
    <>
      {/* Typography (`prose`) gives the page its type and colours; block views opt out (`not-prose`). */}
      <div ref={host} className={PAGE_TEXT} />
      {blocks.map((portal) => createPortal(<DrawnView drawn={portal.drawn} />, portal.element, String(portal.id)))}
      {iconAt && editor && (
        <IconPicker
          at={iconAt}
          current={iconOf(editor.view.state.doc.toString())}
          onPick={(icon) => {
            setIconAt(null);
            const change = iconChange(editor.view.state.doc.toString(), icon);
            if (change) editor.view.dispatch({ changes: change, userEvent: "input" });
          }}
          onClose={() => setIconAt(null)}
        />
      )}
      {tableAt && editor && (
        <TableSizePicker
          at={tableAt.rect}
          onPick={(rows, columns) => {
            setTableAt(null);
            insertTable(editor.view, tableAt.at, rows - 1, columns); // the grid counts the header row
          }}
          onClose={() => {
            setTableAt(null);
            editor.view.focus();
          }}
        />
      )}
    </>
  );
}

/** The editor and its sync, made once per page (the parent keys PageEditor by path). */
function useEditor(
  host: RefObject<HTMLDivElement | null>,
  page: Page,
  shown: { editable: boolean; bionicReading: boolean }, // how it starts; changes are reconfigured in
  portals: Portals,
  open: OpenLink,
  comment: CommentHandlers,
  slash: SlashHandlers,
  links: LinkLookups,
  icon: IconHandlers,
  cite: CiteHandlers | null,
) {
  const [editor, setEditor] = useState<{ view: EditorView; sync: PageSync } | null>(null);
  const initial = useRef({ page, shown, open, comment, slash, links, icon, cite });
  useEffect(() => {
    const { page, shown, open, comment, slash, links, icon, cite } = initial.current;
    const { editable } = shown;
    const server = {
      save: (content: string, base: string, init: RequestInit) => savePage(page.path, content, base, init),
      load: () => getPage(page.path),
    };
    let view: EditorView | null = null;
    // Edits this device kept (made offline, or not saved before the tab closed): on top of the version they started from.
    const draft = offline.enabled ? Drafts.get(page.path) : undefined;
    const from = draft ? { ...page, content: draft.base.content, version: draft.base.version } : page;
    const sync = new PageSync(from, server, (changes) => view && applyFromFile(view, changes), draft?.content);
    const stopKeeping = keepUnsaved(page.path, sync);
    // Done with a changed title: once it's saved, the page's address follows it (its old one leads on).
    const onTitleDone = async () => {
      if (await sync.settled()) await followTitle(page.path).catch((error) => toast.error(problemOf(error)));
    };
    view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: sync.text,
        extensions: [
          pageEditor({ portals, open, comment, uploads, slash, links, icon, cite, onTitleDone }),
          syncedWith(sync),
          editability.of(editableIf(editable)),
          bionic.of(bionicIf(shown.bionicReading)),
          outline.of([]),
          icons.of([]),
          citing.of([]),
        ],
      }),
    });
    // Nothing written yet (say, a page just made): ready to write, below the title.
    if (editable && isBlank(sync.text)) {
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      view.focus();
    }
    setEditor({ view, sync });
    return () => {
      sync.close();
      view.destroy();
      void sync.settled().then(stopKeeping); // what's left is saved, or kept on the device
    };
  }, [host, portals]);
  return editor;
}

const KEEP_AFTER_MS = 1000; // of quiet typing

/**
 * Keeps what isn't saved on this device (`offline/drafts.ts`) until it is: so edits made offline
 * outlive the tab. While the page is open its editor saves them itself; once closed (the returned
 * function), the rest is the syncer's.
 */
function keepUnsaved(path: string, sync: PageSync): () => void {
  const editing = Drafts.editing(path);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const keep = () => {
    const unsaved = sync.unsavedNow();
    const before = Drafts.get(path);
    if (!unsaved) return Drafts.remove(path);
    const create = before?.create === true && unsaved.base.version === before.base.version; // not made on Pagefellow yet
    Drafts.put({ path, ...unsaved, create, at: new Date().toISOString() });
  };
  const stop = sync.subscribe(() => {
    clearTimeout(timer);
    timer = setTimeout(keep, KEEP_AFTER_MS);
  });
  return () => {
    clearTimeout(timer);
    keep();
    stop();
    editing();
  };
}

/** Comments' text highlighted in the page: placed when threads arrive, then kept on their text by the editor. */
function useHighlights(
  view: EditorView | undefined,
  threads: Thread[],
  active: string | null,
  onPlaced: (positions: ReadonlyMap<string, number | null>) => void,
) {
  useEffect(() => {
    if (!view) return;
    const text = view.state.doc.toString();
    const positions = new Map<string, number | null>();
    const placed: Placed[] = [];
    for (const thread of threads) {
      if (!thread.anchor) continue; // on the whole page
      let at = resolve(thread.anchor, text);
      // A suggestion is about its text exactly: if that was changed since, it's out of date (shown as gone).
      if (at && thread.suggestion && text.slice(at[0], at[1]) !== thread.suggestion.original) at = null;
      positions.set(thread.id, at && at[0]);
      if (at && !thread.resolved && thread.suggestion) {
        const { original, replacement } = thread.suggestion;
        const { start, end } = sharedEdges(original, replacement); // only what it changes is marked
        placed.push({
          thread: thread.id,
          from: at[0] + start,
          to: at[1] - end,
          replacement: replacement.slice(start, replacement.length - end),
        });
      } else if (at && !thread.resolved) placed.push({ thread: thread.id, from: at[0], to: at[1] });
    }
    view.dispatch({ effects: placeComments.of(placed) });
    onPlaced(positions);
  }, [view, threads, onPlaced]);

  useEffect(() => {
    if (!view) return;
    const at = placedComments(view).find((p) => p.thread === active);
    const scroll = at ? [EditorView.scrollIntoView(at.from, { y: "nearest", yMargin: 96 })] : [];
    view.dispatch({ effects: [activateThread.of(active), ...scroll] });
  }, [view, active]);
}

/** Reports how saving goes (for the top bar), and why Pagefellow refused a save; null once the page closes. */
function useSaveStatus(sync: PageSync | undefined, onStatus: (status: SaveStatus | null) => void) {
  const status = useSyncExternalStore(
    useCallback((onChange: () => void) => sync?.subscribe(onChange) ?? (() => {}), [sync]),
    () => sync?.getStatus() ?? "saved",
  );
  useEffect(() => onStatus(status), [status, onStatus]);
  useEffect(() => {
    if (status === "refused" && sync?.problem) toast.error(sync.problem);
  }, [status, sync]);
  useEffect(() => () => onStatus(null), [onStatus]);
}

/** Closing the tab with edits not yet saved: send them, and let the browser ask to be sure. */
function useSaveBeforeLeaving(sync: PageSync | undefined) {
  useEffect(() => {
    if (!sync) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (sync.getStatus() === "saved") return;
      sync.flush();
      event.preventDefault();
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [sync]);
}

/** `#L12` addresses: to the line, now and whenever the address changes. */
function useLineTargets(view: EditorView | undefined) {
  useEffect(() => {
    if (!view) return;
    const reveal = () => {
      const line = lineOfHash(window.location.hash);
      if (line !== null) showLine(view, line);
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => window.removeEventListener("hashchange", reveal);
  }, [view]);
}

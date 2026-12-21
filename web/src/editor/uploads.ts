import { type EditorState, type Extension, Facet, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType, dropCursor } from "@codemirror/view";
import { isFileSrc } from "@/files/figures";

/**
 * Files into a page: pasted, dropped, or chosen with `/image` or `/file`. Each is uploaded (by the
 * app: `FileUploads`), then its Markdown goes in where it was put, on a line of its own:
 * `![…](/.files/…)` for a picture, a Plotly figure (`fig.write_json`'s file), an explainer, or any
 * other file — a PDF, a video, a sound, text, anything — as Pagefellow finds it is, from what's in it.
 * While it uploads, a note holds the place — a decoration, not text, so autosave never saves it.
 */
export function uploading(): Extension {
  return [pending, pasteAndDrop, dropCursor()];
}

export interface FileUploads {
  upload(file: File, options: { anyFile: boolean }): Promise<string>; // the URL to show it by; without anyFile, only pictures and figures
  failed(message: string): void;
}

export const fileUploads = Facet.define<FileUploads, FileUploads | null>({ combine: (values) => values[0] ?? null });

const pasteAndDrop = EditorView.domEventHandlers({
  paste(event, view) {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (!files.length || !view.state.facet(EditorView.editable)) return false;
    event.preventDefault();
    void insertFiles(view, files, undefined, { anyFile: true });
    return true;
  },
  drop(event, view) {
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.length || !view.state.facet(EditorView.editable)) return false;
    event.preventDefault();
    // Not precise: dropped beside the text (in the margin, below the end), the nearest place still counts.
    void insertFiles(view, files, view.posAtCoords({ x: event.clientX, y: event.clientY }, false), { anyFile: true });
    return true;
  },
});

// ---- The "Uploading…" notes ------------------------------------------------------------------

class UploadingWidget extends WidgetType {
  constructor(readonly label: string) {
    super();
  }
  eq(other: UploadingWidget) {
    return other.label === this.label;
  }
  toDOM() {
    const note = document.createElement("span");
    note.className = "cm-uploading";
    note.setAttribute("role", "status");
    note.textContent = this.label;
    return note;
  }
}

const startUpload = StateEffect.define<{ id: number; at: number; label: string }>({
  map: (v, changes) => ({ ...v, at: changes.mapPos(v.at) }),
});
const endUpload = StateEffect.define<number>();

const pending = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(notes, tr) {
    notes = notes.map(tr.changes); // they stay where they were put as the text around them changes
    for (const effect of tr.effects) {
      if (effect.is(startUpload)) {
        const { id, at, label } = effect.value;
        notes = notes.update({ add: [Decoration.widget({ widget: new UploadingWidget(label), id, side: 1 }).range(at)] });
      }
      if (effect.is(endUpload)) notes = notes.update({ filter: (_, __, note) => note.spec.id !== effect.value });
    }
    return notes;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function placeOf(state: EditorState, id: number): number | null {
  let at: number | null = null;
  state.field(pending).between(0, state.doc.length, (from, _, note) => {
    if (note.spec.id === id) at = from;
  });
  return at;
}

/** `![alt](url)`: how a page or a comment shows a file. */
export const embed = (alt: string, url: string) => `![${alt.replace(/[[\]]/g, "\\$&")}](${url})`;

/** `![alt](url)` to put at `at`, on a line of its own (a new paragraph when there's text around it). */
export function embedMarkdown(state: EditorState, at: number, alt: string, url: string): string {
  const line = state.doc.lineAt(at);
  const before = state.sliceDoc(line.from, at).trim() ? "\n\n" : "";
  const after = state.sliceDoc(at, line.to).trim() ? "\n\n" : "";
  return `${before}${embed(alt, url)}${after}`;
}

/** What an image is called, as words: "loss_curve-2.png" → "loss curve 2" (a figure's "….plotly.json" too). A file
 *  (a PDF, …) keeps its name as it is, "Annual report 2025.pdf": what it's called, and what a download is called. */
export const altOf = (file: File) =>
  file.name
    .replace(/(\.plotly)?\.[^.]+$/i, "")
    .replace(/[-_]+/g, " ")
    .trim() || "image";

/** What a page calls what was put in it: a picture or figure in words, a file by its name. */
export const embedName = (file: File, url: string) => (isFileSrc(url) ? file.name : altOf(file));

let uploads = 0;

/** Uploads the files one by one and puts each in the page (at `at`, else the cursor), in order. Without
 *  `anyFile` (`/image`) only pictures and figures: anything else is refused, and says why. */
export async function insertFiles(view: EditorView, files: File[], at = view.state.selection.main.head, { anyFile = false } = {}) {
  const handlers = view.state.facet(fileUploads);
  if (!handlers || !files.length) return;
  const id = ++uploads;
  const label = files.length === 1 ? `Uploading ${files[0].name}…` : `Uploading ${files.length} files…`;
  view.dispatch({ effects: startUpload.of({ id, at, label }) });
  for (const file of files) {
    let url: string;
    try {
      url = await handlers.upload(file, { anyFile });
    } catch (error) {
      handlers.failed(`${file.name}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const place = placeOf(view.state, id);
    if (place === null) break; // the page closed, or the place is gone
    const insert = embedMarkdown(view.state, place, embedName(file, url), url);
    view.dispatch({ changes: { from: place, insert }, selection: { anchor: place + insert.length }, userEvent: "input.paste" });
  }
  view.dispatch({ effects: endUpload.of(id) });
}

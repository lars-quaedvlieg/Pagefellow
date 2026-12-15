import { EditorView, runScopeHandlers, WidgetType } from "@codemirror/view";
import type { Block } from "@/blocks/block";
import { figureKind, type FigureKind } from "@/files/figures";
import { viewImage } from "@/files/image-viewer";
import type { Column } from "./columns-syntax";
import { drawPage, openLink } from "./context";
import { focusedNow, showNow } from "./interaction";
import { clickFollows } from "./links";
import { editCaption, setImageSize, type Figure } from "./figure";
import type { CitedPart } from "@/lib/citations";
import { renderMath, type Macros } from "./math";
import type { Portals } from "./portals";
import { citationElement, onCitationClicks, type Cites } from "./citation-view";
import { renderTable } from "./table";

/** A click meant for a control inside a widget (a button; a link or picture, if the click follows it), not for editing. */
function isControl(event: MouseEvent, view: EditorView): boolean {
  if (!(event.target instanceof Element)) return false;
  if (event.target.closest("button, input, select, textarea, [role=button], .cm-figure-plot")) return true; // a figure takes its own clicks
  return event.target.closest("a, [data-href], .cm-image img, .cm-figure-chip") !== null && clickFollows(event, view);
}

/** How long a click waits to be the first of a double-click (ms): browsers count up to the system's, often 500. */
const DOUBLE_CLICK = 300;

/**
 * Rendered Markdown that turns back into its source when clicked (in an editable page): the
 * click puts the cursor `revealAt` characters into the source, which then shows instead.
 *
 * One whose text can be selected (`selectable`: a table, code, a diagram, columns) shows its source only
 * for a click that selects nothing, once it isn't the first of a double-click: a drag selects its
 * text, a double-click a word, and copying takes it — the source showing at once would drop it.
 */
abstract class RenderedWidget extends WidgetType {
  protected readonly selectable: boolean = false;

  constructor(readonly revealAt: number) {
    super();
  }

  protected abstract render(view: EditorView): HTMLElement;

  /** Where in its source a click puts the cursor, counted from its start. */
  protected revealFor(_event: MouseEvent): number {
    return this.revealAt;
  }

  /** Shows its source instead, the cursor `at` characters in. */
  protected reveal(view: EditorView, dom: HTMLElement, at: number) {
    view.focus(); // first, and said so: a key pressed now goes into the source, not beside the block
    view.dispatch({ selection: { anchor: view.posAtDOM(dom) + at }, effects: [showNow(), focusedNow(view)] });
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = this.render(view);
    const edits = (event: MouseEvent) => event.button === 0 && view.state.facet(EditorView.editable) && !isControl(event, view);
    const reveal = (at: number) => this.reveal(view, dom, at);
    if (!this.selectable) {
      dom.addEventListener("mousedown", (event) => {
        if (!edits(event)) return;
        event.preventDefault();
        reveal(this.revealFor(event));
      });
      return dom;
    }
    // Pressed, it takes the focus from the editor, which would put its own selection back over the
    // browser's at every update (the page then shows as read, around what's being selected). Before
    // anything inside can cancel the press, as a column's own editor does (no focus moves then).
    dom.tabIndex = -1;
    dom.classList.add("cm-selectable");
    dom.addEventListener(
      "mousedown",
      (event) => {
        if (event.button === 0 && !isControl(event, view)) dom.focus({ preventScroll: true });
      },
      { capture: true },
    );
    let pending: { at: number; timer: ReturnType<typeof setTimeout> } | null = null; // a click waiting to show the source
    const cancel = () => {
      if (pending) clearTimeout(pending.timer);
      pending = null;
    };
    const revealPending = () => {
      const { at } = pending!;
      cancel();
      if (dom.isConnected) reveal(at);
    };
    dom.addEventListener("click", (event) => {
      if (!edits(event) || event.detail > 1 || !window.getSelection()?.isCollapsed) return;
      cancel();
      pending = { at: this.revealFor(event), timer: setTimeout(revealPending, DOUBLE_CLICK) };
      // Any press meanwhile — the second of a double-click, a click elsewhere — and it's not for this.
      window.addEventListener("mousedown", cancel, { capture: true, once: true });
    });
    // A key meanwhile is for the source: it shows now, and the key goes to it (the editor's keys too).
    dom.addEventListener("keydown", (event) => {
      if (!pending) return;
      revealPending();
      if (runScopeHandlers(view, event, "editor")) event.preventDefault();
    });
    return dom;
  }

  ignoreEvent() {
    return true; // events inside are the widget's (buttons, links, selecting text in a diagram)
  }
}

export class MathWidget extends RenderedWidget {
  constructor(
    readonly tex: string,
    readonly display: boolean,
    readonly macros: Macros,
    revealAt: number,
  ) {
    super(revealAt);
  }

  eq(other: MathWidget) {
    return other.tex === this.tex && other.display === this.display && other.macros === this.macros;
  }

  protected render() {
    const element = document.createElement(this.display ? "div" : "span");
    element.className = this.display ? "cm-math-display" : "cm-math";
    renderMath(element, this.tex, this.display, this.macros);
    return element;
  }
}

/** A citation, author–year, each source showing its whole reference on hover (a source that isn't there
 *  shows its key). Clicked, it jumps to the reference, as footnotes do; double-clicked, its Markdown shows
 *  for editing (`onCitationClicks`). */
export class CitationWidget extends RenderedWidget {
  constructor(
    readonly parts: CitedPart[],
    readonly narrative: boolean, // in a sentence: "Sokota et al. (2026)", no brackets
    revealAt: number,
  ) {
    super(revealAt);
  }

  eq(other: CitationWidget) {
    return other.narrative === this.narrative && JSON.stringify(other.parts) === JSON.stringify(this.parts);
  }

  protected render() {
    return citationElement(this.parts, this.narrative);
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = this.render();
    onCitationClicks(
      dom,
      () => view.state.facet(EditorView.editable),
      () => this.reveal(view, dom, this.revealAt),
      () => {
        // Its place in the text, found again as the editor has measured it by then (drawn or not).
        const pos = view.posAtDOM(dom);
        return () => (view.dom.isConnected ? view.documentTop + view.lineBlockAt(Math.min(pos, view.state.doc.length)).top : null);
      },
    );
    return dom;
  }
}

/** A picture from `![alt](src)`: alone on its line it's a block, in running text it's inline. Reading,
 *  a click opens it full size; editing, a click shows its Markdown (to change what it says), and
 *  Ctrl/⌘ + click or the button in a block's corner opens it full size — as links follow. */
export class ImageWidget extends RenderedWidget {
  constructor(
    readonly src: string,
    readonly figure: Figure,
    readonly block: boolean,
    readonly editing: boolean, // its line is being edited: the size and caption buttons show
    revealAt: number,
  ) {
    super(revealAt);
  }

  eq(other: ImageWidget) {
    const [a, b] = [this.figure, other.figure];
    return (
      other.src === this.src &&
      other.block === this.block &&
      other.editing === this.editing &&
      a.alt === b.alt &&
      a.width === b.width &&
      a.height === b.height &&
      a.caption === b.caption
    );
  }

  protected render(view: EditorView) {
    const { alt, width, height, caption } = this.figure;
    const frame = document.createElement(this.block ? "figure" : "span");
    frame.className = this.block ? "cm-image cm-image-block" : "cm-image";
    // A block's picture sits in a box of its size, with the full-size button in its corner.
    const box = this.block ? frame.appendChild(document.createElement("span")) : frame;
    const image = box.appendChild(document.createElement("img"));
    image.src = this.src;
    image.alt = alt;
    image.decoding = "async";
    if (this.block) {
      box.className = "cm-image-box";
      if (width) box.style.width = width;
      if (height) image.style.height = height;
      box.append(this.fullSizeButton());
    } else {
      if (width) image.style.width = width;
      if (height) image.style.height = height;
    }
    if (caption && this.block) frame.appendChild(document.createElement("figcaption")).textContent = caption;
    else if (caption) image.title = caption;
    if (this.block && this.editing && view.state.facet(EditorView.editable)) frame.append(this.tools(view, frame));
    image.addEventListener("load", () => view.requestMeasure()); // its height is known now
    image.addEventListener("error", () => {
      frame.classList.add("cm-image-missing");
      frame.textContent = `Image not found: ${alt || this.src}`;
      view.requestMeasure();
    });
    image.addEventListener("mousedown", (event) => {
      // Editing, Ctrl/⌘ + click opens it: the browser mustn't put the cursor there first.
      if (event.button === 0 && view.state.facet(EditorView.editable) && clickFollows(event, view)) event.preventDefault();
    });
    image.addEventListener("click", (event) => {
      if (clickFollows(event, view)) this.view();
    });
    return frame;
  }

  protected view() {
    viewImage({ src: this.src, alt: this.figure.alt, caption: this.figure.caption });
  }

  /** Editing, where a click on the picture edits it: the way to see it full size (on hover; on touch, while it's edited). */
  private fullSizeButton(): HTMLElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cm-image-full-size";
    button.title = "View full size (or Ctrl/⌘ + click the image)";
    button.setAttribute("aria-label", "View full size");
    button.innerHTML = MAXIMIZE_ICON;
    button.addEventListener("mousedown", (event) => event.preventDefault()); // the cursor stays where it was
    button.addEventListener("click", () => this.view());
    return button;
  }

  /** Buttons that write the size and caption into the Markdown (`|50%`, `"…"`); `sized: false`, only the caption. */
  protected tools(view: EditorView, frame: HTMLElement, { sized = true } = {}): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "cm-image-tools";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Image size and caption");
    const button = (label: string, title: string, pressed: boolean | null, act: () => void) => {
      const element = bar.appendChild(document.createElement("button"));
      element.type = "button";
      element.textContent = label;
      element.title = title;
      if (pressed !== null) element.setAttribute("aria-pressed", String(pressed));
      element.addEventListener("mousedown", (event) => event.preventDefault()); // the cursor stays on the line
      element.addEventListener("click", () => act());
    };
    for (const size of sized ? ["25%", "50%", "75%"] : [])
      button(size, `${size} of the page's width`, this.figure.width === size, () => setImageSize(view, view.posAtDOM(frame), size));
    if (sized)
      button("Full", "As wide as it is (up to the page's width)", this.figure.width === null, () =>
        setImageSize(view, view.posAtDOM(frame), ""),
      );
    button(this.figure.caption ? "Edit caption" : "Add caption", "The text under the image", null, () => {
      editCaption(view, view.posAtDOM(frame));
      view.focus();
    });
    return bar;
  }
}

/**
 * A Plotly figure from `![alt|50%](/.files/….plotly.json "caption")`, an explainer (`….html`, run
 * in a sandboxed frame), or a file (`/file`: a PDF's pages, a video, a sound, text, or a card to
 * download it): a block like a picture (its size, caption, full size), drawn by React into a
 * portal. Clicks on the figure are the figure's (hover, zoom, legend, 3D, maps; an explainer's
 * buttons; a PDF's scrolling and text), so editing, its toolbar has a button that shows its
 * Markdown, as a click on its caption does. In running text it's a chip that opens it full size.
 */
export class FigureWidget extends ImageWidget {
  constructor(
    src: string,
    figure: Figure,
    block: boolean,
    editing: boolean,
    revealAt: number,
    readonly portals: Portals,
  ) {
    super(src, figure, block, editing, revealAt);
  }

  eq(other: FigureWidget) {
    return super.eq(other) && other.portals === this.portals;
  }

  protected render(view: EditorView) {
    const { alt, width, height, caption } = this.figure;
    if (!this.block) return this.chip(view);
    const frame = document.createElement("figure");
    frame.className = "cm-image cm-image-block cm-figure";
    const plot = frame.appendChild(document.createElement("div"));
    plot.className = "cm-figure-plot";
    if (width) plot.style.width = width;
    const editable = view.state.facet(EditorView.editable);
    const edit = () => {
      view.dispatch({ selection: { anchor: view.posAtDOM(frame) + this.revealAt }, effects: showNow() });
      view.focus();
    };
    const actions = { fullSize: () => this.view(), edit: editable && !this.editing ? edit : undefined };
    this.portals.open(plot, { figure: { src: this.src, alt, height, actions } });
    if (caption) frame.appendChild(document.createElement("figcaption")).textContent = caption;
    const kind = figureKind(this.src);
    if (this.editing && editable) frame.append(this.tools(view, frame, { sized: kind !== "audio" && kind !== "file" }));
    return frame;
  }

  /** In running text: its name, opening it full size (reading, a click; editing, as links follow). */
  private chip(view: EditorView): HTMLElement {
    const chip = document.createElement("span");
    chip.className = "cm-image cm-figure-chip";
    const { icon, name, open } = CHIPS[figureKind(this.src) ?? "plotly"];
    chip.title = this.figure.caption ?? open;
    chip.innerHTML = icon;
    chip.append(this.figure.alt || name);
    chip.addEventListener("mousedown", (event) => {
      if (event.button === 0 && view.state.facet(EditorView.editable) && clickFollows(event, view)) event.preventDefault();
    });
    chip.addEventListener("click", (event) => {
      if (clickFollows(event, view)) this.view();
    });
    return chip;
  }

  destroy(dom: HTMLElement) {
    const plot = dom.querySelector<HTMLElement>(".cm-figure-plot");
    if (plot) this.portals.close(plot);
  }
}

export class TableWidget extends RenderedWidget {
  protected readonly selectable = true;

  constructor(
    readonly source: string,
    readonly macros: Macros,
    readonly library: Cites, // for citations in its cells
  ) {
    super(0);
  }

  eq(other: TableWidget) {
    return other.source === this.source && other.macros === this.macros && other.library === this.library;
  }

  protected render(view: EditorView) {
    const wrapper = document.createElement("div");
    wrapper.className = "cm-table";
    wrapper.append(renderTable(this.source, this.macros, this.library));
    wrapper.addEventListener("load", () => view.requestMeasure(), true); // a picture in a cell: its height is known now
    wrapper.addEventListener("click", (event) => {
      const image = event.target instanceof HTMLImageElement && event.target;
      if (image && clickFollows(event, view)) {
        event.preventDefault(); // (in a link too: the picture, not where it leads)
        viewImage({ src: image.getAttribute("src")!, alt: image.alt, caption: image.title || null });
        return;
      }
      const link = event.target instanceof Element && event.target.closest("a");
      if (!link) return;
      event.preventDefault(); // never the browser's own navigation (a full page load)
      if (clickFollows(event, view)) {
        const newTab = !view.state.facet(EditorView.editable) && (event.ctrlKey || event.metaKey);
        view.state.facet(openLink)(link.getAttribute("href")!, { newTab });
      }
    });
    return wrapper;
  }
}

/** A fence drawn by React (code, a diagram, a connector): the element is a portal. */
export class BlockWidget extends RenderedWidget {
  protected readonly selectable = true;

  constructor(
    readonly block: Block,
    readonly portals: Portals,
    revealAt: number,
  ) {
    super(revealAt);
  }

  eq(other: BlockWidget) {
    const [a, b] = [this.block, other.block];
    return a.info === b.info && a.source === b.source && a.number === b.number && a.macros === b.macros && other.portals === this.portals;
  }

  protected render() {
    const element = document.createElement("div");
    element.className = "cm-block";
    this.portals.open(element, { block: this.block });
    return element;
  }

  destroy(element: HTMLElement) {
    this.portals.close(element);
  }
}

export class BulletWidget extends WidgetType {
  eq() {
    return true;
  }

  toDOM() {
    const bullet = document.createElement("span");
    bullet.className = "cm-list-slot cm-bullet";
    bullet.textContent = "•";
    return bullet;
  }
}

/** A task list's `[ ]` / `[x]` as a checkbox; ticking it edits the Markdown. */
export class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }

  eq(other: CheckboxWidget) {
    return other.checked === this.checked;
  }

  toDOM(view: EditorView) {
    const slot = document.createElement("span");
    slot.className = "cm-list-slot";
    const box = slot.appendChild(document.createElement("input"));
    box.type = "checkbox";
    box.className = "cm-task";
    box.checked = this.checked;
    box.setAttribute("aria-label", this.checked ? "Done" : "Not done");
    box.addEventListener("mousedown", (event) => event.preventDefault()); // keep the cursor where it is
    box.addEventListener("click", (event) => {
      event.preventDefault();
      // The widget stands for `- [ ] ` (or `[ ]` in a numbered list): the mark is the character after `[`.
      const from = view.posAtDOM(slot);
      const at = view.state.sliceDoc(from, from + 6).indexOf("[") + from + 1;
      view.dispatch({ changes: { from: at, to: at + 1, insert: this.checked ? " " : "x" } });
    });
    return slot;
  }

  ignoreEvent() {
    return true;
  }
}

const drawn = new WeakMap<HTMLElement, { destroy(): void }[]>(); // a columns widget's pages, to destroy with it

/**
 * Columns side by side (`columns-syntax.ts`), each drawn as a read-only page of its own — so math,
 * images, tables and live blocks look as they do anywhere. A click in a column edits its Markdown.
 */
export class ColumnsWidget extends RenderedWidget {
  protected readonly selectable = true;

  constructor(readonly columns: Column[]) {
    super(columns[0]?.offset ?? 0);
  }

  protected revealFor(event: MouseEvent): number {
    const column = event.target instanceof Element ? event.target.closest(".cm-column") : null;
    const index = column ? Array.prototype.indexOf.call(column.parentElement!.children, column) : -1;
    return this.columns[index]?.offset ?? this.revealAt;
  }

  eq(other: ColumnsWidget) {
    return JSON.stringify(other.columns) === JSON.stringify(this.columns);
  }

  protected render(view: EditorView) {
    const frame = document.createElement("div");
    frame.className = "cm-columns";
    frame.style.gridTemplateColumns = this.columns.map((column) => column.width ?? "minmax(0, 1fr)").join(" ");
    const draw = view.state.facet(drawPage);
    const pages: { destroy(): void }[] = [];
    for (const column of this.columns) {
      const element = frame.appendChild(document.createElement("div"));
      element.className = "cm-column";
      if (draw) pages.push(draw(element, column.markdown, view)); // a click in it edits its Markdown: `revealFor`
    }
    drawn.set(frame, pages);
    return frame;
  }

  destroy(dom: HTMLElement) {
    for (const page of drawn.get(dom) ?? []) page.destroy();
  }
}

// Lucide's "maximize-2" (ISC), drawn as plain SVG: widgets are DOM, not React.
const MAXIMIZE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M15 3h6v6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/><path d="M9 21H3v-6"/></svg>';

// Lucide's "chart-column" (ISC), drawn as plain SVG: widgets are DOM, not React.
const CHART_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/></svg>';
// Lucide's "app-window" (ISC), for an explainer.
const EXPLAINER_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M10 4v4"/><path d="M2 8h20"/><path d="M6 4v4"/></svg>';

// Lucide's "file-text", "film", "music" and "paperclip" (ISC), for files.
const svg = (inner: string) =>
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  `${inner}</svg>`;
const DOCUMENT_ICON = svg(
  '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/>' +
    '<path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
);
const VIDEO_ICON = svg(
  '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 3v18"/><path d="M3 7.5h4"/><path d="M3 12h18"/>' +
    '<path d="M3 16.5h4"/><path d="M17 3v18"/><path d="M17 7.5h4"/><path d="M17 16.5h4"/>',
);
const AUDIO_ICON = svg('<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>');
const FILE_ICON = svg(
  '<path d="m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551"/>',
);

/** A figure or file in running text: its icon, what it's called without a name, and what a click does. */
const CHIPS: Record<FigureKind, { icon: string; name: string; open: string }> = {
  plotly: { icon: CHART_ICON, name: "Figure", open: "View the figure" },
  explainer: { icon: EXPLAINER_ICON, name: "Explainer", open: "View the explainer" },
  pdf: { icon: DOCUMENT_ICON, name: "PDF", open: "Read the PDF" },
  video: { icon: VIDEO_ICON, name: "Video", open: "Watch the video" },
  audio: { icon: AUDIO_ICON, name: "Sound", open: "Listen" },
  file: { icon: FILE_ICON, name: "File", open: "Open the file" },
};

// Lucide's "lock" (ISC), drawn as plain SVG: widgets are DOM, not React.
const LOCK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';

/** A page's front matter, as a row of its properties; `locked: true` as "Locked for agents". */
export class PropertiesWidget extends RenderedWidget {
  constructor(
    readonly properties: [string, string][],
    revealAt: number,
  ) {
    super(revealAt);
  }

  eq(other: PropertiesWidget) {
    return JSON.stringify(other.properties) === JSON.stringify(this.properties);
  }

  protected render() {
    const row = document.createElement("div");
    row.className = "cm-properties";
    row.setAttribute("aria-label", "Page properties");
    for (const [key, value] of this.properties) {
      const chip = row.appendChild(document.createElement("span"));
      if (key === "locked" && value === "true") {
        chip.className = "cm-property cm-property-locked";
        chip.title = "Agents can read this page but not change it";
        chip.innerHTML = LOCK_ICON;
        chip.append("Locked for agents");
      } else {
        chip.className = "cm-property";
        chip.append(Object.assign(document.createElement("span"), { className: "cm-property-key", textContent: key }), value);
      }
    }
    return row;
  }
}

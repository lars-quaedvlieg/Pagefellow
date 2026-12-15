import { isFigureSrc } from "@/files/figures";
import { readProperties } from "@/lib/front-matter";
import type { EditorState, Range, SelectionRange } from "@codemirror/state";
import { Decoration, type DecorationSet } from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import { captioned } from "@/blocks/algorithm";
import { libraryOf } from "./citations";
import { citedParts } from "./citation-view";
import { columnsOf } from "./columns-syntax";
import { figureOf } from "./figure";
import { fenceContent, fenceInfo, fenceLanguage, mathTex, type Source } from "./markdown";
import { safeHref } from "@/lib/safe-href";
import type { Macros } from "./math";
import type { Portals } from "./portals";
import {
  BlockWidget,
  BulletWidget,
  CheckboxWidget,
  CitationWidget,
  ColumnsWidget,
  FigureWidget,
  ImageWidget,
  MathWidget,
  PropertiesWidget,
  TableWidget,
} from "./widgets";

/**
 * How each kind of Markdown shows on the page: one rule per syntax node. A rule renders its
 * node — hides marks, draws a widget, styles lines — unless a cursor is in it; then the
 * Markdown stays, for editing. Inline syntax shows while a cursor touches it, line syntax
 * (`## `, `> `) while a cursor is on its line, and blocks while a cursor is anywhere inside.
 */
export function decorate(
  state: EditorState,
  tree: Tree,
  cursors: readonly SelectionRange[],
  macros: Macros,
  portals: Portals,
): DecorationSet {
  const page = new Decorator(state, cursors, macros, portals);
  tree.iterate({ enter: (ref) => RULES[ref.name]?.(ref.node, page) });
  return Decoration.set(page.decorations, true);
}

/** Collects one page's decorations, with what the rules ask about it. */
class Decorator {
  readonly decorations: Range<Decoration>[] = [];
  readonly text: Source;
  private algorithms = 0; // the captioned ```algorithm fences so far: the rules see them in page order

  constructor(
    readonly state: EditorState,
    private readonly cursors: readonly SelectionRange[],
    readonly macros: Macros,
    readonly portals: Portals,
  ) {
    this.text = (from, to) => state.sliceDoc(from, to);
  }

  /** The sources citations name (none in an editor without them). */
  get library() {
    return libraryOf(this.state) ?? NO_LIBRARY;
  }

  /** Whether a cursor (or a selection) touches [from, to]. */
  touches(from: number, to: number): boolean {
    return this.cursors.some((range) => range.from <= to && range.to >= from);
  }

  /** The whole lines `node` is on. */
  lines(node: { from: number; to: number }) {
    return { from: this.state.doc.lineAt(node.from).from, to: this.state.doc.lineAt(node.to).to };
  }

  onLinesOf(node: { from: number; to: number }): boolean {
    const lines = this.lines(node);
    return this.touches(lines.from, lines.to);
  }

  add(decoration: Decoration, from: number, to = from) {
    this.decorations.push(decoration.range(from, to));
  }

  hide(from: number, to: number) {
    if (from < to) this.add(hidden, from, to);
  }

  /** `decoration` (a line decoration) on every line in [from, to]. */
  eachLine(from: number, to: number, decoration: Decoration) {
    for (let pos = from; pos <= to;) {
      const line = this.state.doc.lineAt(pos);
      this.add(decoration, line.from);
      pos = line.to + 1;
    }
  }

  /** The next algorithm's number, for one with a caption (as LaTeX numbers them); none for one without. */
  algorithmNumber(source: string): number | undefined {
    return captioned(source) ? ++this.algorithms : undefined;
  }

  /** The end of a marker, with the space after it (`- `, `> `). */
  withSpace(to: number): number {
    return this.text(to, to + 1) === " " ? to + 1 : to;
  }
}

/** A rule decorates its node; returning false skips the node's children. */
type Rule = (node: SyntaxNode, page: Decorator) => void | false;

const hidden = Decoration.replace({});
const bullet = Decoration.replace({ widget: new BulletWidget() });
const listSlot = Decoration.mark({ class: "cm-list-slot" }); // a marker while it shows: as wide as the bullet
const inlineCodeStyle = Decoration.mark({ class: "cm-inline-code" });
const sourceLine = Decoration.line({ class: "cm-source-line" });
const quoteLine = Decoration.line({ class: "cm-quote" });
const ruleLine = Decoration.line({ class: "cm-rule" });
// Lines and spans aren't headings and links to screen readers (or tests): roles say what they are.
const headingLines = [1, 2, 3, 4, 5, 6].map((level) =>
  Decoration.line({ class: `cm-heading cm-h${level}`, attributes: { role: "heading", "aria-level": String(level) } }),
);
const linkTo = (href: string) => Decoration.mark({ class: "cm-link", attributes: { role: "link", "data-href": href } });

// ---- Inline -------------------------------------------------------------------------------

const heading: Rule = (node, page) => {
  const level = Number(node.name.at(-1));
  page.add(headingLines[level - 1], page.state.doc.lineAt(node.from).from);
  if (!node.name.startsWith("ATX") || page.onLinesOf(node)) return;
  for (const mark of node.getChildren("HeaderMark")) {
    // `## ` before the text, and an optional closing ` ##`
    if (mark.from === node.from) page.hide(mark.from, Math.min(mark.to + 1, node.to));
    else page.hide(mark.from - 1, mark.to);
  }
};

/** `**bold**`, `_em_`, `~~struck~~`: their marks. */
const emphasis: Rule = (node, page) => {
  if (page.touches(node.from, node.to)) return;
  for (let child = node.firstChild; child; child = child.nextSibling) if (child.name.endsWith("Mark")) page.hide(child.from, child.to);
};

const inlineCode: Rule = (node, page) => {
  page.add(inlineCodeStyle, node.from, node.to);
  if (!page.touches(node.from, node.to)) for (const mark of node.getChildren("CodeMark")) page.hide(mark.from, mark.to);
  return false;
};

/** `\$` shows as `$`. */
const escape: Rule = (node, page) => {
  if (!page.touches(node.from, node.to)) page.hide(node.from, node.from + 1);
  return false;
};

/** `[text](url)` shows as its text, which follows the link when clicked. */
const link: Rule = (node, page) => {
  const [open, close] = node.getChildren("LinkMark");
  if (!close || page.touches(node.from, node.to)) return;
  page.hide(node.from, open.to);
  page.hide(close.from, node.to);
  const url = node.getChild("URL");
  const href = url && safeHref(page.text(url.from, url.to));
  if (href) page.add(linkTo(href), open.to, close.from);
};

const PART_OF_LINK = new Set(["Link", "Image", "Autolink", "LinkReference"]);

/** `<https://…>` and bare URLs: clickable; the brackets hide. */
const url: Rule = (node, page) => {
  if (node.name === "URL" && PART_OF_LINK.has(node.parent!.name)) return; // the link handles it
  const url = node.name === "URL" ? node : node.getChild("URL");
  const href = url && safeHref(page.text(url.from, url.to));
  if (url && href) page.add(linkTo(href), url.from, url.to);
  if (node.name === "Autolink" && !page.touches(node.from, node.to)) {
    page.hide(node.from, node.from + 1);
    page.hide(node.to - 1, node.to);
  }
  return false;
};

/**
 * `![alt|50%](src "caption")`: the picture, at its size, with its caption (`figure.ts`). Alone on its
 * line it's a block (its Markdown may wrap onto the next lines, as text copied from a terminal does),
 * and while that line is edited the picture shows below its Markdown, with buttons for its size and
 * caption; in running text it's inline, its Markdown while a cursor touches it.
 */
const image: Rule = (node, page) => {
  const url = node.getChild("URL");
  const src = url && safeHref(page.text(url.from, url.to));
  if (!src) return false;
  const figure = figureOf(page.state, node);
  const lines = page.lines(node);
  const shown = (block: boolean, editing: boolean, revealAt: number) =>
    isFigureSrc(src)
      ? new FigureWidget(src, figure, block, editing, revealAt, page.portals) // a Plotly figure or an explainer, drawn by React
      : new ImageWidget(src, figure, block, editing, revealAt);
  if (page.text(lines.from, lines.to).trim() !== page.text(node.from, node.to)) {
    if (!page.touches(node.from, node.to)) page.add(Decoration.replace({ widget: shown(false, false, 2) }), node.from, node.to);
    return false;
  }
  const editing = page.onLinesOf(node);
  const widget = shown(true, editing, node.from - lines.from + 2);
  if (!editing) page.add(Decoration.replace({ widget, block: true }), lines.from, lines.to);
  else page.add(Decoration.widget({ widget, block: true, side: 1 }), lines.to);
  return false;
};

const NO_LIBRARY = { sources: new Map(), labels: new Map(), cited: {}, loaded: false };

/** `[@key]` as (Sokota et al., 2026), `[@a; @b]` as (…; …), a key no source has as itself; `@key` in a
 *  sentence as Sokota et al. (2026) if a source has that key, else it's text (`@agent`). */
const citation: Rule = (node, page) => {
  if (page.touches(node.from, node.to)) return false;
  const cited = citedParts(node, page.text, page.library);
  if (cited) page.add(Decoration.replace({ widget: new CitationWidget(cited.parts, cited.narrative, 1) }), node.from, node.to);
  return false;
};

const inlineMath: Rule = (node, page) => {
  if (!page.touches(node.from, node.to)) {
    const widget = new MathWidget(mathTex(page.text, node), false, page.macros, node.firstChild!.to - node.from);
    page.add(Decoration.replace({ widget }), node.from, node.to);
  }
  return false;
};

// ---- Blocks: a widget, or their Markdown (as code) while a cursor is inside -----------------

function block(node: SyntaxNode, page: Decorator, widget: () => Decoration) {
  const lines = page.lines(node);
  if (page.touches(lines.from, lines.to)) page.eachLine(lines.from, lines.to, sourceLine);
  else page.add(widget(), lines.from, lines.to);
}

/** Where a click on a block puts the cursor: the start of its second line, if it has one. */
function revealAt(node: SyntaxNode, page: Decorator, openLength: number): number {
  const first = page.state.doc.lineAt(node.from);
  return first.to < node.to ? first.to + 1 - node.from : openLength;
}

/** Display math; while it's edited, the formula is drawn live below its TeX. */
function mathBlock(node: SyntaxNode, page: Decorator, tex: string, at: number) {
  const lines = page.lines(node);
  const widget = new MathWidget(tex, true, page.macros, at);
  if (!page.touches(lines.from, lines.to)) return page.add(Decoration.replace({ widget, block: true }), lines.from, lines.to);
  page.eachLine(lines.from, lines.to, sourceLine);
  page.add(Decoration.widget({ widget, block: true, side: 1 }), lines.to);
}

const displayMath: Rule = (node, page) => {
  mathBlock(node, page, mathTex(page.text, node), revealAt(node, page, node.firstChild!.to - node.from));
  return false;
};

/** ```math is display math; any other fence is drawn by its React view (code, diagram, connector). */
const fencedCode: Rule = (node, page) => {
  const lang = fenceLanguage(page.text, node);
  const source = fenceContent(page.text, node);
  const at = revealAt(node, page, page.state.doc.lineAt(node.from).to - node.from);
  if (lang === "math") return void mathBlock(node, page, source, at);
  const info = fenceInfo(page.text, node);
  // An algorithm also gets its number, and the page's macros for its math.
  const extra = lang === "algorithm" ? { number: page.algorithmNumber(source), macros: page.macros } : {};
  block(node, page, () => Decoration.replace({ widget: new BlockWidget({ lang, info, source, ...extra }, page.portals, at), block: true }));
  return false;
};

/**
 * Front matter: its properties in a row (but the icon, which shows before the title: `title-icon.ts`;
 * nothing at all if that's all there is); its YAML while a cursor is inside, or while it isn't closed yet.
 */
const frontMatter: Rule = (node, page) => {
  const marks = node.getChildren("FrontMatterMark");
  const lines = page.lines(node);
  if (marks.length < 2) return void page.eachLine(lines.from, lines.to, sourceLine);
  const properties = readProperties(page.text(marks[0].to, marks[1].from)).filter(([key]) => key !== "icon");
  const row = () => new PropertiesWidget(properties, revealAt(node, page, 3));
  block(node, page, () => Decoration.replace(properties.length ? { widget: row(), block: true } : { block: true }));
  return false;
};

const table: Rule = (node, page) => {
  const lines = page.lines(node);
  block(node, page, () =>
    Decoration.replace({ widget: new TableWidget(page.text(lines.from, lines.to), page.macros, page.library), block: true }),
  );
  return false;
};

const columnsLine = Decoration.line({ class: "cm-columns-source" });
const columnsFence = Decoration.line({ class: "cm-columns-source cm-columns-fence" });

/** Columns side by side; while a cursor is inside, their Markdown (the `:::` lines quieter). Never closed: left as it is. */
const columns: Rule = (node, page) => {
  const parts = columnsOf(page.text(node.from, node.to));
  const lines = page.lines(node);
  if (!parts) return false;
  if (!page.touches(lines.from, lines.to)) {
    page.add(Decoration.replace({ widget: new ColumnsWidget(parts), block: true }), lines.from, lines.to);
    return false;
  }
  const fences = new Set(node.getChildren("ColumnsMark").map((mark) => page.state.doc.lineAt(mark.from).from));
  for (let pos = lines.from; pos <= lines.to;) {
    const line = page.state.doc.lineAt(pos);
    page.add(fences.has(line.from) ? columnsFence : columnsLine, line.from);
    pos = line.to + 1;
  }
  return false;
};

const blockquote: Rule = (node, page) => page.eachLine(node.from, node.to, quoteLine);

const quoteMark: Rule = (node, page) => {
  if (!page.onLinesOf(node)) page.hide(node.from, page.withSpace(node.to));
};

const horizontalRule: Rule = (node, page) => {
  const middle = (node.from + node.to) / 2; // `**‸**`: bold about to be typed (Ctrl+B), no rule yet
  if (/^(\*\*)+$/.test(page.text(node.from, node.to)) && page.touches(middle, middle)) return;
  page.add(ruleLine, page.state.doc.lineAt(node.from).from);
  if (!page.onLinesOf(node)) page.hide(node.from, node.to);
};

// ---- Lists: a hanging indent per level; markers sit in a slot of fixed width ----------------

/** How deep a list item is nested: 0 at the top level. */
function depthOf(item: SyntaxNode): number {
  let depth = 0;
  for (let parent = item.parent; parent; parent = parent.parent) if (parent.name === "ListItem") depth++;
  return depth;
}

/** A list line indented to `depth`; its own leading spaces hide (the indent shows them). */
function listLine(page: Decorator, line: { from: number; text: string }, depth: number, kind: string) {
  page.add(Decoration.line({ class: kind, attributes: { style: `--depth: ${depth}` } }), line.from);
  page.hide(line.from, line.from + /^\s*/.exec(line.text)![0].length);
}

const listItem: Rule = (node, page) => {
  const depth = depthOf(node);
  const first = page.state.doc.lineAt(node.from);
  // A done task's text is quieter (its ticked box says it's done); a numbered task has two slots,
  // number and box, and its wrapped lines line up after both.
  const marker = node.getChild("Task")?.getChild("TaskMarker");
  const kinds = [marker && isDone(page, marker) && "cm-task-done", marker && isOrdered(node) && "cm-numbered-task"].filter(Boolean);
  const kind = (line: string) => [line, ...kinds].join(" ");
  listLine(page, first, depth, kind("cm-list-item"));
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name !== "Paragraph" && child.name !== "Task") continue; // nested lists indent themselves
    for (let pos = Math.max(child.from, first.to + 1); pos <= child.to;) {
      const line = page.state.doc.lineAt(pos);
      listLine(page, line, depth, kind("cm-list-more"));
      pos = line.to + 1;
    }
  }
};

const isOrdered = (item: SyntaxNode) => item.parent!.name === "OrderedList";

const isDone = (page: Decorator, marker: SyntaxNode) => /x/i.test(page.text(marker.from, marker.to));

const checkbox = (page: Decorator, marker: SyntaxNode, from: number, to: number) =>
  page.add(Decoration.replace({ widget: new CheckboxWidget(isDone(page, marker)) }), from, to);

/** `- ` becomes a bullet, `- [ ] ` a checkbox; numbers stay. */
const listMark: Rule = (node, page) => {
  const item = node.parent!;
  const task = item.getChild("Task")?.getChild("TaskMarker");
  const ordered = isOrdered(item);
  const marker = { from: node.from, to: page.withSpace(task && !ordered ? task.to : node.to) };
  if (ordered || page.touches(marker.from, marker.to)) page.add(listSlot, marker.from, marker.to);
  else if (task) checkbox(page, task, marker.from, marker.to);
  else page.add(bullet, marker.from, marker.to);
};

/** A task in a numbered list (in a bulleted one, the list mark draws it); the box takes the space after it, as a bullet's does. */
const taskMarker: Rule = (node, page) => {
  const to = page.withSpace(node.to);
  if (isOrdered(node.parent!.parent!) && !page.touches(node.from, to)) checkbox(page, node, node.from, to);
};

const RULES: Record<string, Rule> = {
  ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`ATXHeading${n}`, heading])),
  SetextHeading1: heading,
  SetextHeading2: heading,
  Emphasis: emphasis,
  StrongEmphasis: emphasis,
  Strikethrough: emphasis,
  InlineCode: inlineCode,
  Escape: escape,
  Link: link,
  Image: image,
  Autolink: url,
  URL: url,
  InlineMath: inlineMath,
  Citation: citation,
  NarrativeCitation: citation,
  DisplayMath: displayMath,
  FencedCode: fencedCode,
  FrontMatter: frontMatter,
  Table: table,
  Columns: columns,
  Blockquote: blockquote,
  QuoteMark: quoteMark,
  HorizontalRule: horizontalRule,
  ListItem: listItem,
  ListMark: listMark,
  TaskMarker: taskMarker,
};

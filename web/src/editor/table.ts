import type { SyntaxNode, Tree } from "@lezer/common";
import { markdownParser, mathTex, type Source } from "./markdown";
import { safeHref } from "@/lib/safe-href";
import { isFigureSrc } from "@/files/figures";
import { citationElement, citedParts, onCitationClicks, type Cites } from "./citation-view";
import { sizeOf, titleText } from "./figure";
import { renderMath, type Macros } from "./math";

/**
 * A GitHub-style table's Markdown as an HTML table. The source is parsed on its own (with the
 * page's parser), and cells are built from the syntax tree as DOM nodes — text is never parsed
 * as HTML, so a page can't inject markup through a table.
 */
export function renderTable(source: string, macros: Macros, library: Cites): HTMLElement {
  const page: Drawing = { macros, library };
  const text: Source = (from, to) => source.slice(from, to);
  const table = document.createElement("table");
  const node = firstNode(markdownParser.parse(source), "Table"); // a table in a quote or list is still one
  if (!node) return table;
  const columns = alignments(text, node);
  const head = table.createTHead();
  const body = table.createTBody();
  for (let row = node.firstChild; row; row = row.nextSibling) {
    if (row.name !== "TableHeader" && row.name !== "TableRow") continue;
    const tr = (row.name === "TableHeader" ? head : body).insertRow();
    const cells = cellsByColumn(row, columns.length);
    columns.forEach((align, i) => {
      const cell = tr.appendChild(document.createElement(row.name === "TableHeader" ? "th" : "td"));
      if (align) cell.style.textAlign = align;
      if (cells[i]) renderInline(cell, text, cells[i], page);
    });
  }
  return table;
}

/**
 * A table row's cells by column. The parser leaves empty cells out (`| | A |` has one TableCell),
 * so a cell's column comes from the pipes before it, not from its place among the cells.
 */
export function cellsByColumn(row: SyntaxNode, columns: number): (SyntaxNode | null)[] {
  const byColumn: (SyntaxNode | null)[] = Array(columns).fill(null);
  const pipes = row.getChildren("TableDelimiter");
  const leading = row.firstChild?.name === "TableDelimiter" ? 1 : 0; // `| a |` vs `a |`
  for (const cell of row.getChildren("TableCell")) {
    const column = pipes.filter((pipe) => pipe.to <= cell.from).length - leading;
    if (column >= 0 && column < columns) byColumn[column] = cell;
  }
  return byColumn;
}

export function firstNode(tree: Tree, name: string): SyntaxNode | null {
  const cursor = tree.cursor();
  do if (cursor.name === name) return cursor.node;
  while (cursor.next());
  return null;
}

/** Each column's alignment, from the delimiter row (`|:--|:-:|--:|`). */
function alignments(text: Source, table: SyntaxNode): ("left" | "center" | "right" | null)[] {
  const delimiter = table.getChild("TableDelimiter");
  if (!delimiter) return [];
  return text(delimiter.from, delimiter.to)
    .split("|")
    .map((cell) => cell.trim())
    .filter(Boolean)
    .map((cell) => {
      const left = cell.startsWith(":");
      const right = cell.endsWith(":");
      return left && right ? "center" : right ? "right" : left ? "left" : null;
    });
}

/** What drawing a cell needs: the page's macros (for math) and its sources (for citations). */
interface Drawing {
  macros: Macros;
  library: Cites;
}

/** Inline Markdown (emphasis, code, links, images, math, citations) from `node`'s children within [from, to]. */
function renderInline(parent: HTMLElement, text: Source, node: SyntaxNode, page: Drawing, from = node.from, to = node.to) {
  let pos = from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.to <= from || child.from >= to) continue;
    parent.append(text(pos, child.from));
    renderNode(parent, text, child, page);
    pos = child.to;
  }
  parent.append(text(pos, to));
}

const WRAPPERS: Record<string, string> = { Emphasis: "em", StrongEmphasis: "strong", Strikethrough: "del" };
const SYNTAX = new Set(["EmphasisMark", "StrikethroughMark", "CodeMark", "LinkMark", "MathMark"]);

function renderNode(parent: HTMLElement, text: Source, node: SyntaxNode, page: Drawing) {
  const add = (tag: string) => parent.appendChild(document.createElement(tag));
  if (SYNTAX.has(node.name)) return;
  if (node.name in WRAPPERS) return renderInline(add(WRAPPERS[node.name]), text, node, page);
  switch (node.name) {
    case "InlineCode": {
      const marks = node.getChildren("CodeMark");
      add("code").textContent = text(marks[0].to, marks[1]?.from ?? node.to);
      return;
    }
    case "InlineMath":
      return renderMath(add("span"), mathTex(text, node), false, page.macros);
    case "Escape":
      return parent.append(text(node.from + 1, node.to));
    case "Link": {
      const [open, close] = node.getChildren("LinkMark");
      const url = node.getChild("URL");
      const link = linkElement(add, url && text(url.from, url.to));
      return renderInline(link, text, node, page, open.to, close?.from ?? node.to);
    }
    case "Image":
      return parent.append(imageElement(text, node));
    case "Autolink":
    case "URL": {
      const url = node.name === "URL" ? node : node.getChild("URL");
      const target = url ? text(url.from, url.to) : "";
      linkElement(add, target).textContent = target;
      return;
    }
    case "Citation":
    case "NarrativeCitation": {
      const cited = citedParts(node, text, page.library);
      if (!cited) return parent.append(text(node.from, node.to));
      const element = citationElement(cited.parts, cited.narrative);
      onCitationClicks(
        element,
        () => false,
        () => {},
      ); // a table's Markdown shows from a click beside it
      return parent.append(element);
    }
    default:
      parent.append(text(node.from, node.to));
  }
}

/**
 * `![alt\|200](src "caption")` in a cell: the picture, at its size if it has one, its caption as its tooltip (a click
 * shows it full size, `TableWidget`). A chart or an explainer is drawn only on a line of its own, and a src that
 * isn't safe never: their alt text instead.
 */
const ESCAPED = /\\([!-/:-@[-`{-~])/g; // Markdown's backslash escapes (ASCII punctuation)

function imageElement(text: Source, node: SyntaxNode): HTMLElement {
  const url = node.getChild("URL");
  const src = url && safeHref(text(url.from, url.to));
  const [open, close] = node.getChildren("LinkMark"); // `![` and `]`
  const written = close ? text(open.to, close.from).replace(/\s+/g, " ") : "";
  const { alt, width, height } = sizeOf(written.replace(ESCAPED, "$1")); // in a table its size is `\|60`: a bare `|` ends the cell
  const title = node.getChild("LinkTitle");
  const caption = title ? titleText(text(title.from, title.to)) : "";
  const frame = document.createElement("span");
  frame.className = "cm-image";
  if (!src || isFigureSrc(src)) {
    frame.textContent = alt || caption;
    return frame;
  }
  const image = frame.appendChild(document.createElement("img"));
  image.src = src;
  image.alt = alt;
  image.decoding = "async";
  if (width) image.style.width = width;
  if (height) image.style.height = height;
  if (caption) image.title = caption;
  image.addEventListener("error", () => {
    frame.classList.add("cm-image-missing");
    frame.textContent = `Image not found: ${alt || src}`;
  });
  return frame;
}

/** A link to `target` if it's safe to follow; otherwise just its text, unlinked. */
function linkElement(add: (tag: string) => HTMLElement, target: string | null): HTMLElement {
  const href = target && safeHref(target);
  if (!href) return add("span");
  const link = add("a");
  link.setAttribute("href", href);
  return link;
}

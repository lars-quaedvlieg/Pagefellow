import { indentLess, indentMore } from "@codemirror/commands";
import { ensureSyntaxTree, indentUnit, syntaxTree } from "@codemirror/language";
import type { ChangeSpec, EditorState, Line, Transaction } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

/**
 * Tab and Shift+Tab, by where the cursor is:
 * - in a list (bullets, numbers, tasks): Tab nests the item under the one above it, Shift+Tab takes
 *   it out a level. What's nested in it moves along, and so does every item a selection covers.
 * - in a table: to the next / previous cell; Tab in the last cell adds a row.
 * - in code: indents, as a code editor does.
 * - anywhere else Tab does nothing (Markdown has no indented paragraphs: four spaces would make the
 *   line code), but it stays in the page. Escape then Tab moves on, as in any CodeMirror editor.
 */
export const tabKey = keymap.of([{ key: "Tab", run: (view) => press(view, 1), shift: (view) => press(view, -1) }]);

type Direction = 1 | -1;

function press(view: EditorView, dir: Direction): boolean {
  const tr = tabIn(view.state, dir);
  if (tr) view.dispatch(tr);
  return true;
}

/** What Tab (1) or Shift+Tab (-1) does to `state`, or null where it does nothing. */
export function tabIn(state: EditorState, dir: Direction): Transaction | null {
  const where = blockAt(state, state.doc.lineAt(state.selection.main.from));
  if (!where) return null;
  if (where.name === "Table") return toCell(state, where, dir);
  if (where.name === "ListItem") return dir > 0 ? nest(state) : unnest(state);
  if (dir < 0) return run(state, indentLess);
  return state.selection.ranges.every((range) => range.empty)
    ? state.update(state.replaceSelection(state.facet(indentUnit)), { scrollIntoView: true, userEvent: "input" })
    : run(state, indentMore);
}

const BLOCKS = new Set(["FencedCode", "CodeBlock", "Table", "ListItem"]);

/** The innermost block on `line` that Tab works in. */
function blockAt(state: EditorState, line: Line): SyntaxNode | null {
  const text = line.from + /^(?:[ \t]*>)*[ \t]*/.exec(line.text)![0].length; // past a quote's `>`s
  const tree = ensureSyntaxTree(state, line.to, 50) ?? syntaxTree(state); // parsed this far, even on a busy machine
  for (let node: SyntaxNode | null = tree.resolveInner(text, 1); node; node = node.parent) if (BLOCKS.has(node.name)) return node;
  return null;
}

function run(state: EditorState, command: typeof indentMore): Transaction | null {
  let tr: Transaction | null = null;
  command({ state, dispatch: (t) => (tr = t) });
  return tr;
}

// Lists. Markdown nests an item by indenting it to where the text of the item above starts.

/** Where a line's own text starts: after a quote's `> `s (lists in quotes indent after them). */
const quoteEnd = (line: Line) => line.from + /^(?:[ \t]*>[ \t]?)*/.exec(line.text)![0].length;

/** The column an item's mark is at. */
function markColumn(state: EditorState, item: SyntaxNode): number {
  const mark = item.getChild("ListMark")!;
  return mark.from - state.doc.lineAt(mark.from).from;
}

/** The column an item's text starts at: what an item nested in it is indented to. */
function textColumn(state: EditorState, item: SyntaxNode): number {
  const mark = item.getChild("ListMark")!;
  const line = state.doc.lineAt(mark.from);
  const after = state.sliceDoc(mark.to, line.to);
  const gap = /^[ \t]*/.exec(after)![0].length;
  // An empty item, or one whose text is code (five spaces or more): its text starts one space in.
  return mark.to - line.from + (gap >= 1 && gap <= 4 && gap < after.length ? gap : 1);
}

/** The items the selection is in, outermost only (an item's nested ones move with it), in order. */
function selectedItems(state: EditorState): SyntaxNode[] {
  const found = new Map<number, SyntaxNode>();
  for (const range of state.selection.ranges) {
    for (let n = state.doc.lineAt(range.from).number; n <= state.doc.lineAt(range.to).number; n++) {
      const block = blockAt(state, state.doc.line(n));
      if (block?.name === "ListItem") found.set(block.from, block);
    }
  }
  const items = [...found.values()].sort((a, b) => a.from - b.from);
  return items.filter((item) => !items.some((other) => other !== item && other.from <= item.from && item.to <= other.to));
}

/** The non-blank lines of `items`. */
function linesOf(state: EditorState, items: SyntaxNode[]): Line[] {
  const lines: Line[] = [];
  for (const item of items) {
    for (let n = state.doc.lineAt(item.from).number; n <= state.doc.lineAt(item.to).number; n++) {
      const line = state.doc.line(n);
      if (line.text.trim()) lines.push(line);
    }
  }
  return lines;
}

function nest(state: EditorState): Transaction | null {
  const items = selectedItems(state);
  let above = items[0].prevSibling;
  while (above && above.name !== "ListItem") above = above.prevSibling;
  if (!above) return null; // the first item: there's nothing to nest it under
  const by = textColumn(state, above) - markColumn(state, items[0]);
  if (by <= 0) return null;
  const changes: ChangeSpec[] = linesOf(state, items).map((line) => ({ from: quoteEnd(line), insert: " ".repeat(by) }));
  return state.update({ changes, userEvent: "input.indent" });
}

function unnest(state: EditorState): Transaction | null {
  const items = selectedItems(state);
  const parent = items[0].parent?.parent;
  if (parent?.name !== "ListItem") return null; // already at the outermost level
  const by = markColumn(state, items[0]) - markColumn(state, parent);
  if (by <= 0) return null;
  const changes: ChangeSpec[] = linesOf(state, items).map((line) => {
    const from = quoteEnd(line);
    const spaces = /^ */.exec(state.sliceDoc(from, line.to))![0].length;
    return { from, to: from + Math.min(by, spaces) };
  });
  return state.update({ changes, userEvent: "delete.dedent" });
}

// Tables.

interface Cell {
  from: number; // after the `|` before it
  to: number; // at the `|` after it
}

/** A table's cells, row by row (the `|---|` row isn't one), including empty ones. */
function cellsOf(table: SyntaxNode): Cell[][] {
  const rows: Cell[][] = [];
  for (let row = table.firstChild; row; row = row.nextSibling) {
    if (row.name !== "TableHeader" && row.name !== "TableRow") continue;
    const pipes = row.getChildren("TableDelimiter").map((pipe) => pipe.from);
    const edges = [row.from - 1, ...pipes, row.to]; // as if there were a `|` just before and after the row
    const cells: Cell[] = [];
    for (let i = 0; i + 1 < edges.length; i++) cells.push({ from: edges[i] + 1, to: edges[i + 1] });
    if (pipes[0] === row.from) cells.shift(); // `| a |`: nothing before the first `|` …
    if (pipes.at(-1) === row.to - 1) cells.pop(); // … or after the last
    rows.push(cells);
  }
  return rows;
}

/** To the next (1) or previous (-1) cell, its text selected to type over; past the last, a new row. */
function toCell(state: EditorState, table: SyntaxNode, dir: Direction): Transaction | null {
  const rows = cellsOf(table);
  const cells = rows.flat();
  const at = state.selection.main.head;
  let i = cells.findIndex((cell) => cell.from <= at && at <= cell.to);
  if (i < 0) i = cells.filter((cell) => cell.to < at).length - 1; // before the row's first `|` or after its last
  if (i < 0 && dir < 0) return null;
  const target = cells[i + dir];
  if (target) return state.update({ selection: cellText(state, target), scrollIntoView: true, userEvent: "select" });
  if (dir < 0) return null;
  const last = state.doc.lineAt(table.to);
  const indent = /^[ \t>]*/.exec(last.text)![0]; // a table in a quote or a list
  const row = `${indent}| ${Array.from({ length: rows[0].length }, () => "  ").join(" | ")} |`;
  const cursor = last.to + 1 + indent.length + 2;
  return state.update({
    changes: { from: last.to, insert: `\n${row}` },
    selection: { anchor: cursor },
    scrollIntoView: true,
    userEvent: "input",
  });
}

/** A cell's text without the spaces around it, or (an empty cell) a cursor a space in. */
function cellText(state: EditorState, cell: Cell) {
  const text = state.sliceDoc(cell.from, cell.to);
  const start = text.length - text.trimStart().length;
  if (!text.trim()) return { anchor: cell.from + Math.min(1, text.length) };
  return { anchor: cell.from + start, head: cell.from + text.trimEnd().length };
}

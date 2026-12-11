import type { BlockContext, Line, MarkdownConfig } from "@lezer/markdown";
import { styleTags, tags } from "@lezer/highlight";

/**
 * Columns, as Pandoc and Quarto write them (fenced divs):
 *
 *     ::: columns
 *     ::: column
 *     Left: any Markdown.
 *     :::
 *     ::: {.column width="40%"}
 *     Right.
 *     :::
 *     :::
 *
 * A `Columns` block runs from its `::: columns` line to the `:::` that closes it (divs inside are
 * counted), each `:::` line a `ColumnsMark`. What's inside isn't parsed here: each column is drawn
 * as a page of its own (`columnsOf` splits them). Never closed, it runs to the end and isn't drawn.
 */

const OPEN_COLUMNS = /^:{3,}\s*(?:columns|\{[^}]*\.columns\b[^}]*\})\s*$/;
const OPEN = /^:{3,}\s*\S/; // any fenced div opening
const CLOSE = /^:{3,}\s*$/;
const COLUMN = /^:{3,}\s*(?:column|\{([^}]*\.column\b[^}]*)\})\s*$/;

function parseColumns(cx: BlockContext, line: Line): boolean {
  if (!OPEN_COLUMNS.test(line.text.slice(line.pos))) return false;
  const start = cx.lineStart + line.pos;
  const marks = [cx.elt("ColumnsMark", start, cx.lineStart + line.text.length)];
  let depth = 0;
  let end = cx.lineStart + line.text.length;
  while (cx.nextLine()) {
    const text = line.text.slice(line.pos);
    const at = cx.lineStart + line.pos;
    end = cx.lineStart + line.text.length;
    if (CLOSE.test(text)) {
      marks.push(cx.elt("ColumnsMark", at, end));
      if (depth-- === 0) {
        cx.nextLine();
        break;
      }
    } else if (OPEN.test(text)) {
      depth++;
      marks.push(cx.elt("ColumnsMark", at, end));
    }
  }
  cx.addElement(cx.elt("Columns", start, end, marks));
  return true;
}

export const columnsSyntax: MarkdownConfig = {
  defineNodes: [{ name: "Columns", block: true }, { name: "ColumnsMark" }],
  props: [styleTags({ ColumnsMark: tags.processingInstruction })],
  parseBlock: [{ name: "Columns", parse: parseColumns, before: "FencedCode" }],
};

export interface Column {
  markdown: string;
  width: string | null; // `width="40%"`, Quarto's way
  offset: number; // where its Markdown starts in the block's text
}

/** The columns in a `Columns` block's text — null if it's never closed (then it isn't drawn). */
export function columnsOf(text: string): Column[] | null {
  const columns: Column[] = [];
  let current: { lines: string[]; width: string | null; offset: number } | null = null;
  let depth = 0; // divs open inside the current column
  let offset = text.indexOf("\n") + 1;
  for (const line of text.split("\n").slice(1)) {
    const next = offset + line.length + 1;
    const trimmed = line.trim();
    if (CLOSE.test(trimmed) && depth === 0) {
      if (!current) return columns; // the block's own close
      columns.push({ markdown: current.lines.join("\n").trim(), width: current.width, offset: current.offset });
      current = null;
    } else if (!current && COLUMN.test(trimmed)) {
      const width = /width\s*=\s*"?([\d.]+%?)"?/.exec(COLUMN.exec(trimmed)![1] ?? "")?.[1] ?? null;
      current = { lines: [], width: width && !width.endsWith("%") ? `${width}%` : width, offset: next };
    } else if (current) {
      if (CLOSE.test(trimmed)) depth--;
      else if (OPEN.test(trimmed)) depth++;
      current.lines.push(line);
    } else if (trimmed) {
      current = { lines: [line], width: null, offset }; // text between columns is a column too
    }
    offset = next;
  }
  return null; // never closed
}

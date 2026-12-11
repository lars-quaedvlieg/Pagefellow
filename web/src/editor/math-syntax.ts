import type { BlockContext, InlineContext, LeafBlock, LeafBlockParser, Line, MarkdownConfig } from "@lezer/markdown";
import { styleTags, tags } from "@lezer/highlight";

/**
 * Math in the Markdown parser: `$…$` and `\(…\)` inline, `$$…$$` and `\[…\]` as blocks.
 * (```math fences are ordinary fenced code; the editor draws them as math.)
 *
 * The `$` rules follow pandoc and markdown-it's TeX plugin, so prices stay prices: an opening `$`
 * isn't followed by a space, a closing one isn't preceded by one or followed by a digit or letter.
 *
 * Trees: `InlineMath` / `DisplayMath`, each with a `MathMark` per delimiter; the TeX is between them.
 */

const DOLLAR = 36;
const BACKSLASH = 92;

const isSpace = (c: number) => c === 32 || c === 9;
const isWordChar = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;

/** Whether the character at `pos` is escaped: an odd number of backslashes right before it. */
function isEscaped(cx: InlineContext, pos: number, from: number): boolean {
  let count = 0;
  for (let p = pos - 1; p >= from && cx.char(p) === BACKSLASH; p--) count++;
  return count % 2 === 1;
}

function dollarMath(cx: InlineContext, next: number, pos: number): number {
  if (next !== DOLLAR) return -1;
  const before = cx.char(pos - 1);
  if (before === DOLLAR || isWordChar(before) || isSpace(cx.char(pos + 1))) return -1;
  for (let close = pos + 1; close < cx.end; close++) {
    if (cx.char(close) !== DOLLAR || isEscaped(cx, close, pos + 1)) continue;
    const prev = cx.char(close - 1);
    const after = cx.char(close + 1);
    if (after !== DOLLAR && !isWordChar(after) && !isSpace(prev)) {
      if (close === pos + 1) return -1; // `$$` is just two dollars
      return mathElement(cx, pos, pos + 1, close, close + 1);
    }
    if (isSpace(prev) && (close + 1 >= cx.end || isSpace(after))) continue; // a lone ` $ ` inside
    return -1;
  }
  return -1;
}

function bracketMath(cx: InlineContext, next: number, pos: number): number {
  if (next !== BACKSLASH || cx.char(pos + 1) !== 40 /* ( */) return -1;
  for (let at = pos + 2; at < cx.end - 1; at++) {
    if (cx.char(at) !== BACKSLASH) continue;
    if (cx.char(at + 1) === 41 /* ) */) return mathElement(cx, pos, pos + 2, at, at + 2);
    at++; // `\\`, `\{`, …: the next character is escaped, whatever it is
  }
  return -1;
}

function mathElement(cx: InlineContext, from: number, openEnd: number, closeFrom: number, to: number): number {
  return cx.addElement(cx.elt("InlineMath", from, to, [cx.elt("MathMark", from, openEnd), cx.elt("MathMark", closeFrom, to)]));
}

/** `$$` or `\[` (and its closing pair) if `text` opens display math; a `$$` with more text after its closing `$$` is inline. */
function displayOpener(text: string): { open: string; close: string } | null {
  if (text.startsWith("\\[")) return { open: "\\[", close: "\\]" };
  if (!text.startsWith("$$")) return null;
  const closing = text.indexOf("$$", 2);
  return closing < 0 || text.slice(closing + 2).trim() === "" ? { open: "$$", close: "$$" } : null;
}

/**
 * Display math is a leaf block, like a paragraph: it ends at its closing line, and lists and quotes
 * around it are handled by the parser. Left unclosed (or cut by a blank line, which TeX doesn't
 * allow in display math either), the lines stay a paragraph.
 */
class DisplayMathParser implements LeafBlockParser {
  private readonly closedOnFirstLine: boolean;

  constructor(
    private readonly delimiters: { open: string; close: string },
    firstLine: string,
  ) {
    const rest = firstLine.trimEnd().slice(delimiters.open.length);
    this.closedOnFirstLine = rest.length >= delimiters.close.length && rest.endsWith(delimiters.close);
  }

  nextLine(cx: BlockContext, line: Line, leaf: LeafBlock): boolean {
    if (this.closedOnFirstLine) return this.finish(cx, leaf); // the next line starts a block of its own
    if (!line.text.trimEnd().endsWith(this.delimiters.close)) return false;
    const closeTo = cx.lineStart + line.text.trimEnd().length;
    cx.nextLine();
    this.add(cx, leaf, closeTo);
    return true;
  }

  finish(cx: BlockContext, leaf: LeafBlock): boolean {
    if (!this.closedOnFirstLine) return false;
    this.add(cx, leaf, leaf.start + leaf.content.trimEnd().length);
    return true;
  }

  private add(cx: BlockContext, leaf: LeafBlock, to: number) {
    const { open, close } = this.delimiters;
    cx.addLeafElement(
      leaf,
      cx.elt("DisplayMath", leaf.start, to, [
        cx.elt("MathMark", leaf.start, leaf.start + open.length),
        cx.elt("MathMark", to - close.length, to),
      ]),
    );
  }
}

export const mathSyntax: MarkdownConfig = {
  defineNodes: [{ name: "DisplayMath", block: true }, { name: "InlineMath" }, { name: "MathMark" }],
  props: [styleTags({ MathMark: tags.processingInstruction })],
  parseInline: [
    { name: "BracketMath", parse: bracketMath, before: "Escape" }, // before `\(` becomes an escaped `(`
    { name: "DollarMath", parse: dollarMath, after: "Escape" }, // after: `\$` is a dollar sign
  ],
  parseBlock: [
    {
      name: "DisplayMath",
      before: "LinkReference",
      leaf: (_, leaf) => {
        const delimiters = displayOpener(leaf.content);
        return delimiters && new DisplayMathParser(delimiters, leaf.content);
      },
      // `$$` on its own line ends a paragraph above it (but not display math it closes).
      endLeaf: (_, line, leaf) =>
        !leaf.parsers.some((p) => p instanceof DisplayMathParser) && displayOpener(line.text.slice(line.pos)) !== null,
    },
  ],
};

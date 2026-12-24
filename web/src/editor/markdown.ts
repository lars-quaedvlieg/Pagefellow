import type { SyntaxNode } from "@lezer/common";
import { styleTags, tags } from "@lezer/highlight";
import { GFM, parser, type MarkdownConfig } from "@lezer/markdown";
import { citationSyntax } from "./citation-syntax";
import { columnsSyntax } from "./columns-syntax";
import { frontMatterSyntax } from "./frontmatter-syntax";
import { mathSyntax } from "./math-syntax";

/** An escaped character (`\@`, `\*`) is ordinary text; coloured as an escape, it'd look like code. */
const plainEscapes: MarkdownConfig = { props: [styleTags({ Escape: tags.content })] };

/** The page's Markdown dialect: CommonMark, GitHub's tables / task lists / autolinks, math, citations, columns, front matter. */
export const markdownExtensions = [GFM, mathSyntax, citationSyntax, columnsSyntax, frontMatterSyntax, plainEscapes];

/** The same parser on its own, for text outside the editor (a table re-read by its widget). */
export const markdownParser = parser.configure(markdownExtensions);

/** Reads document text; the editor's state and a plain string both provide one. */
export type Source = (from: number, to: number) => string;

/** A fenced block's content: the lines between its fences. */
export function fenceContent(text: Source, fence: SyntaxNode): string {
  const code = fence.getChildren("CodeText");
  return code.length ? text(code[0].from, code[code.length - 1].to) : "";
}

/** A fence's info string: ```python title=x → "python title=x". */
export function fenceInfo(text: Source, fence: SyntaxNode): string {
  const info = fence.getChild("CodeInfo");
  return info ? text(info.from, info.to) : "";
}

/** A fence's language, the first word of its info string. */
export const fenceLanguage = (text: Source, fence: SyntaxNode) => fenceInfo(text, fence).split(/\s+/)[0];

/** The TeX of `InlineMath` / `DisplayMath`: what's between its delimiters. */
export function mathTex(text: Source, math: SyntaxNode): string {
  return text(math.firstChild!.to, math.lastChild!.from);
}

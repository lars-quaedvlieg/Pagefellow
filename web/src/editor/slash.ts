import {
  snippet,
  startCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSection,
} from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import { type EditorState, Facet } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { blockInfo, type LiveBlock } from "./fence-config";
import { focusedNow } from "./interaction";

/**
 * The "/" menu: `/` at the start of a line (or after a space) lists what can go in the page — an
 * image, a file (a PDF, a video, …), a table (its size picked on a grid), columns, math, code, an algorithm, headings, lists, a quote, a
 * divider, a live block (its settings shown beside it), a link to another page — narrowed as you type (`/tab`). Built on
 * CodeMirror's autocompletion, so the keys are the usual ones: arrows, Enter, Escape.
 */

/** What the menu asks of the page around the editor. */
export interface SlashHandlers {
  pickImages(at: number): void; // the device's images (camera, gallery, files), to put at `at`
  pickFiles(at: number): void; // any of the device's files (a PDF, a video, …), to put at `at`
  pickTableSize(at: number): void; // the size grid; it puts the table at `at`
  pickIcon(at: number): void; // the page's icon (shown beside `at`)
  pages(): { path: string; title: string }[]; // to link to
  linkTo(path: string): string; // the link to a page, from this one
  connectors(): LiveBlock[]; // live blocks, with their settings
}

export const slashHandlers = Facet.define<SlashHandlers, SlashHandlers | null>({ combine: (values) => values[0] ?? null });

// Where `/` is just a character.
const LITERAL = new Set(["FencedCode", "CodeBlock", "InlineCode", "InlineMath", "DisplayMath", "URL", "Link", "Autolink"]);

export function inLiteral(state: EditorState, pos: number): boolean {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent)
    if (LITERAL.has(node.name)) return true;
  return false;
}

/** The text to put at [from, to] for a block: on lines of its own, with a blank line around it. */
function asBlock(state: EditorState, from: number, to: number, text: string): string {
  const line = state.doc.lineAt(from);
  const before = state.sliceDoc(line.from, from).trim()
    ? "\n\n"
    : line.number > 1 && state.doc.line(line.number - 1).text.trim()
      ? "\n"
      : "";
  const next = line.number < state.doc.lines ? state.doc.line(line.number + 1).text : null;
  const after = state.sliceDoc(to, line.to).trim() ? "\n\n" : next !== null && !next.trim() ? "" : "\n"; // a blank line follows
  return `${before}${text}${after}`;
}

/** A block (a snippet: `${}` is where the cursor goes, Tab to the next one). */
const block = (template: string) => (view: EditorView, completion: Completion, from: number, to: number) =>
  snippet(asBlock(view.state, from, to, template))(view, completion, from, to);

/** Something at the start of the line (`## `, `- [ ] `): the line's own text stays after it. */
const lineStart = (prefix: string) => (view: EditorView, completion: Completion, from: number, to: number) => {
  const line = view.state.doc.lineAt(from);
  if (view.state.sliceDoc(line.from, from).trim()) return block(`${prefix}\${}`)(view, completion, from, to);
  view.dispatch({ changes: { from: line.from, to, insert: prefix }, selection: { anchor: line.from + prefix.length } });
};

/** Asks the page around the editor (a picker), with the `/word` taken out. */
const handOver = (ask: (handlers: SlashHandlers, at: number) => void) => (view: EditorView, _: Completion, from: number, to: number) => {
  view.dispatch({ changes: { from, to }, selection: { anchor: from } });
  const handlers = view.state.facet(slashHandlers);
  if (handlers) ask(handlers, from);
};

/** `n` empty columns, Pandoc's fenced divs (also Quarto's): the cursor in the first. */
export const columnsMarkdown = (n: number, cursor = "${}") =>
  `::: columns\n${Array.from({ length: n }, (_, i) => `::: column\n${i === 0 ? cursor : ""}\n:::`).join("\n")}\n:::`;

/** An empty table: a header row and `rows` more, `columns` wide. */
export function tableMarkdown(rows: number, columns: number): string {
  const row = (cell: (i: number) => string) => `| ${Array.from({ length: columns }, (_, i) => cell(i)).join(" | ")} |`;
  return [row((i) => `Column ${i + 1}`), row(() => "---"), ...Array.from({ length: rows }, () => row(() => "  "))].join("\n");
}

/** Puts an empty table at `at` (where "/table" was), its first header cell selected to type over. */
export function insertTable(view: EditorView, at: number, rows: number, columns: number) {
  const insert = asBlock(view.state, at, at, tableMarkdown(rows, columns));
  const first = at + insert.indexOf("Column 1");
  view.focus(); // back from the size picker: noticed at once, so the table's Markdown shows with its header selected
  const selection = { anchor: first, head: first + "Column 1".length };
  view.dispatch({ changes: { from: at, insert }, selection, scrollIntoView: true, effects: focusedNow(view) });
}

const INSERT: CompletionSection = { name: "Insert", rank: 0 };
const LIVE: CompletionSection = { name: "Live blocks", rank: 1 };
const LINKS: CompletionSection = { name: "Link to a page", rank: 2 };

/** `label` is what typing matches (`/` and words); `displayLabel` is what shows. */
const command = (words: string, name: string, detail: string, apply: Completion["apply"]): Completion => ({
  label: `/${words}`,
  displayLabel: name,
  detail,
  apply,
  section: INSERT,
});

/** `[@]` in the text, the cursor after the `@`, and the sources to pick from (`citations.ts`). */
function cite(view: EditorView, _: Completion, from: number, to: number) {
  view.dispatch({ changes: { from, to, insert: "[@]" }, selection: { anchor: from + 2 } });
  startCompletion(view);
}

// In this order (CodeMirror would sort them by name): `boost` keeps it.
const COMMANDS: Completion[] = [
  command(
    "image picture photo",
    "Image",
    "upload or take one",
    handOver((h, at) => h.pickImages(at)),
  ),
  command(
    "file pdf video audio attachment upload document",
    "File",
    "a PDF, a video, any file",
    handOver((h, at) => h.pickFiles(at)),
  ),
  command(
    "table",
    "Table",
    "pick its size",
    handOver((h, at) => h.pickTableSize(at)),
  ),
  command(
    "icon emoji",
    "Page icon",
    "shown before the title",
    handOver((h, at) => h.pickIcon(at)),
  ),
  command("columns 2", "2 columns", "side by side", block(columnsMarkdown(2))),
  command("columns 3", "3 columns", "side by side", block(columnsMarkdown(3))),
  command("columns 4", "4 columns", "side by side", block(columnsMarkdown(4))),
  command("cite citation source reference paper", "Citation", "a source, [@key]", cite),
  command("math formula equation", "Math", "a formula on its own line", block("$$\n${}\n$$")),
  command("code", "Code", "highlighted", block("```${language}\n${}\n```")),
  command("algorithm pseudocode", "Algorithm", "pseudocode, as in LaTeX", block("```algorithm\n\\caption{${Name}}\n\\State ${}\n```")),
  command("heading h2", "Heading", "##", lineStart("## ")),
  command("subheading h3", "Subheading", "###", lineStart("### ")),
  command("checklist todo tasks", "Checklist", "- [ ]", lineStart("- [ ] ")),
  command("list bullets", "Bulleted list", "-", lineStart("- ")),
  command("numbered list", "Numbered list", "1.", lineStart("1. ")),
  command("quote", "Quote", ">", lineStart("> ")),
  command("divider line rule", "Divider", "---", block("---\n\n${}")),
];

COMMANDS.forEach((command, i) => (command.boost = COMMANDS.length - i));

export function slashMenu(context: CompletionContext): CompletionResult | null {
  const typed = context.matchBefore(/(?:^|(?<=\s))\/[^\s/]*$/);
  if (!typed || inLiteral(context.state, typed.from)) return null;
  const handlers = context.state.facet(slashHandlers);
  const live: Completion[] = (handlers?.connectors() ?? []).map((liveBlock) => ({
    label: `/${liveBlock.name} ${liveBlock.title}`,
    displayLabel: liveBlock.title,
    detail: liveBlock.name,
    info: () => blockInfo(liveBlock),
    apply: block(`\`\`\`${liveBlock.name}\n\${}\n\`\`\``),
    section: LIVE,
  }));
  const links: Completion[] = (handlers?.pages() ?? []).map(({ path, title }) => ({
    label: `/${title}`,
    displayLabel: title,
    detail: path,
    apply: (view: EditorView, _: Completion, from: number, to: number) => {
      const insert = `[${title.replace(/[[\]]/g, "\\$&")}](${handlers!.linkTo(path)})`;
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length } });
    },
    section: LINKS,
    boost: -99, // pages after what can be inserted, when both match
  }));
  return { from: typed.from, options: [...COMMANDS, ...live, ...links], validFor: /^\/[^\s/]*$/ };
}

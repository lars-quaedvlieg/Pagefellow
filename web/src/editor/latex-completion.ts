import { snippet, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import { LATEX_COMMANDS, type LatexCommand, type Template } from "./latex-commands";
import { fenceLanguage, markdownParser, type Source } from "./markdown";
import { macroList, renderMath } from "./math";
import { macrosOf } from "./preview";

/**
 * LaTeX commands after `\` in math (`$…$`, `$$…$$`, `\(…\)`, `\[…\]`, ```math), also while the
 * formula is still being typed and has no closing `$` yet. The page's own macros (`\gdef`) come
 * first. Each option shows what it draws; commands with arguments go in with fields to fill
 * (Tab to the next, and out).
 *
 * Matching is by name: names that start with what's typed, then names that contain it (`\arrow`
 * finds the arrows). Not CodeMirror's fuzzy matching, which on short TeX names mostly adds noise
 * (`\fr` would offer `\forall` and `\lfloor`).
 */

type MathKind = "inline" | "display";

/** An option that shows what it draws: `tex`, rendered beside it. */
interface LatexOption extends Completion {
  tex: string;
  tall?: boolean; // an environment: drawn smaller
}

// Where `\` is never math.
const LITERAL = new Set(["InlineCode", "FencedCode", "CodeBlock", "URL", "Autolink", "HTMLBlock", "HTMLTag", "CommentBlock"]);

/** In `tree`: math (its kind), surely not math (null), or plain text, which may be a formula being typed (undefined). */
function kindIn(tree: Tree, pos: number, text: Source): MathKind | null | undefined {
  for (let node: SyntaxNode | null = tree.resolveInner(pos, -1); node; node = node.parent) {
    if (node.name === "InlineMath" || node.name === "DisplayMath") {
      const inside = pos >= node.firstChild!.to && pos <= node.lastChild!.from;
      return inside ? (node.name === "InlineMath" ? "inline" : "display") : null;
    }
    if (node.name === "FencedCode") {
      const code = node.getChild("CodeText");
      return code && pos >= code.from && fenceLanguage(text, node) === "math" ? "display" : null;
    }
    if (LITERAL.has(node.name)) return null;
  }
  return undefined;
}

/** Where the paragraph (or line) around `pos` starts: a formula being typed starts in it. */
function blockStart(state: EditorState, pos: number): number {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent)
    if (node.name === "Paragraph") return node.from;
  return state.doc.lineAt(pos).from;
}

// What closes a formula: closing it shows whether the cursor is in one being typed.
const CLOSERS = ["$", "\\)", "$$", "\n$$", "\n\\]"];

/** Whether `pos` is in math, and which kind: inline, or display (on lines of its own). */
export function mathAt(state: EditorState, pos: number): MathKind | null {
  const kind = kindIn(syntaxTree(state), pos, (from, to) => state.sliceDoc(from, to));
  if (kind !== undefined) return kind;
  const start = blockStart(state, pos);
  const before = state.sliceDoc(start, pos);
  for (const close of CLOSERS) {
    const text = before + close;
    const kind = kindIn(markdownParser.parse(text), pos - start, (from, to) => text.slice(from, to));
    if (kind) return kind;
  }
  return null;
}

/** Whether the character at `pos` is escaped: `\\` is a line break in TeX, not the start of a command. */
function escaped(state: EditorState, pos: number): boolean {
  let backslashes = 0;
  while (pos - backslashes > 0 && state.sliceDoc(pos - backslashes - 1, pos - backslashes) === "\\") backslashes++;
  return backslashes % 2 === 1;
}

/**
 * How a template goes in: as text, or as a snippet with its fields and a last, empty one after it
 * (Tab there leaves the braces). Snippets take `{` and `}` as they are, but drop a backslash before
 * one: TeX's `\{` is written `\\{`. (Not `${0}` for the last stop: this version visits it first.)
 */
function insertion(template: Template, ownLines: boolean): string | Completion["apply"] {
  if (template.length === 1) return template[0]!;
  const parts = ownLines ? template.map((part) => (part === null ? null : part.trim())) : template;
  const glue = ownLines ? "\n" : "";
  const text = parts.map((part) => (part === null ? `${glue}\${}${glue}` : part.replace(/\\([{}])/g, "\\\\$1"))).join("");
  return snippet(`${text}\${}`);
}

const option = (command: LatexCommand, kind: MathKind): LatexOption => ({
  label: command.label,
  displayLabel: command.shown,
  apply: insertion(command.template, command.environment && kind === "display"),
  boost: command.common ? 1 : 0,
  tex: command.preview,
  tall: command.environment,
});

const OPTIONS: Record<MathKind, LatexOption[]> = {
  inline: LATEX_COMMANDS.map((command) => option(command, "inline")),
  display: LATEX_COMMANDS.map((command) => option(command, "display")),
};

/** The page's macros as options: they come first, and show what they stand for. */
function macroOptions(state: EditorState): LatexOption[] {
  return macroList(macrosOf(state)).map(({ name, args, definition }) => {
    const template: Template = args
      ? [`${name}{`, ...Array.from({ length: args }, (_, i) => [null, i < args - 1 ? "}{" : "}"]).flat()]
      : [name];
    return {
      label: name,
      displayLabel: template.map((part) => part ?? "…").join(""),
      detail: definition,
      apply: insertion(template, false),
      boost: 2,
      tex: name + Array.from({ length: args }, (_, i) => `{${"abcdefghi"[i]}}`).join(""),
    };
  });
}

/** Where `name` matches `word`: 0 starts with it, 1 the same but in another case, 2 contains it (from two letters), null not at all. */
function matchRank(name: string, word: string): number | null {
  if (name.startsWith(word)) return 0;
  if (name.toLowerCase().startsWith(word.toLowerCase())) return 1;
  return word.length >= 2 && name.toLowerCase().includes(word.toLowerCase()) ? 2 : null;
}

/** The options that match `word`, best first: by match, then the page's macros and common commands, then shorter names. */
function matching(options: LatexOption[], word: string): LatexOption[] {
  return options
    .flatMap((option) => {
      const rank = matchRank(option.label.slice(1), word);
      return rank === null ? [] : [{ option, rank }];
    })
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (b.option.boost ?? 0) - (a.option.boost ?? 0) ||
        a.option.label.length - b.option.label.length ||
        a.option.label.localeCompare(b.option.label),
    )
    .map(({ option }) => option);
}

export function latexCompletions(context: CompletionContext): CompletionResult | null {
  const typed = context.matchBefore(/\\[a-zA-Z]*$/);
  if (!typed || escaped(context.state, typed.from)) return null;
  const kind = mathAt(context.state, context.pos);
  if (!kind) return null;
  const word = typed.text.slice(1);
  return {
    from: typed.from,
    options: matching([...macroOptions(context.state), ...OPTIONS[kind]], word),
    filter: false, // matched here; asked again as each letter is typed
    getMatch: (option) => {
      const at = word ? option.label.toLowerCase().indexOf(word.toLowerCase(), 1) : -1;
      return at < 0 ? [] : [at, at + word.length];
    },
  };
}

/** Draws an option's TeX beside its name (for `autocompletion`'s `addToOptions`). */
export const latexPreview = {
  position: 20, // before the name
  render(completion: Completion, state: EditorState): Node | null {
    const tex = (completion as Partial<LatexOption>).tex;
    if (!tex) return null;
    const preview = document.createElement("span");
    preview.className = (completion as LatexOption).tall ? "cm-latex-preview cm-latex-tall" : "cm-latex-preview";
    preview.setAttribute("aria-hidden", "true");
    renderMath(preview, tex, false, macrosOf(state));
    return preview;
  },
};

/**
 * ```algorithm: pseudocode written as in LaTeX's algpseudocode (algorithmicx), the way papers set
 * their algorithms. `\caption{…}` names it ("Algorithm 2: …"); `\State` starts a numbered line,
 * `\Statex` an unnumbered one; `\If{…}` `\ElsIf{…}` `\Else` `\EndIf`, `\For{…}` `\ForAll{…}`
 * `\EndFor`, `\While{…}` `\EndWhile`, `\Repeat` `\Until{…}`, `\Loop` `\EndLoop`,
 * `\Function{Name}{args}` `\EndFunction` and `\Procedure{…}{…}` `\EndProcedure` nest; `\Require`,
 * `\Ensure`, `\Input` and `\Output` head it; `\Comment{…}` goes at the right of its line. The older
 * algorithmic's capitals (`\STATE`, `\ENDFOR`, `\RETURN`, …) work too, and `\begin{…}`, `\end{…}`
 * and `\label{…}` are skipped: an algorithm pasted from a paper shows as it is.
 *
 * As in LaTeX, line breaks in the source don't matter: a command starts a line. The text between
 * commands is inline LaTeX: `$…$` math, `\textbf{…}`, `\emph{…}`, `\texttt{…}`, `\textsc{…}`,
 * `\Call{Name}{args}`, `\Return`, `\True`, `%` comments.
 */

export type Style = "bold" | "italic" | "mono" | "smallcaps";

export type Inline =
  | { kind: "text"; text: string }
  | { kind: "math"; tex: string }
  | { kind: "keyword"; text: string } // bold, as `for`, `return`
  | { kind: "style"; style: Style; content: Inline[] }
  | { kind: "call"; name: Inline[]; args: Inline[] }; // \Call{Name}{args}: Name(args), the name in small capitals

export interface Line {
  number: number | null; // null: unnumbered (\Require, \Statex)
  depth: number; // how deeply it's nested
  content: Inline[];
  comment: Inline[] | null;
}

export interface Algorithm {
  caption: Inline[] | null;
  lines: Line[];
}

/** A mistake in the algorithm's source, said so that it can be fixed. */
export class AlgorithmError extends Error {}

/** Whether a fence's source names its algorithm: those are numbered on the page, as in LaTeX. */
export const captioned = (source: string) => /\\caption\s*\{/.test(withoutComments(source));

// ---- Reading the source: commands and the text between them -------------------------------

interface Command {
  name: string; // as the table below has it
  args: string[];
  at: number; // where it starts in the source
}

type Token = { kind: "command"; command: Command } | { kind: "text"; text: string };

/** The commands that make lines, by lowercased name (algpseudocode's and algorithmic's alike): how many arguments. */
const COMMANDS: Record<string, number> = {
  state: 0,
  statex: 0,
  require: 0,
  ensure: 0,
  input: 0,
  output: 0,
  if: 1,
  elsif: 1,
  else: 0,
  endif: 0,
  for: 1,
  forall: 1,
  endfor: 0,
  while: 1,
  endwhile: 0,
  repeat: 0,
  until: 1,
  loop: 0,
  endloop: 0,
  function: 2,
  endfunction: 0,
  procedure: 2,
  endprocedure: 0,
  comment: 1,
  caption: 1,
  label: 1,
  begin: 1,
  end: 1,
};

/** algorithmic's statements that algpseudocode writes `\State \Return`: only in capitals, as `\Return` is inline. */
const STATEMENTS: Record<string, string> = { RETURN: "return", PRINT: "print" };

/** How a command is written in a message: algpseudocode's spelling. */
const SPELLING: Record<string, string> = {
  if: "\\If",
  elsif: "\\ElsIf",
  else: "\\Else",
  endif: "\\EndIf",
  for: "\\For",
  forall: "\\ForAll",
  endfor: "\\EndFor",
  while: "\\While",
  endwhile: "\\EndWhile",
  repeat: "\\Repeat",
  until: "\\Until",
  loop: "\\Loop",
  endloop: "\\EndLoop",
  function: "\\Function",
  endfunction: "\\EndFunction",
  procedure: "\\Procedure",
  endprocedure: "\\EndProcedure",
};

/** The source without `%` comments (a `%` to the end of its line, unless it's `\%`). */
function withoutComments(source: string): string {
  return source
    .split("\n")
    .map((line) => {
      for (let i = 0; i < line.length; i++) {
        if (line[i] === "\\") i++;
        else if (line[i] === "%") return line.slice(0, i);
      }
      return line;
    })
    .join("\n");
}

const lineOf = (source: string, at: number) => source.slice(0, at).split("\n").length;

/** The end (just past it) of the `{…}` group starting at `from`; escaped braces don't count. */
function groupEnd(source: string, from: number): number {
  let depth = 0;
  for (let i = from; i < source.length; i++) {
    if (source[i] === "\\") i++;
    else if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return i + 1;
  }
  throw new AlgorithmError(`The { on line ${lineOf(source, from)} is never closed.`);
}

/** The end (just past it) of the math starting at `from`: `$…$`, `$$…$$` or `\(…\)`. */
function mathEnd(source: string, from: number): number {
  const close = source.startsWith("\\(", from) ? "\\)" : source.startsWith("$$", from) ? "$$" : "$";
  for (let i = from + (close === "$" ? 1 : 2); i < source.length; i++) {
    if (source.startsWith(close, i)) return i + close.length;
    if (source[i] === "\\") i++;
  }
  throw new AlgorithmError(`The ${close === "\\)" ? "\\(" : close} on line ${lineOf(source, from)} is never closed.`);
}

const isLetter = (c: string | undefined) => !!c && /[a-zA-Z]/.test(c);

/** Splits the source into commands that make lines and the text between them. */
function tokens(source: string): Token[] {
  const out: Token[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ kind: "text", text });
    text = "";
  };
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    if (c === "$" || source.startsWith("\\(", i)) {
      const end = mathEnd(source, i);
      text += source.slice(i, end);
      i = end;
    } else if (c === "\\" && isLetter(source[i + 1])) {
      let end = i + 1;
      while (isLetter(source[end])) end++;
      const word = source.slice(i + 1, end);
      const arity = STATEMENTS[word] ? 0 : COMMANDS[word.toLowerCase()];
      if (arity === undefined) {
        text += source.slice(i, end);
        i = end;
        continue;
      }
      flush();
      const command: Command = { name: STATEMENTS[word] ? word : word.toLowerCase(), args: [], at: i };
      i = end;
      if (command.name === "begin") i = skipSpace(source, i);
      for (let n = 0; n < arity; n++) {
        i = skipSpace(source, i);
        if (source[i] !== "{") throw new AlgorithmError(`\\${word} on line ${lineOf(source, command.at)} needs {…} after it.`);
        const close = groupEnd(source, i);
        command.args.push(source.slice(i + 1, close - 1));
        i = close;
      }
      if (command.name === "begin" && source[skipSpace(source, i)] === "[") {
        const close = source.indexOf("]", i); // \begin{algorithmic}[1]: the numbering option
        i = close < 0 ? source.length : close + 1;
      }
      out.push({ kind: "command", command });
    } else if (c === "\\") {
      text += source.slice(i, i + 2); // an escape, as \% or \{
      i += 2;
    } else {
      text += c;
      i++;
    }
  }
  flush();
  return out;
}

function skipSpace(source: string, i: number): number {
  while (/\s/.test(source[i] ?? "")) i++;
  return i;
}

// ---- Inline LaTeX: text, math, keywords --------------------------------------------------

const STYLES: Record<string, Style | null> = {
  textbf: "bold",
  textit: "italic",
  emph: "italic",
  texttt: "mono",
  textsc: "smallcaps",
  textrm: null, // just the text
  textnormal: null,
  textup: null,
  text: null,
  mbox: null,
};

/** Inline commands that are bold words, as algpseudocode and algorithmic write them. */
const KEYWORDS: Record<string, string> = {
  Return: "return",
  True: "true",
  TRUE: "true",
  False: "false",
  FALSE: "false",
  And: "and",
  AND: "and",
  Or: "or",
  OR: "or",
  Not: "not",
  NOT: "not",
  To: "to",
  TO: "to",
};

const SYMBOLS: Record<string, string> = { ldots: "…", dots: "…", textbackslash: "\\", S: "§" };

/** Inline LaTeX as pieces to draw. Runs of white space are one space, as in LaTeX. */
export function inline(source: string): Inline[] {
  const out: Inline[] = [];
  const text = (t: string) => {
    const last = out.at(-1);
    if (last?.kind === "text") last.text += t;
    else out.push({ kind: "text", text: t });
  };
  const group = (i: number): [string, number] => {
    const at = skipSpace(source, i);
    if (source[at] !== "{") return ["", i];
    const end = groupEnd(source, at);
    return [source.slice(at + 1, end - 1), end];
  };
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    if (/\s/.test(c)) {
      text(" ");
      i = skipSpace(source, i);
    } else if (c === "$" || source.startsWith("\\(", i)) {
      const end = mathEnd(source, i);
      const open = source.startsWith("$$", i) || source.startsWith("\\(", i) ? 2 : 1;
      out.push({ kind: "math", tex: source.slice(i + open, end - open) });
      i = end;
    } else if (c === "\\" && isLetter(source[i + 1])) {
      let end = i + 1;
      while (isLetter(source[end])) end++;
      const word = source.slice(i + 1, end);
      if (word in STYLES) {
        const [content, after] = group(end);
        const style = STYLES[word];
        if (style) out.push({ kind: "style", style, content: inline(content) });
        else inline(content).forEach((piece) => (piece.kind === "text" ? text(piece.text) : out.push(piece)));
        i = after;
      } else if (word === "Call" || word === "CALL") {
        const [name, afterName] = group(end);
        const [args, after] = group(afterName);
        out.push({ kind: "call", name: inline(name), args: inline(args) });
        i = after;
      } else if (KEYWORDS[word]) {
        out.push({ kind: "keyword", text: KEYWORDS[word] });
        i = source.startsWith("{}", end) ? end + 2 : end;
      } else if (SYMBOLS[word]) {
        text(SYMBOLS[word]);
        i = source.startsWith("{}", end) ? end + 2 : end;
      } else {
        text(`\\${word}`); // unknown: shown as written, so the mistake is visible
        i = end;
      }
    } else if (c === "\\") {
      const next = source[i + 1] ?? "";
      text(next === "\\" || /[,;: ]/.test(next) ? " " : next === "!" ? "" : next);
      i += 2;
    } else if (c === "{" || c === "}") {
      i++; // a group: its content is just text here
    } else if (c === "~") {
      text(" ");
      i++;
    } else if (source.startsWith("---", i)) {
      text("—");
      i += 3;
    } else if (source.startsWith("--", i)) {
      text("–");
      i += 2;
    } else if (source.startsWith("``", i)) {
      text("“");
      i += 2;
    } else if (source.startsWith("''", i)) {
      text("”");
      i += 2;
    } else {
      text(c);
      i++;
    }
  }
  return out;
}

/** `pieces` with neighbouring text joined, one space where there were several, none at the ends. */
function trimmed(pieces: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const piece of pieces) {
    const last = out.at(-1);
    if (piece.kind === "text" && last?.kind === "text") last.text = (last.text + piece.text).replace(/ {2,}/g, " ");
    else out.push(piece.kind === "text" ? { ...piece } : piece);
  }
  const first = out[0];
  if (first?.kind === "text") first.text = first.text.trimStart();
  const last = out.at(-1);
  if (last?.kind === "text") last.text = last.text.trimEnd();
  return out.filter((p) => p.kind !== "text" || p.text);
}

// ---- Lines: nesting, numbers, keywords --------------------------------------------------

/** What closes each kind of block. */
const CLOSERS: Record<string, string> = {
  if: "endif",
  for: "endfor",
  forall: "endfor",
  while: "endwhile",
  repeat: "until",
  loop: "endloop",
  function: "endfunction",
  procedure: "endprocedure",
};

const HEADS: Record<string, string> = { require: "Require:", ensure: "Ensure:", input: "Input:", output: "Output:" };

const kw = (text: string): Inline => ({ kind: "keyword", text });
const space: Inline = { kind: "text", text: " " };

/** The words a command's line starts with: `for` …condition… `do`. */
function opening(command: Command): Inline[] {
  const [first = [], second = []] = command.args.map(inline);
  switch (command.name) {
    case "if":
      return [kw("if"), space, ...first, space, kw("then")];
    case "elsif":
      return [kw("else if"), space, ...first, space, kw("then")];
    case "else":
      return [kw("else")];
    case "for":
      return [kw("for"), space, ...first, space, kw("do")];
    case "forall":
      return [kw("for all"), space, ...first, space, kw("do")];
    case "while":
      return [kw("while"), space, ...first, space, kw("do")];
    case "repeat":
      return [kw("repeat")];
    case "until":
      return [kw("until"), space, ...first];
    case "loop":
      return [kw("loop")];
    case "function":
    case "procedure":
      return [kw(command.name), space, { kind: "call", name: first, args: second }];
    default:
      if (command.name.startsWith("end")) return [kw(`end ${command.name.slice(3)}`)];
      if (STATEMENTS[command.name]) return [kw(STATEMENTS[command.name]), space];
      if (HEADS[command.name]) return [kw(HEADS[command.name]), space];
      return [];
  }
}

/**
 * The algorithm in `source`, as lines to draw. With `noEnd` (algpseudocode's option), the
 * `end for`-style lines are left out. Throws an `AlgorithmError` for a block that isn't closed
 * or a closing command that doesn't match.
 */
export function parseAlgorithm(source: string, { noEnd = false } = {}): Algorithm {
  const plain = withoutComments(source);
  const lines: Line[] = [];
  const open: { name: string; at: number }[] = [];
  let caption: Inline[] | null = null;
  let current = null as Line | null; // set by `start`, which TypeScript doesn't follow
  let next = 1;
  const where = (command: Command) => `on line ${lineOf(plain, command.at)}`;
  const start = (numbered: boolean, depth: number, content: Inline[]): Line => {
    current = { number: numbered ? next++ : null, depth, content, comment: null };
    lines.push(current);
    return current;
  };

  for (const token of tokens(plain)) {
    if (token.kind === "text") {
      if (!token.text.trim()) {
        if (current) current.content.push(space);
        continue;
      }
      (current ?? start(true, open.length, [])).content.push(...inline(token.text));
      continue;
    }
    const command = token.command;
    const name = command.name;
    const top = open.at(-1);
    if (name === "caption") caption = trimmed(inline(command.args[0]));
    else if (name === "label" || name === "begin" || name === "end") continue;
    else if (name === "comment") {
      const line: Line = current ?? start(false, open.length, []);
      line.comment = [...(line.comment ? [...line.comment, space] : []), ...inline(command.args[0])];
    } else if (name === "state" || STATEMENTS[name]) start(true, open.length, opening(command));
    else if (name === "statex") start(false, open.length, []);
    else if (HEADS[name]) start(false, 0, opening(command));
    else if (CLOSERS[name]) {
      start(true, open.length, opening(command));
      open.push({ name, at: command.at });
    } else if (name === "elsif" || name === "else") {
      if (top?.name !== "if") throw new AlgorithmError(`${SPELLING[name]} ${where(command)} is outside an \\If.`);
      start(true, open.length - 1, opening(command));
    } else {
      // a closing command: \EndFor, \Until{…}, …
      if (!top) throw new AlgorithmError(`${SPELLING[name]} ${where(command)} closes nothing: no block is open.`);
      if (CLOSERS[top.name] !== name) {
        const opener = SPELLING[top.name];
        throw new AlgorithmError(
          `${SPELLING[name]} ${where(command)} doesn't close the ${opener} on line ${lineOf(plain, top.at)}: that needs ${SPELLING[CLOSERS[top.name]]} first.`,
        );
      }
      open.pop();
      if (noEnd && name !== "until") current = null;
      else start(true, open.length, opening(command));
    }
  }
  const unclosed = open.at(-1);
  if (unclosed)
    throw new AlgorithmError(
      `The ${SPELLING[unclosed.name]} on line ${lineOf(plain, unclosed.at)} is never closed: add ${SPELLING[CLOSERS[unclosed.name]]}.`,
    );
  for (const line of lines) {
    line.content = trimmed(line.content);
    line.comment = line.comment && trimmed(line.comment);
  }
  return { caption, lines };
}

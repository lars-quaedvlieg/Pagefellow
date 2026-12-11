import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type ChangeSpec, EditorSelection, EditorState, type Transaction } from "@codemirror/state";
import { type EditorView, keymap } from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import { markdownParser, type Source } from "./markdown";

/**
 * Ctrl+B and Ctrl+I: bold (`**`) and italic (`*`), on and off.
 * - What's selected: off if all of it is bold already (the rest of the phrase stays bold), on
 *   otherwise. Each paragraph, list item, heading or table cell gets marks of its own, inside its
 *   `- `, `> `, `# ` or `|`; spaces at the ends stay outside; a link or code half selected is taken
 *   whole, as Markdown can't cut it.
 * - Nothing selected: bold text the cursor touches stops being bold, else the word it touches
 *   becomes it, else there's a `****` to type in (again: gone). At the end of bold text being typed
 *   the cursor steps out of it: what's typed next isn't bold.
 * - In code, math and front matter, nothing.
 * The keys stop here: elsewhere in the app, Ctrl+B shows or hides the sidebar.
 */
export const boldItalicKeys = keymap.of([
  { key: "Mod-b", run: (view) => press(view, "StrongEmphasis"), stopPropagation: true },
  { key: "Mod-i", run: (view) => press(view, "Emphasis"), stopPropagation: true },
]);

export type Style = "StrongEmphasis" | "Emphasis";
const MARKS: Record<Style, string> = { StrongEmphasis: "**", Emphasis: "*" };

function press(view: EditorView, style: Style): boolean {
  if (view.state.readOnly) return false;
  const tr = toggled(view.state, style);
  if (tr) view.dispatch(tr);
  return true;
}

/** What the key does to `state`, or null where it does nothing. `tree`: its Markdown, for a state without a parser. */
export function toggled(state: EditorState, style: Style, tree?: Tree): Transaction | null {
  const { main } = state.selection;
  const lines = { from: state.doc.lineAt(main.from).from, to: state.doc.lineAt(main.to).to };
  const page = read(tree ?? ensureSyntaxTree(state, lines.to, 50) ?? syntaxTree(state), (from, to) => state.sliceDoc(from, to), lines);
  return main.empty ? atCursor(state, style, page) : ofSelection(state, style, page);
}

// ---- What there is to style -----------------------------------------------------------------

interface Range {
  from: number;
  to: number;
}

/** Something inline: bold text, a link, code, … */
interface Span extends Range {
  name: string;
  text: Range | null; // between its marks; null: not text (code, an address)
}

/** Text of its own: a paragraph, or a list item's, a heading's, a table cell's. */
interface Block extends Range {
  spans: Span[]; // outer before inner
  breaks: Range[]; // in its text but not of it: `> ` on later lines, hard breaks
}

interface Page {
  blocks: Block[];
  code: Range[]; // and math, front matter, …: no text to style
  rules: Range[]; // `---`
}

const BLOCK = /^(Paragraph|Task|TableCell|(ATX|Setext)Heading\d)$/;
const CODE = /^(FencedCode|CodeBlock|HTMLBlock|CommentBlock|ProcessingInstructionBlock|DisplayMath|FrontMatter|LinkReference)$/;
const STYLED = /^(StrongEmphasis|Emphasis|Strikethrough)$/;

const within = (inner: Range, outer: Range) => outer.from <= inner.from && inner.to <= outer.to;
const at = (pos: number, range: Range) => range.from <= pos && pos < range.to;
const inMarks = (pos: number, span: Span) => at(pos, span) && !at(pos, span.text!);

/** What's on the lines [from, to]. `offset`: where the tree's text starts in the page. */
function read(tree: Tree, text: Source, { from, to }: Range, offset = 0): Page {
  const page: Page = { blocks: [], code: [], rules: [] };
  tree.iterate({
    from: from - offset,
    to: to - offset,
    enter({ name, node }) {
      const here = { from: node.from + offset, to: node.to + offset };
      if (BLOCK.test(name)) page.blocks.push(blockOf(node, offset));
      else if (CODE.test(name) || (name === "TableDelimiter" && here.to - here.from > 1))
        page.code.push(here); // `|---|` too
      else if (name === "HorizontalRule") page.rules.push(here);
      else if (name === "Columns") {
        // What's between its `:::` lines is Markdown, which the page's parser leaves alone.
        const fences = node.getChildren("ColumnsMark").map((mark) => ({ from: mark.from + offset, to: mark.to + offset }));
        page.code.push(...fences);
        fences.forEach((fence, i) => {
          const inside = { from: fence.to + 1, to: (fences[i + 1]?.from ?? here.to + 1) - 1 };
          if (inside.from >= inside.to || inside.from > to || inside.to < from) return;
          const column = read(markdownParser.parse(text(inside.from, inside.to)), text, { from, to }, inside.from);
          page.blocks.push(...column.blocks);
          page.code.push(...column.code);
          page.rules.push(...column.rules);
        });
      } else return; // what holds blocks: a list, a quote, a table
      return false;
    },
  });
  return page;
}

function blockOf(node: SyntaxNode, offset: number): Block {
  const block: Block = { from: node.from + offset, to: node.to + offset, spans: [], breaks: [] };
  node.cursor().iterate(({ name, node: part }) => {
    const here = { from: part.from + offset, to: part.to + offset };
    if (name === "HeaderMark" || name === "TaskMarker") {
      // `# `, ` #` after it, `---` under it, `[ ] `
      if (part.from === node.from) block.from = here.to;
      else block.to = here.from;
    } else if (name === "QuoteMark" || name === "HardBreak") block.breaks.push(here);
    else if (!BLOCK.test(name) && !name.endsWith("Mark")) {
      const marks = STYLED.test(name) ? [part.firstChild!, part.lastChild!] : name === "Link" ? part.getChildren("LinkMark") : [];
      const inside = marks.length > 1 ? { from: marks[0].to + offset, to: marks[1].from + offset } : null;
      block.spans.push({ ...here, name, text: inside });
      return !!inside;
    }
  });
  return block;
}

// ---- A selection ----------------------------------------------------------------------------

function ofSelection(state: EditorState, style: Style, page: Page): Transaction | null {
  const { main } = state.selection;
  const parts = page.blocks.flatMap((block) => partOf(state, block, style, main) ?? []);
  const on = !parts.every((part) => part.styled);
  const changes = state.changes(parts.flatMap((part) => part.change(on)));
  if (changes.empty) return null;
  // The same text stays selected: marks put at its ends are outside it.
  const [from, to] = [changes.mapPos(main.from, 1), changes.mapPos(main.to, -1)];
  const selection = main.anchor <= main.head ? EditorSelection.range(from, to) : EditorSelection.range(to, from);
  return state.update({ changes, selection, scrollIntoView: true, userEvent: "input" });
}

/** The part of `block` in [from, to], if any of it can be bold: whether all of it is, and what makes it so, or not. */
function partOf(state: EditorState, block: Block, style: Style, { from, to }: Range) {
  const text = state.sliceDoc(block.from, block.to);
  const char = (pos: number) => text[pos - block.from] ?? " ";
  const styled = block.spans.filter((span) => STYLED.test(span.name));
  const same = styled.filter((span) => span.name === style);
  const isStyled = (pos: number) => same.some((span) => at(pos, span.text!));
  // What can be between bold text and bold text: spaces, and bold's own marks.
  const loose = (pos: number) =>
    /\s/.test(char(pos)) || block.breaks.some((range) => at(pos, range)) || same.some((span) => inMarks(pos, span));
  const blank = (pos: number) => loose(pos) || styled.some((span) => inMarks(pos, span));

  const part = { from: Math.max(from, block.from), to: Math.min(to, block.to) };
  while (part.from < part.to && blank(part.from)) part.from++;
  while (part.from < part.to && blank(part.to - 1)) part.to--;
  if (part.from >= part.to || block.spans.some((span) => refuses(span, part))) return null;
  for (let grew = true; grew;) {
    grew = false;
    for (const span of block.spans) {
      if (span.name === style || span.to <= part.from || span.from >= part.to || within(span, part)) continue;
      // All of it in one span's text: fine, unless bold text around both would be cut inside that span.
      if (span.text && within(part, span.text) && !same.some((around) => within(span, around))) continue;
      part.from = Math.min(part.from, span.from);
      part.to = Math.max(part.to, span.to);
      grew = true;
    }
  }

  // Markdown reads no `**` between a letter and, on the bold side, a `(` or a `.`. Other marks of
  // asterisks beside it are one run with it: what counts is what's past them.
  const beside = (pos: number, way: 1 | -1) => {
    let i = way > 0 ? pos : pos - 1;
    while (styled.some((span) => inMarks(i, span) && (span.name === style || char(i) === "*"))) i += way;
    return char(i);
  };
  const reads = (inside: string, outside: string) => !/[\p{P}\p{S}]/u.test(inside) || /[\s\p{P}\p{S}]/u.test(outside);
  /** Takes off the ends of `run` what keeps its marks from being read (code and links whole); false: that's all of it. */
  const fit = (run: Range): boolean => {
    const whole = (pos: number) =>
      block.spans.find((span) => span.name !== style && at(pos, span) && !(span.text && within(run, span.text)));
    while (run.from < run.to && (loose(run.from) || !reads(beside(run.from, 1), beside(run.from, -1))))
      run.from = whole(run.from)?.to ?? run.from + 1;
    while (run.from < run.to && (loose(run.to - 1) || !reads(beside(run.to, -1), beside(run.to, 1))))
      run.to = whole(run.to - 1)?.from ?? run.to - 1;
    return run.from < run.to;
  };

  const change = (on: boolean): ChangeSpec[] => {
    // With the bold text it touches, or is only spaces away from: that's one stretch.
    let [start, end] = [part.from, part.to];
    while (start > block.from && loose(start - 1)) start--;
    while (end < block.to && loose(end)) end++;
    const near = same.filter((span) => span.from < end && span.to > start);
    start = Math.min(part.from, ...near.map((span) => span.from));
    end = Math.max(part.to, ...near.map((span) => span.to));
    const runs: Range[] = [];
    let run: Range | null = null;
    for (let pos = start; pos < end; pos++) {
      if (loose(pos)) continue; // never starts or ends bold text, nor splits it
      if (!(at(pos, part) ? on : isStyled(pos))) run = null;
      else if (run) run.to = pos + 1;
      else runs.push((run = { from: pos, to: pos + 1 }));
    }
    const wanted = runs.filter(fit);
    // Marks already where they're wanted stay.
    const mark = MARKS[style];
    const [opens, closes] = [new Set(wanted.map((run) => run.from)), new Set(wanted.map((run) => run.to))];
    const changes: ChangeSpec[] = [];
    for (const { from, to, text } of near) {
      const asIs = wanted.some((run) => run.from === text!.from && run.to === text!.to); // `__bold__` too
      const stays = (from: number, to: number) => asIs || state.sliceDoc(from, to) === mark;
      if (!(stays(from, text!.from) && opens.delete(text!.from))) changes.push({ from, to: text!.from });
      if (!(stays(text!.to, to) && closes.delete(text!.to))) changes.push({ from: text!.to, to });
    }
    return [...changes, ...[...opens, ...closes].map((from) => ({ from, insert: mark }))];
  };

  let all = true;
  for (let pos = part.from; pos < part.to; pos++) all &&= blank(pos) || isStyled(pos);
  return { styled: all || state.changes(change(true)).apply(state.doc).eq(state.doc), change }; // or all of it that can be
}

/** Whether a selection in `span` can't be bold: part of code, a tag, or what wouldn't show it (math, a picture). */
const refuses = (span: Span, part: Range) =>
  within(part, span) &&
  (/^(InlineMath|Image|HTMLTag|Comment|ProcessingInstruction)$/.test(span.name) || (span.name === "InlineCode" && !within(span, part)));

// ---- A cursor -------------------------------------------------------------------------------

const WORD = /[\p{L}\p{N}_]+(?:['’][\p{L}\p{N}_]+)*/gu;

function atCursor(state: EditorState, style: Style, page: Page): Transaction | null {
  let pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  // The block it's in, or the line's first, from its `- ` or `# ` (not a table's next cell).
  const block = page.blocks.find((block) => block.to >= pos && block.from <= line.to && !state.sliceDoc(pos, block.from).includes("|"));
  if (block) pos = Math.max(pos, block.from);
  const touches = (range: Range) => range.from <= pos && pos <= range.to;
  if (page.code.some(touches)) return null;

  const mark = MARKS[style];
  const edit = (specs: ChangeSpec[]) => {
    const changes = state.changes(specs);
    return state.update({ changes, selection: { anchor: changes.mapPos(pos, 1) }, scrollIntoView: true, userEvent: "input" });
  };

  const spans = block?.spans ?? [];
  // In marks with nothing typed in them yet (`**‸**`, or inside others: `**bold *‸***`): they go.
  const before = /\**$/.exec(state.sliceDoc(line.from, pos))![0].length;
  const after = /^\**/.exec(state.sliceDoc(pos, line.to))![0].length;
  const empty = style === "Emphasis" ? before % 2 === 1 && after % 2 === 1 : before >= 2 && after >= 2;
  if (empty && !spans.some((span) => STYLED.test(span.name) && (inMarks(pos - 1, span) || inMarks(pos, span))))
    return edit([{ from: pos - mark.length, to: pos + mark.length }]);
  if (page.rules.some(touches)) return null;

  const out = outOf(spans, style, pos);
  if (out !== null) return state.update({ selection: { anchor: out }, scrollIntoView: true, userEvent: "select" });
  const around = spans.filter((span) => span.name === style && touches(span));
  if (around.length) {
    const marks = around.flatMap(({ from, to, text }) => [{ from, to: text!.from }].concat({ from: text!.to, to }));
    return edit(marks);
  }

  const word = [...line.text.matchAll(WORD)]
    .map((match) => ({ from: line.from + match.index, to: line.from + match.index + match[0].length }))
    .find(touches);
  if (word && block && within(word, block)) {
    const changes = partOf(state, block, style, word)?.change(true);
    return changes?.length ? edit(changes) : null; // from the word's end past the marks: typing goes on as before
  }
  if (spans.some((span) => span.from < pos && pos < span.to && !(span.text && touches(span.text)))) return null; // in code, an address
  const selection = { anchor: pos + mark.length };
  return state.update({ changes: { from: pos, insert: mark + mark }, selection, scrollIntoView: true, userEvent: "input" });
}

/** Where the cursor is out of `style`, if it's at the end of such text (`**bold‸**`), else null. */
function outOf(spans: Span[], style: Style, pos: number): number | null {
  const ending = spans.filter((span) => span.name.endsWith("Emphasis") && span.text!.from < pos && pos < span.to);
  const inner = ending.at(-1);
  if (!inner || pos < inner.text!.to) return null;
  const outer = ending.filter((span) => span.text!.to === inner.to).at(-1);
  if (!outer) return inner.name === style ? inner.to : null;
  // Bold and italic end here. The asterisks still ahead say which are on: 3, both; 2, bold; 1, italic.
  const ahead = outer.to - pos;
  if (!(style === "StrongEmphasis" ? ahead >= 2 : ahead % 2 === 1)) return null;
  // `***both***` opened together, so it closes in either order; else the inner one closes first.
  return outer.text!.from === inner.from || inner.name === style ? pos + MARKS[style].length : outer.to;
}

// ---- A plain text field ---------------------------------------------------------------------

/** The style Ctrl/⌘ + a key toggles, or null. */
export function styleOf(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">): Style | null {
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return null;
  const key = event.key.toLowerCase();
  return key === "b" ? "StrongEmphasis" : key === "i" ? "Emphasis" : null;
}

/** The same in a text field that holds Markdown (a comment). */
export function toggleIn(field: HTMLTextAreaElement, style: Style) {
  const selection = EditorSelection.single(field.selectionStart, field.selectionEnd);
  const tr = toggled(EditorState.create({ doc: field.value, selection }), style, markdownParser.parse(field.value));
  if (!tr) return;
  if (tr.docChanged) {
    // What changes, as one piece, put in as if typed (nothing newer than execCommand does that): the
    // field can undo it, and React hears of it.
    let [from, to, end] = [field.value.length, 0, 0];
    tr.changes.iterChanges((fromA, toA, _, toB) => ([from, to, end] = [Math.min(from, fromA), toA, toB]));
    const text = tr.newDoc.sliceString(from, end);
    field.setSelectionRange(from, to);
    document.execCommand(text ? "insertText" : "delete", false, text);
  }
  field.setSelectionRange(tr.newSelection.main.from, tr.newSelection.main.to);
}

import { CompletionContext, type Completion } from "@codemirror/autocomplete";
import type { Transaction } from "@codemirror/state";
import katex from "katex";
import { describe, expect, test } from "vitest";
import { LATEX_COMMANDS } from "./latex-commands";
import { latexCompletions, mathAt } from "./latex-completion";
import { macroList } from "./math";
import { livePreview } from "./preview";
import { pageState } from "./testing";

/** `doc` with the cursor at `|`. */
function stateOf(doc: string) {
  const at = doc.indexOf("|");
  const text = doc.replace("|", "");
  return { state: pageState(text, { selection: { anchor: at }, extensions: livePreview() }), at };
}

const kindAt = (doc: string) => {
  const { state, at } = stateOf(doc);
  return mathAt(state, at);
};

/** The menu with the cursor at `|` (null: no menu). */
function menu(doc: string) {
  const { state, at } = stateOf(doc);
  const result = latexCompletions(new CompletionContext(state, at, false));
  return result && { state, from: result.from, options: result.options };
}

/** The text after choosing `label` from the menu at `|`, with `|` where the cursor lands. */
function choose(doc: string, label: string): string {
  const open = menu(doc)!;
  const option = open.options.find((option) => option.displayLabel === label || option.label === label)!;
  let state = open.state;
  const apply = option.apply!;
  if (typeof apply === "string")
    state = state.update({
      changes: { from: open.from, to: state.selection.main.head, insert: apply },
      selection: { anchor: open.from + apply.length },
    }).state;
  else
    apply(
      { state, dispatch: (tr: Transaction) => (state = tr.state) } as never,
      option as Completion,
      open.from,
      state.selection.main.head,
    );
  const head = state.selection.main.head;
  return state.sliceDoc(0, head) + "|" + state.sliceDoc(head);
}

describe("where math is", () => {
  test("finished formulas, of each kind", () => {
    expect(kindAt("a $\\fr|$ b")).toBe("inline");
    expect(kindAt("a \\(\\fr|\\) b")).toBe("inline");
    expect(kindAt("$$\n\\fr|\n$$")).toBe("display");
    expect(kindAt("\\[\n\\fr|\n\\]")).toBe("display");
    expect(kindAt("```math\n\\fr|\n```")).toBe("display");
  });

  test("a formula still being typed, with no closing delimiter yet", () => {
    expect(kindAt("a $\\fr|")).toBe("inline");
    expect(kindAt("a \\(\\fr|")).toBe("inline");
    expect(kindAt("$$\n\\fr|")).toBe("display");
    expect(kindAt("\\[\n\\fr|")).toBe("display");
    expect(kindAt("First line\nand then $\\fr|")).toBe("inline");
    expect(kindAt("## Energy $E = \\fr|")).toBe("inline");
    expect(kindAt("- an item $\\al|")).toBe("inline");
  });

  test("not math: plain text, code, after a formula, prices", () => {
    expect(kindAt("plain \\fr|")).toBeNull();
    expect(kindAt("`$\\fr|`")).toBeNull();
    expect(kindAt("```\n$\\fr|\n```")).toBeNull();
    expect(kindAt("$x$ and \\fr|")).toBeNull();
    expect(kindAt("```python\n\\fr|")).toBeNull();
  });
});

describe("the \\ menu", () => {
  test("opens on \\ in math, from the backslash", () => {
    const open = menu("$x + \\|");
    expect(open?.from).toBe(5);
    expect(open?.options.map((option) => option.label)).toEqual(
      expect.arrayContaining(["\\frac", "\\alpha", "\\mathbb", "\\left(", "\\begin{pmatrix}"]),
    );
    expect(menu("$\\fr|$")?.from).toBe(1);
  });

  test("names that start with what's typed come first, then ones that contain it; no fuzzy matches", () => {
    const names = (doc: string) => menu(doc)!.options.map((option) => option.label);
    expect(names("$\\fr|")).toEqual(["\\frac", "\\dfrac", "\\tfrac", "\\mathfrak"]);
    expect(names("$\\be|")[0]).toBe("\\beta");
    expect(names("$\\arrow|")).toEqual(expect.arrayContaining(["\\rightarrow", "\\Leftarrow", "\\xrightarrow"]));
    expect(names("$\\pmat|")).toEqual(["\\begin{pmatrix}"]);
    expect(names("$\\D|")[0]).toBe("\\Delta"); // the same case first
  });

  test("stays shut outside math, and after \\\\ (a line break in TeX)", () => {
    expect(menu("plain \\|")).toBeNull();
    expect(menu("$$\n\\begin{pmatrix} a \\\\|")).toBeNull();
    expect(menu("$$\na \\\\ \\fr|")).not.toBeNull(); // a command after a line break
  });

  test("a command with arguments goes in with its fields, the cursor in the first", () => {
    expect(choose("$\\fr|", "\\frac{…}{…}")).toBe("$\\frac{|}{}");
    expect(choose("$\\mathbb|", "\\mathbb{…}")).toBe("$\\mathbb{|}");
    expect(choose("$\\al|", "\\alpha")).toBe("$\\alpha|");
    expect(choose("$\\left|", "\\left\\{ … \\right\\}")).toBe("$\\left\\{ | \\right\\}");
  });

  test("environments: on one line in inline math, on lines of their own in display math", () => {
    expect(choose("$\\begin|", "\\begin{pmatrix} … \\end{pmatrix}")).toBe("$\\begin{pmatrix} | \\end{pmatrix}");
    expect(choose("$$\n\\begin|", "\\begin{cases} … \\end{cases}")).toBe("$$\n\\begin{cases}\n|\n\\end{cases}");
  });

  test("the page's macros come first, with what they stand for and fields for their arguments", () => {
    const doc = "$\\gdef\\Var{\\operatorname{Var}} \\gdef\\pair#1#2{(#1, #2)}$\n\n$\\|";
    const options = menu(doc)!.options;
    const macros = options.filter((option) => option.boost === 2);
    expect(macros.map((option) => [option.displayLabel, option.detail])).toEqual([
      ["\\Var", "\\operatorname{Var}"],
      ["\\pair{…}{…}", "(#1, #2)"],
    ]);
    expect(choose(doc, "\\pair{…}{…}")).toBe(doc.replace("\\|", "\\pair{|}{}"));
  });
});

describe("the commands", () => {
  test("KaTeX draws every one, as previewed and as it goes in", () => {
    const fill = (template: (string | null)[]) => template.map((part) => part ?? "x").join("");
    for (const command of LATEX_COMMANDS) {
      expect(() => katex.renderToString(command.preview, { throwOnError: true }), command.preview).not.toThrow();
      expect(() => katex.renderToString(fill(command.template), { throwOnError: true }), command.label).not.toThrow();
    }
  });

  test("each goes in as written, the cursor in its first field", () => {
    for (const command of LATEX_COMMANDS) {
      const text = command.template.map((part) => part ?? "").join("");
      const cursor =
        command.template.indexOf(null) < 0 ? text.length : command.template.slice(0, command.template.indexOf(null)).join("").length;
      const typed = /^\\[a-zA-Z]*/.exec(command.label)![0]; // `\left` for `\left(`
      expect(choose(`$${typed}|`, command.shown), command.label).toBe(`$${text.slice(0, cursor)}|${text.slice(cursor)}`);
    }
  });

  test("each is listed once", () => {
    const shown = LATEX_COMMANDS.map((command) => command.shown);
    expect(new Set(shown).size).toBe(shown.length);
    expect(LATEX_COMMANDS.length).toBeGreaterThan(200);
  });
});

test("macroList reads KaTeX's macros back into TeX", () => {
  const macros: Record<string, string> = {};
  katex.renderToString("\\gdef\\R{\\mathbb{R}} \\gdef\\sq#1{\\alpha x^{#1}}", { macros, throwOnError: false });
  expect(macroList({ ...macros, "\\plain": "\\beta #1" })).toEqual([
    { name: "\\R", args: 0, definition: "\\mathbb{R}" },
    { name: "\\sq", args: 1, definition: "\\alpha x^{#1}" },
    { name: "\\plain", args: 1, definition: "\\beta #1" },
  ]);
});

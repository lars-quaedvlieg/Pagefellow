import { CompletionContext } from "@codemirror/autocomplete";
import { describe, expect, test } from "vitest";
import { columnsMarkdown, slashHandlers, slashMenu, tableMarkdown } from "./slash";
import { pageState } from "./testing";

/** The menu's choices with the cursor at `|` in `doc` (null: no menu). */
function menu(doc: string) {
  const at = doc.indexOf("|");
  const text = doc.replace("|", "");
  const extensions = slashHandlers.of({
    pickImages: () => {},
    pickFiles: () => {},
    pickTableSize: () => {},
    pickIcon: () => {},
    pages: () => [{ path: "notes/pi", title: "The Pi" }],
    linkTo: (path) => path,
    connectors: () => [{ name: "machine-status", title: "Machine status", description: "", config: {} }],
  });
  const state = pageState(text, { extensions });
  const result = slashMenu(new CompletionContext(state, at, false));
  return result && { from: result.from, names: result.options.map((option) => option.displayLabel) };
}

describe("the / menu", () => {
  test("opens at the start of a line or after a space, with everything that can go in", () => {
    const start = menu("/|");
    expect(start?.from).toBe(0);
    expect(start?.names).toEqual(expect.arrayContaining(["Image", "Table", "2 columns", "Math", "Machine status", "The Pi"]));
    expect(menu("Some text /ta|")?.from).toBe(10);
  });

  test("stays shut where / is just a character: in a word, a path, code, math", () => {
    expect(menu("and/or|")).toBeNull();
    expect(menu("see /notes/pi|")).toBeNull();
    expect(menu("`a /b|`")).toBeNull();
    expect(menu("```\n/|\n```")).toBeNull();
    expect(menu("$x /y|$")).toBeNull();
  });
});

test("tables and columns as Markdown", () => {
  expect(tableMarkdown(2, 2)).toBe("| Column 1 | Column 2 |\n| --- | --- |\n|    |    |\n|    |    |");
  expect(columnsMarkdown(2, "")).toBe("::: columns\n::: column\n\n:::\n::: column\n\n:::\n:::");
});

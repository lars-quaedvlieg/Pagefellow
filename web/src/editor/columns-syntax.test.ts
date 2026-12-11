import { describe, expect, test } from "vitest";
import { columnsOf } from "./columns-syntax";
import { markdownParser } from "./markdown";

const nodes = (doc: string) => {
  const names: string[] = [];
  markdownParser.parse(doc).iterate({ enter: (node) => void names.push(node.name) });
  return names;
};

describe("columns", () => {
  const doc = '::: columns\n::: column\nLeft **text**\n\nMore left.\n:::\n::: {.column width="40%"}\nRight\n:::\n:::';

  test("a block from `::: columns` to its close, blank lines and all", () => {
    expect(nodes(`Before\n\n${doc}\n\nAfter`)).toEqual(expect.arrayContaining(["Paragraph", "Columns", "ColumnsMark"]));
    expect(nodes(doc).filter((name) => name === "ColumnsMark")).toHaveLength(6);
    expect(nodes(doc)).not.toContain("StrongEmphasis"); // what's inside is drawn as pages of its own
  });

  test("split into its columns, with their widths and where they start", () => {
    const columns = columnsOf(doc)!;
    expect(columns.map(({ markdown, width }) => [markdown, width])).toEqual([
      ["Left **text**\n\nMore left.", null],
      ["Right", "40%"],
    ]);
    expect(doc.slice(columns[1].offset).startsWith("Right")).toBe(true);
  });

  test("divs inside a column stay in it; never closed, it isn't drawn", () => {
    expect(columnsOf("::: columns\n::: column\n::: note\nInside\n:::\n:::\n:::")!.map((c) => c.markdown)).toEqual([
      "::: note\nInside\n:::",
    ]);
    expect(columnsOf("::: columns\n::: column\nLeft\n:::")).toBeNull();
  });
});

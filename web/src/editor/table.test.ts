import { describe, expect, test } from "vitest";
import { markdownParser } from "./markdown";
import { cellsByColumn, firstNode } from "./table";

/** Each row of the first table in `markdown`, as its cells' text by column (null: an empty cell). */
function rows(markdown: string, columns: number): (string | null)[][] {
  const table = firstNode(markdownParser.parse(markdown), "Table")!;
  return table
    .getChildren("TableHeader")
    .concat(table.getChildren("TableRow"))
    .map((row) => cellsByColumn(row, columns).map((cell) => (cell ? markdown.slice(cell.from, cell.to).trim() : null)));
}

describe("table cells", () => {
  test("an empty cell keeps its column: the cells after it don't move left", () => {
    expect(rows("| | Setup | Move |\n|---|---|---|\n| Rate | 5e-5 | |\n", 3)).toEqual([
      [null, "Setup", "Move"],
      ["Rate", "5e-5", null],
    ]);
  });

  test("rows without the outer pipes (a leading pipe only marks the start of a row)", () => {
    expect(rows("a | b\n--|--\nx |\n | 2\n", 2)).toEqual([
      ["a", "b"],
      ["x", null],
      ["2", null],
    ]);
  });
});

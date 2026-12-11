import { EditorSelection } from "@codemirror/state";
import { describe, expect, test } from "vitest";
import { tabIn } from "./tab-key";
import { pageState } from "./testing";

/** `doc` after Tab (1) or Shift+Tab (-1), the selection marked: `‸` a cursor, `«…»` selected text (null: nothing happens). */
function press(doc: string, dir: 1 | -1 = 1): string | null {
  const marks = [...doc.matchAll(/[‸«»]/g)].map((match, i) => match.index - i);
  const text = doc.replace(/[‸«»]/g, "");
  const selection = marks.length === 1 ? EditorSelection.cursor(marks[0]) : EditorSelection.range(marks[0], marks[1]);
  const state = pageState(text, { selection });
  const tr = tabIn(state, dir);
  if (!tr) return null;
  const { from, to } = tr.state.selection.main;
  const out = tr.state.doc.toString();
  return from === to ? `${out.slice(0, from)}‸${out.slice(from)}` : `${out.slice(0, from)}«${out.slice(from, to)}»${out.slice(to)}`;
}

describe("Tab in a list", () => {
  test("nests the item under the one above, to where its text starts", () => {
    expect(press("- one\n- tw‸o")).toBe("- one\n  - tw‸o");
    expect(press("1. one\n2. tw‸o")).toBe("1. one\n   2. tw‸o");
    expect(press("- [ ] one\n- [ ] tw‸o")).toBe("- [ ] one\n  - [ ] tw‸o");
    expect(press("- one\n  - two\n  - thr‸ee")).toBe("- one\n  - two\n    - thr‸ee");
  });

  test("takes what's nested in the item along, and every item the selection covers", () => {
    expect(press("- one\n- tw‸o\n  - three\n- four")).toBe("- one\n  - tw‸o\n    - three\n- four");
    expect(press("- one\n- t«wo\n- thr»ee\n- four")).toBe("- one\n  - t«wo\n  - thr»ee\n- four");
  });

  test("in a quote, indents after the `>`", () => {
    expect(press("> - one\n> - tw‸o")).toBe("> - one\n>   - tw‸o");
  });

  test("does nothing to the first item: there's nothing to nest it under", () => {
    expect(press("- o‸ne\n- two")).toBeNull();
    expect(press("- one\n  - tw‸o")).toBeNull();
  });
});

describe("Shift+Tab in a list", () => {
  test("takes the item out a level, with what's nested in it", () => {
    expect(press("- one\n  - tw‸o", -1)).toBe("- one\n- tw‸o");
    expect(press("- one\n  - tw‸o\n    - three", -1)).toBe("- one\n- tw‸o\n  - three");
    expect(press("1. one\n   1. tw‸o", -1)).toBe("1. one\n1. tw‸o");
  });

  test("does nothing at the outermost level", () => {
    expect(press("- one\n- tw‸o", -1)).toBeNull();
  });
});

describe("Tab in a table", () => {
  test("goes to the next cell, its text selected; Shift+Tab to the previous", () => {
    expect(press("| ‸a | b |\n| --- | --- |\n| c |   |")).toBe("| a | «b» |\n| --- | --- |\n| c |   |");
    expect(press("| a | b‸ |\n| --- | --- |\n| c |   |")).toBe("| a | b |\n| --- | --- |\n| «c» |   |"); // the next row, past the `|---|` one
    expect(press("| a | b |\n| --- | --- |\n| c | ‸  |", -1)).toBe("| a | b |\n| --- | --- |\n| «c» |   |");
    expect(press("| a | b |\n| --- | --- |\n| ‸c |   |", -1)).toBe("| a | «b» |\n| --- | --- |\n| c |   |");
    expect(press("| ‸a | b |\n| --- | --- |", -1)).toBeNull();
  });

  test("goes into an empty cell a space in", () => {
    expect(press("| a | b |\n| --- | --- |\n| c‸ |   |")).toBe("| a | b |\n| --- | --- |\n| c | ‸  |");
  });

  test("past the last cell adds a row", () => {
    expect(press("| a | b |\n| --- | --- |\n| c | d‸ |")).toBe("| a | b |\n| --- | --- |\n| c | d |\n| ‸   |    |");
  });
});

describe("Tab in code", () => {
  test("indents, and Shift+Tab takes it back", () => {
    expect(press("```py\nif x:\n‸y\n```")).toBe("```py\nif x:\n  ‸y\n```");
    expect(press("```py\nif x:\n  ‸y\n```", -1)).toBe("```py\nif x:\n‸y\n```");
  });
});

test("elsewhere Tab does nothing (but stays in the page)", () => {
  expect(press("Some te‸xt.")).toBeNull();
  expect(press("# A head‸ing")).toBeNull();
});

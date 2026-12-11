import { describe, expect, test } from "vitest";
import { headingsOf } from "./outline";
import { pageState } from "./testing";

const outline = (doc: string) => headingsOf(pageState(doc)).map(({ level, text, line }) => [level, text, line]);

describe("headingsOf", () => {
  test("lists the headings under the title, with their level and line", () => {
    expect(outline("# Title\n\n## First\n\ntext\n\n### Deeper\n\n## Second\n")).toEqual([
      [2, "First", 3],
      [3, "Deeper", 7],
      [2, "Second", 9],
    ]);
  });

  test("reads like the heading: no marks, link targets or closing hashes", () => {
    expect(outline("## **Bold** and `code` and [a link](https://x.org) ##\n## Math $x^2$ and ~~gone~~\n")).toEqual([
      [2, "Bold and code and a link", 1],
      [2, "Math x^2 and gone", 2],
    ]);
  });

  test("skips code, keeps setext headings, and a page without a title keeps its first heading", () => {
    expect(outline("Intro\n=====\n\n```\n# not a heading\n```\n\nPart\n----\n\n## \n")).toEqual([
      [1, "Intro", 1],
      [2, "Part", 8],
    ]);
  });
});

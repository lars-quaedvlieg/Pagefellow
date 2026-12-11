import { describe, expect, it } from "vitest";
import cases from "../../../testdata/citations.json";
import { citationItems, citedIn } from "./citation-syntax";
import { markdownParser } from "./markdown";

const keysIn = (text: string) => citedIn(markdownParser.parse(text), (from, to) => text.slice(from, to)).map((cited) => cited.key);

describe("citations", () => {
  // The same cases as the backend's reader (`pagefellow/citations.py`), so both find the same keys.
  it.each(cases)("$why", ({ text, keys }) => {
    expect(keysIn(text)).toEqual(keys);
  });

  it("reads what's written around each source", () => {
    expect(citationItems("see @a, p. 3; -@b")).toEqual([
      { key: "a", at: 4, prefix: "see", suffix: "p. 3", suppressAuthor: false },
      { key: "b", at: 15, prefix: "", suffix: "", suppressAuthor: true },
    ]);
    expect(citationItems("no keys here")).toBeNull();
  });

  it("says which keys are in brackets, meant as citations whatever the library has", () => {
    const text = "As @a says, and [@b; @a].\n\nThen @c.";
    expect(citedIn(markdownParser.parse(text), (from, to) => text.slice(from, to))).toEqual([
      { key: "a", bracketed: true },
      { key: "b", bracketed: true },
      { key: "c", bracketed: false },
    ]);
  });
});

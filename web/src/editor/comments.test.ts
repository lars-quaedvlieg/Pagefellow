import { describe, expect, test } from "vitest";
import { sharedEdges } from "./comments";

/** What a suggestion is shown changing: [struck, inserted]. */
function shown(original: string, replacement: string): [string, string] {
  const { start, end } = sharedEdges(original, replacement);
  return [original.slice(start, original.length - end), replacement.slice(start, replacement.length - end)];
}

describe("a suggestion shows only what it changes, in whole words", () => {
  test("words added or replaced inside", () => {
    expect(shown("Sums of sines.", "Sums of sines and cosines.")).toEqual(["", " and cosines"]);
    expect(shown("Inline math uses dollars", "Inline math goes between single dollars")).toEqual(["uses", "goes between single"]);
  });

  test("never half a word", () => {
    expect(shown("Hello there", "Hi")).toEqual(["Hello there", "Hi"]);
    expect(shown("the lazy dog", "the lady dog")).toEqual(["lazy", "lady"]);
  });

  test("lines added after a line", () => {
    expect(shown("- [ ] Last item", "- [ ] Last item\n\n## Sharing\n\n- [ ] Share a space")).toEqual([
      "",
      "\n\n## Sharing\n\n- [ ] Share a space",
    ]);
  });
});

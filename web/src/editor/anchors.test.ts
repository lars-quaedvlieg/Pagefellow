import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { anchorAt, resolve, type Anchor } from "./anchors";

// The same cases Pagefellow's Python runs (tests/test_anchors.py): both must find the same text.
const cases = JSON.parse(readFileSync(new URL("../../../testdata/anchors.json", import.meta.url), "utf8")).resolve as {
  name: string;
  text: string;
  anchor: Anchor;
  found: [number, number] | null;
}[];

describe("resolves like Pagefellow", () => {
  test.each(cases)("$name", ({ text, anchor, found }) => {
    expect(resolve(anchor, text)).toEqual(found);
  });
});

test("an anchor holds its text and the context around it", () => {
  const text = "The quick brown fox jumps.";
  expect(anchorAt(text, 10, 19)).toEqual({ quote: "brown fox", prefix: "The quick ", suffix: " jumps.", start: 10 });
});

import { expect, test } from "vitest";
import { withFoldersAround } from "./expanded";

test("opening a page opens the folders around it, and keeps the rest open", () => {
  expect([...withFoldersAround(new Set(["x"]), "a/b/page")]).toEqual(["x", "a", "a/b"]);
});

test("with its folders open already, it's the same set (no new render)", () => {
  const open = new Set(["a", "a/b"]);
  expect(withFoldersAround(open, "a/b/page")).toBe(open);
  expect(withFoldersAround(open, "index")).toBe(open);
});

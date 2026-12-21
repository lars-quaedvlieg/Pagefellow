import { expect, test } from "vitest";
import { unescaped } from "./unescaped";

test("a bracket in a file's name is only a bracket; a letter needs no backslash, so one before it stays", () => {
  expect(unescaped("Sizes \\[EU\\].pdf")).toBe("Sizes [EU].pdf");
  expect(unescaped("the \\alpha of it")).toBe("the \\alpha of it");
});

import { expect, test } from "vitest";
import { pageState } from "./testing";
import { titleTextAt } from "./title-icon";

const at = (doc: string) => titleTextAt(pageState(doc));

test("the icon goes where the title's text starts: the first `# Heading`, past the front matter", () => {
  expect(at("# Title\n")).toBe(2);
  expect(at("---\nicon: 🚀\n---\n# Title\n")).toBe("---\nicon: 🚀\n---\n# ".length);
  expect(at("Intro.\n\n## Not it\n\n#   Title\n")).toBe("Intro.\n\n## Not it\n\n#   ".length);
  expect(at("No title here.\n")).toBeNull();
});

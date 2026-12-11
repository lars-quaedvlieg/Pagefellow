import { describe, expect, test } from "vitest";
import { iconChange, iconOf, readProperties, splitFrontMatter } from "./front-matter";

describe("front matter (the backend's rule too: tests/test_properties.py)", () => {
  test.each([
    ["---\nlocked: true\n---\n# Title\n", "locked: true"],
    ["---\ntags:\n  - a\n# a comment\n...\nText\n", "tags:\n  - a\n# a comment"],
    ["---\n\nlocked: true\n---\n", null], // a blank line first: a rule, not front matter
    ["---\nlocked: true\n\n# Title\n", null], // never closed
    ["---\nJust a sentence after a rule.\n---\n", null], // not YAML
    ["# Title\n---\nlocked: true\n---\n", null], // only at the very top
    ["---\n---\n", null],
  ])("%j", (markdown, yaml) => {
    expect(splitFrontMatter(markdown).yaml).toBe(yaml);
  });

  test("what it takes up, and what's after", () => {
    expect(splitFrontMatter("---\nlocked: true\n---\n# Title\n")).toEqual({
      yaml: "locked: true",
      head: "---\nlocked: true\n---\n",
      body: "# Title\n",
    });
  });

  test("properties, read for showing", () => {
    expect(readProperties("locked: true\ntags: [a, b]\nauthors:\n  - Ada\n  - Claude\n# a comment")).toEqual([
      ["locked", "true"],
      ["tags", "a, b"],
      ["authors", "Ada, Claude"],
    ]);
  });
});

describe("a page's icon (as tests/test_properties.py reads it)", () => {
  test.each([
    ["---\nicon: 🚀\n---\n# Title\n", "🚀"],
    ["---\nicon: 👩🏽‍💻\n---\n", "👩🏽‍💻"],
    ['---\nicon: "#️⃣"\n---\n', "#️⃣"],
    ["---\nicon: /.files/logo-3f9a2c1b.png\n---\n", "/.files/logo-3f9a2c1b.png"],
    ["---\nicon: /.files/report-3f9a2c1b.pdf\n---\n", null], // a file Pagefellow keeps, but not a picture
    ["---\nicon: https://example.com/tracker.png\n---\n", null], // never one from elsewhere
    ["---\nicon: A whole sentence is not an icon\n---\n", null],
    ["# No front matter\n", null],
  ])("%j", (markdown, icon) => {
    expect(iconOf(markdown)).toBe(icon);
  });

  const set = (markdown: string, icon: string | null) => {
    const change = iconChange(markdown, icon);
    return change ? markdown.slice(0, change.from) + change.insert + markdown.slice(change.to) : markdown;
  };

  test("set: a front matter made, a line added, or the one there changed", () => {
    expect(set("# Title\n", "🚀")).toBe("---\nicon: 🚀\n---\n# Title\n");
    expect(set("---\nlocked: true\n---\n# Title\n", "🚀")).toBe("---\nicon: 🚀\nlocked: true\n---\n# Title\n");
    expect(set("---\nlocked: true\nicon: 🐢\n---\n# Title\n", "🚀")).toBe("---\nlocked: true\nicon: 🚀\n---\n# Title\n");
    expect(set("# Title\n", "#️⃣")).toBe('---\nicon: "#️⃣"\n---\n# Title\n');
    expect(iconOf(set("# Title\n", "#️⃣"))).toBe("#️⃣");
  });

  test("taken out: its line, and the front matter if nothing else is in it", () => {
    expect(set("---\nicon: 🚀\nlocked: true\n---\n# Title\n", null)).toBe("---\nlocked: true\n---\n# Title\n");
    expect(set("---\nicon: 🚀\n---\n# Title\n", null)).toBe("# Title\n");
    expect(iconChange("# Title\n", null)).toBeNull();
  });
});

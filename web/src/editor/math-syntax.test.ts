import { GFM, parser } from "@lezer/markdown";
import { describe, expect, test } from "vitest";
import { mathSyntax } from "./math-syntax";

const markdown = parser.configure([GFM, mathSyntax]);

/** The math nodes in `text`, as `Name: source`. */
function math(text: string): string[] {
  const found: string[] = [];
  markdown.parse(text).iterate({
    enter(node) {
      if (node.name === "InlineMath" || node.name === "DisplayMath") found.push(`${node.name}: ${text.slice(node.from, node.to)}`);
    },
  });
  return found;
}

describe("inline math", () => {
  test("dollars and brackets", () => {
    expect(math("Euler: $e^{i\\pi} + 1 = 0$, Pythagoras: \\(a^2 + b^2 = c^2\\).")).toEqual([
      "InlineMath: $e^{i\\pi} + 1 = 0$",
      "InlineMath: \\(a^2 + b^2 = c^2\\)",
    ]);
  });

  test("prices and spaced dollars stay text", () => {
    expect(math("It costs $5 and $10 today.")).toEqual([]);
    expect(math("Between $ x $ spaces.")).toEqual([]);
    expect(math("Two $$ dollars.")).toEqual([]);
  });

  test("escaped delimiters are text, also inside math", () => {
    expect(math("A \\$ sign, \\\\(not math\\\\).")).toEqual([]);
    expect(math("$a \\$ b$")).toEqual(["InlineMath: $a \\$ b$"]);
    expect(math("\\(a \\\\) b\\)")).toEqual(["InlineMath: \\(a \\\\) b\\)"]);
  });

  test("math wins over emphasis and code inside it", () => {
    expect(math("$a_1 * b_2$ and `$code$`")).toEqual(["InlineMath: $a_1 * b_2$"]);
  });
});

describe("display math", () => {
  test("$$ and \\[ blocks over several lines", () => {
    expect(math("$$\n\\int_0^1 x\\,dx\n$$\n\n\\[\na = b\n\\]")).toEqual([
      "DisplayMath: $$\n\\int_0^1 x\\,dx\n$$",
      "DisplayMath: \\[\na = b\n\\]",
    ]);
  });

  test("on one line, followed by a paragraph", () => {
    expect(math("$$ x^2 $$\nText after.")).toEqual(["DisplayMath: $$ x^2 $$"]);
  });

  test("interrupts the paragraph above it", () => {
    expect(math("Some text\n$$\nx\n$$")).toEqual(["DisplayMath: $$\nx\n$$"]);
  });

  test("unclosed, it stays text", () => {
    expect(math("$$\nx\n\nMore text")).toEqual([]);
  });

  test("$$…$$ followed by more text is not a block", () => {
    expect(math("$$a$$ then text")).toEqual([]);
  });

  test("inside a list item", () => {
    expect(math("- item\n\n  $$\n  x\n  $$\n- next")).toEqual(["DisplayMath: $$\n  x\n  $$"]);
  });
});

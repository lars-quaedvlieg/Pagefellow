import { describe, expect, test } from "vitest";
import { boldParts, words } from "./bionic";
import { pageState } from "./testing";

/** `text` with each bold start in [brackets]. */
function marked(text: string, parts: [number, number][]): string {
  let out = "";
  let pos = 0;
  for (const [from, to] of parts) {
    out += `${text.slice(pos, from)}[${text.slice(from, to)}]`;
    pos = to;
  }
  return out + text.slice(pos);
}

/** The page `doc` with bionic reading's bold starts in [brackets]. */
const bionic = (doc: string) => marked(doc, boldParts(pageState(doc), 0, doc.length));

describe("words", () => {
  const plain = (text: string) =>
    marked(
      text,
      words(text).map((word) => [word.from, word.boldTo]),
    );

  test("about half of each word is bold, at least one letter", () => {
    expect(plain("a an the read reading understanding")).toBe("[a] [a]n [t]he [re]ad [read]ing [underst]anding");
  });

  test("words are letters, with the digits, accents and apostrophes that belong to them; numbers alone aren't words", () => {
    expect(plain("H2O2 café 2026 don't rock'n'roll 'quoted'")).toBe("[H2]O2 [ca]fé 2026 [don]'t [rock'n]'roll '[quo]ted'");
  });

  test("letters made of two code units aren't cut in half", () => {
    expect(plain("𝒜𝒷𝒸𝒹")).toBe("[𝒜𝒷]𝒸𝒹");
  });
});

describe("bionic reading on a page", () => {
  test("running text, in paragraphs, lists, tasks and quotes", () => {
    expect(bionic("Read this\n\n- list item\n- [x] done task\n\n> quoted words")).toBe(
      "[Re]ad [th]is\n\n- [li]st [it]em\n- [x] [do]ne [ta]sk\n\n> [quo]ted [wor]ds",
    );
  });

  test("code, math, links and bold text stay as they are", () => {
    expect(bionic("Some `inline code` and $x + y$, a [link text](https://example.com) and **strong** too")).toBe(
      "[So]me `inline code` [a]nd $x + y$, [a] [link text](https://example.com) [a]nd **strong** [t]oo",
    );
    expect(bionic("See https://example.com/page or <https://example.com>")).toBe(
      "[S]ee https://example.com/page [o]r <https://example.com>",
    );
  });

  test("headings and code blocks aren't running text", () => {
    expect(bionic("# Title here\n\n```python\nprint(hello)\n```\n\n$$\nx = y\n$$\n\nText")).toBe(
      "# Title here\n\n```python\nprint(hello)\n```\n\n$$\nx = y\n$$\n\n[Te]xt",
    );
  });

  test("only the lines asked for", () => {
    const doc = "first line\nsecond line\n\nthird paragraph";
    expect(marked(doc, boldParts(pageState(doc), doc.indexOf("second") + 2, doc.indexOf("second") + 4))).toBe(
      "first line\n[sec]ond [li]ne\n\nthird paragraph",
    );
  });
});

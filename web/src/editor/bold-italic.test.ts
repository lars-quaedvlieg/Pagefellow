import { EditorSelection } from "@codemirror/state";
import { describe, expect, test } from "vitest";
import { type Style, toggled } from "./bold-italic";
import { pageState } from "./testing";

/** `doc` after the key, the selection marked: `‸` a cursor, `«…»` selected text (null: nothing happens). */
function press(style: Style, doc: string): string | null {
  const marks = [...doc.matchAll(/[‸«»]/g)].map((match, i) => match.index - i);
  const text = doc.replace(/[‸«»]/g, "");
  const selection = marks.length === 1 ? EditorSelection.cursor(marks[0]) : EditorSelection.range(marks[0], marks[1]);
  const state = pageState(text, { selection });
  const tr = toggled(state, style);
  if (!tr) return null;
  const { from, to } = tr.state.selection.main;
  const out = tr.state.doc.toString();
  return from === to ? `${out.slice(0, from)}‸${out.slice(from)}` : `${out.slice(0, from)}«${out.slice(from, to)}»${out.slice(to)}`;
}
const bold = (doc: string) => press("StrongEmphasis", doc);
const italic = (doc: string) => press("Emphasis", doc);

/** The key pressed again undoes it. */
function both(doc: string, styled: string) {
  expect(bold(doc)).toBe(styled);
  expect(bold(styled)).toBe(doc);
}

describe("bold, with text selected", () => {
  test("puts it in marks, and takes them off again", () => {
    both("one «two» three", "one **«two»** three");
    expect(italic("one «two» three")).toBe("one *«two»* three");
    expect(italic("one *«two»* three")).toBe("one «two» three");
    expect(bold("one «**two**» three")).toBe("one «two» three"); // its marks selected with it
    expect(bold("__«one»__")).toBe("«one»"); // the other way to write it
  });

  test("keeps spaces outside the marks", () => {
    expect(bold("one« two »three")).toBe("one« **two** »three");
    expect(bold("one« »two")).toBeNull();
  });

  test("makes a phrase bold that's partly so already", () => {
    expect(bold("«one **two** three»")).toBe("**«one two three»**");
    expect(bold("one **t«wo** three»")).toBe("one **t«wo three»**");
    expect(bold("**one** «two»")).toBe("**one «two»**"); // next to bold text: one stretch
    expect(bold("**one**«two»")).toBe("**one«two»**");
  });

  test("leaves the rest of a phrase bold", () => {
    both("**one «two» three**", "**one** «two» **three**");
    expect(bold("**«one» two**")).toBe("«one» **two**");
    expect(bold("**one t«w»o**")).toBe("**one t**«w»**o**");
  });

  test("goes with italic", () => {
    expect(italic("**«one»**")).toBe("***«one»***");
    expect(bold("***«one»***")).toBe("*«one»*");
    expect(italic("***«one»***")).toBe("**«one»**");
    expect(bold("*one «two»*")).toBe("*one **«two»***");
    expect(bold("«*one* two»")).toBe("**«*one* two»**");
    expect(bold("*o«ne* two»")).toBe("***o«ne* two»**"); // marks can't cross: all of the italic
    expect(bold("**one *two «three»* four**")).toBe("**one** *two «three»* **four**");
  });

  test("takes links and code whole", () => {
    expect(bold("see «[the](/link) it»")).toBe("see **«[the](/link) it»**");
    expect(bold("see [the l«ink](/link) it»")).toBe("see **[the l«ink](/link) it»**");
    expect(bold("see [the «link»](/link)")).toBe("see [the **«link»**](/link)");
    expect(bold("see [@«key»]")).toBe("see **[@«key»]**");
    expect(bold("run «`a b`»")).toBe("run **«`a b`»**");
    expect(bold("run «it `a» b`")).toBe("run **«it `a» b`**");
    expect(bold("the «area $x^»2$")).toBe("the **«area $x^»2$**");
  });

  test("does each paragraph and item by itself, inside its own marks", () => {
    both("«one\n\ntwo»", "**«one**\n\n**two»**");
    both("«- one\n- two\n  - three»", "«- **one**\n- **two**\n  - **three»**");
    expect(bold("«1. one\n2. [ ] two»")).toBe("«1. **one**\n2. [ ] **two»**");
    both("«- [ ] one\n- [x] two»", "«- [ ] **one**\n- [x] **two»**");
    both("«> one\n> two\n>\n> three»", "«> **one\n> two**\n>\n> **three»**");
    both("«## One ##\n\ntwo»", "«## **One** ##\n\n**two»**");
    expect(bold("«One\n===\n»")).toBe("**«One**\n===\n»");
    both("«one\ntwo»", "**«one\ntwo»**"); // lines of one paragraph: one stretch
    both("«| a | b |\n|---|---|\n| one |  |»", "«| **a** | **b** |\n|---|---|\n| **one** |  |»");
  });

  test("leaves out punctuation Markdown can't end it at, next to a letter", () => {
    expect(bold("«don'»t")).toBe("**«don**'»t");
    expect(bold("**«don**'»t")).toBe("«don'»t"); // as bold as it can be: off
    expect(bold("non«-linear, »not")).toBe("non«-**linear,** »not");
    expect(bold("end«. two»")).toBe("end«. **two»**");
    expect(bold("**one« two». three**")).toBe("**one**« two». **three**");
    expect(bold("«(one)» two")).toBe("**«(one)»** two");
    expect(bold("«`code`»s")).toBeNull();
  });

  test("all of several paragraphs, if only some of it is bold", () => {
    expect(bold("«**one**\n\ntwo»")).toBe("«**one**\n\n**two»**");
  });

  test("leaves code, math, pictures and front matter alone", () => {
    expect(bold("«```\ncode\n```»")).toBeNull();
    expect(bold("```md\na «word» here\n```")).toBeNull();
    expect(bold("«one\n\n```\ncode\n```\n\n$$\nx\n$$\n\n![a](/b.png)\n\n<p>hi</p>»")).toBe(
      "**«one**\n\n```\ncode\n```\n\n$$\nx\n$$\n\n![a](/b.png)\n\n<p>hi</p>»",
    );
    expect(bold("`co«d»e`")).toBeNull();
    expect(bold("$«x»$")).toBeNull();
    expect(bold("«---\nicon: x\n---\n# One»")).toBe("«---\nicon: x\n---\n# **One»**");
  });

  test("works in columns", () => {
    both("::: columns\n::: column\n- «one»\n:::\n:::", "::: columns\n::: column\n- **«one»**\n:::\n:::");
    expect(bold("«::: columns\n::: column\none\n:::\n::: column\n```\ntwo\n```\n:::\n:::\n\nthree»")).toBe(
      "«::: columns\n::: column\n**one**\n:::\n::: column\n```\ntwo\n```\n:::\n:::\n\n**three»**",
    );
  });
});

describe("bold, with nothing selected", () => {
  test("takes the word at the cursor", () => {
    both("one t‸wo three", "one **t‸wo** three");
    both("one ‸two three", "one **‸two** three");
    both("one two‸ three", "one **two**‸ three"); // typing goes on after it
    expect(bold("I don‸'t")).toBe("I **don‸'t**");
    expect(bold("# O‸ne")).toBe("# **O‸ne**");
    expect(bold("‸- one")).toBe("- **‸one**"); // before its bullet
    expect(bold("ask @ag‸ent")).toBe("ask **@ag‸ent**");
    expect(bold("at https://a‸.b/c")).toBe("at **https://a‸.b/c**");
    expect(bold("[one](/t‸wo)")).toBe("**[one](/t‸wo)**"); // in a link's address: the link
  });

  test("takes the marks off text the cursor touches", () => {
    expect(bold("**one t‸wo**")).toBe("one t‸wo");
    expect(bold("‸**one two**")).toBe("‸one two");
    expect(bold("**one two**‸")).toBe("one two‸");
    expect(italic("**one *t‸wo***")).toBe("**one t‸wo**");
    expect(bold("**`o‸ne`**")).toBe("`o‸ne`");
  });

  test("gives marks to type in, and takes them away again", () => {
    both("one ‸", "one **‸**");
    both("‸", "**‸**");
    both("- ‸", "- **‸**");
    both("| a | ‸ | b |\n|---|---|---|", "| a | **‸** | b |\n|---|---|---|");
    expect(italic("one ‸")).toBe("one *‸*");
    expect(italic("one **‸**")).toBe("one ***‸***");
    expect(bold("one ***‸***")).toBe("one *‸*");
    expect(italic("one ***‸***")).toBe("one **‸**");
    both("*one ‸*", "*one **‸***");
    expect(italic("**one*‸*")).toBeNull(); // in the middle of bold's own mark
  });

  test("steps out at the end of what's being typed", () => {
    expect(bold("one **two‸**")).toBe("one **two**‸");
    expect(italic("one *two‸*")).toBe("one *two*‸");
    // Bold and italic together: in either order.
    expect(bold("***two‸***")).toBe("***two**‸*");
    expect(italic("***two**‸*")).toBe("***two***‸");
    expect(italic("***two‸***")).toBe("***two*‸**");
    expect(bold("***two*‸**")).toBe("***two***‸");
    // One in the other: the inner one first, else both.
    expect(italic("**one *two‸***")).toBe("**one *two*‸**");
    expect(bold("**one *two‸***")).toBe("**one *two***‸");
  });

  test("does nothing in code, math, an address or front matter", () => {
    expect(bold("```\nco‸de\n```")).toBeNull();
    expect(bold("```\n‸\n```")).toBeNull();
    expect(bold("a `co‸de` b")).toBeNull();
    expect(bold("a $x ‸+ y$ b")).toBeNull();
    expect(bold("$$\nx‸\n$$")).toBeNull();
    expect(bold("---\nicon: ‸x\n---\n# One")).toBeNull();
    expect(bold("![a](/b‸.png)")).toBeNull();
    expect(bold("[one](‸ )")).toBeNull();
    expect(bold("one\n\n--‸-")).toBeNull();
    expect(bold("| a |\n|-‸--|")).toBeNull();
    expect(bold("::: columns\n::: col‸umn\none\n:::\n:::")).toBeNull();
  });
});

import { commonmarkLanguage, markdown } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { Decoration } from "@codemirror/view";
import { describe, expect, test } from "vitest";
import { markdownExtensions } from "./markdown";
import { Portals } from "./portals";
import type { Block } from "@/blocks/block";
import type { Macros } from "./math";
import { decorate } from "./render-rules";
import { BlockWidget } from "./widgets";

/**
 * What the page shows for `doc`, with a cursor at `cursor` (none: nobody is editing): hidden
 * Markdown is left out, widgets appear as ⟨Name⟩.
 */
function shown(doc: string, cursor?: number): string {
  const state = EditorState.create({ doc, extensions: markdown({ base: commonmarkLanguage, extensions: markdownExtensions }) });
  const cursors = cursor === undefined ? [] : [EditorSelection.cursor(cursor)];
  const replaced: { from: number; to: number; widget: string }[] = [];
  decorate(state, ensureSyntaxTree(state, doc.length, 5000)!, cursors, {}, new Portals()).between(
    0,
    doc.length,
    (from, to, decoration: Decoration) => {
      const widget = decoration.spec.widget?.constructor.name;
      // `point`: it replaces text (marks and line decorations only style it)
      if ((from < to && decoration.point) || widget) replaced.push({ from, to, widget: widget ? `⟨${widget}⟩` : "" });
    },
  );
  let out = "";
  let pos = 0;
  for (const { from, to, widget } of replaced.sort((a, b) => a.from - b.from)) {
    out += doc.slice(pos, from) + widget;
    pos = Math.max(pos, to);
  }
  return out + doc.slice(pos);
}

/** The fenced blocks `doc` draws as views: their language, and an algorithm's number and macros. */
function blocks(doc: string, macros: Macros = {}, cursor?: number) {
  const state = EditorState.create({ doc, extensions: markdown({ base: commonmarkLanguage, extensions: markdownExtensions }) });
  const cursors = cursor === undefined ? [] : [EditorSelection.cursor(cursor)];
  const found: Partial<Block>[] = [];
  decorate(state, ensureSyntaxTree(state, doc.length, 5000)!, cursors, macros, new Portals()).between(
    0,
    doc.length,
    (_, __, decoration) => {
      const widget = decoration.spec.widget;
      if (widget instanceof BlockWidget) {
        const { lang, number, macros } = widget.block;
        found.push(lang === "algorithm" ? { lang, number, macros } : { lang });
      }
    },
  );
  return found;
}

/** The links `doc` shows, by where they lead. */
function links(doc: string): string[] {
  const state = EditorState.create({ doc, extensions: markdown({ base: commonmarkLanguage, extensions: markdownExtensions }) });
  const hrefs: string[] = [];
  decorate(state, ensureSyntaxTree(state, doc.length, 5000)!, [], {}, new Portals()).between(0, doc.length, (_, __, decoration) => {
    const href = decoration.spec.attributes?.["data-href"];
    if (href) hrefs.push(href);
  });
  return hrefs;
}

describe("inline syntax hides unless the cursor touches it", () => {
  test("emphasis, code, escapes", () => {
    expect(shown("Some **bold**, _em_, `code` and \\$5")).toBe("Some bold, em, code and $5");
    expect(shown("Some **bold** text", 8)).toBe("Some **bold** text");
    expect(shown("Some **bold** and _em_", 8)).toBe("Some **bold** and em"); // only what it touches
  });

  test("backticks as text: escaped, or in a code span with more backticks; bare, they start code", () => {
    expect(shown("**Type \\`\\`\\` and a name** (```ma)")).toBe("Type ``` and a name (```ma)");
    expect(shown("**Type `` ``` `` and a name** (`` ```ma ``)")).toBe("Type  ```  and a name ( ```ma )");
    expect(shown("**Type ``` and a name** (```ma)")).toBe("**Type  and a name** (ma)"); // what an agent once wrote
  });

  test("inline math becomes a formula", () => {
    expect(shown("Euler: $e^{i\\pi}$ and \\(x\\).")).toBe("Euler: ⟨MathWidget⟩ and ⟨MathWidget⟩.");
    expect(shown("Euler: $e^{i\\pi}$.", 9)).toBe("Euler: $e^{i\\pi}$.");
  });

  test("links show their text", () => {
    expect(shown("See [the docs](https://example.com) or <https://x.y>.")).toBe("See the docs or https://x.y.");
    expect(shown("See [the docs](https://example.com).", 6)).toBe("See [the docs](https://example.com).");
  });
});

describe("line syntax hides unless the cursor is on its line", () => {
  test("headings", () => {
    expect(shown("## Part two ##\n\ntext")).toBe("Part two\n\ntext");
    expect(shown("## Part two\n\ntext", 13)).toBe("Part two\n\ntext");
    expect(shown("## Part two\n\ntext", 5)).toBe("## Part two\n\ntext");
  });

  test("quotes and rules", () => {
    expect(shown("> quoted\n\n---")).toBe("quoted\n\n");
  });
});

describe("blocks become widgets unless the cursor is inside", () => {
  test("fences, display math and tables", () => {
    expect(shown("Intro\n\n```py\nx = 1\n```")).toBe("Intro\n\n⟨BlockWidget⟩");
    expect(shown("$$\nx^2\n$$\n\n```math\ny\n```")).toBe("⟨MathWidget⟩\n\n⟨MathWidget⟩");
    expect(shown("| a | b |\n|---|---|\n| 1 | 2 |")).toBe("⟨TableWidget⟩");
    expect(shown("Intro\n\n```py\nx = 1\n```", 12)).toBe("Intro\n\n```py\nx = 1\n```");
  });

  test("display math being edited is drawn below its TeX", () => {
    expect(shown("$$\nx^2\n$$", 4)).toBe("$$\nx^2\n$$⟨MathWidget⟩");
  });

  test("algorithms with a caption are numbered in page order, as in LaTeX; they get the page's macros", () => {
    const fence = (body: string) => "```algorithm\n" + body + "\n```";
    const doc = [
      fence("\\caption{A}\n\\State a"),
      fence("\\State untitled"),
      "- " + fence("\\caption{B}\n\\State b").replaceAll("\n", "\n  "),
      "```py\nx\n```",
    ].join("\n\n");
    const macros = { "\\E": "\\mathbb{E}" };
    expect(blocks(doc, macros)).toEqual([
      { lang: "algorithm", number: 1, macros },
      { lang: "algorithm", number: undefined, macros },
      { lang: "algorithm", number: 2, macros }, // in a list, too
      { lang: "py" },
    ]);
    // The first being edited (its Markdown shows): it still counts, so the next is still 2.
    expect(blocks(doc, macros, doc.indexOf("State a")).map((block) => block.number)).toEqual([undefined, 2, undefined]);
  });
});

describe("images", () => {
  test("alone on a line: a block, which stays below its Markdown while that line is edited", () => {
    expect(shown("Text\n\n![a chart](/.files/c-12345678.png)\n\nMore")).toBe("Text\n\n⟨ImageWidget⟩\n\nMore");
    expect(shown("![a chart](/.files/c.png)", 3)).toBe("![a chart](/.files/c.png)⟨ImageWidget⟩");
  });

  test("alone, its Markdown wrapped onto two lines (copied from a terminal): still a block", () => {
    expect(shown("Text\n\n![a\n    chart](/.files/c-12345678.png)\n\nMore")).toBe("Text\n\n⟨ImageWidget⟩\n\nMore");
    expect(shown("![a\n    chart](/.files/c.png)", 3)).toBe("![a\n    chart](/.files/c.png)⟨ImageWidget⟩");
    expect(shown("Text and ![a\n    chart](/.files/c.png)")).toBe("Text and ⟨ImageWidget⟩"); // in running text: inline
  });

  test("in running text: inline; never from a link that would run code", () => {
    expect(shown("An ![icon](i.png) here")).toBe("An ⟨ImageWidget⟩ here");
    expect(shown("An ![icon](i.png) here", 5)).toBe("An ![icon](i.png) here");
    expect(shown("![x](javascript:alert(1))")).toBe("![x](javascript:alert(1))");
  });
});

describe("lists", () => {
  test("bullets, tasks and numbers", () => {
    expect(shown("- one\n  - nested\n- [x] done\n1. first")).toBe(
      "⟨BulletWidget⟩one\n⟨BulletWidget⟩nested\n⟨CheckboxWidget⟩done\n1. first",
    );
  });

  test("the marker shows while the cursor is on it", () => {
    expect(shown("- one", 0)).toBe("- one");
    expect(shown("- one", 4)).toBe("⟨BulletWidget⟩one");
  });

  test("a numbered task: the number, then a box that takes the space after it", () => {
    expect(shown("1. [x] first\n2. [ ] second")).toBe("1. ⟨CheckboxWidget⟩first\n2. ⟨CheckboxWidget⟩second");
  });

  test("done tasks read quieter, wrapped lines too; numbered tasks indent past their box", () => {
    expect(lineClasses("- [x] done\n  still done\n- [ ] open\n\n1. [ ] numbered")).toEqual([
      "cm-list-item cm-task-done",
      "cm-list-more cm-task-done",
      "cm-list-item",
      "",
      "cm-list-item cm-numbered-task",
    ]);
  });
});

/** The classes line decorations give each line of `doc`. */
function lineClasses(doc: string): string[] {
  const state = EditorState.create({ doc, extensions: markdown({ base: commonmarkLanguage, extensions: markdownExtensions }) });
  const classes = Array.from({ length: state.doc.lines }, () => "");
  decorate(state, ensureSyntaxTree(state, doc.length, 5000)!, [], {}, new Portals()).between(0, doc.length, (from, _, decoration) => {
    if (String(decoration.spec.attributes?.style).startsWith("--depth")) classes[state.doc.lineAt(from).number - 1] = decoration.spec.class;
  });
  return classes;
}

test("nothing shows as Markdown when nobody is editing", () => {
  expect(shown("# Title\n\n**b** $x$ [l](https://a.b)\n\n```py\nx\n```")).toBe("Title\n\nb ⟨MathWidget⟩ l\n\n⟨BlockWidget⟩");
});

test("links that would run code never become links", () => {
  expect(links("[a](javascript:alert(1)) [b](data:text/html,x) [c](https://ok.example) [d](notes/math) www.example.com")).toEqual([
    "https://ok.example",
    "notes/math",
    "https://www.example.com",
  ]);
});

describe("front matter", () => {
  const page = "---\nlocked: true\ntags: [a, b]\n---\n# Title\n\nText.";

  test("shows as a row of properties, its YAML while a cursor is inside", () => {
    expect(shown(page)).toBe("⟨PropertiesWidget⟩\nTitle\n\nText.");
    expect(shown(page, 6)).toContain("locked: true");
  });

  test("leaves out the icon, which shows before the title; with nothing else, nothing shows", () => {
    expect(shown("---\nicon: 🚀\nlocked: true\n---\n# Title\n")).toBe("⟨PropertiesWidget⟩\nTitle\n");
    expect(shown("---\nicon: 🚀\n---\n# Title\n")).toBe("\nTitle\n");
    expect(shown("---\nicon: 🚀\n---\n# Title\n", 6)).toContain("icon: 🚀"); // the cursor in it: its YAML
  });

  test("only at the very top, only YAML, only closed", () => {
    expect(shown("# Title\n\n---\nlocked: true\n---\n")).not.toContain("PropertiesWidget");
    expect(shown("---\nJust a sentence after a rule.\n---\n")).not.toContain("PropertiesWidget");
    expect(shown("---\nlocked: true\n\n# Title\n")).not.toContain("PropertiesWidget"); // not closed yet: its YAML shows
  });
});

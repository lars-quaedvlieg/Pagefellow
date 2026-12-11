import { EditorState } from "@codemirror/state";
import { describe, expect, test } from "vitest";
import { altOf, embedMarkdown, embedName } from "./uploads";

describe("putting an image in a page", () => {
  const at = (doc: string, marker = "|") => ({ state: EditorState.create({ doc: doc.replace(marker, "") }), pos: doc.indexOf(marker) });

  test("on an empty line: just the image", () => {
    const { state, pos } = at("Before\n\n|\n\nAfter");
    expect(embedMarkdown(state, pos, "chart", "/.files/c-1.png")).toBe("![chart](/.files/c-1.png)");
  });

  test("next to text: a paragraph of its own", () => {
    const { state, pos } = at("Some text|");
    expect(embedMarkdown(state, pos, "chart", "/x.png")).toBe("\n\n![chart](/x.png)");
    const middle = at("Some| text");
    expect(embedMarkdown(middle.state, middle.pos, "chart", "/x.png")).toBe("\n\n![chart](/x.png)\n\n");
  });

  test("brackets in what it shows are escaped", () => {
    const { state, pos } = at("|");
    expect(embedMarkdown(state, pos, "a [b]", "/x.png")).toBe("![a \\[b\\]](/x.png)");
  });

  test("what an image is called, in words", () => {
    expect(altOf(new File([], "loss_curve-2.png"))).toBe("loss curve 2");
    expect(altOf(new File([], ".png"))).toBe("image");
    expect(altOf(new File([], "firms_by-sector.plotly.json"))).toBe("firms by sector"); // a Plotly figure
  });

  test("a file keeps its name as it is: what it's called, and what a download is called", () => {
    expect(embedName(new File([], "Annual_report 2025.pdf"), "/.files/annual-report-2025-0a1b2c3d.pdf")).toBe("Annual_report 2025.pdf");
    expect(embedName(new File([], "loss_curve.png"), "/.files/loss-curve-0a1b2c3d.png")).toBe("loss curve"); // a picture, in words
  });
});

import { describe, expect, test } from "vitest";
import { sizeOf, titleText, withSize } from "./figure";

describe("image sizes, Obsidian's way", () => {
  test("a size after the last | of the alt text", () => {
    expect(sizeOf("A chart|50%")).toEqual({ alt: "A chart", width: "50%", height: null });
    expect(sizeOf("A chart | 300")).toEqual({ alt: "A chart", width: "300px", height: null });
    expect(sizeOf("A chart|300x200")).toEqual({ alt: "A chart", width: "300px", height: "200px" });
    expect(sizeOf("A chart|150%").width).toBe("100%"); // never wider than the page
  });

  test("anything else is just alt text", () => {
    expect(sizeOf("A | B")).toEqual({ alt: "A | B", width: null, height: null });
    expect(sizeOf("chart|wide")).toEqual({ alt: "chart|wide", width: null, height: null });
  });

  test("changing it keeps the alt text", () => {
    expect(withSize("A chart|300", "50%")).toBe("A chart|50%");
    expect(withSize("A chart", "25%")).toBe("A chart|25%");
    expect(withSize("A chart|50%", "")).toBe("A chart");
  });

  test("captions are the title's text", () => {
    expect(titleText('"Loss over a day"')).toBe("Loss over a day");
    expect(titleText("'It\\'s late'")).toBe("It's late");
    expect(titleText("(Round)")).toBe("Round");
  });
});

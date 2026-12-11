import { describe, expect, test } from "vitest";
import { folderOf, inFolder, isBlank, isWithin, relativeLink, slugify, titleOfPath, withTitle } from "./pages";

test("names come from titles", () => {
  expect(slugify("Fourier séries!")).toBe("fourier-series");
  expect(slugify("  The Pi: setup & notes ")).toBe("the-pi-setup-notes");
  expect(slugify("???")).toBe("untitled");
  expect(slugify("Index")).toBe("index-page"); // a page's own file, never an address
  expect(slugify("word ".repeat(40)).length).toBeLessThanOrEqual(80); // as Pagefellow's `address_of`
});

test("a page made at an address is titled after it, and its title keeps it there", () => {
  expect(titleOfPath("index")).toBe("Home");
  expect(titleOfPath("notes/fourier-series")).toBe("Fourier series");
  expect(titleOfPath("notes/index")).toBe("Notes");
  expect(titleOfPath("nope/nothing_here")).toBe("Nothing here");
  for (const path of ["notes/fourier-series", "nope/nothing", "projects/hub-2"])
    expect(slugify(titleOfPath(path))).toBe(path.split("/").pop());
});

describe("paths", () => {
  test("folders", () => {
    expect(folderOf("a/b/page")).toBe("a/b");
    expect(folderOf("page")).toBe("");
    expect(inFolder("", "x")).toBe("x");
    expect(inFolder("a/b", "x")).toBe("a/b/x");
  });

  test("within a folder, not just sharing its start", () => {
    expect(isWithin("notes/math", "notes")).toBe(true);
    expect(isWithin("notes", "notes")).toBe(true);
    expect(isWithin("notebook/x", "notes")).toBe(false);
  });
});

test("the title line is replaced, or added", () => {
  expect(withTitle("# Old\n\nText", "New")).toBe("# New\n\nText");
  expect(withTitle("Text only", "New")).toBe("# New\n\nText only");
  expect(withTitle("---\nlocked: true\n---\n# Old\n\nText", "New")).toBe("---\nlocked: true\n---\n# New\n\nText"); // front matter stays on top
  expect(withTitle("---\nlocked: true\n---\nText", "New")).toBe("---\nlocked: true\n---\n# New\n\nText");
});

test("a page is blank with nothing but its title", () => {
  expect(isBlank("# New page\n\n")).toBe(true);
  expect(isBlank("")).toBe(true);
  expect(isBlank("# New page\n\nA word.")).toBe(false);
});

describe("relativeLink", () => {
  test("links like the pages do: relative, without .md, a folder's own page by its folder", () => {
    expect(relativeLink("projects/hub/index", "projects/hub/ideas")).toBe("ideas");
    expect(relativeLink("projects/hub/ideas", "notes/pi")).toBe("../../notes/pi");
    expect(relativeLink("index", "notes/pi")).toBe("notes/pi");
    expect(relativeLink("notes/pi", "index")).toBe("../");
    expect(relativeLink("notes/pi", "notes/index")).toBe("./");
    expect(relativeLink("notes/pi", "projects/hub/index")).toBe("../projects/hub/");
    expect(relativeLink("projects/hub/ideas", "projects/hub/sub/x")).toBe("sub/x");
  });
});

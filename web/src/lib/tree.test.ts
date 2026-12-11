import { describe, expect, it } from "vitest";
import type { Folder } from "@/api";
import {
  allFolders,
  allPlaces,
  allPages,
  canMoveInto,
  entriesOf,
  filterTree,
  findFolder,
  foldersAround,
  hasPagesInside,
  homeOf,
  indexPageOf,
  movedInto,
  orderNameOf,
  ownPageOf,
  pagesWithPagesInside,
  reordered,
  shareTargetOf,
  spacesOf,
  stepped,
  type Entry,
} from "./tree";

/** A folder as Pagefellow sends it; `order` defaults to folders first, then pages, as given. */
const folder = (path: string, title: string, folders: Folder[], pages: Folder["pages"], extra: Partial<Folder> = {}): Folder => ({
  name: path.split("/").pop()!,
  path,
  title,
  space: false,
  folders,
  pages,
  order: [...folders.map((f) => `${f.name}/`), ...pages.filter((p) => !p.path.endsWith("index")).map((p) => p.path.split("/").pop()!)],
  ...extra,
});

const tree: Folder = folder(
  "",
  "Home",
  [
    folder(
      "notes",
      "Notes",
      [folder("notes/deep", "deep", [], [{ path: "notes/deep/x", title: "X", locked: false }])],
      [
        { path: "notes/index", title: "Notes", locked: false },
        { path: "notes/a", title: "A", locked: false },
      ],
      { space: true },
    ),
  ],
  [
    { path: "index", title: "Home", locked: false },
    { path: "about", title: "About", locked: false },
  ],
);

describe("tree helpers", () => {
  it("lists the folders around a page, outermost first", () => {
    expect(foldersAround("a/b/page")).toEqual(["a", "a/b"]);
    expect(foldersAround("index")).toEqual([]);
  });

  it("lists what's in a folder in its order, without its own page", () => {
    expect(entriesOf(tree).map(orderNameOf)).toEqual(["notes/", "about"]);
    expect(entriesOf({ ...tree, order: ["about", "notes/"] }).map(orderNameOf)).toEqual(["about", "notes/"]);
    expect(entriesOf({ ...tree, order: ["about"] }).map(orderNameOf)).toEqual(["about", "notes/"]); // missed: after
  });

  it("flattens all pages with their folder trail, in reading order", () => {
    expect(allPages(tree).map(({ page, folders }) => `${folders.join("/")}:${page.title}`)).toEqual([
      ":Home",
      "Notes:Notes",
      "Notes/deep:X",
      "Notes:A",
      ":About",
    ]);
  });

  it("finds folders and their index pages", () => {
    expect(findFolder(tree, "notes/deep")?.name).toBe("deep");
    expect(findFolder(tree, "nope")).toBeUndefined();
    expect(indexPageOf(findFolder(tree, "notes")!)?.title).toBe("Notes");
    expect(indexPageOf(findFolder(tree, "notes/deep")!)).toBeUndefined();
  });

  it("gives every folder its page, written or not, and tells which have pages inside", () => {
    expect(ownPageOf(findFolder(tree, "notes")!)).toBe("notes/index");
    expect(ownPageOf(findFolder(tree, "notes/deep")!)).toBe("notes/deep/index"); // blank until written
    expect(ownPageOf(tree)).toBe("index");
    expect(hasPagesInside(findFolder(tree, "notes")!)).toBe(true);
    expect([...pagesWithPagesInside(tree)]).toEqual(["notes/index", "notes/deep/index"]);
    const emptied = folder("old", "Old", [], [{ path: "old/index", title: "Old", locked: false }]);
    expect(hasPagesInside(emptied)).toBe(false); // only its own page: it shows as a page
  });

  it("offers every page as a place to put another inside, in reading order", () => {
    expect(allPlaces(tree).map(({ path, folder }) => `${path}${folder ? "/" : ""}`)).toEqual([
      "notes/",
      "notes/deep/",
      "notes/deep/x",
      "notes/a",
      "about",
    ]);
  });

  it("goes home to the top-level page, else to the first page in the sidebar", () => {
    expect(homeOf(tree)).toBe("index");
    const inFolders = { ...tree, pages: tree.pages.filter((page) => page.path !== "index") };
    expect(homeOf(inFolders)).toBe("notes/index");
    expect(homeOf({ ...inFolders, order: ["about", "notes/"] })).toBe("about");
    expect(homeOf(folder("", "Home", [], []))).toBe("index"); // no pages at all: there's nowhere else
  });
});

describe("moving", () => {
  const notes = tree.folders[0];
  const deep = notes.folders[0];
  const page = (path: string): Entry => ({ kind: "page", page: { path, title: path, locked: false } });
  const inside = (f: Folder): Entry => ({ kind: "folder", folder: f });

  it("lists every folder, in reading order", () => {
    expect(allFolders(tree).map((f) => f.path)).toEqual(["notes", "notes/deep"]);
  });

  it("moves somewhere else, never a folder into itself, never a folder's own page alone", () => {
    expect(canMoveInto(page("notes/a"), "notes/deep")).toBe(true);
    expect(canMoveInto(page("notes/a"), "")).toBe(true);
    expect(canMoveInto(page("notes/a"), "notes")).toBe(false); // already there
    expect(canMoveInto(page("notes/index"), "")).toBe(false); // moves with its folder
    expect(canMoveInto(page("notes/a"), "notes/b")).toBe(true); // inside a page without pages yet
    expect(canMoveInto(page("notes/a"), "notes/a")).toBe(false); // never inside itself
    expect(canMoveInto(inside(deep), "")).toBe(true);
    expect(canMoveInto(inside(notes), "notes/deep")).toBe(false); // into itself
    expect(canMoveInto(inside(notes), "notes")).toBe(false);
  });

  it("keeps the name, in the new folder", () => {
    expect(movedInto(page("notes/a"), "notes/deep")).toBe("notes/deep/a");
    expect(movedInto(inside(deep), "")).toBe("deep");
  });
});

describe("order", () => {
  it("puts a name before or after another", () => {
    expect(reordered(["a", "b", "c"], "c", "a", "before")).toEqual(["c", "a", "b"]);
    expect(reordered(["a", "b", "c"], "a", "b", "after")).toEqual(["b", "a", "c"]);
    expect(reordered(["a", "b"], "new", "b", "before")).toEqual(["a", "new", "b"]);
  });

  it("steps a name up or down, staying put at the ends", () => {
    expect(stepped(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(stepped(["a", "b", "c"], "c", 1)).toEqual(["a", "b", "c"]);
  });
});

describe("spaces and filtering", () => {
  it("finds the spaces", () => {
    expect(spacesOf(tree).map((s) => s.path)).toEqual(["notes"]);
  });

  it("keeps matching pages and the folders around them", () => {
    const pathsOf = (folder: Folder | null) => (folder ? allPages(folder).map(({ page }) => page.path) : null);
    expect(pathsOf(filterTree(tree, "x"))).toEqual(["notes/index", "notes/deep/x"]); // the folders' own pages stay as their links
    expect(pathsOf(filterTree(tree, "ABOUT"))).toEqual(["about"]);
    expect(pathsOf(filterTree(tree, "home"))).toEqual(["index"]);
    expect(pathsOf(filterTree(tree, "notes"))).toEqual(["notes/index", "notes/deep/x", "notes/a"]); // a matching folder keeps all
    expect(filterTree(tree, "zzz")).toBeNull();
    expect(filterTree(tree, "  ")).toBe(tree);
  });
});

describe("sharing", () => {
  it("shares a folder's own page as its folder, but never the top's as everything", () => {
    expect(shareTargetOf({ path: "learning/index", title: "Learning" })).toEqual({ kind: "folder", path: "learning", title: "Learning" });
    expect(shareTargetOf({ path: "notes/deep/index", title: "Deep" })).toEqual({ kind: "folder", path: "notes/deep", title: "Deep" });
    expect(shareTargetOf({ path: "notes/a", title: "A" })).toEqual({ kind: "page", path: "notes/a", title: "A" });
    expect(shareTargetOf({ path: "index", title: "Home" })).toEqual({ kind: "page", path: "index", title: "Home" });
  });
});

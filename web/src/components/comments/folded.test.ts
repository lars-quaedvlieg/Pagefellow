import { describe, expect, it } from "vitest";
import type { Thread } from "@/api";
import { getFolds, isFolded, readFolds, setFolded } from "./folded";

const ME = { name: "Sam", agent: false, guest: false };
const thread = (id: string, ...minutes: number[]): Thread => ({
  id,
  anchor: null,
  resolved: false,
  comments: minutes.map((m, i) => ({
    id: `${id}-${i}`,
    author: ME,
    created: `2026-12-09T10:${String(m).padStart(2, "0")}:00+00:00`,
    body: "…",
  })),
  runs: [],
  continued: [],
});

describe("folded threads", () => {
  it("fold and unfold, per page", () => {
    const t = thread("t", 1, 2);
    setFolded("notes/a", [t], true);
    expect(isFolded(getFolds(), "notes/a", t)).toBe(true);
    expect(isFolded(getFolds(), "notes/b", t)).toBe(false); // another page's thread of that id
    setFolded("notes/a", [t], false);
    expect(isFolded(getFolds(), "notes/a", t)).toBe(false);
  });

  it("a comment written after it was folded unfolds it: a reply is never hidden", () => {
    setFolded("notes/a", [thread("u", 1, 2)], true);
    expect(isFolded(getFolds(), "notes/a", thread("u", 1, 2))).toBe(true);
    expect(isFolded(getFolds(), "notes/a", thread("u", 1, 2, 9))).toBe(false);
  });

  it("what was stored: anything not understood is left out", () => {
    expect(readFolds('{"notes/a#t":1765274400000,"notes/a#u":"yes"}')).toEqual({ "notes/a#t": 1765274400000 });
    expect(readFolds("not json")).toEqual({});
    expect(readFolds(null)).toEqual({});
  });
});

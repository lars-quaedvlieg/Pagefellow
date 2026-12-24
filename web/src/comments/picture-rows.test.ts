import { describe, expect, it } from "vitest";
import { pictureRows, shapeOf } from "./picture-rows";

const photo = { width: 1600, height: 900 };
const portrait = { width: 700, height: 900 };
const screenshot = { width: 1080, height: 2400 }; // a phone's
const WIDE = 544; // the inbox
const PHONE = 326;
const PANEL = 240; // beside a page

const counts = (pictures: { width: number; height: number }[], width: number) =>
  pictureRows(pictures, width).map((row) => row.pictures.length);

describe("the rows of a comment's pictures", () => {
  it("puts two side by side, also where it's narrow", () => {
    for (const width of [WIDE, PHONE, PANEL]) expect(counts([photo, portrait], width)).toEqual([2]);
  });

  it("fills rows of up to three evenly", () => {
    const some = (count: number) => counts(Array(count).fill(portrait), WIDE);
    expect([1, 3, 4, 5, 6, 7].map(some)).toEqual([[1], [3], [2, 2], [3, 2], [3, 3], [3, 2, 2]]);
  });

  it("puts fewer in a row that would be too low to see anything in", () => {
    expect(counts([photo, photo, photo], WIDE)).toEqual([3]);
    expect(counts([photo, photo, photo], PHONE)).toEqual([2, 1]);
    expect(counts([photo, photo], PANEL)).toEqual([1, 1]);
  });

  it("keeps the order they came in", () => {
    const named = [1, 2, 3, 4].map((at) => ({ ...portrait, at }));
    expect(pictureRows(named, WIDE).flatMap((row) => row.pictures.map(({ at }) => at))).toEqual([1, 2, 3, 4]);
  });

  it("shows one alone at most 320 px long, but a wide line of text tall enough to read", () => {
    expect(pictureRows([screenshot], WIDE)[0].tallest).toBe(320);
    expect(pictureRows([photo], WIDE)[0].tallest * shapeOf(photo)).toBeCloseTo(320);
    expect(pictureRows([{ width: 2000, height: 250 }], WIDE)[0].tallest).toBe(96);
  });

  it("never blows a small picture up, but gives it a tile to click", () => {
    expect(pictureRows([{ width: 100, height: 90 }], WIDE)[0].tallest).toBe(90);
    expect(pictureRows([{ width: 1, height: 1 }], WIDE)[0].tallest).toBe(48);
  });

  it("gives a sliver, or a picture without a size, a tile of an ordinary shape", () => {
    expect(shapeOf({ width: 1000, height: 20_000 })).toBe(0.4);
    expect(shapeOf({ width: 20_000, height: 100 })).toBe(8);
    expect(shapeOf({ width: 0, height: 0 })).toBe(1);
  });
});

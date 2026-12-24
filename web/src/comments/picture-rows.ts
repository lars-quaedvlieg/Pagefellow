/** How the pictures attached to a comment share its width: in rows, each row's pictures equally tall and none cut off. */

export interface Size {
  width: number;
  height: number;
}

const PER_ROW = 3;
const TALLEST = 224; // px, a row's pictures
const LOWEST = 80; // a row less tall than this isn't one: fewer pictures go in it
const ALONE = 320; // px, the longest side of a comment's only picture …
const ALONE_LOWEST = 96; // … unless it's so wide (a line of text) that nothing could be seen in it
const SMALLEST = 48; // a picture of a few px still has a tile to click

export const GAP = 8;

/** Its tile's shape, width over height: the picture's own, but never a sliver (one that is has room around it). */
export const shapeOf = ({ width, height }: Size) => (width && height ? Math.min(Math.max(width / height, 0.4), 8) : 1);

/** Rows of up to three, evenly filled (four are two and two), in `width` px. Each with how tall it may be at most. */
export function pictureRows<Picture extends Size>(pictures: Picture[], width: number): { pictures: Picture[]; tallest: number }[] {
  const rows: Picture[][] = [];
  let rest = pictures;
  while (rest.length) {
    let count = Math.ceil(rest.length / Math.ceil(rest.length / PER_ROW));
    while (count > 1 && rowHeight(rest.slice(0, count), width) < LOWEST) count--;
    rows.push(rest.slice(0, count));
    rest = rest.slice(count);
  }
  return rows.map((row) => {
    const own = Math.max(SMALLEST, ...row.map((picture) => picture.height)); // never blown up
    const most = pictures.length === 1 ? Math.min(ALONE, Math.max(ALONE / shapeOf(row[0]), ALONE_LOWEST)) : TALLEST;
    return { pictures: row, tallest: Math.min(own, most) };
  });
}

/** How tall a row is when it fills `width`. */
const rowHeight = (row: Size[], width: number) =>
  (width - GAP * (row.length - 1)) / row.reduce((sum, picture) => sum + shapeOf(picture), 0);

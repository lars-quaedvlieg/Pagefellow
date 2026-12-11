import { describe, expect, it } from "vitest";
import { readShown } from "./shown-branch";

describe("the branch shown in each thread, as stored", () => {
  it("keeps a comment for each thread; anything else is left out", () => {
    expect(readShown('{"th-1": "c-4", "th-2": 3, "th-3": null}')).toEqual({ "th-1": "c-4" });
    expect(readShown("[1, 2]")).toEqual({});
    expect(readShown("not json")).toEqual({});
    expect(readShown(null)).toEqual({});
  });
});

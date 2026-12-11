import { describe, expect, test } from "vitest";
import { readSettings } from "./settings";

const DEFAULTS = { theme: "system", bionicReading: false, commentsWidth: 320, space: null };

describe("readSettings", () => {
  test("nothing stored: the defaults", () => {
    expect(readSettings(null)).toEqual(DEFAULTS);
  });

  test("what was stored", () => {
    expect(readSettings('{"theme":"light","bionicReading":true,"commentsWidth":480,"space":"projects/orbit"}')).toEqual({
      theme: "light",
      bionicReading: true,
      commentsWidth: 480,
      space: "projects/orbit",
    });
  });

  test("anything not understood is its default; the rest is kept", () => {
    expect(readSettings('{"theme":"sepia","bionicReading":true}')).toEqual({ ...DEFAULTS, bionicReading: true });
    expect(readSettings('{"theme":"dark","bionicReading":"yes"}')).toEqual({ ...DEFAULTS, theme: "dark" });
    expect(readSettings('{"commentsWidth":40}')).toEqual(DEFAULTS); // too narrow to read
    expect(readSettings('{"commentsWidth":"wide"}')).toEqual(DEFAULTS);
    expect(readSettings("not json")).toEqual(DEFAULTS);
    expect(readSettings("[1, 2]")).toEqual(DEFAULTS);
  });
});

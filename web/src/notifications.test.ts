import { describe, expect, test } from "vitest";
import { keyBytes } from "./notifications";

describe("keyBytes", () => {
  test("a base64url key, without padding, as the bytes it stands for", () => {
    const bytes = Uint8Array.from({ length: 65 }, (_, i) => (i * 37 + 4) % 256);
    const base64url = Buffer.from(bytes).toString("base64url");
    expect(base64url).not.toContain("=");
    expect([...keyBytes(base64url)]).toEqual([...bytes]);
  });

  test("the characters base64url has instead of + and /", () => {
    expect([...keyBytes("-_8")]).toEqual([0xfb, 0xff]);
  });
});

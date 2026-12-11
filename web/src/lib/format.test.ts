import { describe, expect, it } from "vitest";
import { formatNumber, formatSize, timeAgo } from "./format";

describe("formatNumber", () => {
  it("keeps precision readable", () => {
    expect(formatNumber(0.4712, "en-US")).toBe("0.47");
    expect(formatNumber(48.53, "en-US")).toBe("48.5");
    expect(formatNumber(1284.4, "en-US")).toBe("1,284");
    expect(formatNumber(12_900, "en-US")).toBe("12.9K");
  });
});

describe("formatSize", () => {
  it("says a file's size as file managers do", () => {
    expect([512, 48_213, 2_345_678, 24_900_000].map((bytes) => formatSize(bytes, "en-US"))).toEqual([
      "512 bytes",
      "48 kB",
      "2.3 MB",
      "25 MB",
    ]);
  });
});

describe("timeAgo", () => {
  const now = Date.parse("2026-10-03T12:00:00Z");

  it("says how long ago, in the largest sensible unit", () => {
    expect(timeAgo("2026-10-03T11:59:58Z", now)).toBe("just now");
    expect(timeAgo("2026-10-03T11:59:30Z", now)).toBe("30 seconds ago");
    expect(timeAgo("2026-10-03T09:00:00Z", now)).toBe("3 hours ago");
    expect(timeAgo("2026-10-02T12:00:00Z", now)).toBe("yesterday");
  });
});

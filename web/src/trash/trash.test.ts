import { describe, expect, it } from "vitest";
import { timeLeft } from "./trash";

describe("timeLeft", () => {
  const now = Date.parse("2026-12-15T12:00:00Z");
  const after = (hours: number) => new Date(now + hours * 3_600_000).toISOString();

  it("says days while there's a day or more, rounded", () => {
    expect(timeLeft(after(7 * 24 - 0.01), now)).toBe("7 days");
    expect(timeLeft(after(36.5), now)).toBe("2 days");
    expect(timeLeft(after(25), now)).toBe("1 day");
  });

  it("then hours, then less than an hour, never less than nothing", () => {
    expect(timeLeft(after(5.9), now)).toBe("5 hours");
    expect(timeLeft(after(1), now)).toBe("1 hour");
    expect(timeLeft(after(0.2), now)).toBe("less than an hour");
    expect(timeLeft(after(-3), now)).toBe("less than an hour");
  });
});

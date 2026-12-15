import { describe, expect, test } from "vitest";
import type { Version } from "@/api";
import { aiRole, changeLabel, changeVerb, dayOf } from "./labels";

const version = (change: Version["change"], extra: Partial<Version> = {}): Version => ({
  id: "abc",
  at: "2026-10-03T12:00:00Z",
  author: { name: "Ada", agent: false, guest: false },
  change,
  moved_from: null,
  restored: false,
  ...extra,
});

describe("version labels", () => {
  test("what a change did", () => {
    expect(changeLabel(version("created"))).toBe("Created");
    expect(changeLabel(version("edited"))).toBe("Edited");
    expect(changeLabel(version("moved", { moved_from: "pi" }))).toBe("Moved from pi");
    expect(changeLabel(version("moved", { moved_from: ".trash/20261215-120000-pi/pi.md" }))).toBe("Restored from the trash");
    expect(changeLabel(version("edited", { restored: true }))).toBe("Restored an earlier version");
  });

  test("days: today, yesterday, then dates", () => {
    const now = new Date(2026, 9, 3, 15);
    expect(dayOf(new Date(2026, 9, 3, 9).toISOString(), now)).toBe("Today");
    expect(dayOf(new Date(2026, 9, 2, 23).toISOString(), now)).toBe("Yesterday");
    expect(dayOf(new Date(2026, 8, 30, 12).toISOString(), now)).toMatch(/30/);
  });
});

describe("who wrote a page", () => {
  const by = (agent: boolean, change: Version["change"] = "edited", restored = false): Version => ({
    id: Math.random().toString(16).slice(2),
    at: "2026-10-04T08:00:00Z",
    author: { name: agent ? "Claude Code" : "Ada", agent, guest: false },
    change,
    moved_from: null,
    restored,
  });

  test("is AI-generated when only agents changed it, AI-assisted when a person did too", () => {
    expect(aiRole([by(true), by(true, "created")])).toBe("generated");
    expect(aiRole([by(false), by(true, "created")])).toBe("assisted");
    expect(aiRole([by(true), by(false, "created")])).toBe("assisted");
    expect(aiRole([by(false), by(false, "created")])).toBeNull();
    expect(aiRole([])).toBeNull();
  });

  test("names the last change for the byline", () => {
    expect([changeVerb(by(true)), changeVerb(by(false, "created")), changeVerb(by(false, "edited", true))]).toEqual([
      "edited",
      "created",
      "restored a version",
    ]);
  });
});

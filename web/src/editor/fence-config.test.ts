import { CompletionContext, type Completion } from "@codemirror/autocomplete";
import { Transaction, type TransactionSpec } from "@codemirror/state";
import { describe, expect, test } from "vitest";
import { fenceMenu, settingsOf, type LiveBlock, type Schema } from "./fence-config";
import { pageState } from "./testing";

// As pydantic writes them (`list_connectors` shows the real ones).
const STATUS: Schema = {
  properties: {
    show: {
      default: ["temperature", "memory", "disk"],
      items: { enum: ["temperature", "memory", "disk"], type: "string" },
      type: "array",
      description: "What to show, in this order.",
    },
    disk: { default: "/", type: "string", description: "The filesystem whose usage `disk` shows." },
  },
};
const GIT: Schema = {
  properties: { repo: { type: "string" }, commits: { default: 5, maximum: 50, minimum: 0, type: "integer" } },
  required: ["repo"],
};
const BLOCKS: LiveBlock[] = [
  { name: "machine-status", title: "Machine status", description: "How this machine is doing.", config: STATUS },
  { name: "machine-chart", title: "Machine, live", description: "", config: {} },
  { name: "git", title: "Git repository", description: "", config: GIT },
];

const menuAt = fenceMenu(() => BLOCKS);

/** The menu with the cursor at `|` in `doc` (null: none); `explicit` as with Ctrl+Space. */
function menu(doc: string, explicit = false) {
  const at = doc.indexOf("|");
  const state = pageState(doc.replace("|", ""), { selection: { anchor: at } });
  const result = menuAt(new CompletionContext(state, at, explicit));
  return result && { state, from: result.from, options: result.options };
}

const labels = (doc: string, explicit = false) => menu(doc, explicit)?.options.map((o) => o.label) ?? null;

/** The text after choosing `label` at `|`, with `|` where the cursor lands. */
function choose(doc: string, label: string): string {
  const open = menu(doc, true)!;
  const option = open.options.find((o) => o.label === label)!;
  let state = open.state;
  const to = state.selection.main.head;
  if (typeof option.apply === "string")
    state = state.update({
      changes: { from: open.from, to, insert: option.apply },
      selection: { anchor: open.from + option.apply.length },
    }).state;
  else {
    const dispatch = (spec: Transaction | TransactionSpec) => (state = spec instanceof Transaction ? spec.state : state.update(spec).state);
    option.apply!({ state, dispatch } as never, option as Completion, open.from, to);
  }
  const head = state.selection.main.head;
  return state.sliceDoc(0, head) + "|" + state.sliceDoc(head);
}

describe("a live block's name after ```", () => {
  test("lists the blocks it starts, from two letters on", () => {
    expect(labels("```ma|\n```")).toEqual(["machine-status", "machine-chart"]);
    expect(labels("```machine-s|\n```")).toEqual(["machine-status"]);
    expect(labels("```m|\n```")).toBeNull(); // ```c and Enter still makes C code
    expect(labels("```|\n```", true)).toHaveLength(3); // Ctrl+Space: all of them
    expect(labels("```py|\n```")).toBeNull();
  });

  test("only on a fence's first line, with nothing after the cursor", () => {
    expect(labels("```\nx\n```ma|")).toBeNull(); // the closing fence
    expect(labels("```ma| x\n```")).toBeNull();
    expect(labels("Text ```ma|")).toBeNull();
  });

  test("picked into a new block: on into its first line", () => {
    expect(choose("```ma|\n```", "machine-status")).toBe("```machine-status\n|\n```");
    expect(choose("> ```ma|\n> ```", "machine-status")).toBe("> ```machine-status\n> |\n> ```");
    expect(choose("```gi|\nrepo: x\n```", "git")).toBe("```git|\nrepo: x\n```"); // its settings are there already
  });
});

describe("a live block's settings inside it", () => {
  test("at the start of a line: the keys not set yet, in the connector's order", () => {
    expect(labels("```machine-status\n|\n```", true)).toEqual(["show", "disk"]);
    expect(labels("```machine-status\nshow: [disk]\nd|\n```")).toEqual(["disk"]);
    expect(labels("```machine-status\n|\n```")).toBeNull(); // an empty line: only on Ctrl+Space
  });

  test("nowhere else: a value, another fence, outside the block", () => {
    expect(labels("```machine-status\nshow: d|\n```")).toBeNull();
    expect(labels("```python\nd|\n```")).toBeNull();
    expect(labels("```machine-status\n```\nd|")).toBeNull();
  });

  test("a key goes in ready for its value", () => {
    expect(choose("```machine-status\nd|\n```", "disk")).toBe("```machine-status\ndisk: |\n```");
  });
});

test("each setting: what it takes, its default and what it's for", () => {
  expect(settingsOf(STATUS)).toEqual([
    { key: "show", takes: "list of: temperature, memory, disk", default: "all", description: "What to show, in this order." },
    { key: "disk", takes: "text", default: "/", description: "The filesystem whose usage `disk` shows." },
  ]);
  expect(settingsOf(GIT)).toEqual([
    { key: "repo", takes: "text", default: "required", description: null },
    { key: "commits", takes: "whole number 0–50", default: "5", description: null },
  ]);
  const [every, x, type, day, way, tags] = settingsOf({
    $defs: { Way: { properties: { start: { type: "string" }, flights: { type: "string" } } } },
    properties: {
      every: { default: 2, exclusiveMinimum: 0, maximum: 60, type: "number" },
      x: { anyOf: [{ type: "string" }, { type: "null" }], default: null },
      type: { default: "line", enum: ["line", "area", "bar"], type: "string" },
      day: { anyOf: [{ format: "date", type: "string" }, { type: "null" }], default: null },
      way: { anyOf: [{ $ref: "#/$defs/Way" }, { type: "null" }], default: null },
      tags: { default: [], items: { type: "string" }, type: "array" },
    },
  });
  expect(every).toMatchObject({ takes: "number > 0, ≤ 60", default: "2" });
  expect(x).toMatchObject({ takes: "text", default: "—" });
  expect(type).toMatchObject({ takes: "one of: line, area, bar", default: "line" });
  expect(day).toMatchObject({ takes: "date" });
  expect(way).toMatchObject({ takes: "settings: start, flights" });
  expect(tags).toMatchObject({ takes: "list of text", default: "none" });
});

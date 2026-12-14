import { pickedCompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { fenceLanguage } from "./markdown";

/**
 * A live block's settings while its fence is written. Typing a name after ``` lists the live blocks
 * it starts, each with its settings beside it (what each takes, its default, what it's for). Picked,
 * the cursor goes into the block; typing at the start of a line there offers the settings not set yet.
 * Built on CodeMirror's autocompletion, like the "/" menu.
 */

/** The part of JSON Schema pydantic writes for a connector's config. */
export interface Schema {
  type?: string;
  enum?: unknown[];
  const?: unknown;
  format?: string;
  items?: Schema;
  anyOf?: Schema[];
  $ref?: string;
  $defs?: Record<string, Schema>;
  properties?: Record<string, Schema>;
  required?: string[];
  default?: unknown;
  description?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
}

/** A live block: a connector, by the name its fence takes. */
export interface LiveBlock {
  name: string;
  title: string;
  description: string;
  config: Schema;
}

/** One key of a block's config, as the menu shows it. */
export interface Setting {
  key: string;
  takes: string; // "number 0.5–60", "list of: cpu, memory", …
  default: string; // as written in YAML; "required", or "—" for none
  description: string | null;
}

const NUMBER: Record<string, string> = { integer: "whole number", number: "number" };

function range(schema: Schema): string {
  const { minimum: min, maximum: max, exclusiveMinimum: above, exclusiveMaximum: below } = schema;
  if (min !== undefined && max !== undefined) return `${min}–${max}`;
  const bounds = [
    min !== undefined && `≥ ${min}`,
    above !== undefined && `> ${above}`,
    max !== undefined && `≤ ${max}`,
    below !== undefined && `< ${below}`,
  ];
  return bounds.filter(Boolean).join(", ");
}

/** What a value takes, in a few words. */
function takes(schema: Schema, root: Schema): string {
  if (schema.$ref) {
    const group = root.$defs?.[schema.$ref.split("/").pop()!];
    return group?.properties ? `settings: ${Object.keys(group.properties).join(", ")}` : "settings";
  }
  if (schema.anyOf) return schema.anyOf.flatMap((s) => (s.type === "null" ? [] : [takes(s, root)])).join(" or ");
  if (schema.enum) return `one of: ${schema.enum.join(", ")}`;
  if (schema.const !== undefined) return String(schema.const);
  switch (schema.type) {
    case "string":
      return schema.format === "date" ? "date" : schema.format === "date-time" ? "date and time" : "text";
    case "integer":
    case "number":
      return [NUMBER[schema.type], range(schema)].filter(Boolean).join(" ");
    case "boolean":
      return "true or false";
    case "array": {
      const items = schema.items ?? {};
      if (items.enum) return `list of: ${items.enum.join(", ")}`;
      const each = items.$ref
        ? "settings"
        : items.type === "string"
          ? "text"
          : items.type && NUMBER[items.type]
            ? `${NUMBER[items.type]}s`
            : "";
      return each ? `list of ${each}` : "list";
    }
    case "object":
      return "settings";
  }
  return "anything";
}

/** A default as YAML would have it: "all" for every choice of a list. */
function written(value: unknown, schema: Schema): string {
  if (value === null || value === undefined) return "—";
  if (Array.isArray(value)) {
    const choices = schema.items?.enum;
    if (!value.length) return "none";
    if (choices && choices.length === value.length && choices.every((choice) => value.includes(choice))) return "all";
    return value.join(", ");
  }
  if (value === "") return "none";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** A config's keys, in the order the connector declares them. */
export function settingsOf(config: Schema): Setting[] {
  const required = new Set(config.required ?? []);
  return Object.entries(config.properties ?? {}).map(([key, schema]) => ({
    key,
    takes: takes(schema, config),
    default: required.has(key) ? "required" : written(schema.default, schema),
    description: schema.description?.trim() || null,
  }));
}

// ---- What the menus show beside an option ---------------------------------------------------------

function element(tag: string, className: string, text?: string): HTMLElement {
  const made = document.createElement(tag);
  made.className = className;
  if (text) made.textContent = text;
  return made;
}

/** What a setting takes and its default, then what it's for. */
function settingAbout(setting: Setting): HTMLElement {
  const about = element("div", "cm-setting-takes", setting.takes);
  if (setting.default === "required") about.append(" · ", element("span", "cm-setting-required", "required"));
  else if (setting.default !== "—") about.append(element("span", "cm-setting-default", ` · default ${setting.default}`));
  if (setting.description) about.append(element("div", "cm-setting-about", setting.description));
  return about;
}

/** A block's settings, beside its name in the menus: what it shows, then each key. */
export function blockInfo(block: LiveBlock): HTMLElement {
  const info = element("div", "cm-block-info");
  info.append(element("div", "cm-block-title", block.title));
  if (block.description) info.append(element("div", "cm-setting-about", block.description));
  const settings = settingsOf(block.config);
  if (!settings.length) info.append(element("div", "cm-setting-about", "No settings."));
  else {
    const grid = element("div", "cm-settings");
    grid.setAttribute("aria-label", `${block.title} settings`);
    for (const setting of settings) grid.append(element("span", "cm-setting-key", setting.key), settingAbout(setting));
    info.append(grid);
  }
  return info;
}

function settingInfo(setting: Setting): HTMLElement {
  const info = element("div", "cm-block-info");
  info.append(settingAbout(setting));
  return info;
}

// ---- Where the cursor is ----------------------------------------------------------------------------

/** The fenced block around `pos`, with its first line and closing line (null: not closed). */
function fenceAround(state: EditorState, pos: number) {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
    if (node.name !== "FencedCode") continue;
    const opening = state.doc.lineAt(node.from).number;
    const last = node.lastChild;
    const closing = last && last !== node.firstChild && last.name === "CodeMark" ? state.doc.lineAt(last.from).number : null;
    return { node, opening, closing: closing !== null && closing > opening ? closing : null };
  }
  return null;
}

const restOfLineEmpty = (state: EditorState, pos: number) => !state.sliceDoc(pos, state.doc.lineAt(pos).to).trim();

/** After ```: the live blocks whose names start with what's typed (from two letters on, so ```c and Enter
 *  still make C code; Ctrl+Space shows them all). */
function names(context: CompletionContext, blocks: LiveBlock[]): CompletionResult | null {
  const typed = context.matchBefore(/^[ \t>]*(?:`{3,}|~{3,})[\w-]*$/);
  if (!typed || !restOfLineEmpty(context.state, context.pos)) return null;
  const fence = fenceAround(context.state, context.pos);
  if (!fence || context.state.doc.lineAt(context.pos).number !== fence.opening) return null;
  const word = /[\w-]*$/.exec(typed.text)![0];
  if (word.length < 2 && !context.explicit) return null;
  const prefix = /^[ \t>]*/.exec(typed.text)![0]; // a fence in a quote: its lines start with `> `
  const options = blocks.filter((block) => block.name.startsWith(word)).map((block) => nameOption(block, fence.node, prefix));
  return options.length ? { from: context.pos - word.length, options } : null;
}

function nameOption(block: LiveBlock, fence: SyntaxNode, prefix: string): Completion {
  return {
    label: block.name,
    detail: block.title,
    info: () => blockInfo(block),
    apply: (view: EditorView, completion: Completion, from: number, to: number) => {
      // A new block: on into its first line.
      const empty = !fence.getChild("CodeText");
      const insert = empty ? `${block.name}\n${prefix}` : block.name;
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
        userEvent: "input.complete",
        annotations: pickedCompletion.of(completion),
      });
    },
  };
}

/** Inside a live block, at the start of a line: the keys of its config not set yet. */
function keys(context: CompletionContext, blocks: LiveBlock[]): CompletionResult | null {
  const typed = context.matchBefore(/^[\w-]*$/);
  if (!typed || (!typed.text && !context.explicit) || !restOfLineEmpty(context.state, context.pos)) return null;
  const fence = fenceAround(context.state, context.pos);
  const line = context.state.doc.lineAt(context.pos).number;
  if (!fence || line <= fence.opening || (fence.closing !== null && line >= fence.closing)) return null;
  const { state } = context;
  const block = blocks.find((b) => b.name === fenceLanguage((from, to) => state.sliceDoc(from, to), fence.node));
  if (!block) return null;
  const body =
    state.sliceDoc(state.doc.line(fence.opening).to, typed.from) + state.sliceDoc(state.doc.lineAt(context.pos).to, fence.node.to);
  const set = new Set([...body.matchAll(/^([\w-]+)\s*:/gm)].map((m) => m[1]));
  const settings = settingsOf(block.config).filter((s) => !set.has(s.key));
  const options = settings.map((setting, i): Completion => ({
    label: setting.key,
    detail: setting.default === "—" ? undefined : setting.default,
    info: () => settingInfo(setting),
    apply: `${setting.key}: `,
    boost: settings.length - i, // in the connector's order
  }));
  return options.length ? { from: typed.from, options, validFor: /^[\w-]*$/ } : null;
}

/** The menu for live blocks' fences: their names after ```, their settings inside. */
export const fenceMenu =
  (liveBlocks: (state: EditorState) => LiveBlock[]) =>
  (context: CompletionContext): CompletionResult | null => {
    const blocks = liveBlocks(context.state);
    if (!blocks.length) return null;
    return names(context, blocks) ?? keys(context, blocks);
  };

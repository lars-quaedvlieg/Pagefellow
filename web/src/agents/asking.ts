import { useSyncExternalStore } from "react";
import { type AgentChoice, type AgentSettings, getAgentSettings, type Me, type Schemas, setAgentDefaults } from "@/api";

// Asking @agent in a comment (`pagefellow.agents`): who may, whether a comment does, and what the ask runs
// with (one of the agent program's models, and an effort).

/** Whether they may ask here: nobody on a hub without agents; the person anywhere; a guest (`access`) where a share lets them. */
export const mayAsk = (me: Me, access: Schemas["GuestAccess"] | null) =>
  me.agents && (access === null || (access.comments && (access.agent ?? "off") !== "off"));

// The models and efforts there are, and the defaults, load once and are shared by every comment box.

let settings: AgentSettings | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function load() {
  loading ??= getAgentSettings().then(
    (loaded) => {
      settings = loaded;
      listeners.forEach((listener) => listener());
    },
    () => {
      loading = null; // the next box to show tries again
    },
  );
}

/** The models, the efforts and the defaults. Null until they've loaded, and where `agents` is false (a hub without them: not asked for). */
export function useAgentSettings(agents = true): AgentSettings | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      if (agents) load();
      return () => listeners.delete(listener);
    },
    () => (agents ? settings : null),
  );
}

/** Changes the defaults, for every box. Needs a connection: throws without one. */
export async function saveAgentDefaults(defaults: { person: AgentChoice; guest: AgentChoice }) {
  settings = await setAgentDefaults(defaults);
  listeners.forEach((listener) => listener());
}

/** A model as Pagefellow names it: "claude-opus-5-5" → "Opus 5.5" (an id it can't read, as it is). */
export function modelLabel(model: string): string {
  const named = /^claude-([a-z]+)-(\d+)-(\d+)$/.exec(model);
  return named ? `${named[1][0].toUpperCase()}${named[1].slice(1)} ${named[2]}.${named[3]}` : model;
}

export const describeChoice = (choice: AgentChoice) => `${modelLabel(choice.model)} · ${choice.effort}`;

export const sameChoice = (a: AgentChoice | null | undefined, b: AgentChoice | null | undefined) =>
  !!a && !!b && a.model === b.model && a.effort === b.effort;

// Whether a comment asks @agent: as Pagefellow reads it (`runs.mentions_agent`), not in code.
const MENTION = /(?<![\w@/.-])@agent\b(?!-)/i;
const FENCED = /^ {0,3}(```|~~~)[\s\S]*?^ {0,3}\1/gm;
const INLINE_CODE = /(`+)(?!`)[\s\S]+?(?<!`)\1(?!`)/g;

export const asksAgent = (body: string) => MENTION.test(body.replace(FENCED, "").replace(INLINE_CODE, ""));

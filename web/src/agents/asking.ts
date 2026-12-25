import { useEffect, useState, useSyncExternalStore } from "react";
import {
  type AgentChoice,
  type AgentDefaultsChange,
  type AgentSettings,
  checkAgentServers,
  getAgentSettings,
  type Me,
  type Schemas,
  setAgentDefaults,
} from "@/api";

// Asking @agent in a comment (`pagefellow.agents`): who may, whether a comment does, and what the ask runs
// with (one of the agent program's models, an effort, and which of the person's MCP servers it gets).

/** One of the person's MCP servers an ask may be given besides Pagefellow's. */
export type AgentServer = Schemas["AgentServer"];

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
export async function saveAgentDefaults(defaults: AgentDefaultsChange) {
  settings = await setAgentDefaults(defaults);
  listeners.forEach((listener) => listener());
}

/** Whether a server may stand otherwise than when it was last asked: its machine goes on and off, or it wasn't connected. */
export const mayHaveChanged = (server: AgentServer) => !!server.machine || (server.status !== "" && server.status !== "connected");

/**
 * Asks where the servers stand now, as the person comes to look at them (their list shows), if one may have changed:
 * the last answer can be hours old. True while it asks. Pagefellow asks the program at most once a minute.
 */
export function useServersCheck(servers: AgentServer[]): boolean {
  const [checking, setChecking] = useState(() => servers.some(mayHaveChanged));
  useEffect(() => {
    if (!checking) return;
    let shown = true;
    checkAgentServers()
      .then((checked) => {
        settings = checked;
        listeners.forEach((listener) => listener());
      })
      .catch(() => {}) // no connection: what was last said stays
      .finally(() => shown && setChecking(false));
    return () => {
      shown = false;
    };
  }, [checking]);
  return checking;
}

/** A model as Pagefellow names it: "claude-opus-5-6" → "Opus 5.6" (an id it can't read, as it is). */
export function modelLabel(model: string): string {
  const named = /^claude-([a-z]+)-(\d+)-(\d+)$/.exec(model);
  return named ? `${named[1][0].toUpperCase()}${named[1].slice(1)} ${named[2]}.${named[3]}` : model;
}

/** The servers a choice gives an ask, as the person reads them: "Gmail", "Gmail +1"; "" for none (or not said). */
export function describeServers(choice: Pick<AgentChoice, "servers">, servers: AgentServer[] = []): string {
  const names = choice.servers ?? [];
  const label = (name: string) => servers.find((server) => server.name === name)?.label ?? name;
  if (!names.length) return "";
  return names.length === 1 ? label(names[0]) : `${label(names[0])} +${names.length - 1}`;
}

export function describeChoice(choice: AgentChoice, servers?: AgentServer[]): string {
  const given = describeServers(choice, servers);
  return `${modelLabel(choice.model)} · ${choice.effort}${given ? ` · ${given}` : ""}${onlyReads(choice) ? ", read only" : ""}`;
}

/** Whether a choice says to only read with the servers it gives (with none there's nothing to say). */
export const onlyReads = (choice: Pick<AgentChoice, "servers" | "read_only">) => !!choice.read_only && !!choice.servers?.length;

const serversOf = (choice: Pick<AgentChoice, "servers">) => [...(choice.servers ?? [])].sort().join("\n");

/** Whether two choices give an ask the same servers, to do the same with. */
export const sameServers = (a: Pick<AgentChoice, "servers" | "read_only">, b: Pick<AgentChoice, "servers" | "read_only">) =>
  serversOf(a) === serversOf(b) && !!a.read_only === !!b.read_only;

export const sameChoice = (a: AgentChoice | null | undefined, b: AgentChoice | null | undefined) =>
  !!a && !!b && a.model === b.model && a.effort === b.effort && sameServers(a, b);

/**
 * A choice that doesn't say which servers (an ask from before they could be chosen, which got all of them) with
 * the default's, as Pagefellow takes it (`runs.with_servers`).
 */
export const withServers = <Choice extends Pick<AgentChoice, "servers" | "read_only">>(
  choice: Choice,
  fallback: Pick<AgentChoice, "servers" | "read_only">,
): Choice =>
  choice.servers == null ? { ...choice, servers: fallback.servers ?? null, read_only: !!choice.read_only || !!fallback.read_only } : choice;

/** A choice with one server switched on or off: the listed ones in the list's order, then any chosen that the
 * list doesn't have (now), which stay chosen: they may come back. */
export function switchServer<Choice extends Pick<AgentChoice, "servers">>(
  choice: Choice,
  listed: string[],
  name: string,
  on: boolean,
): Choice {
  const chosen = new Set(choice.servers ?? []);
  if (on) chosen.add(name);
  else chosen.delete(name);
  const unlisted = [...chosen].filter((each) => !listed.includes(each));
  return { ...choice, servers: [...listed.filter((each) => chosen.has(each)), ...unlisted] };
}

// Whether a comment asks @agent: as Pagefellow reads it (`runs.mentions_agent`), not in code nor as `\@agent`.
const MENTION = /(?<![\w@/.\\-])@agent\b(?!-)/i;
const FENCED = /^ {0,3}(```|~~~)[\s\S]*?^ {0,3}\1/gm;
const INLINE_CODE = /(`+)(?!`)[\s\S]+?(?<!`)\1(?!`)/g;

export const asksAgent = (body: string) => MENTION.test(body.replace(FENCED, "").replace(INLINE_CODE, ""));

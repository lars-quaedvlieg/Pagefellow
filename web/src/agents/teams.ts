import { useSyncExternalStore } from "react";
import { getAgentTeams, setAgentTeam } from "@/api";

// Agent teams (`pagefellow.agents.runs`): folders where an agent at work may ask helpers without the person's
// OK. Only the person makes one, from a folder's menu. The list loads once and is shared by every menu.

let teams: string[] | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const told = () => listeners.forEach((listener) => listener());

function load() {
  loading ??= getAgentTeams().then(
    (loaded) => {
      teams = loaded;
      told();
    },
    () => {
      loading = null; // the next menu to show tries again
    },
  );
}

/** The team folders ("" is the whole hub). Null until they've loaded, and where `on` is false (no agents, or a guest). */
export function useAgentTeams(on: boolean): string[] | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      if (on) load();
      return () => listeners.delete(listener);
    },
    () => (on ? teams : null),
  );
}

/** Whether a folder or page is in a team folder. */
export const inTeam = (teams: string[], path: string) => teams.some((team) => team === "" || path === team || path.startsWith(`${team}/`));

/** Makes a folder an agent team, or no longer. Needs a connection: throws without one. */
export async function setTeam(folder: string, on: boolean) {
  teams = await setAgentTeam(folder, on);
  told();
}

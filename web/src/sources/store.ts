import { useSyncExternalStore } from "react";
import { getSources, type Library, type Source } from "@/api";
import { labelsOf, type Label } from "@/lib/citations";

/**
 * The sources on this device: one library for the app, every editor (pages, columns, comments) and
 * the Sources list. Loaded when the app starts, and again when Pagefellow says it changed (`.sources`)
 * or a page's citations did; kept for offline use like the pages.
 */
export interface SourceLibrary {
  sources: Map<string, Source>; // by key
  labels: Map<string, Label>; // how each reads in the text: "Sokota et al.", "2026a"
  cited: Record<string, string[]>; // key → the pages citing it
  loaded: boolean;
}

const EMPTY: SourceLibrary = { sources: new Map(), labels: new Map(), cited: {}, loaded: false };

let current = EMPTY;
let currentJson = "";
const listeners = new Set<() => void>();

export const getLibrary = () => current;

export function subscribeLibrary(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setLibrary(library: Library) {
  const json = JSON.stringify(library);
  if (current.loaded && json === currentJson) return; // the same again: nothing to redraw
  currentJson = json;
  const sources = library.sources;
  current = { sources: new Map(sources.map((s) => [s.id ?? "", s])), labels: labelsOf(sources), cited: library.cited, loaded: true };
  for (const listener of listeners) listener();
}

/** Fetches the library again (without one, citations read as their keys: nothing breaks). */
export const reloadLibrary = () =>
  getSources().then(setLibrary, () => {
    /* offline with nothing kept, or Pagefellow's busy: the next change tries again */
  });

export const useLibrary = () => useSyncExternalStore(subscribeLibrary, getLibrary);

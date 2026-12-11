import { kept, offline, type Draft } from "./store";

// Edits not yet saved to Pagefellow, kept on this device: in memory for the editor (which opens a
// page at once, with no time to read the database), and in IndexedDB so they outlive the tab. A
// page open in an editor saves its own (`editor/sync.ts`); the rest are sent by `sync.ts`.
const drafts = new Map<string, Draft>();
const editing = new Map<string, number>(); // path → editors showing it
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

export const Drafts = {
  /** Reads what the device kept (once, before the app starts). */
  async load() {
    for (const draft of await kept.drafts()) drafts.set(draft.path, draft);
    changed();
  },
  get: (path: string): Draft | undefined => drafts.get(path) ?? drafts.get(path.replace(/\/+$/, "")),
  all: () => [...drafts.values()],
  get size() {
    return drafts.size;
  },
  put(draft: Draft) {
    if (!offline.enabled) return;
    drafts.set(draft.path, draft);
    void kept.putDraft(draft);
    changed();
  },
  remove(path: string) {
    if (!drafts.delete(path)) return;
    void kept.deleteDraft(path);
    changed();
  },
  /** An editor shows the page: it saves the page's edits itself. Returns "it's closed". */
  editing(path: string) {
    editing.set(path, (editing.get(path) ?? 0) + 1);
    return () => {
      const left = (editing.get(path) ?? 1) - 1;
      if (left > 0) editing.set(path, left);
      else editing.delete(path);
    };
  },
  isEditing: (path: string) => editing.has(path),
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

/** A page's title from its Markdown: its `# Title` line (after any front matter). */
export function titleIn(markdown: string): string {
  const body = markdown.replace(/^---\n[\s\S]*?\n---\n/, "");
  return body.match(/^#[ \t]+(.+?)[ \t]*#*[ \t]*$/m)?.[1] ?? "Untitled";
}

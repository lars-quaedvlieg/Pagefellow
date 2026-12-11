import { useEffect, useState } from "react";
import { SHORT_NAME } from "@/brand";
import { foldersAround } from "@/lib/tree";

// Which folders in the page tree are open.

const STORAGE_KEY = `${SHORT_NAME}.sidebar.expanded`;

// Which folders are open is a per-browser convenience; it's fine to lose it.
function loadExpanded(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

/** `expanded` with the folders around `page` open too (the same set if they already are). */
export function withFoldersAround(expanded: ReadonlySet<string>, page: string): ReadonlySet<string> {
  const missing = foldersAround(page).filter((f) => !expanded.has(f));
  return missing.length ? new Set([...expanded, ...missing]) : expanded;
}

export type Expansion = ReturnType<typeof useExpandedFolders>;

/** Open folders, remembered per browser; the folders around the current page open by themselves. */
export function useExpandedFolders(current: string) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(loadExpanded);
  // As another page opens, while drawing (not in an effect after it): the tree never shows its folders closed first.
  const [openedAround, setOpenedAround] = useState<string | null>(null);
  if (openedAround !== current) {
    setOpenedAround(current);
    setExpanded((previous) => withFoldersAround(previous, current));
  }

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...expanded]));
    } catch {
      // private mode or storage blocked
    }
  }, [expanded]);

  const toggle = (path: string) =>
    setExpanded((previous) => {
      const next = new Set(previous);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  const open = (path: string) => setExpanded((previous) => (previous.has(path) ? previous : new Set([...previous, path])));
  const collapseAll = () => setExpanded(new Set());

  return { expanded, toggle, open, collapseAll };
}

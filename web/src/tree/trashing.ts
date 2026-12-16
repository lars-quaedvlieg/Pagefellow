import { useCallback } from "react";
import { toast } from "sonner";
import { deleteFolder, deletePage, problemOf, restoreFromTrash, type Folder } from "@/api";
import { useLatest } from "@/hooks/use-latest";
import { folderOf, isWithin } from "@/lib/pages";
import { findFolder, ownPageOf, pathOf, type Entry } from "@/lib/tree";
import { HOME, useNavigate } from "@/router";
import { scheduledTasks } from "@/trash/trash";
import { nameOf } from "./moving";

/**
 * "Move to trash" in the tree: at once, with Undo, as the trash keeps it a week (`pagefellow.trash`). The
 * open page, if it went, gives way to the page it was inside; Undo brings both back. Throws when
 * Pagefellow refuses or can't be reached.
 */
export function useMoveToTrash(tree: Folder | null, current: string) {
  const navigate = useNavigate();
  const latest = useLatest({ tree, current, navigate }); // Undo runs later, after more navigating

  return useCallback(
    async (entry: Entry) => {
      const path = pathOf(entry);
      const item = await (entry.kind === "folder" ? deleteFolder(path) : deletePage(path));
      const { tree, current: open, navigate } = latest.current;
      const wasOpen = isWithin(open, path);
      if (wasOpen) {
        const around = tree && findFolder(tree, folderOf(path));
        navigate(around ? ownPageOf(around) : HOME);
      }
      const inside = item.folder ? item.pages - 1 : 0;
      const undo = async () => {
        const { path: back } = await restoreFromTrash(item.id);
        const at = entry.kind === "folder" ? back.replace(/\/index$/, "") : back; // where `path` is now (numbered if taken)
        if (wasOpen) latest.current.navigate(at + open.slice(path.length));
      };
      const pages = inside > 0 ? ` with the ${inside === 1 ? "page" : `${inside} pages`} inside` : "";
      const tasks = item.tasks > 0 ? `, and ${scheduledTasks(item.tasks)}` : ""; // they come back with Undo too
      toast.success(`Moved “${nameOf(entry)}” to the trash${pages}${tasks}`, {
        action: { label: "Undo", onClick: () => void undo().catch((error: unknown) => toast.error(problemOf(error))) },
      });
    },
    [latest],
  );
}

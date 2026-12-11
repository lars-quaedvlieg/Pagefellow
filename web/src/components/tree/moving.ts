import { useCallback } from "react";
import { toast } from "sonner";
import { moveFolder, movePage, problemOf } from "@/api";
import { useLatest } from "@/hooks/use-latest";
import { isWithin } from "@/lib/pages";
import { movedInto, pathOf, type Entry } from "@/lib/tree";
import { useNavigate } from "@/router";

// "Move to…" and dragging in the tree use the same move.

export const nameOf = (entry: Entry) => (entry.kind === "page" ? entry.page.title : entry.folder.title);

/**
 * Moves a page or folder into another folder ("" is the top). The open page follows it, and a
 * notice says where it went, with Undo. Throws when Pagefellow refuses (a name taken there).
 */
export function useMoveInto(current: string) {
  const navigate = useNavigate();
  const latest = useLatest({ current, navigate }); // Undo runs later, after more navigating

  return useCallback(
    async (entry: Entry, folder: string) => {
      const relocate = async (from: string, to: string) => {
        await (entry.kind === "page" ? movePage(from, to) : moveFolder(from, to));
        const { current, navigate } = latest.current;
        if (entry.kind === "page" ? current === from : isWithin(current, from)) navigate(to + current.slice(from.length));
      };
      const from = pathOf(entry);
      const to = movedInto(entry, folder);
      await relocate(from, to);
      toast.success(`Moved “${nameOf(entry)}” to ${folder || "the top"}`, {
        action: { label: "Undo", onClick: () => relocate(to, from).catch((error) => toast.error(problemOf(error))) },
      });
    },
    [latest],
  );
}

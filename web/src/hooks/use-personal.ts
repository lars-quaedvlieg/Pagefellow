import { useCallback, useEffect, useMemo } from "react";
import { getRecent, getStarred, recordVisit, setStarred } from "@/api";
import { useResource } from "@/hooks/use-resource";

/**
 * The person's starred and recently opened pages. Pagefellow keeps them, so every device shows the
 * same; `reload()` when Pagefellow says they changed (another device, a page renamed).
 */
export function usePersonal(opened: string | null) {
  const { value: starred, reload: reloadStarred } = useResource(getStarred);
  const { value: recent, reload: reloadRecent } = useResource(getRecent);

  // Opening a page puts it at the top of Recent.
  useEffect(() => {
    if (opened) recordVisit(opened).then(reloadRecent, () => {});
  }, [opened, reloadRecent]);

  const starredPaths = useMemo(() => new Set(starred?.map((page) => page.path)), [starred]);
  const star = useCallback((path: string, on: boolean) => setStarred(path, on).then(reloadStarred), [reloadStarred]);
  const reload = useCallback(() => {
    reloadStarred();
    reloadRecent();
  }, [reloadStarred, reloadRecent]);

  return { starred: starred ?? [], recent: recent ?? [], starredPaths, star, reload };
}

export type Personal = ReturnType<typeof usePersonal>;

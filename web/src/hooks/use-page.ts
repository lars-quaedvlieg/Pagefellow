import { useCallback, useEffect, useState } from "react";
import { getPage, NotFound, type Page } from "@/api";

export type PageState = { state: "loading" } | { state: "missing" } | { state: "error"; message: string } | ({ state: "ok" } & Page); // `path` is the page itself: a folder's address gives its index page

/**
 * The page at `path` (null: none, something else is shown). `reload()` refreshes it in place (no
 * loading state), e.g. when its file changes.
 */
export function usePage(path: string | null): { page: PageState; reload: () => void } {
  // Each result remembers which path it was loaded for: right after navigating, the previous
  // page's result is stale and reads as "loading" — never as the new page.
  const [loaded, setLoaded] = useState<{ for: string; page: PageState } | null>(null);
  const [version, setVersion] = useState(0); // bumped by reload()

  useEffect(() => {
    if (path === null) return;
    let current = true;
    const settle = (page: PageState) => current && setLoaded({ for: path, page });
    getPage(path).then(
      (page) => settle({ state: "ok", ...page }),
      (error) => settle(error instanceof NotFound ? { state: "missing" } : { state: "error", message: String(error) }),
    );
    return () => {
      current = false;
    };
  }, [path, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { page: loaded?.for === path ? loaded.page : { state: "loading" }, reload };
}

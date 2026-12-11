import { useCallback } from "react";
import type { OpenLink } from "@/editor/context";
import { useLatest } from "@/hooks/use-latest";
import { pageOfHref, urlOf, useNavigate } from "@/router";

/** Follows a link in Markdown shown on page `path`: hub pages open in place, others in a new tab. */
export function useOpenLink(path: string): OpenLink {
  const navigate = useNavigate();
  const latest = useLatest({ path, navigate });
  return useCallback(
    (href, { newTab }) => {
      const { path, navigate } = latest.current;
      if (href.startsWith("#")) return void (window.location.hash = href);
      const base = new URL(urlOf(path), window.location.origin).href;
      const page = pageOfHref(href, base);
      if (page !== null && !newTab) navigate(page);
      else window.open(new URL(href, base).href, "_blank", "noopener,noreferrer");
    },
    [latest],
  );
}

import { Sparkles } from "lucide-react";
import { type ReactNode, useCallback } from "react";
import { getHistory, type Page } from "@/api";
import { Byline } from "@/components/Byline";
import { aiRole, changeVerb } from "@/components/history/labels";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useResource } from "@/hooks/use-resource";
import { formatDateTime, timeAgo } from "@/lib/format";

const AI_ROLES = {
  generated: { label: "AI-generated", explained: "Every change to this page was made by an agent" },
  assisted: { label: "AI-assisted", explained: "Agents changed this page too" },
};

/**
 * Above a page's title: who changed it last and when, and whether agents wrote it — all from its
 * history (like the last commit above a file on GitHub). Opens the version history. Keeps its
 * height while loading, so the page doesn't jump. `children` go at its end ("Add icon").
 */
export function PageByline({ page, onOpen, children }: { page: Page; onOpen: () => void; children?: ReactNode }) {
  // oxlint-disable-next-line react/exhaustive-deps -- `page.version` isn't used, it's when: loaded again as the page changes
  const load = useCallback(() => getHistory(page.path), [page.path, page.version]);
  const { value: history } = useResource(load);
  const last = history?.versions[0];
  const role = history && aiRole(history.versions);
  return (
    <div className="mb-4 flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {last && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onOpen}
              aria-label={`Last change: ${last.author.name}${last.author.agent ? " (AI)" : ""}, ${timeAgo(last.at)}: see the versions`}
              className="flex items-center gap-2 rounded-md hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <Byline author={last.author} />
              <span>
                {changeVerb(last)} {timeAgo(last.at)}
                {history.pending && ", changed since"}
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent>{formatDateTime(last.at)}: see the versions</TooltipContent>
        </Tooltip>
      )}
      {role && (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium text-foreground">
              <Sparkles className="size-3" aria-hidden />
              {AI_ROLES[role].label}
            </span>
          </TooltipTrigger>
          <TooltipContent>{AI_ROLES[role].explained}</TooltipContent>
        </Tooltip>
      )}
      {children}
    </div>
  );
}

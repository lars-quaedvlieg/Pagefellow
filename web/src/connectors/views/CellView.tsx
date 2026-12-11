import { ExternalLink } from "lucide-react";
import type { Cell } from "@/api";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useNow } from "@/hooks/use-now";
import { formatDateTime, formatNumber, timeAgo } from "@/lib/format";
import { StatusBadge } from "./status";

/** A moment as "3 hours ago" (kept current), with the exact time on hover. */
function TimeAgo({ at }: { at: string }) {
  const now = useNow(30_000);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time dateTime={at} className="cursor-default whitespace-nowrap">
          {timeAgo(at, now)}
        </time>
      </TooltipTrigger>
      <TooltipContent>{formatDateTime(at)}</TooltipContent>
    </Tooltip>
  );
}

const isWebUrl = (href: string) => /^https?:\/\//i.test(href);

/** One value from a connector: text, a number, a status badge, a time or a link. */
export function CellView({ cell }: { cell: Cell }) {
  if (cell === null || cell === "") return <span className="text-muted-foreground">—</span>;
  if (typeof cell === "number") return <>{formatNumber(cell)}</>;
  if (typeof cell === "string") return <>{cell}</>;
  switch (cell.kind) {
    case "badge":
      return <StatusBadge status={cell.status} text={cell.text} />;
    case "time":
      return <TimeAgo at={cell.at} />;
    case "link":
      // Only web links: a connector can't make the page run `javascript:` URLs.
      return isWebUrl(cell.href) ? (
        <a href={cell.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline-offset-4 hover:underline">
          {cell.text}
          <ExternalLink className="size-3 text-muted-foreground" aria-hidden />
        </a>
      ) : (
        <>{cell.text}</>
      );
  }
}

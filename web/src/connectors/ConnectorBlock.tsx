import { CircleAlert, CloudOff, EyeOff, Radio, RefreshCw } from "lucide-react";
import type { ConnectorInfo } from "@/api";
import { BlockMessage } from "@/blocks/BlockMessage";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useNow } from "@/hooks/use-now";
import { timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Block } from "@/blocks/block";
import { runsHere, useBlockPage } from "./context";
import { useConnector } from "./use-connector";
import { Views } from "./views/ViewRenderer";

/** A connector's fence: its data as a card, kept up to date by Pagefellow while the page is open — or, for a
 *  guest whose share doesn't include it, a note that it isn't shared. */
export function ConnectorBlock({ block, connector }: { block: Block; connector: ConnectorInfo }) {
  const page = useBlockPage();
  if (!runsHere(page, connector.name)) return <NotShared connector={connector} />;
  return <LiveBlock block={block} connector={connector} page={page.path} />;
}

function NotShared({ connector }: { connector: ConnectorInfo }) {
  return (
    <div className="not-prose flex items-center gap-2 rounded-xl border border-dashed bg-muted/20 px-4 py-3 text-sm text-muted-foreground">
      <EyeOff className="size-4 shrink-0" aria-hidden />
      <span>{connector.title}: live data isn't shared</span>
    </div>
  );
}

function LiveBlock({ block, connector, page }: { block: Block; connector: ConnectorInfo; page: string | null }) {
  const { panel, problem, updatedAt, rerunning, connection, rerun } = useConnector(connector, block.source, page);
  const now = useNow(5_000);
  const updated = updatedAt && `updated ${timeAgo(new Date(updatedAt), now)}`;

  // Nothing to show yet and it failed: explain, so the page can be fixed.
  if (!panel && problem) {
    const isConfig = problem.problems.length > 0;
    return (
      <BlockMessage
        kind="error"
        title={isConfig ? `This ${connector.title} block's config needs fixing` : `${connector.title} couldn't load`}
        detail={[problem.message, ...problem.problems].join("\n")}
        source={block.source}
      />
    );
  }

  return (
    // Not `not-prose` as a whole: a Markdown view inside is page text again (Typography can't
    // restart inside `not-prose`), so each other part opts out itself (here and in `Views`).
    <Card className="gap-4 bg-muted/30 shadow-none">
      <CardHeader className="not-prose gap-0.5">
        <CardTitle className="text-sm">{panel?.title ?? connector.title}</CardTitle>
        <CardDescription role="status" aria-label="Data status" className="flex items-center gap-1.5 text-xs">
          {connection === "lost" ? (
            <>
              <CloudOff className="size-3.5 text-status-warning" aria-hidden />
              Reconnecting to Pagefellow{updated && `; ${updated}`}
            </>
          ) : problem ? (
            <>
              <CircleAlert className="size-3.5 text-status-critical" aria-hidden />
              Update failed: {problem.message}
            </>
          ) : !updated ? (
            "Loading…"
          ) : connector.live ? (
            <>
              <Radio className="size-3.5 text-status-good" aria-hidden />
              Live, {updated}
            </>
          ) : (
            updated.charAt(0).toUpperCase() + updated.slice(1)
          )}
        </CardDescription>
        <CardAction>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={rerun}
                aria-label={connector.live ? "Start over" : "Refresh"}
                className="text-muted-foreground"
              >
                <RefreshCw className={cn(rerunning && "animate-spin")} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {connector.live ? "Start over" : connector.refresh ? `Refresh now (it refreshes every ${connector.refresh} s)` : "Refresh"}
            </TooltipContent>
          </Tooltip>
        </CardAction>
      </CardHeader>
      <CardContent>
        {panel ? (
          <Views views={panel.views} />
        ) : (
          <div className="not-prose flex flex-col gap-3">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

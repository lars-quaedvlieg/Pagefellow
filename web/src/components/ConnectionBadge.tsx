import { CloudOff, KeyRound, RefreshCw } from "lucide-react";
import { signInUrl } from "@/api";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useNow } from "@/hooks/use-now";
import { timeAgo } from "@/lib/format";
import { signInName, useMe } from "@/me";
import { useConnection, type ConnectionState } from "@/offline/connection";

/**
 * The person's app without Pagefellow: offline (working from what this device keeps), signed out
 * (Pagefellow's sign-in wants them to sign in again), or sending what was made offline. Nothing while
 * all's well.
 */
export function ConnectionBadge() {
  const me = useMe();
  const { guest } = me;
  const state = useConnection();
  const now = useNow(60_000);
  if (guest || (state.reach === "online" && state.waiting === 0)) return null;
  const waiting = state.waiting > 0 ? ` · ${state.waiting} to sync` : "";
  const about = describe(state, now);

  if (state.reach === "signed-out")
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button asChild variant="outline" size="sm" className="text-status-warning">
            <a href={signInUrl(window.location.pathname + window.location.search + window.location.hash)}>
              <KeyRound />
              Sign in{waiting}
            </a>
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {signInName(me).replace(/^t/, "T")} wants you to sign in again. {about}
        </TooltipContent>
      </Tooltip>
    );

  const offline = state.reach === "offline";
  const Icon = offline ? CloudOff : RefreshCw;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="status"
          aria-label="Connection"
          className={`flex items-center gap-1.5 px-2 text-xs ${offline ? "text-status-warning" : "text-muted-foreground"}`}
        >
          <Icon className={`size-3.5 ${!offline && state.syncing ? "animate-spin" : ""}`} aria-hidden />
          {offline ? "Offline" : state.syncing ? "Syncing" : "To sync"}
          {waiting}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {offline ? `Working from what this device keeps; it syncs when Pagefellow can be reached. ${about}` : about}
      </TooltipContent>
    </Tooltip>
  );
}

/** What this device keeps, and since when. */
export function describe(state: ConnectionState, now: number): string {
  if (!state.synced) return "This device hasn't caught up with Pagefellow yet.";
  const what = state.kept ? `${count(state.kept.pages, "page")} and ${count(state.kept.files, "file")}` : "Pagefellow";
  return `It keeps ${what}, as of ${timeAgo(state.synced, now)}.`;
}

const count = (n: number, thing: string) => `${n} ${thing}${n === 1 ? "" : "s"}`;

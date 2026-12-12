import {
  Bot,
  Check,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  Clock,
  FilePen,
  Gauge,
  GitBranch,
  Hourglass,
  Inbox,
  Loader2,
  type LucideIcon,
  Mail,
  MailOpen,
  MessageSquare,
  Snowflake,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { problemOf, setResolved } from "@/api";
import { SHORT_NAME } from "@/brand";
import { branchCount } from "@/components/comments/branches";
import { PageIcon } from "@/components/PageIcon";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { useNow } from "@/hooks/use-now";
import { useStoredFlag } from "@/hooks/use-stored-flag";
import { formatDateTime, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PageLink } from "@/router";
import { canMarkUnread, excerpt, type Group, grouped, inboxPath, keyOf, lastActivity, type Reason, type Sorted } from "./inbox";
import { reloadInbox, setRead, useInbox } from "./store";
import { Swipe } from "./Swipe";

const HEADINGS: Record<Group, { label: string; icon: LucideIcon }> = {
  "needs-you": { label: "Needs you", icon: Inbox },
  working: { label: "Working", icon: Loader2 },
  open: { label: "Open", icon: MessageSquare },
  resolved: { label: "Resolved", icon: CheckCheck },
};

interface Props {
  open: string | null; // the key of the thread open beside the list
  onOpen: () => void; // a row was opened (so its Back can go back to the list)
}

/** Every thread on every page, in groups: what needs the person, what agents are on, the rest, and what's done. */
export function InboxList({ open, onOpen }: Props) {
  const items = useInbox();
  // The thread open stays where it was when it opened (reading it marks it read at once): it moves
  // to its new group once another one opens.
  const [held, setHeld] = useState<{ key: string | null; read?: string | null }>({ key: null });
  if (held.key !== open) setHeld({ key: open });
  else if (open && held.read === undefined && items) {
    const found = items.find((i) => keyOf(i.page, i.thread.id) === open);
    if (found) setHeld({ key: open, read: found.read });
  }
  const groups = useMemo(() => {
    if (!items) return null;
    const asOpened = items.map((i) => (held.read !== undefined && keyOf(i.page, i.thread.id) === held.key ? { ...i, read: held.read } : i));
    return grouped(asOpened);
  }, [items, held]);
  if (!groups) return <Loading />;
  const unread = (Object.values(groups).flat() as Sorted[]).filter((s) => s.unread && s.group !== "resolved");
  const markAllRead = () => {
    for (const s of unread) setRead(s.item.page, s.item.thread.id, lastActivity(s.item.thread));
    toast.success(`Marked ${unread.length} ${unread.length === 1 ? "thread" : "threads"} read`);
  };
  // The one open is read (it stays in its place, not in bold).
  const row = (sorted: Sorted) => {
    const current = sorted.key === open;
    return <Row key={sorted.key} sorted={current ? { ...sorted, unread: false } : sorted} current={current} onOpen={onOpen} />;
  };
  return (
    <div className="grid content-start pb-16">
      <Heading group="needs-you" count={groups["needs-you"].length}>
        {unread.length > 0 && (
          <Button variant="ghost" size="xs" onClick={markAllRead} className="ml-auto text-muted-foreground">
            <CheckCheck /> Mark all read
          </Button>
        )}
      </Heading>
      {groups["needs-you"].length > 0 ? (
        <ul aria-label="Needs you">{groups["needs-you"].map(row)}</ul>
      ) : (
        <p className="px-4 pb-4 text-sm text-muted-foreground">Nothing needs you. New answers from agents and guests show here.</p>
      )}
      {(["working", "open"] as const).map(
        (group) =>
          groups[group].length > 0 && (
            <section key={group}>
              <Heading group={group} count={groups[group].length} />
              <ul aria-label={HEADINGS[group].label}>{groups[group].map(row)}</ul>
            </section>
          ),
      )}
      {groups.resolved.length > 0 && <ResolvedGroup rows={groups.resolved.map(row)} count={groups.resolved.length} />}
    </div>
  );
}

function Heading({ group, count, children }: { group: Group; count: number; children?: React.ReactNode }) {
  const { label, icon: Icon } = HEADINGS[group];
  return (
    <h2 className="flex h-10 items-center gap-2 px-4 pt-2 text-xs font-medium text-muted-foreground">
      <Icon className={cn("size-3.5", group === "working" && "animate-spin")} aria-hidden />
      {label}
      <span className="tabular-nums">{count}</span>
      {children}
    </h2>
  );
}

function ResolvedGroup({ rows, count }: { rows: React.ReactNode[]; count: number }) {
  const [shown, setShown] = useStoredFlag(`${SHORT_NAME}.inbox.resolved`, false);
  return (
    <Collapsible open={shown} onOpenChange={setShown} className="group/resolved">
      <CollapsibleTrigger className="flex h-10 w-full items-center gap-2 px-4 pt-2 text-xs font-medium text-muted-foreground hover:text-foreground">
        <CheckCheck className="size-3.5" aria-hidden />
        Resolved, the latest
        <span className="tabular-nums">{count}</span>
        <ChevronRight className="ml-auto size-3.5 transition-transform group-data-[state=open]/resolved:rotate-90" aria-hidden />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul aria-label="Resolved">{rows}</ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** A thread: its page, the text it's on, the latest comment, and why it's here. Swipe right: read or unread; left: resolve. */
function Row({ sorted, current, onOpen }: { sorted: Sorted; current: boolean; onOpen: () => void }) {
  const now = useNow(60_000);
  const { item, unread, reason } = sorted;
  const { thread } = item;
  const last = thread.comments.at(-1);
  const branches = branchCount(thread);
  const quoted = thread.suggestion?.original ?? thread.anchor?.quote;
  const quote = quoted && excerpt(quoted, 120);
  const toggleRead = () => setRead(item.page, thread.id, unread ? lastActivity(thread) : null);
  const togglable = unread || canMarkUnread(thread); // read, with nothing of others' after the person's last word: nothing to mark
  const resolve = (resolved: boolean) =>
    setResolved(item.page, thread.id, resolved).then(
      () => {
        reloadInbox();
        if (resolved) toast.success(`Resolved, on ${item.title}`, { action: { label: "Undo", onClick: () => void resolve(false) } });
      },
      (error) => toast.error(problemOf(error)),
    );
  const ReadIcon = unread ? MailOpen : Mail;
  return (
    <li className="group/row relative border-b border-border/60">
      <Swipe
        right={
          togglable
            ? { label: unread ? "Read" : "Unread", icon: ReadIcon, onSwipe: toggleRead, className: "bg-primary text-primary-foreground" }
            : undefined
        }
        left={
          thread.resolved
            ? undefined
            : { label: "Resolve", icon: Check, onSwipe: () => void resolve(true), className: "bg-status-good text-white" }
        }
      >
        <PageLink
          to={inboxPath({ page: item.page, thread: thread.id })}
          onClick={onOpen}
          aria-current={current || undefined}
          aria-label={`${unread ? "New: " : ""}${item.title}: ${last ? `${last.author.name}: ${excerpt(last.body, 80)}` : ""}`}
          className={cn(
            "grid gap-1 px-4 py-3 outline-none hover:bg-accent/50 focus-visible:bg-accent/60 aria-[current]:bg-accent",
            thread.resolved && "opacity-75",
          )}
        >
          <div className="flex min-w-0 items-center gap-2 text-xs">
            {unread ? (
              <span className="size-2 shrink-0 rounded-full bg-primary" aria-hidden />
            ) : (
              <span className="size-2 shrink-0" aria-hidden />
            )}
            <PageIcon icon={item.icon} />
            <span className={cn("min-w-0 truncate", unread ? "font-semibold text-foreground" : "text-muted-foreground")}>{item.title}</span>
            <time
              dateTime={new Date(sorted.at).toISOString()}
              title={formatDateTime(new Date(sorted.at).toISOString())}
              className="ml-auto shrink-0 text-muted-foreground group-hover/row:pointer-fine:invisible"
            >
              {timeAgo(new Date(sorted.at), now)}
            </time>
          </div>
          {quote && <p className="ml-4 line-clamp-1 border-l-2 border-amber-400 pl-2 text-xs text-muted-foreground">{quote}</p>}
          {last && (
            <p className={cn("ml-4 line-clamp-2 text-sm", !unread && "text-muted-foreground")}>
              <span className="font-medium text-foreground">{last.author.name}:</span> {excerpt(last.body)}
            </p>
          )}
          <ReasonLabel reason={reason} />
          {branches > 1 && (
            <p className="ml-4 flex items-center gap-1.5 text-xs text-muted-foreground">
              <GitBranch className="size-3.5" aria-hidden /> {branches} branches
            </p>
          )}
        </PageLink>
      </Swipe>
      {/* With a mouse, the same as the swipes: on the row, where its time is. */}
      <div className="absolute top-2 right-2 hidden gap-0.5 rounded-md bg-background/90 group-hover/row:pointer-fine:flex group-focus-within/row:pointer-fine:flex">
        {togglable && (
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={toggleRead}
            aria-label={unread ? "Mark read" : "Mark unread"}
            title={unread ? "Mark read" : "Mark unread"}
          >
            <ReadIcon />
          </Button>
        )}
        {!thread.resolved && (
          <Button variant="ghost" size="icon-xs" onClick={() => void resolve(true)} aria-label="Resolve" title="Resolve">
            <Check />
          </Button>
        )}
      </div>
    </li>
  );
}

const REASONS: Record<Reason["kind"], { icon: LucideIcon; tone?: string; spin?: boolean }> = {
  asks: { icon: Hourglass, tone: "text-status-warning" },
  cold: { icon: Snowflake, tone: "text-status-warning" },
  suggestion: { icon: FilePen },
  failed: { icon: CircleAlert, tone: "text-status-critical" },
  answered: { icon: Bot },
  wrote: { icon: MessageSquare },
  queued: { icon: Clock },
  running: { icon: Loader2, spin: true },
  limited: { icon: Gauge, tone: "text-status-warning" },
  open: { icon: MessageSquare },
  resolved: { icon: Check },
};

function reasonText(reason: Reason): string {
  switch (reason.kind) {
    case "asks":
      return reason.guest ? `${reason.asker} asks the agent: waits for your OK` : "Heard in a recording: an ask waits for your OK";
    case "cold":
      return "Follow-up held: its conversation went cold";
    case "suggestion":
      return "Suggests a change";
    case "failed":
      return "The agent failed";
    case "answered":
      return `${reason.by} answered${reason.goesOn ? ", still working" : ""}`;
    case "wrote":
      return `${reason.by} wrote`;
    case "queued":
      return "Queued";
    case "running":
      return reason.doing ? `Working: ${reason.doing}` : "Working";
    case "limited":
      return reason.resumes
        ? `Usage limit reached: resets ${new Date(reason.resumes).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        : "Usage limit reached";
    case "open":
      return "Open";
    case "resolved":
      return "Resolved";
  }
}

/** Why the thread is where it is: an icon and words (never colour alone). Open threads need none. */
function ReasonLabel({ reason }: { reason: Reason }) {
  if (reason.kind === "open" || reason.kind === "resolved") return null;
  const { icon: Icon, tone, spin } = REASONS[reason.kind];
  return (
    <p className={cn("ml-4 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground", tone)}>
      <Icon className={cn("size-3.5 shrink-0", spin && "animate-spin")} aria-hidden />
      <span className="truncate">{reasonText(reason)}</span>
    </p>
  );
}

function Loading() {
  return (
    <div className="grid gap-4 p-4" aria-label="Loading">
      {[0, 1, 2].map((n) => (
        <div key={n} className="grid gap-2">
          <Skeleton className="h-3 w-1/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-4/5" />
        </div>
      ))}
    </div>
  );
}

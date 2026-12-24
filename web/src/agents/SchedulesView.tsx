import { CalendarCheck, CalendarClock, CircleAlert, MessagesSquare, Pause, Play, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { changeSchedule, deleteSchedule, problemOf, runSchedule, type ScheduledTask } from "@/api";
import { Clamped } from "@/comments/Clamped";
import { RenderedMarkdown } from "@/components/RenderedMarkdown";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarTrigger } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { useNow } from "@/hooks/use-now";
import { inboxPath } from "@/inbox/inbox";
import { NeedsYouDot } from "@/inbox/NeedsYouDot";
import { formatDateTime, timeAgo } from "@/lib/format";
import { useConnection } from "@/offline/connection";
import { PageLink } from "@/router";
import { LOOK } from "./AgentRunStatus";
import { sameServers, useAgentSettings, withServers } from "./asking";
import { dayAndTime, readersZone, reloadSchedules, SCHEDULED, useSchedules } from "./schedules";
import { ServersButton, type ServersChoice } from "./ServerSwitches";

/** Its place in the sidebar, under the inbox (the person's, where Pagefellow has agents). */
export function ScheduledNav({ current }: { current: boolean }) {
  return (
    <SidebarMenu className="px-2">
      <SidebarMenuItem>
        <SidebarMenuButton asChild isActive={current}>
          <PageLink to={SCHEDULED}>
            <CalendarClock />
            <span>Scheduled</span>
          </PageLink>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

/**
 * The person's scheduled tasks: when each comes due, how its last run went (with its thread), which of the
 * person's MCP servers its runs get, and Run now, Pause or Resume, Delete. They're set up by asking @agent in
 * words, so the view says how.
 */
export function SchedulesView() {
  const tasks = useSchedules();
  return (
    <>
      <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b bg-background/85 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/70">
        <span className="relative">
          <SidebarTrigger className="-ml-1" />
          <NeedsYouDot />
        </span>
        <Separator orientation="vertical" className="mr-1 data-vertical:h-4 data-vertical:self-center" />
        <h1 className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
          <CalendarClock className="size-4 shrink-0" aria-hidden />
          <span className="truncate">Scheduled</span>
        </h1>
      </header>
      <main className="mx-auto grid w-full max-w-3xl gap-4 px-4 py-6">
        <p className="text-sm text-muted-foreground">
          Asks of @agent that come by themselves, once or again and again. Each time, a new thread on the task's page, which an agent
          answers; its answer shows in your inbox.
        </p>
        {tasks === null ? (
          <Skeleton className="h-32 w-full" />
        ) : tasks.length === 0 ? (
          <Empty />
        ) : (
          <ul className="grid gap-3" aria-label="Scheduled tasks">
            {tasks.map((task) => (
              <TaskCard key={task.id} task={task} />
            ))}
          </ul>
        )}
        {tasks !== null && tasks.length > 0 && <HowToAsk />}
      </main>
    </>
  );
}

function Empty() {
  return (
    <div className="grid justify-items-center gap-2 rounded-lg border border-dashed px-6 py-10 text-center">
      <CalendarClock className="size-8 text-muted-foreground" aria-hidden />
      <p className="font-medium">No scheduled tasks yet</p>
      <HowToAsk />
    </div>
  );
}

function HowToAsk() {
  return (
    <p className="text-sm text-muted-foreground">
      To set one up, change it or stop it, ask @agent in any comment, e.g. “@agent every Monday at 9, look through the week's changes and
      tidy up”, or “@agent on Friday at 5pm, remind me to send the invoices”.
    </p>
  );
}

/** Whether it still comes: paused, done (a one-time task that has run), or on. */
function stateOf(task: ScheduledTask): "paused" | "done" | "on" {
  if (task.paused) return "paused";
  return task.next === null ? "done" : "on";
}

/** Which of the person's MCP servers its runs get, and whether only to read with (nothing where they have none). */
function TaskServers({ task, disabled }: { task: ScheduledTask; disabled: boolean }) {
  const settings = useAgentSettings();
  // What was just switched shows at once, and the next switch goes on from it, until the list that comes back says so too.
  const [switched, setSwitched] = useState<ServersChoice | null>(null);
  if (switched && sameServers(switched, task)) setSwitched(null);
  if (!settings?.servers.length) return null;
  const own: ServersChoice = switched ?? { servers: task.servers, read_only: task.read_only };
  const value = withServers(own, settings.person);
  const change = (choice: ServersChoice) => {
    // Its first servers of its own are only to read with, as a new task's, until that's switched off (as `Schedules.change`).
    if (!own.servers && choice.read_only === value.read_only) choice = { ...choice, read_only: true };
    setSwitched(choice);
    changeSchedule(task.id, { servers: choice.servers ?? [], read_only: choice.read_only }).then(reloadSchedules, (error: unknown) => {
      setSwitched(null);
      toast.error(problemOf(error));
    });
  };
  return (
    <>
      <dt className="self-center text-muted-foreground">MCP servers</dt>
      <dd className="min-w-0">
        <ServersButton
          label={task.name}
          servers={settings.servers}
          value={value}
          from={own.servers ? undefined : "Your default's"}
          align="start"
          disabled={disabled}
          onChange={change}
        />
      </dd>
    </>
  );
}

function TaskCard({ task }: { task: ScheduledTask }) {
  const now = useNow(60_000);
  const online = useConnection().reach === "online";
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const state = stateOf(task);
  const act = (what: () => Promise<unknown>, done: string) => () => {
    setBusy(true);
    what()
      .then(
        () => toast.success(done),
        (error: unknown) => toast.error(problemOf(error)),
      )
      .finally(() => {
        setBusy(false);
        reloadSchedules();
      });
  };
  const run = act(() => runSchedule(task.id), `“${task.name}” is running: its thread is on ${task.page_title}`);
  const pause = act(() => changeSchedule(task.id, { paused: !task.paused }), task.paused ? "Resumed" : "Paused");
  const remove = act(() => deleteSchedule(task.id), `Deleted “${task.name}”`);
  const zone = task.timezone !== readersZone() ? ` (${task.timezone} time)` : "";
  const last = task.last_status ? LOOK[task.last_status] : null;
  return (
    <li className="grid gap-3 rounded-lg border bg-card p-4 text-card-foreground" aria-label={task.name} data-task={task.id}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate font-medium">{task.name}</h2>
        {state === "paused" && (
          <Badge variant="secondary" className="gap-1">
            <Pause aria-hidden /> Paused
          </Badge>
        )}
        {state === "done" && (
          <Badge variant="secondary" className="gap-1">
            <CalendarCheck aria-hidden /> Done
          </Badge>
        )}
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted-foreground">When</dt>
        <dd>
          {task.when}
          {zone}
        </dd>
        {state === "on" && task.next && (
          <>
            <dt className="text-muted-foreground">Next</dt>
            <dd>
              <time dateTime={task.next} title={formatDateTime(task.next)}>
                {dayAndTime(task.next)}
              </time>{" "}
              <span className="text-muted-foreground">({timeAgo(task.next, now)})</span>
            </dd>
          </>
        )}
        <dt className="text-muted-foreground">Last run</dt>
        <dd className="flex flex-wrap items-center gap-x-2">
          {task.last && last ? (
            <>
              <span className="inline-flex items-center gap-1">
                <last.icon className={`size-3.5 ${last.spin ? "animate-spin" : ""} ${last.tone ?? ""}`} aria-hidden />
                {last.word}
              </span>
              <time dateTime={task.last} title={formatDateTime(task.last)} className="text-muted-foreground">
                {timeAgo(task.last, now)}
              </time>
              {task.last_thread && (
                <PageLink
                  to={inboxPath({ page: task.page, thread: task.last_thread })}
                  className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
                >
                  <MessagesSquare className="size-3.5" aria-hidden /> Open its thread
                </PageLink>
              )}
            </>
          ) : (
            <span className="text-muted-foreground">Not yet</span>
          )}
        </dd>
        <dt className="text-muted-foreground">Page</dt>
        <dd className="truncate">
          <PageLink to={task.page} className="underline-offset-4 hover:underline">
            {task.page_title}
          </PageLink>
        </dd>
        <TaskServers task={task} disabled={!online} />
      </dl>
      {task.note && (
        <p className="flex items-start gap-1.5 text-sm text-amber-700 dark:text-amber-400">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {task.note}
        </p>
      )}
      <div className="rounded-md bg-muted/50 px-3 py-2">
        <Clamped>
          <RenderedMarkdown text={task.prompt} className="prose-sm" page={task.page} />
        </Clamped>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-full min-w-0 truncate text-xs text-muted-foreground sm:w-auto sm:flex-1">
          Set up by {task.made_by} {timeAgo(task.created, now)}
        </span>
        <Button size="sm" variant="outline" onClick={run} disabled={!online || busy}>
          <Play aria-hidden /> Run now
        </Button>
        {state !== "done" && (
          <Button size="sm" variant="outline" onClick={pause} disabled={!online || busy}>
            {task.paused ? <Play aria-hidden /> : <Pause aria-hidden />}
            {task.paused ? "Resume" : "Pause"}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => setDeleting(true)} disabled={!online || busy} aria-label={`Delete ${task.name}`}>
          <Trash2 aria-hidden /> Delete
        </Button>
      </div>
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{task.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              It won't come due any more. The threads of its past runs stay on {task.page_title}. To stop it for a while, pause it instead.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

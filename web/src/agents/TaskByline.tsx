import { CalendarClock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useMe } from "@/me";
import { useSchedules } from "./schedules";

/** The scheduled task a comment is the ask of, in place of who wrote it: its name (once the person's list has it). */
export function useTaskName(task: string | null | undefined): string | null {
  const { guest, agents } = useMe();
  const tasks = useSchedules(!task || guest || !agents);
  return (task && tasks?.find((t) => t.id === task)?.name) ?? null;
}

/** A scheduled task's ask: a clock, the task's name, and "Scheduled" (as an agent's says "AI"). */
export function TaskByline({ task }: { task: string }) {
  const name = useTaskName(task);
  return (
    <>
      <span
        aria-hidden
        className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground [&_svg]:size-3.5"
      >
        <CalendarClock />
      </span>
      <span className="font-medium">{name ?? "A scheduled task"}</span>
      <Badge variant="outline" className="h-4 px-1 text-[0.625rem]">
        Scheduled
      </Badge>
    </>
  );
}

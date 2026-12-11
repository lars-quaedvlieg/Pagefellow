import { CircleAlert, CircleCheck, CircleHelp, OctagonX, TriangleAlert, type LucideIcon } from "lucide-react";
import type { Status } from "@/api";
import { cn } from "@/lib/utils";

// Each status has its own shape as well as its colour, so it never relies on colour alone.
// A meter's track is a lighter step of its fill's hue.
const STATUS: Record<Status, { icon: LucideIcon; word: string; color: string; meter: string }> = {
  good: {
    icon: CircleCheck,
    word: "OK",
    color: "text-status-good",
    meter: "bg-status-good/20 [&_[data-slot=progress-indicator]]:bg-status-good",
  },
  warning: {
    icon: TriangleAlert,
    word: "Warning",
    color: "text-status-warning",
    meter: "bg-status-warning/25 [&_[data-slot=progress-indicator]]:bg-status-warning",
  },
  serious: {
    icon: CircleAlert,
    word: "Serious",
    color: "text-status-serious",
    meter: "bg-status-serious/25 [&_[data-slot=progress-indicator]]:bg-status-serious",
  },
  critical: {
    icon: OctagonX,
    word: "Critical",
    color: "text-status-critical",
    meter: "bg-status-critical/20 [&_[data-slot=progress-indicator]]:bg-status-critical",
  },
  unknown: {
    icon: CircleHelp,
    word: "Unknown",
    color: "text-status-unknown",
    meter: "bg-status-unknown/20 [&_[data-slot=progress-indicator]]:bg-status-unknown",
  },
};

const statusWord = (status: Status) => STATUS[status].word;

/** Classes for a meter: the status colour, or the theme's primary without a status. */
export const meterColors = (status: Status | null | undefined) =>
  status ? STATUS[status].meter : "bg-primary/15 [&_[data-slot=progress-indicator]]:bg-primary";

export function StatusIcon({ status, className }: { status: Status; className?: string }) {
  const { icon: Icon, color } = STATUS[status];
  return <Icon className={cn("size-4 shrink-0", color, className)} aria-hidden />;
}

/** Icon + word; the word stays in text colour, the icon carries the status colour. */
export function StatusBadge({ status, text }: { status: Status; text?: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap">
      <StatusIcon status={status} className="size-3.5" />
      {text ?? statusWord(status)}
    </span>
  );
}

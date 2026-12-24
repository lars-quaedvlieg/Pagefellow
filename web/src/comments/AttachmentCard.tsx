import type { ReactNode } from "react";
import { figureKind } from "@/files/figures";
import { extensionOf, kindOf } from "@/files/kinds";
import { formatSize } from "@/lib/format";
import { cn } from "@/lib/utils";

/** A file that goes with a comment, as a small card: its icon, name, type and size. With `onOpen`, a click opens it. */
export function AttachmentCard({
  name,
  src,
  size,
  problem,
  onOpen,
  children,
}: {
  name: string;
  src?: string; // where it is, once it's uploaded
  size: number | null;
  problem?: ReactNode; // instead of its type and size
  onOpen?: () => void;
  children?: ReactNode; // a button at its end
}) {
  const extension = extensionOf(src ?? name);
  const { Icon } = kindOf(extension);
  const card = cn("flex max-w-full min-w-0 items-center gap-2.5 rounded-md border bg-background p-1.5 text-left", !children && "pr-3.5");
  const inside = (
    <>
      <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-sm bg-muted text-muted-foreground">
        <Icon className="size-5" />
      </span>
      <span className="grid max-w-56 min-w-0">
        <span className="truncate text-[0.8125rem]/5 font-medium" title={name}>
          {name}
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {problem || [typeOf(extension, src), size !== null && formatSize(size)].filter(Boolean).join(" · ")}
        </span>
      </span>
      {children}
    </>
  );
  return onOpen ? (
    <button type="button" title="Open" onClick={onOpen} className={cn(card, "cursor-pointer transition-colors hover:bg-accent")}>
      {inside}
    </button>
  ) : (
    <div className={card}>{inside}</div>
  );
}

/** "PDF", "DOCX"; what Pagefellow draws, by what it is. */
function typeOf(extension: string, src?: string): string {
  const kind = src && figureKind(src);
  if (kind === "plotly") return "Figure";
  if (kind === "explainer") return "Explainer";
  return extension && extension !== "bin" ? extension.toUpperCase() : "File";
}

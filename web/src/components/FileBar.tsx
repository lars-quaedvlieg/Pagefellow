import { Code, Download, Maximize2, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { FigureActions } from "./PlotlyFigure";

/** What a download of a hub file is called: the page's name for it, with the file's extension. */
export function downloadName(name: string, src: string): string {
  const extension = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(src)?.[1] ?? "";
  return !extension || name.toLowerCase().endsWith(`.${extension.toLowerCase()}`) ? name : `${name || "file"}.${extension}`;
}

/**
 * A file's bar in a page (`/file`): its icon and name, a detail ("12 pages", "2.3 MB"), and buttons
 * to show its Markdown (editing: a click on the file is the file's), see it full size, and download it.
 */
export function FileBar({
  icon: Icon,
  name,
  detail,
  src,
  actions = {},
  children,
}: {
  icon: LucideIcon;
  name: string;
  detail?: ReactNode;
  src: string;
  actions?: FigureActions;
  children?: ReactNode; // more buttons
}) {
  const button = "text-muted-foreground";
  return (
    <div className="flex h-10 items-center gap-2 border-b bg-muted/60 pr-1.5 pl-3 text-sm">
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 truncate font-medium">{name}</span>
      {detail && <span className="shrink-0 text-muted-foreground tabular-nums">{detail}</span>}
      <span className="ml-auto flex shrink-0 items-center">
        {actions.edit && (
          <Button
            variant="ghost"
            size="icon-sm"
            className={button}
            onClick={actions.edit}
            title="Edit its Markdown"
            aria-label="Edit its Markdown"
          >
            <Code />
          </Button>
        )}
        {actions.fullSize && (
          <Button
            variant="ghost"
            size="icon-sm"
            className={button}
            onClick={actions.fullSize}
            title="View full size"
            aria-label="View full size"
          >
            <Maximize2 />
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" className={button} asChild>
          <a href={src} download={downloadName(name, src)} title="Download" aria-label={`Download ${name}`}>
            <Download />
          </a>
        </Button>
        {children}
      </span>
    </div>
  );
}

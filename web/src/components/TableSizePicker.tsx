import { type KeyboardEvent, useRef, useState } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const MAX = 8; // rows and columns the grid offers (a bigger table grows by typing)

interface Props {
  at: DOMRect; // where "/table" was typed
  onPick: (rows: number, columns: number) => void; // rows: with the header row
  onClose: () => void;
}

/** "/table": a grid to pick the size on — hover or arrow keys, then click or Enter. */
export function TableSizePicker({ at, onPick, onClose }: Props) {
  const [size, setSize] = useState({ rows: 3, columns: 3 });
  const anchor = useRef({ getBoundingClientRect: () => at });
  const grid = useRef<HTMLDivElement>(null);
  const clamp = (n: number) => Math.min(MAX, Math.max(1, n));

  const keys = (event: KeyboardEvent) => {
    const step = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] }[event.key];
    if (step) {
      event.preventDefault();
      setSize(({ rows, columns }) => ({ rows: clamp(rows + step[0]), columns: clamp(columns + step[1]) }));
    } else if (event.key === "Enter") {
      event.preventDefault();
      onPick(size.rows, size.columns);
    }
  };

  return (
    <Popover open onOpenChange={(open) => !open && onClose()}>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        align="start"
        className="w-auto p-2"
        // The editor takes focus back as the "/" menu closes: the grid takes it once that's done,
        // and the picker closes on Escape, a click elsewhere, or a pick — not on focus moving.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          requestAnimationFrame(() => grid.current?.focus());
        }}
        onFocusOutside={(event) => event.preventDefault()}
        // Closing, it leaves focus alone: the editor takes it, with its cursor in the new table.
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <div
          ref={grid}
          tabIndex={0}
          role="group"
          aria-label={`Table size: ${size.columns} columns, ${size.rows} rows (arrow keys to change, Enter to insert)`}
          onKeyDown={keys}
          className="grid gap-0.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          style={{ gridTemplateColumns: `repeat(${MAX}, 1fr)` }}
        >
          {Array.from({ length: MAX * MAX }, (_, i) => {
            const rows = Math.floor(i / MAX) + 1;
            const columns = (i % MAX) + 1;
            const inside = rows <= size.rows && columns <= size.columns;
            return (
              <div
                key={i}
                data-size={`${columns}x${rows}`}
                onPointerEnter={() => setSize({ rows, columns })}
                onClick={() => onPick(rows, columns)}
                className={cn(
                  "size-5 cursor-pointer rounded-[3px] border",
                  inside ? "border-primary/60 bg-primary/15" : "border-border bg-background",
                  rows === 1 && inside && "bg-primary/30", // the header row
                )}
              />
            );
          })}
        </div>
        <p aria-hidden className="mt-2 text-center text-xs text-muted-foreground tabular-nums">
          {size.columns} × {size.rows}
          {size.rows === 1 ? " (a header only)" : ""}
        </p>
      </PopoverContent>
    </Popover>
  );
}

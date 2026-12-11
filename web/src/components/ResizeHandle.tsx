import type { KeyboardEvent, PointerEvent } from "react";

const STEP = 16; // px an arrow key moves it

/**
 * The handle on a panel's left edge: dragging it left makes the panel wider (the page beside it
 * narrower). Arrow keys move it too; a double-click puts it back. `onResize` gets each width while
 * it moves, `done` once it's let go (to keep it).
 */
export function ResizeHandle({
  label,
  width,
  min,
  max,
  onResize,
  onReset,
}: {
  label: string;
  width: number;
  min: number;
  max: number;
  onResize: (width: number, done: boolean) => void;
  onReset: () => void;
}) {
  const clamp = (value: number) => Math.round(Math.min(max, Math.max(min, value)));

  const drag = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault(); // no text selected on the way
    const handle = event.currentTarget;
    const from = event.clientX;
    const start = width;
    let last = start;
    handle.setPointerCapture(event.pointerId);
    const move = (moved: globalThis.PointerEvent) => {
      last = clamp(start + from - moved.clientX);
      onResize(last, false);
    };
    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
      onResize(last, true);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  };

  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowLeft" ? STEP : event.key === "ArrowRight" ? -STEP : 0;
    if (!step) return;
    event.preventDefault();
    onResize(clamp(width + step), true);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title="Drag to make it wider or narrower; double-click for its usual width"
      onPointerDown={drag}
      onDoubleClick={onReset}
      onKeyDown={key}
      className="group/handle absolute inset-y-0 -left-1.5 z-10 w-3 cursor-col-resize touch-none outline-none"
    >
      <div className="mx-auto h-full w-0.5 bg-transparent transition-colors group-hover/handle:bg-ring/60 group-focus-visible/handle:bg-ring group-active/handle:bg-ring" />
    </div>
  );
}

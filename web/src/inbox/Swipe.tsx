import type { LucideIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { cn } from "@/lib/utils";

const DONE_AT = 80; // px: a swipe this far does it
const MOST = 120; // px: as far as the row goes
const STARTS_AT = 12; // px sideways (and more sideways than down) before it's a swipe, not a scroll

export interface SwipeAction {
  label: string;
  icon: LucideIcon;
  onSwipe: () => void;
  className: string; // the colours behind the row
}

/**
 * A row that can be swiped on a touch screen, as in a mail app: right for one action, left for
 * another; what each does shows behind the row as it moves. Scrolling up and down stays the
 * browser's. The same actions need another way in too (a swipe can't be found by looking).
 */
export function Swipe({ children, right, left }: { children: ReactNode; right?: SwipeAction; left?: SwipeAction }) {
  const [moved, setMoved] = useState(0); // px, + to the right
  const start = useRef<{ x: number; y: number; swiping: boolean } | null>(null);
  const swiped = useRef(false); // the click that ends a swipe isn't a tap on the row
  const reset = () => {
    start.current = null;
    setMoved(0);
  };
  const shown = moved > 0 ? right : moved < 0 ? left : undefined;
  const far = Math.abs(moved) >= DONE_AT;
  const Icon = shown?.icon;
  return (
    <div
      className="relative touch-pan-y overflow-hidden"
      onPointerDown={(event) => {
        swiped.current = false;
        if (event.pointerType === "touch") start.current = { x: event.clientX, y: event.clientY, swiping: false };
      }}
      onPointerMove={(event) => {
        const at = start.current;
        if (!at) return;
        const x = event.clientX - at.x;
        const y = event.clientY - at.y;
        if (!at.swiping) {
          if (Math.abs(y) > STARTS_AT) return reset(); // a scroll
          if (Math.abs(x) < STARTS_AT || Math.abs(x) < Math.abs(y) * 1.5) return;
          at.swiping = true;
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        swiped.current = true;
        setMoved(Math.max(left ? -MOST : 0, Math.min(right ? MOST : 0, x)));
      }}
      onPointerUp={() => {
        if (moved >= DONE_AT) right?.onSwipe();
        if (moved <= -DONE_AT) left?.onSwipe();
        reset();
      }}
      onPointerCancel={reset}
      onClickCapture={(event) => {
        if (!swiped.current) return;
        swiped.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {shown && Icon && (
        <div
          aria-hidden
          className={cn(
            "absolute inset-0 flex items-center gap-2 px-5 text-sm font-medium transition-opacity",
            moved > 0 ? "justify-start" : "justify-end",
            shown.className,
            !far && "opacity-60",
          )}
        >
          <Icon className="size-4" />
          {shown.label}
        </div>
      )}
      <div
        className={cn("relative bg-background", moved === 0 && "transition-transform")}
        style={moved ? { transform: `translateX(${moved}px)` } : undefined}
      >
        {children}
      </div>
    </div>
  );
}

import { ChevronDown, ChevronUp } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// A disclosure's button: `aria-expanded` says it's open, without the look of an open menu.
export const NOT_A_MENU = "aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-muted";

const SHOWN = 240; // px of a long comment shown until "Show all" (about ten lines)
const LONG = 320; // taller than this is cut: a little longer isn't worth a click

/**
 * A comment cut to its first lines when it's long (an agent's answer can fill screens), fading out,
 * with "Show all"; "Show less" cuts it again. `off`: always whole (the inbox, a page's width to read).
 */
export function Clamped({ off = false, children }: { off?: boolean; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const element = inner.current;
    if (off || !element) return;
    // Its height settles as it renders (math, diagrams, images loading).
    const observer = new ResizeObserver(() => setLong(element.offsetHeight > LONG));
    observer.observe(element);
    return () => observer.disconnect();
  }, [off]);
  if (off) return children;
  const cut = long && !open;
  return (
    <div ref={box} className="grid grid-cols-[minmax(0,1fr)] scroll-mt-16">
      <div className={cut ? "relative overflow-hidden" : undefined} style={cut ? { maxHeight: SHOWN } : undefined}>
        <div ref={inner}>{children}</div>
        {cut && (
          <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-linear-to-t from-card to-transparent" />
        )}
      </div>
      {long && (
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={open}
          className={cn("ml-6 justify-self-start text-muted-foreground", NOT_A_MENU)}
          onClick={(event) => {
            event.stopPropagation();
            setOpen(!open);
            // Cut again: back to where it starts, not left far below it.
            if (open) requestAnimationFrame(() => box.current?.scrollIntoView({ block: "nearest" }));
          }}
        >
          {open ? <ChevronUp /> : <ChevronDown />}
          {open ? "Show less" : "Show all"}
        </Button>
      )}
    </div>
  );
}

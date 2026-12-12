import { ChevronDown, ChevronUp } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { NOT_A_MENU } from "@/components/comments/Clamped";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * What an agent at work last wrote ("Now the tests."), in its first three lines, with "Show all" when
 * there's more; "Show less" cuts it again. As the person reads it: a sentence, not a log line.
 */
export function NoteText({ text }: { text: string }) {
  const shown = useRef<HTMLParagraphElement>(null);
  const [cut, setCut] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const element = shown.current;
    if (!element || open) return;
    // Cut or not depends on the width it gets, which changes with the panel's.
    const measure = () => setCut(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, open]);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] justify-items-start">
      <p ref={shown} className={cn("text-[0.8125rem] leading-snug break-words whitespace-pre-wrap", !open && "line-clamp-3")}>
        {text}
      </p>
      {(cut || open) && (
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={open}
          className={cn("-ml-2 text-muted-foreground", NOT_A_MENU)}
          onClick={(event) => {
            event.stopPropagation();
            setOpen(!open);
          }}
        >
          {open ? <ChevronUp /> : <ChevronDown />}
          {open ? "Show less" : "Show all"}
        </Button>
      )}
    </div>
  );
}

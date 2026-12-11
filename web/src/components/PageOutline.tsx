import { type RefObject, useEffect, useState } from "react";
import type { EditorActions } from "@/components/PageEditor";
import type { Heading } from "@/editor/outline";
import { cn } from "@/lib/utils";
import { urlOf } from "@/router";

const READING_LINE = 80; // px from the top of the window: the heading above it is the section being read

interface Props {
  path: string;
  headings: Heading[];
  editor: RefObject<EditorActions | null>;
}

/**
 * "On this page": the page's headings beside it, on wide screens. A click scrolls to one; the
 * section being read is marked as the page scrolls. Each is also a `#L12` link to its line.
 */
export function PageOutline({ path, headings, editor }: Props) {
  const [reading, setReading] = useState(0);

  useEffect(() => {
    let frame = 0;
    const spot = () => {
      frame = 0;
      const tops = headings.map((heading) => editor.current?.topOf(heading.from) ?? Infinity);
      setReading(Math.max(0, tops.filter((top) => top <= READING_LINE).length - 1)); // tops go down the page, in order
    };
    const later = () => void (frame ||= requestAnimationFrame(spot));
    spot();
    window.addEventListener("scroll", later, { passive: true });
    window.addEventListener("resize", later);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", later);
      window.removeEventListener("resize", later);
    };
  }, [headings, editor]);

  const top = Math.min(...headings.map((heading) => heading.level));
  return (
    <nav aria-label="On this page" className="text-sm">
      <p className="mb-2 text-xs font-medium text-muted-foreground">On this page</p>
      <ul className="border-l">
        {headings.map((heading, i) => (
          <li key={i}>
            <a
              href={`${urlOf(path)}#L${heading.line}`}
              aria-current={i === reading ? "location" : undefined}
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return; // a new tab: the address
                event.preventDefault();
                editor.current?.scrollTo(heading.from);
              }}
              style={{ paddingLeft: `${0.75 + (heading.level - top) * 0.75}rem` }}
              className={cn(
                "-ml-px block border-l-2 border-transparent py-1 pr-2 leading-snug text-muted-foreground transition-colors hover:text-foreground",
                i === reading && "border-foreground font-medium text-foreground",
              )}
            >
              {heading.text}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A page's own icon (`icon:` in its front matter, `lib/front-matter.ts`), the size of an icon beside
 * its name (`size-4`, like the lucide ones it stands in for; `className` for others): an emoji, or an
 * image Pagefellow keeps. Without one, `fallback`. It's decoration: the page's name says what it is.
 */
export function PageIcon({ icon, fallback = null, className }: { icon?: string | null; fallback?: ReactNode; className?: string }) {
  if (!icon) return fallback;
  if (icon.startsWith("/.files/"))
    return <img src={icon} alt="" data-icon="page" className={cn("size-4 shrink-0 rounded-[3px] object-cover", className)} />;
  return (
    <span
      aria-hidden
      data-icon="page"
      className={cn("inline-flex size-4 shrink-0 items-center justify-center text-[0.9rem] leading-none", className)}
    >
      {icon}
    </span>
  );
}

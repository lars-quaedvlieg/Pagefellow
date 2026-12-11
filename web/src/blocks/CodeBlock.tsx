import { Check, Copy } from "lucide-react";
import { lazy, Suspense } from "react";
import { Button } from "@/components/ui/button";
import type { Block } from "@/blocks/block";
import { useCopy } from "@/hooks/use-copy";

// Shiki and its regular expressions are ~300 kB that most pages don't need: loaded with the first code shown.
const Highlighted = lazy(() => import("./Highlighted"));

/** Code highlighted by Shiki; plain until Shiki and its language have loaded. */
export function HighlightedCode({ code, lang }: { code: string; lang: string }) {
  return (
    <Suspense fallback={<pre>{code}</pre>}>
      <Highlighted code={code} lang={lang} />
    </Suspense>
  );
}

/** A code fence, highlighted (`HighlightedCode`). `title` names it (else its language). */
export function CodeBlock({ block, title }: { block: Block; title?: string | null }) {
  const [copied, copy] = useCopy();

  return (
    <div className="not-prose group/code relative overflow-hidden rounded-lg border bg-muted/40 text-sm">
      <div className="flex h-9 items-center justify-between border-b bg-muted/60 pr-1.5 pl-4">
        <span className="truncate font-mono text-xs text-muted-foreground">{title || block.lang || "text"}</span>
        <Button variant="ghost" size="icon-sm" onClick={() => copy(block.source)} aria-label="Copy code" className="text-muted-foreground">
          {copied ? <Check /> : <Copy />}
        </Button>
      </div>
      {/* Our surface, the theme's colours. */}
      <div className="overflow-x-auto font-mono text-[0.8125rem]/relaxed [&_pre]:!bg-transparent [&_pre]:px-4 [&_pre]:py-3">
        <HighlightedCode code={block.source} lang={block.lang || "text"} />
      </div>
    </div>
  );
}

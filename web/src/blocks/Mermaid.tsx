import { useEffect, useId, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import type { Block } from "@/blocks/block";
import { useDarkMode } from "@/theme";
import { BlockMessage } from "./BlockMessage";

/** ```mermaid → a diagram (flowcharts, sequence diagrams, …), drawn in the browser. */
export default function Mermaid({ block }: { block: Block }) {
  const dark = useDarkMode();
  const id = `mermaid-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void (async () => {
      try {
        // Inside the `try`: Mermaid not loading (offline before it was kept) is said too, not a skeleton for ever.
        const { default: mermaid } = await import("mermaid");
        // "strict": no scripts or click handlers from the diagram text.
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "neutral" });
        // Check first: a failed render() leaves Mermaid's own error picture in the page.
        await mermaid.parse(block.source);
        const { svg } = await mermaid.render(id, block.source);
        if (current) {
          setSvg(svg);
          setError(null);
        }
      } catch (e) {
        if (current) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      current = false;
    };
  }, [block.source, dark, id]);

  if (error) return <BlockMessage kind="error" title="This diagram has an error" detail={error} source={block.source} />;
  // Mermaid sanitizes its SVG in strict mode.
  if (svg)
    return (
      <div
        className="not-prose flex justify-center overflow-x-auto [&_svg]:h-auto [&_svg]:max-w-full"
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    );
  return <Skeleton className="not-prose h-48 w-full" />;
}

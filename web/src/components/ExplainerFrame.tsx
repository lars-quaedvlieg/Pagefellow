import { Code, Maximize2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { FigureActions } from "@/components/PlotlyFigure";
import { useDarkMode } from "@/theme";

// What the frame may do; Pagefellow serves the file with the same sandbox (`api.py`, `explainer_policy`).
const SANDBOX = "allow-scripts allow-popups allow-popups-to-escape-sandbox";
const UNTOLD = 450; // px, until the explainer says how tall it is (one without the kit never does)
const [SHORTEST, TALLEST] = [60, 4000];
const addressOf = (src: string, dark: boolean) => `${src}#${dark ? "dark" : "light"}`;

interface Props {
  src: string;
  alt: string;
  height?: string | null; // the page's (`|600x400`), else as tall as the explainer says
  actions?: FigureActions;
}

/**
 * An explainer (`/.files/….html`: an agent's HTML page, `src/pagefellow/explainers.md`) in a frame of its own:
 * sandboxed, in the page's light or dark (the frame's address says which at first, then a message),
 * as tall as it says it is (the kit, `kit/pagefellow.js`). Its clicks are its own; the figure's actions are
 * buttons in its corner.
 */
export function ExplainerFrame({ src, alt, height, actions }: Props) {
  const dark = useDarkMode();
  const frame = useRef<HTMLIFrameElement>(null);
  const [told, setTold] = useState<number | null>(null);
  // The theme it starts in goes in its address, as `src` is first shown; later changes go by message
  // (a new address would load it again).
  const [loaded, setLoaded] = useState({ src, address: addressOf(src, dark) });
  if (loaded.src !== src) setLoaded({ src, address: addressOf(src, dark) });

  const tellTheme = () => frame.current?.contentWindow?.postMessage({ pagefellow: "theme", dark }, "*"); // its origin is its own
  useEffect(tellTheme, [dark]);

  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.data?.pagefellow !== "height") return;
      const height = Number(event.data.height);
      if (Number.isFinite(height)) setTold(Math.min(Math.max(Math.ceil(height), SHORTEST), TALLEST));
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, []);

  return (
    <div className="group/explainer relative" data-explainer>
      <iframe
        ref={frame}
        src={loaded.address}
        title={alt || "Explainer"}
        sandbox={SANDBOX}
        referrerPolicy="no-referrer"
        loading="lazy"
        onLoad={tellTheme}
        className="block w-full border-0"
        // The page's colour scheme, so the frame stays see-through (a different one gets a backdrop).
        style={{ height: height ?? `${told ?? UNTOLD}px`, colorScheme: dark ? "dark" : "light" }}
      />
      {actions && (actions.fullSize || actions.edit) && (
        <div className="absolute top-1 right-1 flex gap-1 opacity-0 transition-opacity group-hover/explainer:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
          {actions.edit && (
            <Button variant="secondary" size="icon-xs" title="Edit its Markdown" aria-label="Edit its Markdown" onClick={actions.edit}>
              <Code />
            </Button>
          )}
          {actions.fullSize && (
            <Button variant="secondary" size="icon-xs" title="View full size" aria-label="View full size" onClick={actions.fullSize}>
              <Maximize2 />
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

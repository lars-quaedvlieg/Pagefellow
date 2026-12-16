import { Code, Maximize2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { FigureActions } from "@/files/PlotlyFigure";
import { runsHere, useBlockPage } from "@/connectors/context";
import { live } from "@/connectors/live";
import { useDarkMode } from "@/theme";

// What the frame may do; Pagefellow serves the file with the same sandbox (`api.py`, `explainer_policy`).
const SANDBOX = "allow-scripts allow-popups allow-popups-to-escape-sandbox";
const UNTOLD = 450; // px, until the explainer says how tall it is (one without the kit never does)
const [SHORTEST, TALLEST] = [60, 4000];
// The theme it starts in and the page it's on (`pagefellow.page` in the kit).
const addressOf = (src: string, dark: boolean, page: string | null) =>
  `${src}#${dark ? "dark" : "light"}${page === null ? "" : `&page=${encodeURIComponent(page)}`}`;

interface Props {
  src: string;
  alt: string;
  height?: string | null; // the page's (`|600x400`), else as tall as the explainer says
  actions?: FigureActions;
}

/**
 * An explainer (`/.files/….html`: an agent's HTML page, `src/pagefellow/files/explainers.md`) in a frame of its own:
 * sandboxed, in the page's light or dark (the frame's address says which at first, then a message),
 * as tall as it says it is (the kit, `kit/pagefellow.js`). Its clicks are its own; the figure's actions are
 * buttons in its corner. It may ask for a block's live data (`pagefellow.live`): the page runs that block as it
 * runs its own (for a guest, only one the page has, `sharing/guests.py`), and sends the frame what it shows.
 */
export function ExplainerFrame({ src, alt, height, actions }: Props) {
  const dark = useDarkMode();
  const frame = useRef<HTMLIFrameElement>(null);
  const [told, setTold] = useState<number | null>(null);
  const page = useBlockPage();
  // The theme it starts in goes in its address, as `src` is first shown; later changes go by message. So does the
  // page it's on: after a move, the frame is a new one (`key`), which starts on its new page and asks for its live
  // data again (only the address's #… changing wouldn't load it again).
  const [loaded, setLoaded] = useState({ src, path: page.path, address: addressOf(src, dark, page.path) });
  if (loaded.src !== src || loaded.path !== page.path) setLoaded({ src, path: page.path, address: addressOf(src, dark, page.path) });

  const tellTheme = () => frame.current?.contentWindow?.postMessage({ pagefellow: "theme", dark }, "*"); // its origin is its own
  useEffect(tellTheme, [dark]);

  // Live data it asked for (`pagefellow.live`): kept, so the watches start again if the page's shares change.
  const [asked, setAsked] = useState<{ address: string; blocks: Map<string, { connector: string; source: string }> }>({
    address: loaded.address,
    blocks: new Map(),
  });
  if (asked.address !== loaded.address) setAsked({ address: loaded.address, blocks: new Map() }); // loaded again: it asks again

  useEffect(() => {
    const listen = (event: MessageEvent) => {
      const told = event.data;
      if (event.source !== frame.current?.contentWindow) return;
      if (told?.pagefellow === "height") {
        const height = Number(told.height);
        if (Number.isFinite(height)) setTold(Math.min(Math.max(Math.ceil(height), SHORTEST), TALLEST));
      }
      if (told?.pagefellow === "live" && typeof told.id === "string" && typeof told.connector === "string") {
        const block = { connector: told.connector, source: typeof told.source === "string" ? told.source : "" };
        setAsked((was) => ({ ...was, blocks: new Map(was.blocks).set(told.id, block) }));
      }
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, []);

  useEffect(() => {
    const send = (id: string, panel: unknown, problem: string | null) =>
      frame.current?.contentWindow?.postMessage({ pagefellow: "data", id, panel, problem }, "*");
    const watches = [...asked.blocks].map(([id, { connector, source }]) => {
      if (!runsHere(page, connector)) {
        send(id, null, "Live data isn't shared");
        return null;
      }
      return live.watch(connector, source, page.path, (update) => send(id, update.panel, update.problem?.message ?? null));
    });
    return () => watches.forEach((watch) => watch?.stop());
  }, [asked, page]);

  return (
    <div className="group/explainer relative" data-explainer>
      <iframe
        key={loaded.path ?? ""}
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

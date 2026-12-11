import Plotly, { type Config, type ModeBarButton, type PlotlyDataLayoutConfig } from "plotly.js-dist-min";
import { useEffect, useRef, useState } from "react";
import { StatusIcon } from "@/connectors/views/status";
import { chartTokens } from "@/lib/chart-tokens";
import { figureHeight, hubFigure, type FigureJson } from "@/lib/plotly-theme";
import { useDarkMode } from "@/theme";

/** What Pagefellow adds to a figure's toolbar: buttons for what the page around it can do. */
export interface FigureActions {
  fullSize?: () => void;
  edit?: () => void; // show its Markdown (editing a page: a click on the figure itself is for the figure)
}

// Material icons "open_in_full" and "code" (Apache-2.0): Plotly colours its toolbar's icons by their fill.
const icon = (path: string) => ({ width: 24, height: 24, path, transform: "matrix(1 0 0 1 0 0)" });
const FULL_SIZE_ICON = icon("M21 11V3h-8l3.29 3.29-10 10L3 13v8h8l-3.29-3.29 10-10z");
const EDIT_ICON = icon("M9.4 16.6 4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4zm5.2 0 4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z");

const touch = window.matchMedia("(pointer: coarse)");

// plotly.js takes a whole figure (with its animation frames); its types only list the positional form.
const react = Plotly.react as unknown as (root: HTMLElement, figure: PlotlyDataLayoutConfig) => Promise<unknown>;

/** On a touch screen, a figure in a page (one that opens full size) scrolls with the page. */
const inPageOnTouch = (actions: FigureActions) => touch.matches && Boolean(actions.fullSize);

function configOf(actions: FigureActions): Partial<Config> {
  const ours: ModeBarButton[] = [];
  if (actions.edit) ours.push({ name: "pagefellow-edit", title: "Edit its Markdown", icon: EDIT_ICON, click: actions.edit });
  if (actions.fullSize) ours.push({ name: "pagefellow-full-size", title: "View full size", icon: FULL_SIZE_ICON, click: actions.fullSize });
  return {
    displaylogo: false,
    showSendToCloud: false, // Plotly 4's "Share chart…" sends the figure's data to Plotly's cloud
    plotlyServerURL: "",
    responsive: true, // follows its box's width
    displayModeBar: touch.matches ? true : "hover", // touch screens have no hover
    // In a page on a touch screen, just Pagefellow's buttons and the download: zooming is for full size.
    ...(inPageOnTouch(actions) ? { modeBarButtons: [[...ours, "toImage"]] } : { modeBarButtonsToAdd: ours }),
    toImageButtonOptions: { scale: 2 },
  };
}

/**
 * A Plotly figure, interactive, in Pagefellow's look (`lib/plotly-theme.ts`); drawn again when the
 * theme or the figure changes. `height` is a CSS length (the page's size for it, or the full-size
 * viewer's), else the figure's own. In a page on a touch screen a drag scrolls the page instead of
 * zooming, and the toolbar is short; full size, it's all there.
 */
export default function PlotlyFigure({
  figure,
  label,
  height,
  actions = {},
}: {
  figure: FigureJson;
  label: string;
  height?: string | null;
  actions?: FigureActions;
}) {
  const host = useRef<HTMLDivElement>(null);
  const drawn = useRef(Promise.resolve()); // one drawing at a time, in order
  const dark = useDarkMode();
  const [problem, setProblem] = useState<string | null>(null);
  const { fullSize, edit } = actions;

  useEffect(() => {
    const element = host.current!;
    const themed = hubFigure(figure, chartTokens(element));
    if (inPageOnTouch({ fullSize })) themed.layout.dragmode = false;
    const config = configOf({ fullSize, edit });
    drawn.current = drawn.current
      .then(() => react(element, { ...themed, config } as PlotlyDataLayoutConfig))
      .then(
        () => setProblem(null),
        (error: Error) => setProblem(error.message),
      );
  }, [figure, dark, fullSize, edit]);

  useEffect(() => {
    const element = host.current!;
    return () => {
      drawn.current = drawn.current.then(() => Plotly.purge(element));
    };
  }, []);

  return (
    <div className="flex flex-col gap-2">
      {problem && (
        <p className="flex items-start gap-2 text-sm">
          <StatusIcon status="critical" className="mt-0.5" />
          <span>This figure doesn't draw: {problem}</span>
        </p>
      )}
      <div
        ref={host}
        role="figure"
        aria-label={label}
        className="w-full text-left"
        style={{ height: height ?? `${figureHeight(figure)}px` }}
      />
    </div>
  );
}

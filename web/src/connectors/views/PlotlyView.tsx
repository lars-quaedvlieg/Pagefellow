import { lazy, Suspense, useCallback } from "react";
import type { Schemas } from "@/api";
import { Skeleton } from "@/components/ui/skeleton";
import { figureTitle } from "@/lib/figures";
import { viewImage } from "@/lib/image-viewer";
import type { FigureJson } from "@/lib/plotly-theme";

const PlotlyFigure = lazy(() => import("@/components/PlotlyFigure")); // Plotly is big: loaded with the first figure

/** A connector's Plotly figure, interactive, in Pagefellow's look; its toolbar opens it full size. */
export function PlotlyView({ view }: { view: Schemas["Plotly"] }) {
  const figure = view.figure as unknown as FigureJson;
  const label = figureTitle(figure) ?? "Figure";
  const fullSize = useCallback(() => viewImage({ src: "", alt: label, caption: null, figure }), [figure, label]);
  return (
    <Suspense fallback={<Skeleton className="h-60 w-full" />}>
      <PlotlyFigure figure={figure} label={label} actions={{ fullSize }} />
    </Suspense>
  );
}

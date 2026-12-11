import { lazy, Suspense, useEffect, useState } from "react";
import { AudioFile, VideoFile } from "@/components/MediaFile";
import { OtherFile } from "@/components/OtherFile";
import { ExplainerFrame } from "@/components/ExplainerFrame";
import { Skeleton } from "@/components/ui/skeleton";
import { figureKind, loadFigure } from "@/lib/figures";
import type { FigureJson } from "@/lib/plotly-theme";
import type { FigureActions } from "./PlotlyFigure";

const PlotlyFigure = lazy(() => import("./PlotlyFigure")); // Plotly is big: only pages with a figure load it
const PdfFile = lazy(() => import("./PdfFile")); // and pdf.js: only pages with a PDF

interface Props {
  src: string;
  alt: string;
  height?: string | null;
  actions?: FigureActions;
}

/** A figure from Pagefellow's files, as a page or the full-size viewer shows it: a Plotly figure (`….plotly.json`), an
 *  explainer (`….html`), or a file (`/file`): a PDF, a video, a sound, text or a file to download. */
export function FigureFile(props: Props) {
  switch (figureKind(props.src)) {
    case "explainer":
      return <ExplainerFrame {...props} />;
    case "pdf":
      return (
        <Suspense fallback={<Skeleton className="h-48 w-full rounded-lg" />}>
          <PdfFile {...props} />
        </Suspense>
      );
    case "video":
      return <VideoFile {...props} />;
    case "audio":
      return <AudioFile {...props} />;
    case "file":
      return <OtherFile {...props} />;
    default:
      return <PlotlyFile {...props} />;
  }
}

function PlotlyFile({ src, alt, height, actions }: Props) {
  const [loaded, setLoaded] = useState<{ src: string; figure: FigureJson } | { src: string; problem: string } | null>(null);

  useEffect(() => {
    let gone = false;
    loadFigure(src).then(
      (figure) => !gone && setLoaded({ src, figure }),
      (error: Error) => !gone && setLoaded({ src, problem: error.message }),
    );
    return () => {
      gone = true;
    };
  }, [src]);

  const waiting = <Skeleton className="w-full" style={{ height: height ?? "450px" }} />;
  if (!loaded || loaded.src !== src) return waiting;
  if ("problem" in loaded) {
    const { problem } = loaded;
    return (
      <p className="cm-image-missing">
        {problem === "not found" ? `Figure not found: ${alt || src}` : `Figure didn't load (${problem}): ${alt || src}`}
      </p>
    );
  }
  return (
    <Suspense fallback={waiting}>
      <PlotlyFigure figure={loaded.figure} label={alt || "Figure"} height={height} actions={actions} />
    </Suspense>
  );
}

import { XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { lazy, Suspense, useState } from "react";
import { FigureFile } from "@/components/FigureFile";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogDescription, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { isFigureSrc } from "@/lib/figures";
import { closeImage, useViewedImage, type ViewedImage } from "@/lib/image-viewer";
import { cn } from "@/lib/utils";

const PlotlyFigure = lazy(() => import("@/components/PlotlyFigure"));
const FIGURE_HEIGHT = "calc(100dvh - 10rem)";

/**
 * A picture full size, over the page (opened with `viewImage`), or a Plotly figure as big as the
 * window. A click beside it, the ✕ or Escape closes it. The dialog's own content is the whole
 * window, so "beside it" is handled here.
 */
export function ImageViewer() {
  const { image, open } = useViewedImage();
  return (
    <Dialog open={open} onOpenChange={(open) => !open && closeImage()}>
      <DialogPortal>
        <DialogOverlay className="bg-black/85" />
        {image && <Viewed image={image} />}
      </DialogPortal>
    </Dialog>
  );
}

function Viewed({ image }: { image: ViewedImage }) {
  return (
    <DialogPrimitive.Content
      className="fixed inset-0 z-50 flex overflow-auto p-4 outline-none duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 sm:p-12"
      {...(image.caption ? {} : { "aria-describedby": undefined })}
      onOpenAutoFocus={(event) => {
        event.preventDefault(); // not the ✕ (it would show a focus ring): the viewer itself; Tab reaches the ✕
        (event.currentTarget as HTMLElement).focus();
      }}
      onClick={(event) => {
        if (!(event.target instanceof Element && event.target.closest("img, figcaption, button, [data-viewed-figure]"))) closeImage();
      }}
    >
      <DialogTitle className="sr-only">{image.alt || "Image"}</DialogTitle>
      {image.figure || isFigureSrc(image.src) ? <ViewedFigure image={image} /> : <ViewedPicture image={image} />}
      <DialogClose asChild>
        <Button
          variant="ghost"
          size="icon"
          className="fixed top-3 right-3 text-white hover:bg-white/15 hover:text-white dark:hover:bg-white/15"
          aria-label="Close"
          title="Close (Esc)"
        >
          <XIcon />
        </Button>
      </DialogClose>
    </DialogPrimitive.Content>
  );
}

/** As large as fits the window, never larger than it is; a click on it shows its real size, to scroll around in. */
function ViewedPicture({ image }: { image: ViewedImage }) {
  const [realSize, setRealSize] = useState(false);
  const [shrunk, setShrunk] = useState(false); // fitted, it shows smaller than it is
  const fits = (img: HTMLImageElement) => img.naturalWidth <= img.clientWidth && img.naturalHeight <= img.clientHeight;
  return (
    <figure className="m-auto flex flex-col items-center gap-3">
      <img
        src={image.src}
        alt={image.alt}
        className={cn(
          "rounded-md",
          realSize ? "max-w-none cursor-zoom-out" : "max-h-[calc(100dvh-8rem)] max-w-full",
          !realSize && shrunk && "cursor-zoom-in",
        )}
        onLoad={(event) => setShrunk(!fits(event.currentTarget))}
        onClick={(event) => {
          if (realSize || !fits(event.currentTarget)) setRealSize(!realSize);
        }}
      />
      <Caption image={image} />
    </figure>
  );
}

/** A Plotly figure as big as the window, on the page's own background (its text is in the page's colours). */
function ViewedFigure({ image }: { image: ViewedImage }) {
  return (
    <figure className="m-auto flex w-full max-w-6xl flex-col items-center gap-3">
      <div data-viewed-figure className="w-full rounded-lg bg-background p-3">
        {image.figure ? (
          <Suspense fallback={<Skeleton className="w-full" style={{ height: FIGURE_HEIGHT }} />}>
            <PlotlyFigure figure={image.figure} label={image.alt || "Figure"} height={FIGURE_HEIGHT} />
          </Suspense>
        ) : (
          <FigureFile src={image.src} alt={image.alt} height={FIGURE_HEIGHT} />
        )}
      </div>
      <Caption image={image} />
    </figure>
  );
}

function Caption({ image }: { image: ViewedImage }) {
  return (
    image.caption && (
      <DialogDescription asChild>
        <figcaption className="text-center text-sm text-white/80">{image.caption}</figcaption>
      </DialogDescription>
    )
  );
}

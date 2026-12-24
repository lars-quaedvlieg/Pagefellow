import { ChevronLeft, ChevronRight, XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { lazy, Suspense, useRef, useState, type TouchEvent } from "react";
import { FigureFile } from "@/files/FigureFile";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogDescription, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { isFigureSrc } from "@/files/figures";
import { closeImage, stepImage, useViewedImages, type ViewedImage } from "@/files/image-viewer";
import { cn } from "@/lib/utils";

const PlotlyFigure = lazy(() => import("@/files/PlotlyFigure"));
const FIGURE_HEIGHT = "calc(100dvh - 10rem)";
const ON_BLACK = "hover:bg-white/15 hover:text-white dark:hover:bg-white/15"; // a button on the dark around the picture

/**
 * A picture full size, over the page (opened with `viewImage`), or a Plotly figure as big as the
 * window. A click beside it, the ✕ or Escape closes it. The dialog's own content is the whole
 * window, so "beside it" is handled here. Of several (`viewImages`), the arrows, their keys or a
 * swipe show the next.
 */
export function ImageViewer() {
  const { images, at, open } = useViewedImages();
  const image = images.at(at);
  return (
    <Dialog open={open} onOpenChange={(open) => !open && closeImage()}>
      <DialogPortal>
        <DialogOverlay className="bg-black/85" />
        {image && <Viewed image={image} at={at} of={images.length} />}
      </DialogPortal>
    </Dialog>
  );
}

function Viewed({ image, at, of }: { image: ViewedImage; at: number; of: number }) {
  const [realSize, setRealSize] = useState(false);
  const several = of > 1;
  const step = (by: 1 | -1) => {
    setRealSize(false); // each starts fitted
    stepImage(by);
  };
  const opener = useRef<Element | null>(null);
  const swipe = useSwipe(step, several && !realSize); // at its real size, a drag scrolls around in it
  return (
    <DialogPrimitive.Content
      className="fixed inset-0 z-50 flex overflow-auto p-4 outline-none duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 sm:p-12"
      {...(image.caption ? {} : { "aria-describedby": undefined })}
      onOpenAutoFocus={(event) => {
        opener.current = document.activeElement;
        event.preventDefault(); // not the ✕ (it would show a focus ring): the viewer itself; Tab reaches the ✕
        (event.currentTarget as HTMLElement).focus();
      }}
      onCloseAutoFocus={() => {
        // Back to the button it was opened with, for the keyboard. (Not to a page's editor: that would start editing.)
        if (opener.current instanceof HTMLButtonElement) opener.current.focus({ preventScroll: true });
      }}
      onClick={(event) => {
        if (!(event.target instanceof Element && event.target.closest("img, figcaption, button, [role=status], [data-viewed-figure]")))
          closeImage();
      }}
      onKeyDown={(event) => {
        if (!several || realSize || event.altKey || event.ctrlKey || event.metaKey) return; // (at its real size they scroll)
        if (event.key === "ArrowLeft") step(-1);
        else if (event.key === "ArrowRight") step(1);
      }}
      {...swipe}
    >
      <DialogTitle className="sr-only">{image.alt || "Image"}</DialogTitle>
      {image.figure || isFigureSrc(image.src) ? (
        <ViewedFigure image={image} />
      ) : (
        <ViewedPicture key={at} image={image} realSize={realSize} onRealSize={setRealSize} />
      )}
      {several && (
        <>
          <StepButton by={-1} onStep={step} />
          <StepButton by={1} onStep={step} />
          <p role="status" className="fixed top-3 left-4 flex h-8 items-center text-sm text-white/80 tabular-nums">
            {at + 1} / {of}
          </p>
        </>
      )}
      <DialogClose asChild>
        <Button
          variant="ghost"
          size="icon"
          className={cn("fixed top-3 right-3 text-white", ON_BLACK)}
          aria-label="Close"
          title="Close (Esc)"
        >
          <XIcon />
        </Button>
      </DialogClose>
    </DialogPrimitive.Content>
  );
}

const STEPS = {
  [-1]: { Icon: ChevronLeft, name: "Previous picture", side: "left-2" },
  [1]: { Icon: ChevronRight, name: "Next picture", side: "right-2" },
};

function StepButton({ by, onStep }: { by: 1 | -1; onStep: (by: 1 | -1) => void }) {
  const { Icon, name, side } = STEPS[by];
  return (
    <Button
      variant="ghost"
      size="icon-lg"
      className={cn("fixed top-1/2 -translate-y-1/2 rounded-full bg-black/50 text-white", side, ON_BLACK)}
      aria-label={name}
      title={name}
      onClick={() => onStep(by)}
    >
      <Icon />
    </Button>
  );
}

const SWIPE = 50; // px sideways that count as one

/** A swipe to the left shows the next, to the right the one before. Not with two fingers, nor while the page is zoomed in: those move around in it. */
function useSwipe(onStep: (by: 1 | -1) => void, on: boolean) {
  const start = useRef<{ x: number; y: number } | null>(null);
  if (!on) return {};
  return {
    onTouchStart: ({ touches }: TouchEvent) => {
      const zoomed = (window.visualViewport?.scale ?? 1) > 1.01;
      start.current = touches.length === 1 && !zoomed ? { x: touches[0].clientX, y: touches[0].clientY } : null;
    },
    onTouchEnd: ({ changedTouches }: TouchEvent) => {
      if (!start.current) return;
      const [x, y] = [changedTouches[0].clientX - start.current.x, changedTouches[0].clientY - start.current.y];
      start.current = null;
      if (Math.abs(x) >= SWIPE && Math.abs(x) > 2 * Math.abs(y)) onStep(x < 0 ? 1 : -1);
    },
  };
}

/** As large as fits the window, never larger than it is; a click on it shows its real size, to scroll around in. */
function ViewedPicture({
  image,
  realSize,
  onRealSize,
}: {
  image: ViewedImage;
  realSize: boolean;
  onRealSize: (realSize: boolean) => void;
}) {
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
          if (realSize || !fits(event.currentTarget)) onRealSize(!realSize);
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

import { useSyncExternalStore } from "react";
import type { FigureJson } from "@/lib/plotly-theme";

/**
 * The picture shown full size over the page (`ImageViewer.tsx`). Anything can open it:
 * the editor's images are DOM, not React, and connectors' pictures are React. A Plotly figure too:
 * a figure file's `src`, or a connector's `figure` itself. Pictures that belong together (a comment's)
 * open together, to go through.
 */
export interface ViewedImage {
  src: string;
  alt: string;
  caption: string | null;
  figure?: FigureJson;
}

// The last picture stays after closing, so it's still there while the viewer fades out.
let current: { images: ViewedImage[]; at: number; open: boolean } = { images: [], at: 0, open: false };
const listeners = new Set<() => void>();
const set = (next: typeof current) => {
  current = next;
  listeners.forEach((listener) => listener());
};

export const viewImages = (images: ViewedImage[], at: number) => set({ images, at, open: true });
export const viewImage = (image: ViewedImage) => viewImages([image], 0);
/** The next picture (`1`) or the one before (`-1`); after the last comes the first. */
export const stepImage = (by: 1 | -1) => set({ ...current, at: (current.at + by + current.images.length) % current.images.length });
export const closeImage = () => set({ ...current, open: false });

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useViewedImages = () => useSyncExternalStore(subscribe, () => current);

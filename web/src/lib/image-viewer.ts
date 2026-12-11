import { useSyncExternalStore } from "react";
import type { FigureJson } from "./plotly-theme";

/**
 * The picture shown full size over the page (`components/ImageViewer.tsx`). Anything can open it:
 * the editor's images are DOM, not React, and connectors' pictures are React. A Plotly figure too:
 * a figure file's `src`, or a connector's `figure` itself.
 */
export interface ViewedImage {
  src: string;
  alt: string;
  caption: string | null;
  figure?: FigureJson;
}

// The last picture stays after closing, so it's still there while the viewer fades out.
let current: { image: ViewedImage | null; open: boolean } = { image: null, open: false };
const listeners = new Set<() => void>();
const set = (next: typeof current) => {
  current = next;
  listeners.forEach((listener) => listener());
};

export const viewImage = (image: ViewedImage) => set({ image, open: true });
export const closeImage = () => set({ ...current, open: false });

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useViewedImage = () => useSyncExternalStore(subscribe, () => current);

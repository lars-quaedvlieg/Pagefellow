import type { Block } from "@/blocks/block";
import type { FigureActions } from "@/components/PlotlyFigure";

/** What React draws into a portal: a fenced block's view, or a Plotly figure from Pagefellow's files. */
export type Drawn = { block: Block } | { figure: { src: string; alt: string; height: string | null; actions: FigureActions } };

/** An element in the editor that React fills with a block's view or a figure. */
export interface Portal {
  id: number; // stable React key
  element: HTMLElement;
  drawn: Drawn;
}

/**
 * The block views (and figures) the editor is showing. The editor creates and drops the elements as the page
 * changes; the page component renders a React portal into each, so block views stay ordinary
 * React (with the app's context: connectors, navigation) inside the editor.
 */
export class Portals {
  private portals: readonly Portal[] = [];
  private readonly listeners = new Set<() => void>();
  private nextId = 0;

  open(element: HTMLElement, drawn: Drawn) {
    this.set([...this.portals, { id: this.nextId++, element, drawn }]);
  }

  close(element: HTMLElement) {
    this.set(this.portals.filter((portal) => portal.element !== element));
  }

  // For useSyncExternalStore.
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = () => this.portals;

  private set(portals: readonly Portal[]) {
    this.portals = portals;
    for (const listener of this.listeners) listener();
  }
}

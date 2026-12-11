import { Facet } from "@codemirror/state";
import { Portals } from "./portals";

/** What the editor needs from the app around it. */

export type OpenLink = (href: string, options: { newTab: boolean }) => void;

/** Follows a link from the page (hub pages open in place). */
export const openLink = Facet.define<OpenLink, OpenLink>({
  combine: (values) => values[0] ?? (() => {}),
});

const NOWHERE = new Portals(); // nothing renders into these: block views stay empty

/** Where block views (code, diagrams, connectors) are drawn by React. */
export const blockPortals = Facet.define<Portals, Portals>({
  combine: (values) => values[0] ?? NOWHERE,
});

/** Draws Markdown as a page of its own, read-only, inside `parent` (a column): its editor, to destroy when done. */
export type DrawPage = (parent: HTMLElement, markdown: string, around: import("@codemirror/view").EditorView) => { destroy(): void };

export const drawPage = Facet.define<DrawPage, DrawPage | null>({
  combine: (values) => values[0] ?? null,
});

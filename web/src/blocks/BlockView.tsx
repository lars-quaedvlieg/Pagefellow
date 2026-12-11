import { lazy, Suspense, type ComponentType, type LazyExoticComponent } from "react";
import { FigureFile } from "@/components/FigureFile";
import { ConnectorBlock } from "@/connectors/ConnectorBlock";
import { useConnectors } from "@/connectors/context";
import type { Block } from "@/blocks/block";
import type { Drawn } from "@/editor/portals";
import { CodeBlock } from "./CodeBlock";

/** Views that draw a fence's text themselves, by fence language. Loaded only when a page uses them. */
const RENDERERS: Record<string, LazyExoticComponent<ComponentType<{ block: Block }>>> = {
  mermaid: lazy(() => import("./Mermaid")),
  algorithm: lazy(() => import("./Algorithm")),
};

/** Picks the view for a fence: a connector (live data), a renderer, else highlighted code. */
export function BlockView({ block }: { block: Block }) {
  const connector = useConnectors().get(block.lang);
  if (connector) return <ConnectorBlock block={block} connector={connector} />;
  const Renderer = RENDERERS[block.lang];
  if (Renderer) {
    return (
      <Suspense fallback={<CodeBlock block={block} />}>
        <Renderer block={block} />
      </Suspense>
    );
  }
  return <CodeBlock block={block} />;
}

/** What the editor asked React to draw into one of its portals. */
export function DrawnView({ drawn }: { drawn: Drawn }) {
  return "block" in drawn ? <BlockView block={drawn.block} /> : <FigureFile {...drawn.figure} />;
}

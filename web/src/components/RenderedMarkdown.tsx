import type { EditorView } from "@codemirror/view";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { DrawnView } from "@/blocks/BlockView";
import { ConnectorsProvider } from "@/connectors/context";
import { Portals } from "@/editor/portals";
import { readOnlyPage } from "@/editor/setup";
import { useOpenLink } from "@/hooks/use-open-link";
import { PAGE_TEXT } from "@/lib/page-text";
import { cn } from "@/lib/utils";
import { pathOfUrl } from "@/router";

// Never connectors: a connector's Markdown could start itself, and a guest's comment mustn't start any.
const NO_CONNECTORS = new Map();

/**
 * Markdown shown outside a page, drawn like one: math, tables, code, diagrams (a connector's
 * Markdown view, a comment). Read-only; new text replaces the old in place.
 */
export function RenderedMarkdown({ text, className, page }: { text: string; className?: string; page?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const [portals] = useState(() => new Portals());
  const blocks = useSyncExternalStore(portals.subscribe, portals.snapshot);
  const open = useOpenLink(page ?? pathOfUrl(window.location.pathname)); // relative links: from the page it's on

  useEffect(() => {
    const created = readOnlyPage(host.current!, "", portals, open);
    editor.current = created;
    return () => {
      created.destroy();
      editor.current = null;
    };
  }, [portals, open]);

  useEffect(() => {
    const current = editor.current;
    if (current && current.state.doc.toString() !== text)
      current.dispatch({ changes: { from: 0, to: current.state.doc.length, insert: text } });
  }, [text, open]);

  return (
    <>
      <div ref={host} className={cn(PAGE_TEXT, className)} />
      <ConnectorsProvider value={NO_CONNECTORS}>
        {blocks.map((portal) => createPortal(<DrawnView drawn={portal.drawn} />, portal.element, String(portal.id)))}
      </ConnectorsProvider>
    </>
  );
}

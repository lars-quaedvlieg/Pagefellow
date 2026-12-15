import { commonmarkLanguage, markdown } from "@codemirror/lang-markdown";
import { syntaxHighlighting } from "@codemirror/language";
import { unifiedMergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { classHighlighter } from "@lezer/highlight";
import { useEffect, useRef } from "react";
import { markdownExtensions } from "@/editor/markdown";

/**
 * A version's Markdown with what its change did: added lines marked, removed text shown struck
 * through where it was (CodeMirror's unified merge view), long unchanged stretches folded away.
 * Without a version before it (where the page began), just the text.
 */
export function VersionDiff({ content, previous }: { content: string; previous: string | null }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: content,
        extensions: [
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": "Version" }),
          markdown({ base: commonmarkLanguage, extensions: markdownExtensions }),
          syntaxHighlighting(classHighlighter),
          previous === null
            ? []
            : unifiedMergeView({
                original: previous,
                mergeControls: false,
                gutter: true,
                syntaxHighlightDeletions: true,
                collapseUnchanged: { margin: 3, minSize: 8 },
              }),
        ],
      }),
    });
    return () => view.destroy();
  }, [content, previous]);
  return <div ref={host} className="version-diff rounded-lg border bg-muted/20 text-sm" />;
}

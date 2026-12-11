import { CircleAlert, CornerLeftUp, Plus } from "lucide-react";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import type { Cited } from "@/editor/citation-syntax";
import { byAuthor } from "@/lib/citations";
import { backFromReference } from "@/editor/citation-view";
import { setJump, useJump } from "./jumps";
import { Reference } from "./Reference";
import { useLibrary } from "./store";
import { useSourcesUi } from "./SourcesUi";

/**
 * A page's references, under its text: every source it cites, in author–year order, made from its
 * citations as they are now (typing one adds it here). Citations of keys no source has are listed
 * too, to add (the person's); a `@word` in a sentence that's no source's key is just text.
 */
export function References({ cited }: { cited: Cited[] }) {
  const library = useLibrary();
  const ui = useSourcesUi();
  const jump = useJump(); // a citation clicked to get here: the way back
  useEffect(() => () => setJump(null), []); // another page: nowhere to go back to
  const back = (key: string) =>
    jump?.key === key && (
      <button
        type="button"
        onClick={() => {
          backFromReference(jump);
          setJump(null);
        }}
        className="ml-1 inline-flex items-center gap-0.5 indent-0 align-baseline text-xs text-muted-foreground hover:text-foreground"
      >
        <CornerLeftUp className="size-3.5" /> Back to the text
      </button>
    );
  const known = cited
    .map(({ key }) => ({ source: library.sources.get(key), label: library.labels.get(key) }))
    .filter(
      (entry): entry is { source: NonNullable<typeof entry.source>; label: NonNullable<typeof entry.label> } =>
        !!entry.source && !!entry.label,
    )
    .sort(byAuthor);
  // Until the library has loaded, a key isn't missing: it's not known yet.
  const missing = library.loaded ? cited.filter(({ key, bracketed }) => bracketed && !library.sources.has(key)).map(({ key }) => key) : [];
  if (known.length === 0 && missing.length === 0) return null;
  return (
    <section aria-labelledby="references" className="mt-12 border-t pt-6">
      <h2 id="references" className="mt-0 text-xl">
        References
      </h2>
      <ul className="list-none pl-0">
        {known.map(({ source, label }) => (
          <li key={source.id} id={`ref-${source.id}`} className="-indent-6 pl-6 text-[0.95em]">
            <Reference source={source} label={label} />
            {back(source.id ?? "")}
          </li>
        ))}
      </ul>
      {missing.length > 0 && (
        <div className="not-prose mt-4 grid gap-2 rounded-lg border border-dashed p-3 text-sm">
          <p className="flex items-center gap-2 text-muted-foreground">
            <CircleAlert className="size-4 shrink-0" /> Cited, but not in the sources:
          </p>
          <ul className="flex flex-wrap gap-2">
            {missing.map((key) => (
              <li key={key} id={`ref-${key}`} className="flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 font-mono text-xs">
                @{key}
                {ui && (
                  <Button variant="ghost" size="icon-xs" aria-label={`Add a source as ${key}`} onClick={() => ui.addSource({ key })}>
                    <Plus />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

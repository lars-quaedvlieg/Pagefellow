import { useEffect, useState } from "react";
import { searchPages, type SearchHit } from "@/api";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { useDebounced } from "@/hooks/use-debounced";
import { useNavigate } from "@/router";
import { PageIcon } from "@/components/PageIcon";

/** `text` with every occurrence of `query` marked (case-insensitive). */
function Highlighted({ text, query }: { text: string; query: string }) {
  const needle = query.trim().toLowerCase();
  if (!needle) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  let from = 0;
  for (let at = text.toLowerCase().indexOf(needle); at !== -1; at = text.toLowerCase().indexOf(needle, from)) {
    parts.push(
      text.slice(from, at),
      <mark key={at} className="rounded-sm bg-status-warning/35 text-foreground">
        {text.slice(at, at + needle.length)}
      </mark>,
    );
    from = at + needle.length;
  }
  parts.push(text.slice(from));
  return <>{parts}</>;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Ctrl+Shift+F: search the text of every page; a result opens the page at that line. */
export function SearchInPages({ open, onOpenChange }: Props) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const settled = useDebounced(query, 200);
  const [hits, setHits] = useState<SearchHit[]>([]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- no query, no results: cleared where a search would set them, so older ones never come back
    if (!settled.trim()) return setHits([]);
    let current = true;
    searchPages(settled).then(
      (found) => current && setHits(found),
      () => current && setHits([]),
    );
    return () => {
      current = false;
    };
  }, [settled]);

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Search in pages" description="Search the text of every page">
      {/* The server searches; cmdk only shows the results. */}
      <Command shouldFilter={false}>
        <CommandInput placeholder="Search in pages…" value={query} onValueChange={setQuery} />
        <CommandList>
          {settled.trim() && <CommandEmpty>No matches.</CommandEmpty>}
          {hits.map((hit) => (
            <CommandGroup
              key={hit.path}
              heading={
                <span className="flex items-center gap-1.5">
                  <PageIcon icon={hit.icon} className="size-3.5 text-xs" />
                  {hit.title}
                </span>
              }
            >
              {hit.matches.map((match) => (
                <CommandItem
                  key={match.line}
                  value={`${hit.path}:${match.line}`}
                  onSelect={() => {
                    onOpenChange(false);
                    navigate(hit.path, match.line);
                  }}
                >
                  <span className="w-7 shrink-0 text-right font-mono text-xs text-muted-foreground">{match.line}</span>
                  <span className="truncate">
                    <Highlighted text={match.text} query={settled} />
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          ))}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}

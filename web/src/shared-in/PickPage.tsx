import { useMemo } from "react";
import type { Folder, PageLink } from "@/api";
import { PageCommandItem } from "@/components/PageCommandItem";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandList } from "@/components/ui/command";
import { allPages, pagesWithPagesInside } from "@/lib/tree";

const RECENT = 6; // the likeliest ones, without typing

interface Props {
  tree: Folder | null;
  recent: PageLink[];
  onPick: (page: PageLink) => void;
}

/** Which page: the recently opened ones first, then all of them; typing finds one by its title. */
export function PickPage({ tree, recent, onPick }: Props) {
  const pages = useMemo(() => (tree ? allPages(tree) : []), [tree]);
  const withPages = useMemo(() => (tree ? pagesWithPagesInside(tree) : new Set<string>()), [tree]);
  const latest = useMemo(() => {
    const byPath = new Map(pages.map((entry) => [entry.page.path, entry]));
    return recent.flatMap(({ path }) => byPath.get(path) ?? []).slice(0, RECENT);
  }, [pages, recent]);
  const groups = [
    { heading: "Recent", entries: latest },
    { heading: "All pages", entries: pages.filter((entry) => !latest.includes(entry)) },
  ];
  return (
    <Command className="h-auto rounded-lg! border">
      <CommandInput placeholder="Find a page…" aria-label="Find a page" />
      <CommandList className="max-h-[45svh]">
        <CommandEmpty>No pages found.</CommandEmpty>
        {groups.map(
          ({ heading, entries }) =>
            entries.length > 0 && (
              <CommandGroup key={heading} heading={heading}>
                {entries.map(({ page, folders }) => (
                  <PageCommandItem
                    key={page.path}
                    page={page}
                    folders={folders}
                    hasPages={withPages.has(page.path)}
                    onSelect={() => onPick(page)}
                  />
                ))}
              </CommandGroup>
            ),
        )}
      </CommandList>
    </Command>
  );
}

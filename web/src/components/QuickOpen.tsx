import { useMemo } from "react";
import type { Folder } from "@/api";
import { PageCommandItem } from "@/components/PageCommandItem";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandList } from "@/components/ui/command";
import { allPages, pagesWithPagesInside } from "@/lib/tree";
import { useNavigate } from "@/router";

interface Props {
  tree: Folder | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Jump to a page by (fuzzy) title, like VS Code's Quick Open. */
export function QuickOpen({ tree, open, onOpenChange }: Props) {
  const navigate = useNavigate();
  const pages = useMemo(() => (tree ? allPages(tree) : []), [tree]);
  const withPages = useMemo(() => (tree ? pagesWithPagesInside(tree) : new Set<string>()), [tree]);

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Go to page" description="Search pages by title">
      {/* The dialog is only the frame; the palette itself is a Command inside it. */}
      <Command>
        <CommandInput placeholder="Go to page…" />
        <CommandList>
          <CommandEmpty>No pages found.</CommandEmpty>
          <CommandGroup heading="Pages">
            {pages.map(({ page, folders }) => (
              <PageCommandItem
                key={page.path}
                page={page}
                folders={folders}
                hasPages={withPages.has(page.path)}
                onSelect={() => {
                  onOpenChange(false);
                  navigate(page.path);
                }}
              />
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}

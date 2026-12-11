import { Boxes, Check, ChevronsUpDown, FolderTree } from "lucide-react";
import type { Folder } from "@/api";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";

interface Props {
  spaces: Folder[];
  space: Folder | null; // null: all pages
  onChoose: (space: Folder | null) => void;
}

/** Which page tree the sidebar shows: all pages, or one space (a project with a tree of its own). */
export function SpaceSwitcher({ spaces, space, onChoose }: Props) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" className="w-full justify-start font-normal" aria-label={`Space: ${space?.title ?? "All pages"}`}>
          {space ? <Boxes /> : <FolderTree />}
          <span className="flex-1 truncate text-left">{space?.title ?? "All pages"}</span>
          <ChevronsUpDown className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width) min-w-56">
        <DropdownMenuItem onSelect={() => onChoose(null)}>
          <FolderTree /> All pages
          {!space && <Check className="ml-auto" aria-label="(shown)" />}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs text-muted-foreground">Spaces</DropdownMenuLabel>
        {spaces.map((s) => (
          <DropdownMenuItem key={s.path} onSelect={() => onChoose(s)}>
            <Boxes />
            <span className="truncate">{s.title}</span>
            {space?.path === s.path ? (
              <Check className="ml-auto" aria-label="(shown)" />
            ) : (
              <span className="ml-auto truncate pl-2 text-xs text-muted-foreground">{s.path}</span>
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

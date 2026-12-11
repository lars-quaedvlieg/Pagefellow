import { ChevronsDownUp, ListFilter, Plus, X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import type { Folder } from "@/api";
import { useExpandedFolders } from "./expanded";
import { PageTree } from "./PageTree";
import type { TreeAction } from "./TreeMenus";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SidebarGroup, SidebarGroupContent, SidebarGroupLabel } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { filterTree } from "@/lib/tree";
import { mayAddIn, useMe } from "@/me";

interface Props {
  root: Folder; // all pages, or the space shown
  label: string;
  current: string;
  starred: ReadonlySet<string>;
  onAction: (action: TreeAction) => void;
}

/** The page tree with its heading's tools: filter it, close every folder, add a page (at the top, or in the space shown). */
export function PagesGroup({ root, label, current, starred, onAction }: Props) {
  const me = useMe(); // a guest adds pages only where a share lets them
  const expansion = useExpandedFolders(current);
  const [filter, setFilter] = useState<string | null>(null); // null: no filter box
  const shown = filter ? filterTree(root, filter) : root;

  // Typing while in the tree starts filtering it (as in VS Code's explorer).
  const typeToFilter = (event: KeyboardEvent) => {
    if (filter !== null || event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey || event.key === " ") return;
    event.preventDefault();
    setFilter(event.key);
  };

  return (
    <SidebarGroup>
      <div className="flex items-center gap-0.5">
        <SidebarGroupLabel className="flex-1 truncate">{label}</SidebarGroupLabel>
        <ToolButton label="Filter the tree" pressed={filter !== null} onClick={() => setFilter((f) => (f === null ? "" : null))}>
          <ListFilter />
        </ToolButton>
        <ToolButton label="Close all folders" onClick={expansion.collapseAll}>
          <ChevronsDownUp />
        </ToolButton>
        {mayAddIn(me, root.path) && (
          <ToolButton label="New page" onClick={() => onAction({ kind: "create", folder: root.path })}>
            <Plus />
          </ToolButton>
        )}
      </div>
      {filter !== null && (
        <div className="relative px-1 pb-1">
          <Input
            autoFocus
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => event.key === "Escape" && setFilter(null)}
            placeholder="Filter pages…"
            aria-label="Filter pages"
            className="h-7 pr-7 text-sm"
          />
          <button
            type="button"
            onClick={() => setFilter(null)}
            aria-label="Stop filtering"
            className="absolute top-1 right-2 flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
      <SidebarGroupContent onKeyDown={typeToFilter}>
        {shown ? (
          <PageTree root={shown} current={current} starred={starred} expansion={expansion} filtering={!!filter} onAction={onAction} />
        ) : (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">No page titles match “{filter}”.</p>
        )}
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

function ToolButton({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={pressed ? "secondary" : "ghost"}
          size="icon-xs"
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
          className="text-sidebar-foreground/70"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

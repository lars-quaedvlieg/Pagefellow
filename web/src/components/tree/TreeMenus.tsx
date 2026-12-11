import {
  ArrowDown,
  ArrowUp,
  Boxes,
  Ellipsis,
  FilePlus,
  FolderInput,
  Pencil,
  Lock,
  LockOpen,
  Star,
  StarOff,
  UserPlus,
  UsersRound,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import type { Folder, PageLink, ShareTarget } from "@/api";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarMenuAction } from "@/components/ui/sidebar";
import { useIsMobile } from "@/hooks/use-mobile";
import { useAgentTeams } from "@/agents/teams";
import { mayAddIn, useMe } from "@/me";
import { folderOf } from "@/lib/pages";
import { entriesOf, indexPageOf, isFolderPage, orderNameOf, ownPageOf, shareTargetOf, type Entry } from "@/lib/tree";

/** Something to do to the page tree, asked for from the sidebar. */
export type TreeAction =
  | { kind: "create"; folder: string; inside?: string } // a page in `folder` ("" is the top): inside the page titled `inside`
  | { kind: "rename"; entry: Entry }
  | { kind: "move"; entry: Entry }
  | { kind: "delete"; entry: Entry }
  | { kind: "star"; page: PageLink; starred: boolean }
  | { kind: "lock"; page: PageLink; locked: boolean } // for agents: they may read it, not change it
  | { kind: "share"; target: ShareTarget } // with people (guests): the Share dialog
  | { kind: "space"; folder: Folder; space: boolean }
  | { kind: "team"; folder: Folder; team: boolean } // an agent team: agents at work there ask helpers without the person's OK
  | { kind: "step"; entry: Entry; parent: Folder; step: -1 | 1 }; // one place up or down in its folder

/** The actions that open a dialog (the others happen at once). */
export type DialogAction = Extract<TreeAction, { kind: "create" | "rename" | "move" | "delete" }>;

type OnAction = (action: TreeAction) => void;

interface Item {
  icon: LucideIcon;
  label: string;
  action: TreeAction;
  destructive?: boolean;
  disabled?: boolean;
  separated?: boolean; // a line before it
}

/** A page goes inside another by its path going on from that page's: `trip/day-one` inside `trip`. */
const addInside = (folder: string, title: string): Item => ({
  icon: FilePlus,
  label: "Add page inside",
  action: { kind: "create", folder, inside: title },
});

/** Up and down within its folder (the keyboard's way to reorder; dragging is the other). */
function stepItems(entry: Entry, parent: Folder | undefined): Item[] {
  if (!parent) return [];
  const names = entriesOf(parent).map(orderNameOf);
  const at = names.indexOf(orderNameOf(entry));
  return [
    { icon: ArrowUp, label: "Move up", action: { kind: "step", entry, parent, step: -1 }, disabled: at <= 0, separated: true },
    {
      icon: ArrowDown,
      label: "Move down",
      action: { kind: "step", entry, parent, step: 1 },
      disabled: at === -1 || at === names.length - 1,
    },
  ];
}

/** Star, share and lock: what any page has. */
function ownItems(page: PageLink, target: ShareTarget, starred: boolean): Item[] {
  return [
    { icon: starred ? StarOff : Star, label: starred ? "Unstar" : "Star", action: { kind: "star", page, starred: !starred } },
    { icon: UserPlus, label: "Share…", action: { kind: "share", target } },
    {
      icon: page.locked ? LockOpen : Lock,
      label: page.locked ? "Unlock for agents" : "Lock for agents",
      action: { kind: "lock", page, locked: !page.locked },
    },
  ];
}

function pageItems(page: PageLink, parent: Folder | undefined, starred: boolean): Item[] {
  const entry: Entry = { kind: "page", page };
  const own = isFolderPage(page.path); // the top's own page (Home): pages inside it are at the top
  return [
    addInside(own ? folderOf(page.path) : page.path, page.title),
    ...ownItems(page, shareTargetOf(page), starred).map((item, i) => (i === 0 ? { ...item, separated: true } : item)),
    { icon: Pencil, label: "Rename…", action: { kind: "rename", entry }, separated: true },
    ...(own ? [] : [{ icon: FolderInput, label: "Move to…", action: { kind: "move", entry } } satisfies Item]),
    ...(own ? [] : stepItems(entry, parent)),
    { icon: Trash2, label: "Delete…", action: { kind: "delete", entry }, destructive: true, separated: true },
  ];
}

/** A folder is a page with pages inside: a page's items, for its own page, and its space. */
function folderItems(folder: Folder, parent: Folder | undefined, starred: boolean, team: boolean | null): Item[] {
  const entry: Entry = { kind: "folder", folder };
  const page = indexPageOf(folder) ?? { path: ownPageOf(folder), title: folder.title, locked: false }; // not written yet
  return [
    addInside(folder.path, folder.title),
    ...ownItems(page, { kind: "folder", path: folder.path, title: folder.title }, starred).map((item, i) =>
      i === 0 ? { ...item, separated: true } : item,
    ),
    {
      icon: Boxes,
      label: folder.space ? "Stop being a space" : "Make it a space",
      action: { kind: "space", folder, space: !folder.space },
    },
    ...(team === null
      ? []
      : [
          {
            icon: UsersRound,
            label: team ? "Stop being an agent team" : "Make it an agent team",
            action: { kind: "team", folder, team: !team },
          } satisfies Item,
        ]),
    { icon: Pencil, label: "Rename…", action: { kind: "rename", entry }, separated: true },
    { icon: FolderInput, label: "Move to…", action: { kind: "move", entry } },
    ...stepItems(entry, parent),
    { icon: Trash2, label: "Delete…", action: { kind: "delete", entry }, destructive: true, separated: true },
  ];
}

// ---- Drawn as a dropdown ("…", "+") or as the right-click menu --------------------------------

function DropdownItems({ items, onAction }: { items: Item[]; onAction: OnAction }) {
  return items.map((item) => [
    item.separated && <DropdownMenuSeparator key={`${item.label}-line`} />,
    <DropdownMenuItem
      key={item.label}
      variant={item.destructive ? "destructive" : "default"}
      disabled={item.disabled}
      onSelect={() => onAction(item.action)}
    >
      <item.icon /> {item.label}
    </DropdownMenuItem>,
  ]);
}

function ContextItems({ items, onAction }: { items: Item[]; onAction: OnAction }) {
  return items.map((item) => [
    item.separated && <ContextMenuSeparator key={`${item.label}-line`} />,
    <ContextMenuItem
      key={item.label}
      variant={item.destructive ? "destructive" : "default"}
      disabled={item.disabled}
      onSelect={() => onAction(item.action)}
      // The right-click's own release, should the menu open under the pointer (a short window), picks nothing.
      onPointerUp={(event) => event.button !== 0 && event.preventDefault()}
    >
      <item.icon /> {item.label}
    </ContextMenuItem>,
  ]);
}

/** The items someone may use: the person, all; a guest, only adding pages where a share lets them. */
function useAllowed(items: Item[]): Item[] {
  const me = useMe();
  return me.guest ? items.filter((item) => item.action.kind === "create" && mayAddIn(me, item.action.folder)) : items;
}

/** The "…" on a tree item. */
function ItemMenu({ label, items: all, onAction }: { label: string; items: Item[]; onAction: OnAction }) {
  const items = useAllowed(all);
  if (items.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarMenuAction showOnHover aria-label={label}>
          <Ellipsis />
        </SidebarMenuAction>
      </DropdownMenuTrigger>
      {/* As wide as its items (not its "…" button): their names on one line. */}
      <DropdownMenuContent side="right" align="start" className="w-auto">
        <DropdownItems items={items} onAction={onAction} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Right-click on a tree item: the same as its "…" menu. Not on touch screens, where a long press drags. */
function ItemContextMenu({ items: all, onAction, children }: { items: Item[]; onAction: OnAction; children: ReactNode }) {
  const isMobile = useIsMobile();
  const items = useAllowed(all);
  if (isMobile || items.length === 0) return children;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextItems items={items} onAction={onAction} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

interface PageMenuProps {
  page: PageLink;
  parent?: Folder; // the folder it's in, for Move up/down
  starred: boolean;
  onAction: OnAction;
}

export function PageMenu({ page, parent, starred, onAction }: PageMenuProps) {
  return <ItemMenu label={`More for ${page.title}`} items={pageItems(page, parent, starred)} onAction={onAction} />;
}

export function PageContextMenu({ children, ...props }: PageMenuProps & { children: ReactNode }) {
  return (
    <ItemContextMenu items={pageItems(props.page, props.parent, props.starred)} onAction={props.onAction}>
      {children}
    </ItemContextMenu>
  );
}

interface FolderMenuProps {
  folder: Folder;
  parent?: Folder;
  starred: boolean; // its own page
  onAction: OnAction;
}

/** Whether a folder is an agent team, in its menu: null where agents aren't offered (a hub without them, a guest). */
function useTeam(folder: Folder): boolean | null {
  const { agents, guest } = useMe();
  const teams = useAgentTeams(agents && !guest);
  return teams && teams.includes(folder.path);
}

export function FolderMenu({ folder, parent, starred, onAction }: FolderMenuProps) {
  const team = useTeam(folder);
  return <ItemMenu label={`More for ${folder.title}`} items={folderItems(folder, parent, starred, team)} onAction={onAction} />;
}

export function FolderContextMenu({ children, ...props }: FolderMenuProps & { children: ReactNode }) {
  const team = useTeam(props.folder);
  return (
    <ItemContextMenu items={folderItems(props.folder, props.parent, props.starred, team)} onAction={props.onAction}>
      {children}
    </ItemContextMenu>
  );
}

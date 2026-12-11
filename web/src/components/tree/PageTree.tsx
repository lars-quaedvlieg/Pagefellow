import {
  DndContext,
  DragOverlay,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Active,
  type Collision,
  type CollisionDetection,
  type DragMoveEvent,
  type Over,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { Boxes, ChevronRight, FileText, Folder as FolderIcon, FolderOpen, Lock, Users } from "lucide-react";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { changeFolder, problemOf, type Folder, type PageLink as PageRef } from "@/api";
import type { Expansion } from "./expanded";
import { useMoveInto } from "./moving";
import { FolderContextMenu, FolderMenu, PageContextMenu, PageMenu, type TreeAction } from "./TreeMenus";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub } from "@/components/ui/sidebar";
import { folderOf } from "@/lib/pages";
import {
  canMoveInto,
  entriesOf,
  hasPagesInside,
  indexPageOf,
  orderNameOf,
  ownPageOf,
  pathOf,
  reordered,
  type Entry,
  type Place,
} from "@/lib/tree";
import { cn } from "@/lib/utils";
import { sharedKey, useShared } from "@/components/sharing/shared-context";
import { useMe } from "@/me";
import { PageLink } from "@/router";
import { PageIcon } from "@/components/PageIcon";

type OnAction = (action: TreeAction) => void;

interface Props {
  root: Folder; // everything, or the space shown
  current: string;
  starred: ReadonlySet<string>;
  expansion: Expansion;
  filtering: boolean; // showing only what matches: every folder open
  onAction: OnAction;
}

/**
 * The pages in the sidebar; a page with pages inside (a folder, on disk) shows as a folder: its
 * chevron opens and closes it (remembered per browser), a click opens its page. Each item has its
 * "…" menu, also on a right-click. Dragging a page onto another puts it inside (the middle of the
 * row); onto the upper or lower edge of an item, just before or after it (moving it if need be).
 */
export function PageTree({ root, current, starred, expansion, filtering, onAction }: Props) {
  const moveInto = useMoveInto(current);
  const [dragged, setDragged] = useState<Entry | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }), // a click stays a click
    useSensor(TouchSensor, { activationConstraint: { delay: 300, tolerance: 8 } }), // long-press; a swipe still scrolls
  );

  // Hovering over a closed folder while dragging opens it, to drop deeper inside.
  const opening = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastFolder = useRef<string | null>(null);
  const move = (event: DragMoveEvent) => {
    const next = dropOf(event, expansion.expanded);
    setDrop((previous) => (sameDrop(previous, next) ? previous : next));
    const folder = next?.place === "into" ? next.folder : null;
    if (folder !== lastFolder.current) {
      lastFolder.current = folder;
      clearTimeout(opening.current);
      if (folder && !expansion.expanded.has(folder)) opening.current = setTimeout(() => expansion.open(folder), 600);
    }
  };

  const end = async (event: DragMoveEvent) => {
    clearTimeout(opening.current);
    lastFolder.current = null;
    const target = dropOf(event, expansion.expanded);
    setDragged(null);
    setDrop(null);
    const entry = event.active.data.current as Entry;
    if (!target || !accepts(entry, target)) return;
    try {
      if (target.place === "into") return await moveInto(entry, target.folder);
      if (folderOf(pathOf(entry)) !== target.folder) await moveInto(entry, target.folder);
      const names = entriesOf(target.parent!).map(orderNameOf);
      await changeFolder(target.folder, { order: reordered(names, orderNameOf(entry), orderNameOf(target.row!), target.place) });
    } catch (error) {
      toast.error(problemOf(error));
    }
  };

  const cancel = () => {
    clearTimeout(opening.current);
    setDragged(null);
    setDrop(null);
  };

  const own = indexPageOf(root);
  const tree: TreeProps = { folder: root, current, starred, expansion, filtering, onAction };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={rowsThenFolders}
      onDragStart={({ active }) => setDragged(active.data.current as Entry)}
      onDragMove={move}
      onDragEnd={end}
      onDragCancel={cancel}
    >
      <DropContext.Provider value={dragged && drop && accepts(dragged, drop) ? drop : null}>
        <DropTarget folder={root.path} className="min-h-8 rounded-md">
          <SidebarMenu aria-label="Page tree">
            {own && <PageItem page={own} active={own.path === current} starred={starred.has(own.path)} onAction={onAction} />}
            <TreeItems {...tree} />
          </SidebarMenu>
        </DropTarget>
      </DropContext.Provider>
      <DragOverlay dropAnimation={null}>{dragged && <DragLabel entry={dragged} />}</DragOverlay>
    </DndContext>
  );
}

// ---- Dragging and dropping ----------------------------------------------------------------

/** Where a drag would land: just before or after an item (in its folder), or into a folder. */
type Drop =
  { place: Place; folder: string; parent: Folder; row: Entry } | { place: "into"; folder: string; parent?: undefined; row?: undefined };

const sameDrop = (a: Drop | null, b: Drop | null) =>
  a?.place === b?.place && a?.folder === b?.folder && (a?.row && pathOf(a.row)) === (b?.row && pathOf(b.row));

/** Whether `entry` can go there: never onto itself, never a folder into itself, never a folder's own page alone. */
function accepts(entry: Entry, drop: Drop): boolean {
  if (drop.place === "into") return canMoveInto(entry, drop.folder);
  if (pathOf(drop.row) === pathOf(entry)) return false;
  return folderOf(pathOf(entry)) === drop.folder || canMoveInto(entry, drop.folder);
}

type RowData = { row: Entry; parent: Folder };
const rowOf = (target: Active | Over | null) => target?.data.current as (Partial<RowData> & { folder?: string }) | undefined;

const depthOf = (collision: Collision) => {
  const folder = collision.data?.droppableContainer.data.current?.folder as string | undefined;
  return folder ? folder.split("/").length : 0;
};

/**
 * An item under the pointer, else the innermost folder (folders nest, so the pointer is in all of them at once).
 * Each is measured where it is now, and each hit says how far down it the pointer is (`at`: 0 its top, 1 its bottom).
 * dnd-kit itself measures once, when the drag begins: but what's above the tree (Starred, Recent) changes when a page
 * is starred or opened anywhere, the rows move with it, and the page would land a row or two from where it's dropped.
 */
const rowsThenFolders: CollisionDetection = (args) => {
  const y = args.pointerCoordinates?.y ?? 0;
  const now = new Map<UniqueIdentifier, DOMRect>();
  for (const { id, node } of args.droppableContainers) if (node.current) now.set(id, node.current.getBoundingClientRect());
  const hits = pointerWithin({ ...args, droppableRects: now }).map((hit): Collision => {
    const rect = now.get(hit.id)!;
    return { ...hit, data: { ...hit.data, at: (y - rect.top) / rect.height } };
  });
  const rows = hits.filter((hit) => hit.data?.droppableContainer.data.current?.row);
  return rows.length ? rows : hits.sort((a, b) => depthOf(b) - depthOf(a));
};

/** The upper or lower edge of an item puts it before or after; its middle (an open folder's lower part too) puts it inside. */
function dropOf(event: DragMoveEvent, expanded: ReadonlySet<string>): Drop | null {
  const { over } = event;
  const data = rowOf(over);
  if (!over || !data) return null;
  if (!data.row) return data.folder === undefined ? null : { place: "into", folder: data.folder };
  const { row, parent } = data as RowData;
  const at = event.collisions?.find((hit) => hit.id === over.id)?.data?.at as number;
  if (at < 0.25) return { place: "before", folder: parent.path, parent, row };
  if (at > 0.75 && !(row.kind === "folder" && expanded.has(row.folder.path))) return { place: "after", folder: parent.path, parent, row };
  return { place: "into", folder: pathOf(row) }; // a page without pages yet gets its folder (Pagefellow's `_make_room`)
}

const DropContext = createContext<Drop | null>(null);

/** A folder things can be dropped into (with what's in it), or the whole tree for its top. */
function DropTarget({ folder, className, children }: { folder: string; className?: string; children: ReactNode }) {
  const { setNodeRef } = useDroppable({ id: `into:${folder}`, data: { folder } });
  const drop = useContext(DropContext);
  const into = drop?.place === "into" && drop.folder === folder;
  return (
    <div ref={setNodeRef} className={cn(className, into && "bg-sidebar-accent/70 ring-1 ring-sidebar-ring")}>
      {children}
    </div>
  );
}

/** An item's row as a place to drop: before it, after it (a line shows where), or inside it. */
function RowTarget({ row, parent, children }: RowData & { children: ReactNode }) {
  const path = pathOf(row);
  const { setNodeRef } = useDroppable({ id: `row:${path}`, data: { row, parent } satisfies RowData });
  const drop = useContext(DropContext);
  const place = drop?.row && pathOf(drop.row) === path ? drop.place : null;
  const into = row.kind === "page" && drop?.place === "into" && drop.folder === path; // a folder's row shows it on its DropTarget
  return (
    <div
      ref={setNodeRef}
      className={cn("relative rounded-md", into && "bg-sidebar-accent/70 ring-1 ring-sidebar-ring")}
      data-drop={place ?? undefined}
    >
      {children}
      {place && (
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-sidebar-ring",
            place === "before" ? "-top-px" : "-bottom-px",
          )}
        />
      )}
    </div>
  );
}

/** Makes an item draggable: what to spread on the element the person grabs. */
function useDraggableEntry(entry: Entry) {
  const disabled = useMe().guest; // guests move nothing
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: `${entry.kind}:${pathOf(entry)}`, data: entry, disabled });
  // Not dnd-kit's `attributes`: they'd make page links "buttons". "Move to…" and "Move up/down" are the keyboard way.
  return { ref: setNodeRef, ...listeners, className: cn("touch-manipulation", isDragging && "opacity-50") };
}

function DragLabel({ entry }: { entry: Entry }) {
  return (
    <div className="flex w-fit items-center gap-2 rounded-md border bg-sidebar px-2 py-1.5 text-sm text-sidebar-foreground shadow-md [&_svg]:size-4">
      {entry.kind === "page" ? (
        <PageIcon icon={entry.page.icon} fallback={<FileText />} />
      ) : (
        <FolderSymbol folder={entry.folder} open={false} />
      )}
      {entry.kind === "page" ? entry.page.title : entry.folder.title}
    </div>
  );
}

// ---- The tree -----------------------------------------------------------------------------

/**
 * What a folder's page is, at a glance: a space; a page with pages inside (a folder, open or
 * closed); or, with nothing inside any more, a page like any other. Its own icon, if it has one.
 */
function FolderSymbol({ folder, open }: { folder: Folder; open: boolean }) {
  if (folder.icon) return <PageIcon icon={folder.icon} />;
  if (folder.space) return <Boxes data-icon="space" />;
  if (!hasPagesInside(folder)) return <FileText />;
  return open ? <FolderOpen data-icon="folder" /> : <FolderIcon data-icon="folder" />;
}

interface TreeProps {
  folder: Folder;
  current: string;
  starred: ReadonlySet<string>;
  expansion: Expansion;
  filtering: boolean;
  onAction: OnAction;
}

/** A folder's contents as sidebar items, in its order; folders nest as collapsible sub-menus. */
function TreeItems(props: TreeProps) {
  const { folder, current, starred, onAction } = props;
  return entriesOf(folder).map((entry) =>
    entry.kind === "page" ? (
      <PageItem
        key={entry.page.path}
        page={entry.page}
        parent={folder}
        active={entry.page.path === current}
        starred={starred.has(entry.page.path)}
        onAction={onAction}
      />
    ) : (
      <FolderItem key={entry.folder.path} {...props} folder={entry.folder} parent={folder} />
    ),
  );
}

function FolderItem({ folder, parent, ...rest }: TreeProps & { parent: Folder }) {
  const { current, expansion, filtering, starred, onAction } = rest;
  const inside = hasPagesInside(folder); // else it shows as a page: no chevron
  const open = inside && (filtering || expansion.expanded.has(folder.path));
  const drag = useDraggableEntry({ kind: "folder", folder });
  const own = ownPageOf(folder); // written or not: a click opens it
  const shared = useShared().has(sharedKey("folder", folder.path));
  return (
    <SidebarMenuItem>
      <DropTarget folder={folder.path} className="rounded-md">
        <Collapsible open={open} onOpenChange={() => expansion.toggle(folder.path)}>
          <RowTarget row={{ kind: "folder", folder }} parent={parent}>
            <FolderContextMenu folder={folder} parent={parent} starred={starred.has(own)} onAction={onAction}>
              <SidebarMenuButton asChild isActive={own === current} {...drag} className={cn(drag.className, inside && "pl-7")}>
                <PageLink to={own}>
                  <FolderSymbol folder={folder} open={open} />
                  <span>{folder.title}</span>
                  <Marks shared={shared} locked={indexPageOf(folder)?.locked} />
                </PageLink>
              </SidebarMenuButton>
            </FolderContextMenu>
            {inside && (
              <CollapsibleTrigger
                aria-label={`${open ? "Close" : "Open"} ${folder.title}`}
                className="absolute top-1.5 left-1.5 flex size-5 items-center justify-center rounded-sm text-sidebar-foreground/70 outline-hidden hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
              >
                <ChevronRight className={cn("size-4 transition-transform", open && "rotate-90")} />
              </CollapsibleTrigger>
            )}
          </RowTarget>
          <FolderMenu folder={folder} parent={parent} starred={starred.has(own)} onAction={onAction} />
          <CollapsibleContent>
            <SidebarMenuSub>
              <TreeItems {...rest} folder={folder} />
            </SidebarMenuSub>
          </CollapsibleContent>
        </Collapsible>
      </DropTarget>
    </SidebarMenuItem>
  );
}

/** After an item's name: shared with others, locked for agents (icons with a name each, never colour alone). */
function Marks({ shared, locked = false }: { shared: boolean; locked?: boolean }) {
  if (!shared && !locked) return null;
  return (
    <span className="ml-auto flex items-center gap-1 text-muted-foreground [&_svg]:!size-3">
      {shared && <Users aria-label="Shared with others" />}
      {locked && <Lock aria-label="Locked for agents" />}
    </span>
  );
}

interface PageItemProps {
  page: PageRef;
  parent?: Folder;
  active: boolean;
  starred: boolean;
  onAction: OnAction;
}

/** A page in the tree; `parent` is the folder it's in (none for the tree's own page, which always comes first). */
function PageItem({ page, parent, active, starred, onAction }: PageItemProps) {
  const drag = useDraggableEntry({ kind: "page", page });
  const shared = useShared().has(sharedKey("page", page.path));
  const button = (
    <PageContextMenu page={page} parent={parent} starred={starred} onAction={onAction}>
      <SidebarMenuButton asChild isActive={active} {...drag}>
        <PageLink to={page.path}>
          <PageIcon icon={page.icon} fallback={<FileText />} />
          <span>{page.title}</span>
          <Marks shared={shared} locked={page.locked} />
        </PageLink>
      </SidebarMenuButton>
    </PageContextMenu>
  );
  return (
    <SidebarMenuItem>
      {parent ? (
        <RowTarget row={{ kind: "page", page }} parent={parent}>
          {button}
        </RowTarget>
      ) : (
        button
      )}
      <PageMenu page={page} parent={parent} starred={starred} onAction={onAction} />
    </SidebarMenuItem>
  );
}

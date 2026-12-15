import { BookMarked, Clock, Search, Settings, Star, StarOff, TextSearch, Trash2, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { changeFolder, problemOf, setLocked, type Folder, type Info, type PageLink as PageRef, type Shared, type ShareTarget } from "@/api";
import { NAME } from "@/brand";
import { SharedProvider, sharedKey } from "@/components/sharing/shared-context";
import { PageListGroup } from "@/components/PageListGroup";
import { SpaceSwitcher } from "@/components/SpaceSwitcher";
import { PagesGroup } from "@/components/tree/PagesGroup";
import { TreeActionDialog } from "@/components/tree/TreeDialogs";
import { useMoveToTrash } from "@/components/tree/trashing";
import type { DialogAction, TreeAction } from "@/components/tree/TreeMenus";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarMenuAction, SidebarRail, useSidebar } from "@/components/ui/sidebar";
import type { Personal } from "@/hooks/use-personal";
import { isWithin } from "@/lib/pages";
import { cn } from "@/lib/utils";
import { signInName, useMe } from "@/me";
import { entriesOf, findFolder, orderNameOf, ownPageOf, spacesOf, stepped } from "@/lib/tree";
import { getSettings, updateSettings } from "@/settings";
import { HOME, PageLink, useNavigate } from "@/router";
import { inboxOf } from "@/inbox/inbox";
import { InboxNav } from "@/inbox/NeedsYouDot";
import { isScheduled } from "@/agents/schedules";
import { ScheduledNav } from "@/agents/SchedulesView";
import { useSourcesUi } from "@/sources/SourcesUi";
import { isTrash, TRASH } from "@/trash/trash";

const RECENT = 5; // pages in Recent

interface Props {
  tree: Folder | null;
  current: string;
  info: Info | null;
  personal: Personal;
  onSearchPages: () => void;
  onSearchText: () => void;
  onOpenSettings: () => void;
  shares: Shared[]; // what the person shared (a guest: none)
  onShare: (target: ShareTarget) => void; // the Share dialog for a folder or page
  onOpenShares: () => void; // the overview of everything shared
}

export function AppSidebar({
  tree,
  current,
  info,
  personal,
  onSearchPages,
  onSearchText,
  onOpenSettings,
  shares,
  onShare,
  onOpenShares,
}: Props) {
  const me = useMe();
  const sources = useSourcesUi(); // the person's: the Sources list
  const sharedKeys = useMemo(() => new Set(shares.map((s) => sharedKey(s.kind, s.path))), [shares]);
  const isDev = info?.env === "dev";
  const { setOpenMobile } = useSidebar();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<DialogAction | null>(null); // a dialog for it is open
  const [spacePath, setSpacePath] = useSpace();
  const spaces = tree ? spacesOf(tree) : [];
  const space = (tree && spacePath !== null && findFolder(tree, spacePath)) || null;
  const root = space?.space ? space : tree; // a space that stopped being one shows everything
  // In a space, only its own starred and recent pages; all of them with all pages.
  const inView = (pages: PageRef[]) => (root && root !== tree ? pages.filter((page) => isWithin(page.path, root.path)) : pages);
  const starred = inView(personal.starred);
  const recent = inView(personal.recent).slice(0, RECENT);

  // On phones the sidebar is a drawer: close it once a page is chosen.
  useEffect(() => setOpenMobile(false), [current, setOpenMobile]);

  const moveToTrash = useMoveToTrash(tree, current);
  const failed = (error: unknown) => toast.error(problemOf(error));
  const act = (action: TreeAction) => {
    switch (action.kind) {
      case "delete":
        return void moveToTrash(action.entry).catch(failed);
      case "star":
        return void personal.star(action.page.path, action.starred).catch(failed);
      case "share":
        return onShare(action.target);
      case "lock": // the tree and the page follow from the file changing
        return void setLocked(action.page.path, action.locked).then(
          () =>
            toast.success(
              action.locked ? `Locked ${action.page.title}: agents can read it, not change it` : `Unlocked ${action.page.title}`,
            ),
          failed,
        );
      case "space":
        return void changeFolder(action.folder.path, { space: action.space }).catch(failed);
      case "step": {
        const order = stepped(entriesOf(action.parent).map(orderNameOf), orderNameOf(action.entry), action.step);
        return void changeFolder(action.parent.path, { order }).catch(failed);
      }
      default:
        setDialog(action);
    }
  };

  const chooseSpace = (chosen: Folder | null) => {
    setSpacePath(chosen?.path ?? null);
    if (chosen) navigate(ownPageOf(chosen)); // a space's home: its own page (blank until written)
  };

  return (
    <Sidebar>
      <SidebarHeader className="gap-3 px-3 pt-3">
        <div className="flex items-center gap-2 px-1">
          <PageLink to={HOME} className="text-lg font-semibold tracking-tight">
            {NAME}
          </PageLink>
          {isDev && (
            <Badge variant="outline" className="border-amber-500/60 text-amber-600 dark:text-amber-400">
              dev
            </Badge>
          )}
        </div>
        {spaces.length > 0 && <SpaceSwitcher spaces={spaces} space={root === tree ? null : root} onChoose={chooseSpace} />}
        <div className="flex gap-1.5">
          <Button variant="outline" onClick={onSearchPages} className="flex-1 justify-start font-normal text-muted-foreground">
            <Search />
            <span className="flex-1 text-left">Go to page</span>
            <Kbd>Ctrl P</Kbd>
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="outline" size="icon" onClick={onSearchText} aria-label="Search in pages" className="text-muted-foreground">
                <TextSearch />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Search in pages (Ctrl Shift F)</TooltipContent>
          </Tooltip>
        </div>
      </SidebarHeader>
      <SidebarContent>
        {!me.guest && <InboxNav current={inboxOf(current) !== null} />}
        {!me.guest && me.agents && <ScheduledNav current={isScheduled(current)} />}
        {starred.length > 0 && (
          <PageListGroup
            id="starred"
            label="Starred"
            icon={Star}
            pages={starred}
            current={current}
            action={(page) => (
              <SidebarMenuAction
                showOnHover
                aria-label={`Unstar ${page.title}`}
                onClick={() => personal.star(page.path, false).catch(failed)}
              >
                <StarOff />
              </SidebarMenuAction>
            )}
          />
        )}
        {recent.length > 0 && <PageListGroup id="recent" label="Recent" icon={Clock} pages={recent} current={current} />}
        {root && (
          <SharedProvider value={sharedKeys}>
            <PagesGroup
              root={root}
              label={me.guest ? "Shared with you" : root === tree ? "Pages" : root.title}
              current={current}
              starred={personal.starredPaths}
              onAction={act}
            />
          </SharedProvider>
        )}
      </SidebarContent>
      <SidebarFooter className="flex-row items-center justify-between pr-2 pb-2 pl-4">
        {me.guest ? (
          <span className="min-w-0 truncate text-xs text-muted-foreground" title={`Signed in through ${signInName(me)}`}>
            {me.email}
          </span>
        ) : (
          info && (
            <span className="font-mono text-xs text-muted-foreground">
              {info.env}
              {info.commit && ` · ${info.commit}`}
            </span>
          )
        )}
        {sources && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" onClick={sources.open} aria-label="Sources" className="ml-auto text-muted-foreground">
                <BookMarked />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Sources: what pages cite</TooltipContent>
          </Tooltip>
        )}
        {!me.guest && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={onOpenShares}
                aria-label="Shared with others"
                className={cn("text-muted-foreground", !sources && "ml-auto")}
              >
                <Users />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Shared with others{shares.length > 0 && ` (${shares.length})`}</TooltipContent>
          </Tooltip>
        )}
        {!me.guest && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={isTrash(current) ? "secondary" : "ghost"}
                size="icon"
                onClick={() => navigate(TRASH)}
                aria-label="Trash"
                aria-current={isTrash(current) ? "page" : undefined}
                className="text-muted-foreground"
              >
                <Trash2 />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Trash: deleted pages, kept a week</TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              onClick={onOpenSettings}
              aria-label="Settings"
              className={cn("text-muted-foreground", me.guest && "ml-auto")}
            >
              <Settings />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Settings (Ctrl ,)</TooltipContent>
        </Tooltip>
      </SidebarFooter>
      <SidebarRail />
      <TreeActionDialog action={dialog} tree={tree} current={current} onClose={() => setDialog(null)} />
    </Sidebar>
  );
}

/**
 * Which space the tree shows (a folder's path; null: all pages): only the switcher changes it, never a
 * page opening (the user's call, 2026-12-07: a page in another space opens without the tree moving
 * there). Each tab keeps its own; a new one starts where the last choice on this device was.
 */
function useSpace() {
  const [space, setSpace] = useState<string | null>(() => getSettings().space);
  const choose = (chosen: string | null) => {
    setSpace(chosen);
    updateSettings({ space: chosen });
  };
  return [space, choose] as const;
}

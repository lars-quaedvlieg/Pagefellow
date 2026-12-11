import {
  Ban,
  Check,
  CloudCheck,
  CloudOff,
  FileX,
  HardDriveDownload,
  LoaderCircle,
  MessageSquare,
  Pencil,
  Star,
  UserPlus,
} from "lucide-react";
import { Fragment } from "react";
import type { Folder } from "@/api";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { ConnectionBadge } from "@/components/ConnectionBadge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SidebarTrigger } from "@/components/ui/sidebar";
import type { SaveStatus } from "@/editor/sync";
import { allPages, findFolder, foldersAround, indexPageOf, ownPageOf } from "@/lib/tree";
import { cn } from "@/lib/utils";
import { offline } from "@/offline/store";
import { HOME, PageLink } from "@/router";
import { PageIcon } from "@/components/PageIcon";
import { RecordButton } from "@/recordings/RecorderPanel";
import { NeedsYouDot } from "@/inbox/NeedsYouDot";

interface Props {
  tree: Folder | null;
  path: string;
  title: string | null;
  saveStatus: SaveStatus | null;
  editing: { on: boolean; toggle: () => void } | null; // phones: reading until "Edit"
  comments: { count: number; open: boolean; toggle: () => void } | null; // open threads on the page
  star: { on: boolean; toggle: () => void } | null; // starred pages are at the top of the sidebar
  history: { open: boolean; toggle: () => void } | null; // the page's versions, behind the save status
  share: (() => void) | null; // opens the Share dialog for the page (the person only)
}

/** The sidebar toggle, where you are (Home / folder / … / page), and whether edits are saved. */
export function TopBar({ tree, path, title, saveStatus, editing, comments, star, history, share }: Props) {
  // The pages this one is inside (a folder's own page, written or not: each has one).
  const folders = foldersAround(path).map((folderPath) => {
    const folder = tree && findFolder(tree, folderPath);
    return {
      path: folderPath,
      name: folder?.title ?? folderPath.split("/").pop()!,
      page: folder ? ownPageOf(folder) : `${folderPath}/index`,
      icon: folder?.icon,
    };
  });
  const icon = tree && allPages(tree).find((entry) => entry.page.path === path)?.page.icon;
  const isFolderIndex = folders.at(-1)?.page === path;
  // Home is a crumb when it's a page of its own: else it's a folder's (`homeOf`), a crumb already.
  const homeCrumb = path !== HOME && !!tree && !!indexPageOf(tree);

  return (
    <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b bg-background/85 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/70">
      <span className="relative">
        <SidebarTrigger className="-ml-1" />
        <NeedsYouDot />
      </span>
      <Separator orientation="vertical" className="mr-1 data-vertical:h-4 data-vertical:self-center" />
      <Breadcrumb className="min-w-0">
        <BreadcrumbList className="flex-nowrap">
          {homeCrumb && (
            <>
              <BreadcrumbItem>
                <BreadcrumbLink asChild>
                  <PageLink to={HOME}>Home</PageLink>
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
            </>
          )}
          {folders.slice(0, isFolderIndex ? -1 : undefined).map((folder) => (
            <Fragment key={folder.path}>
              <BreadcrumbItem className="hidden sm:inline-flex">
                <BreadcrumbLink asChild>
                  <PageLink to={folder.page} className="flex items-center gap-1.5">
                    <PageIcon icon={folder.icon} />
                    {folder.name}
                  </PageLink>
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator className="hidden sm:block" />
            </Fragment>
          ))}
          {title && (
            <BreadcrumbItem className="min-w-0">
              <BreadcrumbPage className="flex min-w-0 items-center gap-1.5">
                <PageIcon icon={icon} />
                <span className="truncate">{title}</span>
              </BreadcrumbPage>
            </BreadcrumbItem>
          )}
        </BreadcrumbList>
      </Breadcrumb>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <ConnectionBadge />
        {saveStatus &&
          (history ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant={history.open ? "secondary" : "ghost"}
                  size="sm"
                  onClick={history.toggle}
                  aria-label="Version history"
                  aria-pressed={history.open}
                  className="px-1"
                >
                  <SaveIndicator status={saveStatus} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Version history</TooltipContent>
            </Tooltip>
          ) : (
            <SaveIndicator status={saveStatus} />
          ))}
        <RecordButton />
        {share && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="sm" onClick={share} aria-label="Share page">
                <UserPlus />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Share this page</TooltipContent>
          </Tooltip>
        )}
        {star && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="sm" onClick={star.toggle} aria-label="Star page" aria-pressed={star.on}>
                <Star className={cn(star.on && "fill-current text-amber-500")} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {star.on ? "Unstar (remove from the sidebar's Starred)" : "Star (keep it at the top of the sidebar)"}
            </TooltipContent>
          </Tooltip>
        )}
        {comments && (
          <Button
            variant={comments.open ? "secondary" : "ghost"}
            size="sm"
            onClick={comments.toggle}
            aria-label={`Comments (${comments.count} open)`}
            aria-pressed={comments.open}
          >
            <MessageSquare />
            {comments.count > 0 && <span className="tabular-nums">{comments.count}</span>}
          </Button>
        )}
        {editing && (
          <Button variant="ghost" size="sm" onClick={editing.toggle}>
            {editing.on ? <Check /> : <Pencil />}
            {editing.on ? "Done" : "Edit"}
          </Button>
        )}
      </div>
    </header>
  );
}

const SAVE_STATES = {
  saved: { icon: CloudCheck, label: "Saved", className: "text-muted-foreground" },
  // Typing and the save that follows read as one thing: no flicker between the two.
  unsaved: { icon: LoaderCircle, label: "Saving…", className: "text-muted-foreground [&_svg]:animate-spin" },
  saving: { icon: LoaderCircle, label: "Saving…", className: "text-muted-foreground [&_svg]:animate-spin" },
  offline: { icon: CloudOff, label: "Offline, will retry", className: "text-status-warning" },
  kept: { icon: HardDriveDownload, label: "Kept on this device", className: "text-status-warning" }, // the person's, offline: synced later
  gone: { icon: FileX, label: "Not saved: the page was moved or deleted", className: "text-status-critical" },
  refused: { icon: Ban, label: "Not saved", className: "text-status-critical" }, // why: a notice (PageEditor)
} as const;

function SaveIndicator({ status }: { status: SaveStatus }) {
  const { icon: Icon, label, className } = SAVE_STATES[status === "offline" && offline.enabled ? "kept" : status];
  return (
    <span role="status" aria-label="Save status" className={cn("flex items-center gap-1.5 px-2 text-xs", className)}>
      <Icon className="size-3.5" aria-hidden />
      {label}
    </span>
  );
}

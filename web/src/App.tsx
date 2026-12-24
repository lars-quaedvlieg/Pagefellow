import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SaveStatus } from "@/editor/sync";
import {
  getInfo,
  getShares,
  getTree,
  listConnectors,
  type ConnectorInfo,
  type Folder,
  type Info,
  type Shared,
  type ShareTarget,
} from "@/api";
import { NAME, STATE } from "@/brand";
import { changed, pagesChanged } from "@/changes";
import { AppSidebar } from "@/components/AppSidebar";
import { ImageViewer } from "@/files/ImageViewer";
import type { EditorActions } from "@/components/PageEditor";
import { PageView } from "@/components/PageView";
import { QuickOpen } from "@/components/QuickOpen";
import { SearchInPages } from "@/components/SearchInPages";
import { SettingsDialog } from "@/components/SettingsDialog";
import { ShareDialog } from "@/sharing/ShareDialog";
import { SharesDialog } from "@/sharing/SharesDialog";
import { TopBar } from "@/components/TopBar";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ConnectorsProvider } from "@/connectors/context";
import { useComments } from "@/comments/use-comments";
import { inboxOf } from "@/inbox/inbox";
import { InboxView } from "@/inbox/InboxView";
import { isScheduled } from "@/agents/schedules";
import { SchedulesView } from "@/agents/SchedulesView";
import { isTrash } from "@/trash/trash";
import { TrashView } from "@/trash/TrashView";
import { useContentEvents } from "@/hooks/use-content-events";
import { Drafts } from "@/offline/drafts";
import { refreshSoon } from "@/offline/sync";
import { useIsMobile } from "@/hooks/use-mobile";
import { usePersonal } from "@/hooks/use-personal";
import { useResource } from "@/hooks/use-resource";
import { useShortcut } from "@/hooks/use-shortcut";
import { usePage } from "@/hooks/use-page";
import { allPages, homeOf, shareTargetOf } from "@/lib/tree";
import { useMe } from "@/me";
import { useRecorderOpen } from "@/recordings/recorder";
import { useNotifications } from "@/notifications";
import { RecorderPanel } from "@/recordings/RecorderPanel";
import { SharedFiles } from "@/recordings/SharedFiles";
import { SharedIn } from "@/shared-in/SharedIn";
import { HOME, NavigateProvider, urlOf, useLocationPath } from "@/router";
import { reloadLibrary } from "@/sources/store";
import { SourcesUiProvider } from "@/sources/SourcesUi";

const NO_CONNECTORS = new Map<string, ConnectorInfo>();
const NO_SHARES = () => Promise.resolve<Shared[]>([]); // a guest's: they share nothing

// Without the list the page still works: connector fences just show as code.
const loadConnectors = () =>
  listConnectors().then(
    (list) => new Map(list.map((c) => [c.name, c])),
    () => NO_CONNECTORS,
  );

export default function App() {
  const [path, navigate, replace] = useLocationPath();
  const { guest, notifications, agents } = useMe(); // a guest sees what's shared with them, and changes only what a share lets them (comments, text)
  const inbox = guest ? null : inboxOf(path); // the threads of every page, instead of a page (the person's)
  const scheduled = !guest && agents && isScheduled(path); // the person's scheduled tasks, instead of a page
  const trash = !guest && isTrash(path); // the person's deleted pages, instead of a page
  const { page, reload: reloadPage } = usePage(inbox || scheduled || trash ? null : path);
  const { value: tree, reload: reloadTree } = useResource<Folder>(getTree);
  const { value: info } = useResource<Info>(getInfo);
  const { value: connectors, reload: reloadConnectors } = useResource(loadConnectors);
  const isDev = info?.env === "dev"; // the dev hub says so everywhere, so it's never mistaken for the real one
  const { value: shares, reload: reloadShares } = useResource(guest ? NO_SHARES : getShares);
  const [sharing, setSharing] = useState<ShareTarget | null>(null); // the Share dialog's folder or page
  const [sharesOpen, setSharesOpen] = useState(false); // the overview of everything shared
  // Two palettes, as in VS Code: Ctrl+P jumps to a page, Ctrl+Shift+F searches their text.
  const [palette, setPalette] = useState<"pages" | "text" | null>(null);
  const openPages = useCallback(() => setPalette("pages"), []);
  const openText = useCallback(() => setPalette("text"), []);
  useShortcut("p", openPages);
  useShortcut("f", openText, { shift: true });
  const recorderOpen = useRecorderOpen();
  const closeOn = (which: "pages" | "text") => (open: boolean) => setPalette(open ? which : null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  useShortcut(",", openSettings);
  useNotifications(navigate, !guest && !!notifications); // a tap on one opens its thread here

  // Phones read by default (a tap shouldn't pop up the keyboard) and edit after "Edit".
  const isMobile = useIsMobile();
  const [editingOnPhone, setEditingOnPhone] = useState(false);
  // A guest edits only where a share lets them (and never a page locked for agents).
  const mayEdit = !guest || (page.state === "ok" && !!page.access?.edit && !page.locked);
  const editable = mayEdit && (!isMobile || editingOnPhone);
  const [saveStatus, setSaveStatus] = useState<SaveStatus | null>(null);
  const comments = useComments(page.state === "ok" ? page.path : null);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false); // the page's versions instead of the page
  // One panel at a time: comments or history.
  const toggleComments = () => {
    setHistoryOpen(false);
    setCommentsOpen((open) => !open);
  };
  const closeHistory = useCallback(() => setHistoryOpen(false), []);
  const editorActions = useRef<EditorActions | null>(null); // the open page's editor, for what's beside it (the outline)
  // The versions cover the page (it's hidden, so the window forgets how far down it was): note
  // where it was when they open, to come back there when they close.
  const leftAt = useRef<{ path: string; y: number } | null>(null);
  const toggleHistory = () => {
    setCommentsOpen(false);
    if (!historyOpen) leftAt.current = { path: current, y: window.scrollY };
    setHistoryOpen(!historyOpen);
  };
  const openThreads = comments.threads.filter((t) => !t.resolved).length;
  const personal = usePersonal(page.state === "ok" ? page.path : null); // starred and recent pages
  const pages = useMemo(() => (tree ? allPages(tree).map(({ page }) => page) : []), [tree]); // for links from the "/" menu

  // The page's own path: `/projects/hub/` is the page `projects/hub/index`.
  const current = page.state === "ok" ? page.path : path;
  // Another page: its own text, not the last one's history. Closed while drawing, so the versions of
  // the page just opened are never shown (or fetched) on the way.
  const [historyOf, setHistoryOf] = useState(current);
  if (historyOf !== current) {
    setHistoryOf(current);
    setHistoryOpen(false);
  }
  const scrollBack = useEffectEvent(() => {
    const left = leftAt.current;
    leftAt.current = null;
    if (left?.path === current) window.scrollTo(0, left.y); // back where the page was left (not on another page)
  });
  useLayoutEffect(() => {
    if (historyOpen) {
      window.scrollTo(0, 0); // the versions from the top
    } else {
      scrollBack();
    }
  }, [historyOpen]); // only when they open or close
  useEffect(() => {
    // Give a folder's page its canonical address (with the slash), so its relative links resolve.
    if (current !== path && window.location.pathname !== urlOf(current)) window.history.replaceState(null, "", urlOf(current));
  }, [current, path]);
  // Without a top-level page (every page is in a folder), the root address opens the first page in the
  // sidebar, in its place (Back doesn't return to it). Until the tree says which, the page is loading.
  const home = tree ? homeOf(tree) : null;
  const toHome = !inbox && path === HOME && page.state !== "ok" && home !== HOME;
  useEffect(() => {
    if (toHome && home) replace(home);
  }, [toHome, home, replace]);

  // A page made offline goes into the tree at once (the tree as kept, with the pages made offline in it).
  useEffect(() => {
    const made = () =>
      Drafts.all()
        .filter((draft) => draft.create)
        .map((draft) => draft.path)
        .sort()
        .join("\n");
    let before = made();
    return Drafts.subscribe(() => {
      const now = made();
      if (now !== before) reloadTree();
      before = now;
    });
  }, [reloadTree]);

  // The sources citations name (a guest: those the pages shared with them cite).
  useEffect(() => void reloadLibrary(), []);

  // A file changed at Pagefellow (an agent wrote, you saved in an editor there): show it without a reload. The
  // comments shown and the inbox follow by themselves (`useComments`, `inbox/store.ts`).
  useContentEvents((changes) => {
    const pages = pagesChanged(changes);
    if (pages) {
      refreshSoon(); // and keep it on this device for offline use
      reloadTree();
    }
    if (pages || changed(changes, STATE)) personal.reload(); // starred or recent changed (another device), or a title in them did
    if (changed(changes, ".sources")) void reloadLibrary(); // a source added or changed
    if (changed(changes, ".connectors")) reloadConnectors(); // an agent added or changed one
    if (changed(changes, current)) reloadPage();
  });

  const title = inbox ? "Inbox" : scheduled ? "Scheduled" : trash ? "Trash" : page.state === "ok" ? page.title : null;
  const icon = page.state === "ok" ? (page.icon ?? null) : null;
  useEffect(() => {
    const named = title && icon && !icon.startsWith("/") ? `${icon} ${title}` : title; // an emoji icon: before the name
    document.title = [named, isDev ? `${NAME} · dev` : NAME].filter(Boolean).join(" · ");
  }, [title, icon, isDev]); // the tab's own icon stays Pagefellow's (the user's call, 2026-12-07): a page's emoji is in its title

  const layout = (
    <SidebarProvider>
      <AppSidebar
        tree={tree}
        current={current}
        info={info}
        personal={personal}
        onSearchPages={openPages}
        onSearchText={openText}
        onOpenSettings={openSettings}
        shares={shares ?? []}
        onShare={setSharing}
        onOpenShares={() => setSharesOpen(true)}
      />
      <SidebarInset className="group/inset">
        {inbox ? (
          <InboxView open={inbox.open} />
        ) : scheduled ? (
          <SchedulesView />
        ) : trash ? (
          <TrashView />
        ) : (
          <>
            <TopBar
              tree={tree}
              path={current}
              title={title}
              saveStatus={mayEdit ? saveStatus : null} // a guest who may only read has nothing to save
              comments={
                page.state === "ok" && (!guest || page.access?.comments || comments.threads.length > 0)
                  ? { count: openThreads, open: commentsOpen, toggle: toggleComments }
                  : null
              }
              star={
                page.state === "ok" && !guest
                  ? {
                      on: personal.starredPaths.has(page.path),
                      toggle: () => personal.star(page.path, !personal.starredPaths.has(page.path)),
                    }
                  : null
              }
              editing={isMobile && mayEdit ? { on: editingOnPhone, toggle: () => setEditingOnPhone((on) => !on) } : null}
              history={page.state === "ok" && (!guest || page.access?.see_editors) ? { open: historyOpen, toggle: toggleHistory } : null}
              share={page.state === "ok" && !guest ? () => setSharing(shareTargetOf(page)) : null}
            />
            {/* Pages wait for the connector list, so connector fences never flash as code first. */}
            <ConnectorsProvider value={connectors ?? NO_CONNECTORS}>
              <PageView
                page={connectors && !toHome ? page : { state: "loading" }}
                path={path}
                editable={editable}
                onSaveStatus={setSaveStatus}
                comments={comments}
                commentsOpen={commentsOpen}
                onCommentsOpen={setCommentsOpen}
                historyOpen={historyOpen}
                onHistoryOpen={toggleHistory}
                onHistoryClose={closeHistory}
                editorActions={editorActions}
                pages={pages}
                onPageMade={() => {
                  reloadPage();
                  reloadTree();
                }}
              />
            </ConnectorsProvider>
          </>
        )}
        <RecorderPanel />
      </SidebarInset>
      <QuickOpen tree={tree} open={palette === "pages"} onOpenChange={closeOn("pages")} />
      <SearchInPages open={palette === "text"} onOpenChange={closeOn("text")} />
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      <ShareDialog
        target={sharing}
        existing={shares?.find((s) => sharing && s.kind === sharing.kind && s.path === sharing.path)}
        onClose={() => setSharing(null)}
        onChanged={reloadShares}
      />
      <SharesDialog
        open={sharesOpen}
        onOpenChange={setSharesOpen}
        shares={shares ?? []}
        onEdit={(target) => {
          setSharesOpen(false);
          setSharing(target);
        }}
        onChanged={reloadShares}
      />
      <ImageViewer />
      <SharedFiles />
      {!recorderOpen && <SharedIn tree={tree} recent={personal.recent} />}
      {/* Not over the words of a recording. */}
      <Toaster position={recorderOpen ? "top-right" : "bottom-right"} />
    </SidebarProvider>
  );

  return (
    <NavigateProvider value={navigate}>
      <TooltipProvider>
        {/* The Sources list and form are the person's; a guest reads references, nothing more. */}
        {guest ? layout : <SourcesUiProvider tree={tree ?? null}>{layout}</SourcesUiProvider>}
      </TooltipProvider>
    </NavigateProvider>
  );
}

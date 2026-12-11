import { BlockPageProvider } from "@/connectors/context";
import { mayAddIn, useMe } from "@/me";
import { PageByline } from "@/components/PageByline";
import { FilePlus, FileQuestion, SmilePlus } from "lucide-react";
import { toast } from "sonner";
import { type RefObject, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { createPage, problemOf, type Page, type PageLink as PageRef } from "@/api";
import { mayAsk } from "@/agents/asking";
import { CommentsPanel, type Draft } from "@/components/comments/CommentsPanel";
import { continueFrom, originOf, useContinuing } from "@/components/comments/continuing";
import { PageHistory } from "@/components/history/PageHistory";
import { type EditorActions, PageEditor } from "@/components/PageEditor";
import { PageOutline } from "@/components/PageOutline";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { ResizeHandle } from "@/components/ResizeHandle";
import type { Cited } from "@/editor/citation-syntax";
import type { Heading } from "@/editor/outline";
import type { SaveStatus } from "@/editor/sync";
import type { Comments } from "@/hooks/use-comments";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useWidth } from "@/hooks/use-width";
import type { PageState } from "@/hooks/use-page";
import { PROSE } from "@/lib/page-text";
import { folderOf, startsWithTitle, titleOfPath } from "@/lib/pages";
import { cn } from "@/lib/utils";
import { HOME, PageLink, threadOfHash } from "@/router";
import { useReading } from "@/inbox/store";
import { COMMENTS_WIDTH, updateSettings, useSettings } from "@/settings";
import { References } from "@/sources/References";

interface Props {
  page: PageState;
  path: string;
  editable: boolean;
  onSaveStatus: (status: SaveStatus | null) => void;
  comments: Comments;
  commentsOpen: boolean;
  onCommentsOpen: (open: boolean) => void;
  historyOpen: boolean; // the page's versions instead of the page
  onHistoryOpen: () => void;
  onHistoryClose: () => void;
  editorActions: RefObject<EditorActions | null>; // what the top bar can ask of the page's editor
  pages: PageRef[]; // every page, for links from the "/" menu
  onPageMade: () => void; // a page was made where there was none (`path`): load it
}

const MAIN = "mx-auto w-full min-w-0 max-w-3xl px-4 pt-8 pb-24 sm:px-8 sm:pt-12";
const OUTLINE_FROM = 3; // headings a page needs before its outline shows
// The outline needs the page's own area (beside the sidebar) this wide, so the text keeps a comfortable
// column: a laptop, or a tablet held sideways; not a phone or a tablet upright.
const OUTLINE_ROOM = 800;
const OUTLINE_WIDER = 1024; // and from here it gets a little wider
// Comments go beside the page when its area leaves the text this much beside them (measured, so a
// window made narrower or text made bigger with the browser's zoom counts); else they slide over it.
const TEXT_ROOM = 480;

export function PageView({ page, path, onPageMade, ...rest }: Props) {
  const { guest } = useMe();
  // Keyed by the page opened: what's selected or being written about one page never carries over to the
  // next. By its address, not its path: a page whose title moved it stays open as it is (the old
  // address leads on), its cursor and undo where they were.
  if (page.state === "ok") return <OpenPage key={path} page={page} {...rest} />;
  return (
    <main className={MAIN}>
      {page.state === "loading" && (
        <div className="space-y-4" aria-label="Loading">
          <Skeleton className="h-9 w-2/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-4/6" />
        </div>
      )}
      {page.state === "missing" && (
        <div className="flex flex-col items-center gap-3 py-20 text-center">
          <FileQuestion className="size-10 text-muted-foreground" />
          <h1 className="text-2xl font-semibold tracking-tight">No page here</h1>
          <p className="text-muted-foreground">
            There's no page at <code className="rounded bg-muted px-1.5 py-0.5 text-sm">{path}</code>
            {guest ? " that's shared with you." : "."}
          </p>
          <MakePageHere path={path} onMade={onPageMade} />
          {path !== HOME && (
            <PageLink to={HOME} className="text-sm font-medium underline underline-offset-4">
              Go home
            </PageLink>
          )}
        </div>
      )}
      {page.state === "error" && <p className="text-muted-foreground">Couldn't load the page ({page.message}).</p>}
    </main>
  );
}

/**
 * Makes the page that isn't there, at its address, titled after it (a hub whose Home was deleted
 * gets a new one). For whoever may add a page there; offline, it's made when Pagefellow is back.
 */
function MakePageHere({ path, onMade }: { path: string; onMade: () => void }) {
  const me = useMe();
  const [making, setMaking] = useState(false);
  if (!mayAddIn(me, folderOf(path))) return null;
  const make = async () => {
    setMaking(true);
    try {
      await createPage(path, `# ${titleOfPath(path)}\n\n`);
      onMade();
    } catch (error) {
      toast.error(problemOf(error));
      setMaking(false);
    }
  };
  return (
    <Button onClick={make} disabled={making}>
      <FilePlus /> Make this page
    </Button>
  );
}

/** A page being read or edited, with its comments beside it (or sliding in, on narrow screens). */
function OpenPage({
  page,
  editable,
  onSaveStatus,
  comments,
  commentsOpen,
  onCommentsOpen,
  historyOpen,
  onHistoryOpen,
  onHistoryClose,
  editorActions,
  pages,
}: Omit<Props, "page" | "path" | "onPageMade"> & { page: Page }) {
  const [active, setActive] = useState<string | null>(null); // the thread being looked at
  const [draft, setDraft] = useState<Draft | null>(null); // a new thread being written
  const [positions, setPositions] = useState<ReadonlyMap<string, number | null>>(new Map());
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [cited, setCited] = useState<Cited[]>([]); // the sources it cites, for its references
  const [icon, setIcon] = useState<string | null>(null); // the page's, as it is in the editor
  const wide = useMediaQuery("(min-width: 1280px)"); // until the page's area is measured: room for comments beside it
  const area = useRef<HTMLDivElement>(null);
  const room = useWidth(area); // the page's area, beside the sidebar
  const { commentsWidth } = useSettings();
  const [dragged, setDragged] = useState<number | null>(null); // the width while the handle moves
  const widest = Math.max(COMMENTS_WIDTH.min, Math.min(COMMENTS_WIDTH.max, room - TEXT_ROOM));
  const width = Math.min(dragged ?? commentsWidth, widest);
  const beside = room ? room >= TEXT_ROOM + COMMENTS_WIDTH.min : wide;

  // The thread selected is read (the inbox stops calling it new); a `#thread-<id>` address selects
  // one and shows its text (the inbox's "In the page"), with the comments beside it where there's room.
  useReading(
    page.path,
    comments.threads.find((t) => t.id === active),
  );
  const [target, setTarget] = useState(() => threadOfHash(window.location.hash));
  useEffect(() => {
    const follow = () => setTarget(threadOfHash(window.location.hash));
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  useEffect(() => {
    const thread = target && comments.threads.find((t) => t.id === target);
    if (!thread) return;
    // oxlint-disable-next-line react/set-state-in-effect -- selected once its thread and its place in the text have come, which the effect waits for
    setActive(thread.id);
    if (beside) onCommentsOpen(true);
    const at = positions.get(thread.id);
    if (thread.anchor && at === undefined) return; // not placed in the text yet: once it is
    if (typeof at === "number") editorActions.current?.reveal(at);
    setTarget(null);
  }, [target, comments.threads, positions, beside, onCommentsOpen, editorActions]);

  const write = (draft: Draft | null) => {
    setDraft(draft);
    if (draft) onCommentsOpen(true);
  };
  // An answer being taken to a new thread: a new thread waits to be written here (on the whole page
  // until text is selected), wherever it was started. The person's only.
  const continuing = useContinuing();
  const startContinuing = useEffectEvent(() => {
    if (!page.access) write({ anchor: draft?.anchor ?? null });
  });
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- the draft answers a change in the tab (a button on another page), not an event here
    if (continuing) startContinuing();
  }, [continuing]); // as it starts, and on each page opened while it waits
  const me = useMe();
  const access = page.access ?? null; // a guest's (null: the person's page, everything allowed)
  const canComment = access === null || access.comments;
  const canAsk = mayAsk(me, access);
  const canSteer = access === null || access.agent === "run"; // a guest whose asks wait for an OK: theirs waits too
  const canResolve = access === null || (access.comments && !!access.resolve);
  const blockPage = useMemo(() => ({ path: page.path, access }), [page.path, access]);
  const panel = (onClose?: () => void) => (
    <CommentsPanel
      page={page.path}
      comments={comments}
      canComment={canComment}
      canAsk={canAsk}
      canSteer={canSteer}
      canResolve={canResolve}
      positions={positions}
      active={active}
      onActivate={setActive}
      draft={draft}
      onDraft={write}
      onClose={onClose}
      onContinue={(thread, answer) => continueFrom(originOf(page.path, page.title, thread, answer))}
    />
  );

  return (
    <BlockPageProvider value={blockPage}>
      {historyOpen && <PageHistory page={page} onClose={onHistoryClose} />}
      {/* While the history shows, the editor stays (hidden): what's being typed keeps saving, and a
          restored version merges into it like any other change. */}
      <div ref={area} className={cn("flex", historyOpen && "hidden")}>
        <main className={MAIN}>
          <article className="group/page">
            <PageByline page={page} onOpen={onHistoryOpen}>
              {/* Shows while the pointer is on the page (always, on a touch screen); "/icon" does it too. */}
              {editable && !icon && (
                <Button
                  variant="ghost"
                  size="xs"
                  className="-ml-2 text-muted-foreground opacity-0 group-hover/page:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                  onClick={(event) => editorActions.current?.pickIcon(event.currentTarget.getBoundingClientRect())}
                >
                  <SmilePlus /> Add icon
                </Button>
              )}
            </PageByline>
            {/* The editor shows the page's own `# Title`; a page without one gets its file name. */}
            {!startsWithTitle(page.content) && (
              <h1 className="mb-8 text-3xl font-semibold tracking-tight text-balance sm:text-4xl">{page.title}</h1>
            )}
            <PageEditor
              page={page}
              canComment={canComment}
              editable={editable}
              onStatus={onSaveStatus}
              threads={comments.threads}
              activeThread={active}
              onComment={(anchor) => write({ anchor })}
              onOpenThread={(thread) => {
                setActive(thread);
                onCommentsOpen(true);
              }}
              onPlaced={setPositions}
              onHeadings={setHeadings}
              onCited={setCited}
              onIcon={setIcon}
              pages={pages}
              actions={editorActions}
            />
            <div className={PROSE}>
              <References cited={cited} />
            </div>
          </article>
        </main>
        {beside && commentsOpen ? (
          <aside aria-label="Comments" style={{ width }} className="sticky top-12 h-[calc(100svh-3rem)] shrink-0 border-l">
            <ResizeHandle
              label="Comments width"
              width={width}
              min={COMMENTS_WIDTH.min}
              max={widest}
              onResize={(next, done) => {
                setDragged(done ? null : next);
                if (done) updateSettings({ commentsWidth: next });
              }}
              onReset={() => updateSettings({ commentsWidth: COMMENTS_WIDTH.default })}
            />
            <div className="h-full overflow-y-auto p-4">{panel(() => onCommentsOpen(false))}</div>
          </aside>
        ) : (
          // The outline, where there's room beside the text; comments open beside the page take its place.
          headings.length >= OUTLINE_FROM &&
          room >= OUTLINE_ROOM && (
            <aside
              className={cn(
                "sticky top-12 h-[calc(100svh-3rem)] shrink-0 overflow-y-auto py-12 pr-4",
                room >= OUTLINE_WIDER ? "w-56" : "w-48",
              )}
            >
              <PageOutline path={page.path} headings={headings} editor={editorActions} />
            </aside>
          )
        )}
        {!beside && (
          <Sheet open={commentsOpen} onOpenChange={onCommentsOpen}>
            <SheetContent side="right" className="w-full overflow-y-auto p-4 pt-12 sm:max-w-sm">
              <SheetTitle className="sr-only">Comments</SheetTitle>
              <SheetDescription className="sr-only">The comments on this page</SheetDescription>
              {panel()}
            </SheetContent>
          </Sheet>
        )}
      </div>
    </BlockPageProvider>
  );
}

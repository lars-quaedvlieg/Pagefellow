import { FileText, Folder, RotateCcw, Trash2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { deleteForGood, emptyTrash, listTrash, problemOf, restoreFromTrash, type Trashed } from "@/api";
import { changed } from "@/changes";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { useContentEvents } from "@/hooks/use-content-events";
import { useNow } from "@/hooks/use-now";
import { useResource } from "@/hooks/use-resource";
import { NeedsYouDot } from "@/inbox/NeedsYouDot";
import { formatDateTime, timeAgo } from "@/lib/format";
import { useConnection } from "@/offline/connection";
import { useNavigate } from "@/router";
import { scheduledTasks, timeLeft, TRASH_CHANGED } from "./trash";

/** "1 page" or "3 pages": how many went with a page that had pages inside. */
const pagesInside = (item: Trashed) => (item.pages - 1 === 1 ? "1 page" : `${item.pages - 1} pages`);

/** What went with it: "2 pages inside and 1 scheduled task", or "" for nothing. */
const along = (item: Trashed) =>
  [item.folder && item.pages > 1 && `${pagesInside(item)} inside`, item.tasks > 0 && scheduledTasks(item.tasks)]
    .filter(Boolean)
    .join(" and ");

/**
 * The trash: each deleted page with where it was, when it went and when it goes for good, to restore or
 * delete for good; and Empty trash. It follows Pagefellow, so a page deleted elsewhere shows at once.
 */
export function TrashView() {
  const { value: items, failed, reload } = useResource(listTrash);
  useContentEvents((changes) => changed(changes, TRASH_CHANGED) && reload());
  const online = useConnection().reach === "online";
  const [emptying, setEmptying] = useState(false);

  const empty = () =>
    emptyTrash().then(
      () => {
        toast.success("Emptied the trash");
        reload();
      },
      (error: unknown) => toast.error(problemOf(error)),
    );

  return (
    <>
      <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b bg-background/85 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/70">
        <span className="relative">
          <SidebarTrigger className="-ml-1" />
          <NeedsYouDot />
        </span>
        <Separator orientation="vertical" className="mr-1 data-vertical:h-4 data-vertical:self-center" />
        <h1 className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-medium">
          <Trash2 className="size-4 shrink-0" aria-hidden />
          <span className="truncate">Trash</span>
        </h1>
        {items && items.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setEmptying(true)} disabled={!online}>
            <X aria-hidden /> Empty trash
          </Button>
        )}
      </header>
      <main className="mx-auto grid w-full max-w-3xl gap-4 px-4 py-6">
        <p className="text-sm text-muted-foreground">
          Deleted pages wait here for 7 days, with their comments and scheduled tasks, then go for good.
        </p>
        {items === null ? (
          failed ? (
            <p role="alert" className="text-sm text-status-critical">
              {problemOf(failed)}
            </p>
          ) : (
            <Skeleton className="h-24 w-full" />
          )
        ) : items.length === 0 ? (
          <Empty />
        ) : (
          <ul className="grid gap-2" aria-label="Deleted pages">
            {items.map((item) => (
              <TrashedRow key={item.id} item={item} online={online} onChanged={reload} />
            ))}
          </ul>
        )}
      </main>
      <AlertDialog open={emptying} onOpenChange={setEmptying}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Empty the trash?</AlertDialogTitle>
            <AlertDialogDescription>
              {items?.length === 1 ? "The page in it goes" : `The ${items?.length ?? 0} pages in it go`} for good: they can't be restored
              after this.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={empty}>
              Empty trash
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function Empty() {
  return (
    <div className="grid justify-items-center gap-2 rounded-lg border border-dashed px-6 py-10 text-center">
      <Trash2 className="size-8 text-muted-foreground" aria-hidden />
      <p className="font-medium">The trash is empty</p>
      <p className="text-sm text-muted-foreground">A page you delete waits here for 7 days, so you can bring it back.</p>
    </div>
  );
}

function TrashedRow({ item, online, onChanged }: { item: Trashed; online: boolean; onChanged: () => void }) {
  const now = useNow(60_000);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const Icon = item.folder ? Folder : FileText;

  const restore = () => {
    setBusy(true);
    restoreFromTrash(item.id)
      .then(
        ({ path }) => {
          const moved = path.replace(/\/index$/, "") !== item.path;
          toast.success(`Restored “${item.title}”${moved ? ` to ${path.replace(/\/index$/, "")}: its old address was taken` : ""}`, {
            action: { label: "Open", onClick: () => navigate(path) },
          });
          onChanged();
        },
        (error: unknown) => toast.error(problemOf(error)),
      )
      .finally(() => setBusy(false));
  };
  const remove = () => {
    setBusy(true);
    deleteForGood(item.id)
      .then(
        () => {
          toast.success(`Deleted “${item.title}” for good`);
          onChanged();
        },
        (error: unknown) => toast.error(problemOf(error)),
      )
      .finally(() => setBusy(false));
  };

  return (
    <li
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-card px-4 py-3 text-card-foreground"
      aria-label={item.title}
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="grid min-w-48 flex-1 gap-0.5">
        <span className="truncate font-medium">{item.title}</span>
        <span className="truncate text-xs text-muted-foreground">
          <span className="font-mono">/{item.path}</span>
          {along(item) && ` · with ${along(item)}`}
        </span>
        <span className="text-xs text-muted-foreground">
          Deleted{" "}
          <time dateTime={item.at} title={formatDateTime(item.at)}>
            {timeAgo(item.at, now)}
          </time>{" "}
          · goes for good in{" "}
          <time dateTime={item.until} title={formatDateTime(item.until)}>
            {timeLeft(item.until, now)}
          </time>
        </span>
      </div>
      <div className="ml-auto flex items-center gap-1">
        <Button size="sm" variant="outline" onClick={restore} disabled={!online || busy}>
          <RotateCcw aria-hidden /> Restore
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setDeleting(true)}
          disabled={!online || busy}
          aria-label={`Delete ${item.title} for good`}
        >
          <X aria-hidden /> Delete for good
        </Button>
      </div>
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{item.title}” for good?</AlertDialogTitle>
            <AlertDialogDescription>
              {item.folder && item.pages > 1 ? `It goes with the ${pagesInside(item)} inside it, and they` : "It"} can't be restored after
              this.{item.tasks > 0 && ` Its ${scheduledTasks(item.tasks)} go too.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>
              Delete for good
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

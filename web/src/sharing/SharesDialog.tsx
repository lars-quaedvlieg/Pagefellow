import { FileText, Folder, TriangleAlert, Users } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { problemOf, stopSharing, type Shared, type ShareTarget } from "@/api";
import { CantSignIn } from "@/sharing/ShareDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { timeAgo } from "@/lib/format";

/** In words: what a share lets its guests do beyond reading. */
function allows(share: Shared): string {
  const parts = [
    share.edit && "edit",
    share.edit && share.add_pages && "add pages",
    share.comments && "comment",
    share.comments && share.resolve && "resolve their threads",
    share.live && (share.live.includes("*") ? "live data" : `live: ${share.live.join(", ")}`),
    share.see_comments && "see comments",
    share.see_editors && "see who edited",
  ].filter(Boolean);
  return parts.length ? `Read, ${parts.join(", ")}` : "Read only";
}

/** Everything that's shared, with whom, what they may do, and when each last looked. */
export function SharesDialog({
  open,
  onOpenChange,
  shares,
  onEdit,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shares: Shared[];
  onEdit: (target: ShareTarget) => void;
  onChanged: () => void;
}) {
  const [stopping, setStopping] = useState<string | null>(null);
  // A share whose pages are gone: nothing to edit, only to stop.
  const stop = async (share: Shared) => {
    setStopping(`${share.kind}:${share.path}`);
    try {
      await stopSharing({ kind: share.kind, path: share.path, title: share.title });
      toast.success(`${share.title} isn't shared anymore`);
      onChanged();
    } catch (error) {
      toast.error(problemOf(error));
    } finally {
      setStopping(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Shared with others</DialogTitle>
          <DialogDescription>
            Share a page (with the pages inside it) from its menu in the sidebar, or with Share at the top of a page.
          </DialogDescription>
        </DialogHeader>
        {shares.length === 0 ? (
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Users className="size-4" /> Nothing is shared.
          </p>
        ) : (
          <ul className="grid max-h-[60svh] gap-2 overflow-y-auto">
            {shares.map((share) => (
              <li key={`${share.kind}:${share.path}`} className="grid gap-1.5 rounded-lg border p-3 text-sm">
                <div className="flex items-center gap-2">
                  {share.kind === "folder" ? (
                    <Folder className="size-4 text-muted-foreground" />
                  ) : (
                    <FileText className="size-4 text-muted-foreground" />
                  )}
                  <span className="min-w-0 flex-1 truncate font-medium">{share.title}</span>
                  {share.gone ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={stopping === `${share.kind}:${share.path}`}
                      onClick={() => void stop(share)}
                    >
                      Stop sharing
                    </Button>
                  ) : (
                    <Button variant="outline" size="sm" onClick={() => onEdit({ kind: share.kind, path: share.path, title: share.title })}>
                      Edit
                    </Button>
                  )}
                </div>
                {share.gone && (
                  <p className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
                    <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
                    <span>
                      <span className="font-medium">Gone:</span> nothing is at /{share.path} any more, so its guests see nothing
                    </span>
                  </p>
                )}
                <p className="text-xs text-muted-foreground">{allows(share)}</p>
                <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                  {share.people.map((person) => (
                    <li key={person}>
                      {person}
                      <span className="text-muted-foreground">
                        {" · "}
                        {share.visits[person] ? `looked ${timeAgo(share.visits[person])}` : "hasn't looked yet"}
                      </span>
                      {share.waiting?.includes(person) && (
                        <>
                          <span className="text-muted-foreground"> · </span>
                          <CantSignIn />
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

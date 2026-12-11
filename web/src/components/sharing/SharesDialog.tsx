import { FileText, Folder, Users } from "lucide-react";
import type { Shared, ShareTarget } from "@/api";
import { CantSignIn } from "@/components/sharing/ShareDialog";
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
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shares: Shared[];
  onEdit: (target: ShareTarget) => void;
}) {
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
                  <Button variant="outline" size="sm" onClick={() => onEdit({ kind: share.kind, path: share.path, title: share.title })}>
                    Edit
                  </Button>
                </div>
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

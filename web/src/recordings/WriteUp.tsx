import { FolderInput, LoaderCircle, TriangleAlert, type LucideIcon } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import { toast } from "sonner";
import { getRecording, keepRecordingHere, moveRecording, problemOf, writeUpRecording } from "@/api";
import { changed } from "@/changes";
import { Button } from "@/components/ui/button";
import { useContentEvents } from "@/hooks/use-content-events";
import { useResource } from "@/hooks/use-resource";
import { cn } from "@/lib/utils";
import { useNavigate } from "@/router";
import { idOf } from "./recording-id";
import { clock } from "./transcript";

/**
 * Under a recording's player: how far a long one is written down, and what Claude makes of it
 * (`pagefellow/recordings/write_up.py`): that it's at work on the title and the summary, why that didn't work, or
 * the folder the page may belong in. Mostly nothing.
 */
export function WriteUp({ src }: { src: string }) {
  const id = idOf(src);
  const navigate = useNavigate();
  const { value: recording, reload } = useResource(useCallback(() => getRecording(id), [id]));
  useContentEvents((changes) => changed(changes, ".recordings") && reload());
  const [busy, setBusy] = useState(false);
  const act = (what: () => Promise<unknown>) => async () => {
    setBusy(true);
    try {
      await what();
    } catch (error) {
      toast.error(problemOf(error));
    } finally {
      setBusy(false);
      reload();
    }
  };

  if (!recording) return null;
  const { heard, writing, problem, place } = recording;
  if (heard)
    return (
      <Row icon={LoaderCircle} spin>
        Written down so far: {clock(heard.done)} of {clock(heard.total)}
      </Row>
    );
  if (writing)
    return (
      <Row icon={LoaderCircle} spin>
        Claude is writing the title and the summary…
      </Row>
    );
  if (problem)
    return (
      <Row
        icon={TriangleAlert}
        className="text-status-warning"
        buttons={
          <Button variant="outline" size="sm" disabled={busy} onClick={act(() => writeUpRecording(id))}>
            Try again
          </Button>
        }
      >
        No summary yet: {problem}
      </Row>
    );
  if (place)
    return (
      <Row
        icon={FolderInput}
        buttons={
          <>
            <Button variant="ghost" size="sm" disabled={busy} onClick={act(() => keepRecordingHere(id))}>
              Leave it here
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={act(async () => {
                navigate((await moveRecording(id)).page);
                toast.success(`Moved to ${place.title}`);
              })}
            >
              Move there
            </Button>
          </>
        }
      >
        Does it belong in <strong className="font-medium text-foreground">{place.title}</strong>?
        {place.shared && " It's shared: others can read it there."}
      </Row>
    );
  return null;
}

function Row({
  icon: Icon,
  spin,
  className,
  buttons,
  children,
}: {
  icon: LucideIcon;
  spin?: boolean;
  className?: string;
  buttons?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-3 py-2 text-sm text-muted-foreground">
      <p className="flex min-w-48 flex-1 items-start gap-2">
        <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", className, spin && "animate-spin")} />
        <span>{children}</span>
      </p>
      {buttons && <span className="ml-auto flex shrink-0 gap-1.5">{buttons}</span>}
    </div>
  );
}

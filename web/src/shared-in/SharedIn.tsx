import { CloudOff, FileText, KeyRound } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { type AgentChoice, type Folder, type PageLink, problemOf, signInUrl, startThread } from "@/api";
import { NAME } from "@/brand";
import { CommentBox } from "@/comments/CommentBox";
import { PageIcon } from "@/components/PageIcon";
import { RenderedMarkdown } from "@/components/RenderedMarkdown";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { inboxPath } from "@/inbox/inbox";
import { useMe } from "@/me";
import { connection, useConnection } from "@/offline/connection";
import { PageLink as LinkToPage } from "@/router";
import { sharedMarkdown } from "./markdown";
import { PickPage } from "./PickPage";
import { letGo, waiting, type Waiting } from "./store";

interface Props {
  tree: Folder | null;
  recent: PageLink[];
}

const putOff = new Set<string>(); // closed without choosing: not again until the app is opened again

/**
 * What was shared to Pagefellow from another app (a phone's Share menu): the person says which page it's for, and
 * it goes there as a comment, under a question to an agent if they write one. Nothing is sent before they say so:
 * another site could share something here too, and nothing tells that apart.
 */
export function SharedIn({ tree, recent }: Props) {
  const { guest } = useMe();
  const [shares, setShares] = useState<Waiting[]>([]);
  useEffect(() => {
    if (!guest)
      waiting().then(
        (all) => setShares(all.filter(({ id }) => !putOff.has(id))),
        () => {},
      ); // no storage here (a private window): nothing was kept either
  }, [guest]);
  const share = shares[0];
  if (!share) return null;
  const next = () => setShares((now) => now.filter(({ id }) => id !== share.id));
  const discard = () => {
    void letGo(share.id);
    next();
  };
  const later = () => {
    putOff.add(share.id);
    toast("It's kept on this device", {
      description: `It comes up again the next time ${NAME} opens.`,
      action: { label: "Discard", onClick: () => void letGo(share.id) },
    });
    next();
  };
  return <ShareToPage key={share.id} share={share} tree={tree} recent={recent} onDone={discard} onLater={later} />;
}

interface ShareProps extends Props {
  share: Waiting;
  onDone: () => void; // sent, or not wanted
  onLater: () => void;
}

function ShareToPage({ share, tree, recent, onDone, onLater }: ShareProps) {
  const { agents } = useMe();
  const [page, setPage] = useState<PageLink | null>(null);
  const [picking, setPicking] = useState(true);
  const given = useMemo(() => ({ markdown: sharedMarkdown(share), files: share.files }), [share]);
  // Closed or discarded while its files go up: then it isn't posted.
  const left = useRef(false);
  const leave = (how: () => void) => () => {
    left.current = true;
    how();
  };

  const send = async (body: string, agent: AgentChoice | null) => {
    if (!page || left.current) return false;
    try {
      const thread = await startThread(page.path, body, null, agent);
      const sent = connection.get().reach === "online"; // else it's kept, and goes by itself
      toast.success(sent ? `It's on “${page.title}”` : `It's for “${page.title}”`, {
        description: sent ? undefined : "It's kept on this device, and goes there when there's a connection.",
        action: (
          <LinkToPage
            to={inboxPath({ page: page.path, thread: thread.id })}
            className="ml-auto shrink-0 font-medium underline underline-offset-4"
          >
            Open it
          </LinkToPage>
        ),
      });
      onDone();
      return true;
    } catch (error) {
      toast.error(problemOf(error));
      return false;
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && leave(onLater)()}>
      <DialogContent
        // At the top on a phone: its keyboard covers the lower half.
        className="top-4 max-h-[calc(100svh-2rem)] translate-y-0 grid-cols-[minmax(0,1fr)] overflow-y-auto sm:top-[10svh] sm:max-h-[80svh] sm:max-w-lg"
        onInteractOutside={(event) => event.preventDefault()} // a tap beside it doesn't lose what's typed
        onEscapeKeyDown={(event) => event.stopPropagation()} // for later, not the box's own Escape, which discards
        onOpenAutoFocus={(event) => {
          event.preventDefault(); // not the search: a phone's keyboard would cover the pages
          (event.currentTarget as HTMLElement).focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Shared to {NAME}</DialogTitle>
          <DialogDescription>
            {picking ? "Which page is it for? It goes there as a comment." : "It goes there as a comment, with what you write above it."}
          </DialogDescription>
        </DialogHeader>
        <Unreachable files={share.files.length > 0} />
        {given.markdown && (
          <section aria-label="What was shared" className="max-h-32 overflow-y-auto rounded-md border bg-muted/40 px-3 py-2">
            <RenderedMarkdown text={given.markdown} className="text-sm" />
          </section>
        )}
        {picking && (
          <>
            {share.files.length > 0 && !page && <p className="truncate text-muted-foreground">{namesOf(share.files)}</p>}
            <PickPage
              tree={tree}
              recent={recent}
              onPick={(picked) => {
                setPage(picked);
                setPicking(false);
              }}
            />
            <Button variant="ghost" size="sm" className="justify-self-end" onClick={leave(onDone)}>
              Discard
            </Button>
          </>
        )}
        {page && (
          // Still there while another page is picked, with what's typed in it.
          <div hidden={picking}>
            <CommentBox
              above={(_, sending) => (
                <p className="flex min-w-0 items-center gap-2">
                  <span className="text-muted-foreground">To</span>
                  <PageIcon icon={page.icon} fallback={<FileText aria-hidden className="size-4 shrink-0" />} />
                  <span className="truncate font-medium">{page.title}</span>
                  <Button variant="outline" size="xs" className="ml-auto" disabled={sending} onClick={() => setPicking(true)}>
                    Change
                  </Button>
                </p>
              )}
              label="Comment"
              submitLabel="Send"
              cancelLabel="Discard"
              onSubmit={send}
              onCancel={leave(onDone)}
              autoFocus
              canAsk={agents}
              given={given}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

const namesOf = (files: File[]) =>
  files.length > 1 ? `${files.length} files: ${files.map(({ name }) => name).join(", ")}` : files[0].name;

/** Why it can't go yet: files need a connection, where a comment alone is kept and sent later. Closed, it waits. */
function Unreachable({ files }: { files: boolean }) {
  const { reach } = useConnection();
  if (reach === "signed-out")
    return (
      <p role="status" className="flex items-center gap-2 text-status-warning">
        <KeyRound aria-hidden className="size-4 shrink-0" />
        You're signed out. This is still here after you sign in.
        <Button asChild variant="outline" size="sm" className="ml-auto">
          <a href={signInUrl("/")}>Sign in</a>
        </Button>
      </p>
    );
  if (reach === "online" || !files) return null;
  return (
    <p role="status" className="flex items-center gap-2 text-status-warning">
      <CloudOff aria-hidden className="size-4 shrink-0" />
      You're offline, and files need a connection. Close this to keep it for later.
    </p>
  );
}

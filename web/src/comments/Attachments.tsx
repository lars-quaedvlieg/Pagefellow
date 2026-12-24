import { LoaderCircle, Paperclip, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { toast } from "sonner";
import { isTooBig, problemOf, TOO_BIG, uploadFile } from "@/api";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useMe } from "@/me";
import { AttachmentCard } from "./AttachmentCard";
import { pastedFiles, withAttachments } from "./attachments";

interface Attached {
  id: number;
  file: File;
}

export interface Attachments {
  offered: boolean; // the person's: adding files isn't open to guests
  files: Attached[];
  uploading: string | null; // the name of the one going up
  dropping: boolean; // files are held over the box
  add: (files: File[]) => void;
  remove: (id: number) => void;
  clear: () => void;
  /** Uploads them, and gives the comment's text with their links; null when one failed (it says why), or on `stop`. */
  send: (text: string) => Promise<string | null>;
  stop: () => void; // while they're uploaded: the comment isn't sent
  onPaste: (event: ClipboardEvent) => void;
  /** For the element files can be dropped on. */
  dropTarget: Pick<React.ComponentProps<"div">, "onDragOver" | "onDragLeave" | "onDrop">;
}

let ids = 0;
const attached = (files: File[]): Attached[] => files.map((file) => ({ id: ++ids, file }));

/** The files attached to a comment being written: chosen, pasted or dropped. They're uploaded when it's sent, so one that's removed never leaves the device.
 * `locked`: the comment is on its way, nothing more goes with it. `given`: what it starts with. */
export function useAttachments(locked: boolean, given: File[] = []): Attachments {
  const offered = !useMe().guest;
  const takes = offered && !locked;
  const [files, setFiles] = useState(() => attached(given));
  const [uploading, setUploading] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const going = useRef<AbortController | null>(null); // the upload under way
  const add = (added: File[]) => setFiles((now) => [...now, ...attached(added)]);
  const holdsFiles = (event: DragEvent) => takes && event.dataTransfer.types.includes("Files");

  return {
    offered,
    files,
    uploading,
    dropping,
    add,
    remove: (id) => setFiles((now) => now.filter((each) => each.id !== id)),
    clear: () => setFiles([]),
    send: async (text) => {
      const uploaded: { file: File; url: string }[] = [];
      const { signal } = (going.current = new AbortController());
      try {
        for (const { file } of files) {
          setUploading(file.name);
          try {
            uploaded.push({ file, url: (await uploadFile(file, { anyFile: true, signal })).url });
          } catch (error) {
            if (signal.aborted) return null;
            toast.error(`Couldn't attach ${file.name}: ${problemOf(error)}`, { duration: 10_000 });
            return null;
          }
        }
      } finally {
        setUploading(null);
      }
      return withAttachments(text, uploaded);
    },
    stop: () => going.current?.abort(),
    onPaste: (event) => {
      const pasted = pastedFiles(event.clipboardData);
      if (!takes || !pasted.length) return;
      event.preventDefault();
      add(pasted);
    },
    dropTarget: {
      onDragOver: (event) => {
        if (!holdsFiles(event)) return;
        event.preventDefault(); // it may be dropped here
        setDropping(true);
      },
      onDragLeave: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
      },
      onDrop: (event) => {
        setDropping(false);
        if (!holdsFiles(event)) return;
        event.preventDefault();
        add(Array.from(event.dataTransfer.files));
      },
    },
  };
}

/** The paperclip under a comment box: choose files on the device. */
export function AttachButton({ attachments, disabled }: { attachments: Attachments; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  if (!attachments.offered) return null;
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          attachments.add(Array.from(event.target.files ?? []));
          event.target.value = ""; // the same file can be chosen again
        }}
      />
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Attach files"
            disabled={disabled}
            onClick={() => input.current?.click()}
            className="text-muted-foreground"
          >
            <Paperclip />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Attach pictures or files (or paste them, or drop them on the box)</TooltipContent>
      </Tooltip>
    </>
  );
}

/** What's attached, under the box, much as the comment will show it: pictures side by side, other files as cards, each with a way to take it off. */
export function AttachedFiles({ attachments, sending }: { attachments: Attachments; sending: boolean }) {
  const { files, uploading, remove } = attachments;
  if (!files.length) return null;
  return (
    <>
      <ul aria-label="Attached" className="flex flex-wrap items-start gap-2">
        {files.map(({ id, file }) => (
          <li key={id} className="flex max-w-full min-w-0">
            <Draft file={file} sending={sending} onRemove={() => remove(id)} />
          </li>
        ))}
      </ul>
      {uploading && (
        <p role="status" className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
          <LoaderCircle aria-hidden className="size-4 shrink-0 animate-spin" />
          <span className="truncate">Uploading {uploading}…</span>
        </p>
      )}
    </>
  );
}

/** A picture, small; anything else (also a picture this browser can't show, or one that's too big to send) as a card. */
function Draft({ file, sending, onRemove }: { file: File; sending: boolean; onRemove: () => void }) {
  const picture = useRef<HTMLImageElement>(null);
  const [failed, setFailed] = useState(false);
  const tooBig = isTooBig(file);
  const shown = file.type.startsWith("image/") && !failed && !tooBig;
  useEffect(() => {
    if (!shown || !picture.current) return;
    const url = URL.createObjectURL(file); // from the device itself
    picture.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file, shown]);
  const removes = { "aria-label": `Remove ${file.name}`, title: "Remove", disabled: sending, onClick: onRemove };
  if (shown)
    return (
      <span className="relative flex max-w-full min-w-12">
        <img
          ref={picture}
          alt={file.name}
          title={file.name}
          onError={() => setFailed(true)}
          className="h-20 min-w-12 rounded-md border bg-muted object-scale-down"
        />
        <Button variant="secondary" size="icon-xs" {...removes} className="absolute top-1 right-1 rounded-full border shadow-sm">
          <X />
        </Button>
      </span>
    );
  return (
    <AttachmentCard
      name={file.name}
      size={file.size}
      problem={
        tooBig && (
          <span className="flex items-start gap-1 text-destructive">
            <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
            Too big. {TOO_BIG}.
          </span>
        )
      }
    >
      <Button variant="ghost" size="icon-xs" {...removes} className="text-muted-foreground">
        <X />
      </Button>
    </AttachmentCard>
  );
}

import { FileText, LoaderCircle, Paperclip, X } from "lucide-react";
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { toast } from "sonner";
import { problemOf, uploadFile } from "@/api";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useMe } from "@/me";
import { pastedFiles, withAttachments } from "./attachments";

interface Attached {
  id: number;
  file: File;
  preview: string | null; // a picture's, from the device itself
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

/** The files attached to a comment being written: chosen, pasted or dropped. They're uploaded when it's sent, so one that's removed never leaves the device.
 * `locked`: the comment is on its way, nothing more goes with it. */
export function useAttachments(locked: boolean): Attachments {
  const offered = !useMe().guest;
  const takes = offered && !locked;
  const [files, setFiles] = useState<Attached[]>([]);
  const [uploading, setUploading] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);
  const going = useRef<AbortController | null>(null); // the upload under way
  const previews = useRef(new Set<string>());
  useEffect(() => {
    const made = previews.current;
    return () => made.forEach((url) => URL.revokeObjectURL(url)); // the box went
  }, []);

  const release = ({ preview }: Attached) => {
    if (!preview) return;
    URL.revokeObjectURL(preview);
    previews.current.delete(preview);
  };
  const add = (added: File[]) => {
    const attached = added.map((file) => {
      const preview = file.type.startsWith("image/") ? URL.createObjectURL(file) : null;
      if (preview) previews.current.add(preview);
      return { id: ++ids, file, preview };
    });
    setFiles((now) => [...now, ...attached]);
  };
  const holdsFiles = (event: DragEvent) => takes && event.dataTransfer.types.includes("Files");

  return {
    offered,
    files,
    uploading,
    dropping,
    add,
    remove: (id) => {
      files.filter((attached) => attached.id === id).forEach(release);
      setFiles((now) => now.filter((attached) => attached.id !== id));
    },
    clear: () => {
      files.forEach(release);
      setFiles([]);
    },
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

/** What's attached, under the box: a picture as itself, any file by its name, each with a way to take it off. */
export function AttachedFiles({ attachments, sending }: { attachments: Attachments; sending: boolean }) {
  const { files, uploading, remove } = attachments;
  if (!files.length) return null;
  return (
    <>
      <ul aria-label="Attached" className="flex flex-wrap gap-2">
        {files.map(({ id, file, preview }) => (
          <li key={id} className="flex max-w-full min-w-0 items-center gap-2 rounded-md border bg-background p-1">
            <Preview src={preview} />
            <span className="max-w-40 min-w-0 truncate text-xs" title={file.name}>
              {file.name}
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Remove ${file.name}`}
              disabled={sending}
              onClick={() => remove(id)}
              className="text-muted-foreground"
            >
              <X />
            </Button>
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

/** A picture, small; anything else (also a picture this browser can't show) as a file. */
function Preview({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false);
  return src && !failed ? (
    <img src={src} alt="" onError={() => setFailed(true)} className="size-10 shrink-0 rounded-sm object-cover" />
  ) : (
    <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-sm bg-muted text-muted-foreground">
      <FileText className="size-5" />
    </span>
  );
}

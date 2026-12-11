import { FileAudio } from "lucide-react";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { problemOf } from "@/api";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useMe } from "@/me";
import { connection } from "@/offline/connection";
import { PageLink } from "@/router";
import { cancelFile, keepFiles, refuseFiles, sendFiles, type SharedFile } from "./shared-files";

/** How a file is doing, in a notice of its own that stays until there's nothing more to say. */
function tell({ id, name, state }: SharedFile) {
  const stays = { id, duration: Infinity, description: undefined, action: undefined, closeButton: false };
  const cancel = { label: "Cancel", onClick: () => void cancelFile(id) };
  switch (state.is) {
    case "sending":
      return toast.loading(`Sending “${name}” to Pagefellow: ${Math.floor(state.part * 100)}%`, { ...stays, action: cancel });
    case "reading":
      return toast.loading(`“${name}” is being written down`, {
        ...stays,
        description: "It goes on by itself: you can close Pagefellow.",
        action: cancel,
      });
    case "waiting":
      return toast.warning(`“${name}” waits for a connection`, {
        ...stays,
        description: "It's kept on this device, and goes to Pagefellow by itself.",
        action: cancel,
      });
    case "refused":
      return toast.error(`“${name}” isn't written down`, { ...stays, description: state.why, closeButton: true });
    case "made":
      return toast.success(`“${name}” has its page`, {
        ...stays,
        description: state.textFollows ? "The sound is there; the text takes a while." : undefined,
        closeButton: true,
        action: (
          <PageLink to={state.page} onClick={() => toast.dismiss(id)} className="ml-auto shrink-0 font-medium underline underline-offset-4">
            Open it
          </PageLink>
        ),
      });
  }
}

const send = () => void sendFiles(tell).catch((error) => toast.error(problemOf(error)));

/** Sends the sounds that were shared to Pagefellow, as the app opens and when the connection is back. */
export function SharedFiles() {
  const { guest, recordings } = useMe();
  useEffect(() => {
    if (guest) return;
    if (!recordings) return void refuseFiles(tell, "This hub doesn't write down recordings.");
    send();
    return connection.onBack(send);
  }, [guest, recordings]);
  return null;
}

/** Chooses a recording made elsewhere: what Share does on a phone, for every device. */
export function ChooseSoundButton(props: React.ComponentProps<typeof Button>) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button aria-label="Write down a sound file" onClick={() => input.current?.click()} {...props}>
            <FileAudio />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Write down a recording you have as a file</TooltipContent>
      </Tooltip>
      <input
        ref={input}
        type="file"
        hidden
        multiple
        accept="audio/*,.m4a,.mp3,.ogg,.opus,.wav,.aac,.amr,.3gp,.flac,.webm"
        aria-label="Sound files"
        onChange={({ target }) => {
          const files = [...(target.files ?? [])];
          target.value = ""; // the same one can be chosen again
          if (files.length) keepFiles(files).then(send, (error: Error) => toast.error(error.message));
        }}
      />
    </>
  );
}

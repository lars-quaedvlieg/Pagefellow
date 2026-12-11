import { CloudOff, LoaderCircle, Mic, MicOff, PauseCircle, Square, TriangleAlert, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { problemOf } from "@/api";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useMe } from "@/me";
import { PageLink, useNavigate } from "@/router";
import { ChooseSoundButton } from "./SharedFiles";
import { recorder, useRecorder, useRecording, type Shown } from "./recorder";
import { takeOpenedToRecord } from "./shortcut";
import { clock, paragraphsOf } from "./transcript";

const start = () => recorder.start().catch((error) => toast.error(problemOf(error), { duration: 10_000 }));

/** The app opened from its "Record" shortcut (`shortcut.ts`): recording starts; where Pagefellow doesn't record, it says so. */
function useRecordShortcut() {
  const { recordings } = useMe();
  useEffect(() => {
    if (!takeOpenedToRecord()) return;
    if (recordings) void start();
    else toast.error("Recording isn't set up here.", { duration: 10_000 });
  }, [recordings]);
}

/** The microphone in the top bar: talk, and Pagefellow writes it down; and a file from another recorder. Only the person's,
 * where Pagefellow records. */
export function RecordButton() {
  const { recordings } = useMe();
  const recording = useRecording();
  if (!recordings) return null;
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant={recording ? "secondary" : "ghost"}
            size="sm"
            onClick={start}
            disabled={recording}
            aria-label="Record"
            className="disabled:opacity-100 max-md:hidden"
          >
            <Mic className={cn(recording && "text-status-critical")} />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Record: talk, and it's written down</TooltipContent>
      </Tooltip>
      <ChooseSoundButton variant="ghost" size="sm" className="max-md:hidden" />
    </>
  );
}

/**
 * On a phone, buttons of their own under the thumb: the top bar is full, and this is where one talks. They
 * stand aside where something else is docked at the bottom of the screen (`data-docked`: the inbox's reply
 * box), and while the person types (the keyboard is up, and they'd cover the end of the line).
 */
function RoundRecordButton() {
  const { recordings } = useMe();
  if (!recordings) return null;
  return (
    <div
      className={cn(
        "pointer-events-none sticky bottom-0 z-20 mt-auto flex items-center justify-end gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:hidden",
        "group-has-[[data-docked=bottom]]/inset:hidden group-has-[:is(textarea,input,[contenteditable=true]):focus]/inset:hidden",
      )}
    >
      <ChooseSoundButton variant="secondary" size="icon" className="pointer-events-auto size-11 rounded-full shadow-lg" />
      <Button size="icon" onClick={start} aria-label="Record" className="pointer-events-auto size-13 rounded-full shadow-lg">
        <Mic className="size-5" />
      </Button>
    </div>
  );
}

/** The recording under way, at the bottom of whatever page is open: how it goes, and the words as they're said. */
export function RecorderPanel() {
  useRecordShortcut();
  const shown = useRecorder();
  const navigate = useNavigate();
  const [discarding, setDiscarding] = useState(false);

  useEffect(
    () =>
      recorder.onMade((page, shown) => {
        if (shown) navigate(page);
        else
          toast.success("A recording is written down", {
            action: (
              <PageLink to={page} className="ml-auto shrink-0 font-medium underline underline-offset-4">
                Open it
              </PageLink>
            ),
            duration: 10_000,
          });
      }),
    [navigate],
  );

  if (!shown) return <RoundRecordButton />;
  const { state, connected, speech, problem } = shown;
  const waits = state === "finishing" && (connected === false || speech?.state === "off" || problem !== null); // nothing more to see here
  return (
    <section aria-label="Recording" className="sticky bottom-0 z-20 mt-auto border-t bg-card shadow-[0_-4px_16px_-8px_rgb(0_0_0/0.15)]">
      <div className="mx-auto grid max-w-4xl grid-cols-1 gap-2 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="flex items-center gap-3">
          <span
            aria-hidden
            className={cn(
              "size-2.5 shrink-0 rounded-full",
              state === "recording" ? "animate-pulse bg-status-critical motion-reduce:animate-none" : "bg-muted-foreground/40",
            )}
          />
          <span className="text-sm font-medium whitespace-nowrap tabular-nums">
            {state === "recording" ? "Recording" : state === "starting" ? "Starting" : "Stopped"} {clock(shown.seconds)}
          </span>
          <Levels levels={state === "recording" ? shown.levels : []} />
          <span className="flex shrink-0 items-center gap-1.5">
            {waits ? (
              <Button variant="outline" size="sm" onClick={recorder.hide}>
                Close
              </Button>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => setDiscarding(true)} disabled={state === "starting"}>
                Discard
              </Button>
            )}
            {state !== "finishing" && (
              <Button size="lg" onClick={recorder.stop} disabled={state === "starting"}>
                <Square className="fill-current" />
                Stop
              </Button>
            )}
          </span>
        </div>
        <Notices shown={shown} />
        <Words shown={shown} />
      </div>
      <AlertDialog open={discarding} onOpenChange={setDiscarding}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Throw this recording away?</AlertDialogTitle>
            <AlertDialogDescription>The sound and the text go, for good: there's no copy.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <Button
              variant="destructive"
              onClick={() => {
                setDiscarding(false);
                void recorder.discard();
              }}
            >
              Throw it away
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/** How loud the last few seconds were: that it hears you. */
function Levels({ levels }: { levels: number[] }) {
  return (
    <span aria-hidden className="min-w-0 flex-1">
      {/* Where there's no room for all of them, the latest. */}
      <span className="flex h-6 w-fit max-w-full items-center justify-end gap-0.5 overflow-hidden">
        {levels.map((level, i) => (
          <span key={i} className="w-1 shrink-0 rounded-full bg-muted-foreground" style={{ height: `${Math.round(12 + level * 88)}%` }} />
        ))}
      </span>
    </span>
  );
}

const WARNING = "text-status-warning";

/** What there is to know, each as an icon and words; mostly nothing. */
function Notices({ shown }: { shown: Shown }) {
  const { state, speech, connected, missed, unheard, stalled, problem } = shown;
  const notices: [LucideIcon, string, string?][] = [];
  if (problem) notices.push([TriangleAlert, problem, "text-status-critical"]);
  else if (connected === false && shown.unkept)
    notices.push([
      TriangleAlert,
      "No connection, and this device has no room to keep the sound. Leave Pagefellow open until there's a connection, or it's lost.",
      "text-status-critical",
    ]);
  else if (connected === false)
    notices.push([
      CloudOff,
      state === "finishing"
        ? `No connection. It's kept on this device, and is written down once there is one.${shown.protected ? "" : " Don't wait too long: if the device gets full, the browser may clear it."}`
        : "No connection. Just go on: it's kept on this device, and the words follow.",
      WARNING,
    ]);
  else if (speech?.state === "off") notices.push([TriangleAlert, `It isn't written down: ${speech.problem}. The sound is kept.`, WARNING]);
  else if (speech?.state === "waiting") notices.push([LoaderCircle, "Another recording is written down first: this one's words follow."]);
  else if (state === "finishing") notices.push([LoaderCircle, "Writing down the last of it…"]);
  else if (state === "recording" && speech?.state !== "on") notices.push([LoaderCircle, "Just talk: the words start in a few seconds."]);
  if (stalled && state === "recording")
    notices.push([MicOff, "The microphone gives no sound now. If it stays like this: stop, and start again.", WARNING]);
  else if (unheard && state === "recording") notices.push([MicOff, "Nothing heard so far: is the microphone muted?", WARNING]);
  if (missed) notices.push([PauseCircle, `${clock(missed)} missed: it can't listen while Pagefellow is off the screen.`, WARNING]);
  if (!notices.length) return null;
  return (
    <div role="status" className="grid gap-1 text-sm text-muted-foreground">
      {notices.map(([Icon, text, className]) => (
        <p key={text.replace(/^[\d:]+/, "")} className="flex items-start gap-2">
          <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", className, Icon === LoaderCircle && "animate-spin")} />
          <span>{text}</span>
        </p>
      ))}
    </div>
  );
}

/** What's been said, the latest in sight: grey until it's done better, after a pause. */
function Words({ shown }: { shown: Shown }) {
  const paragraphs = paragraphsOf(shown.transcript);
  if (!paragraphs.length) return null;
  return (
    // Bottom up, so the browser itself keeps the end in sight (and leaves it where the person scrolls to).
    <div role="log" aria-label="What's been said" tabIndex={0} className="flex max-h-[30svh] flex-col-reverse overflow-y-auto">
      <div className="grid gap-2 leading-relaxed">
        {paragraphs.map((pieces, i) => (
          <p key={i}>
            {pieces.map(({ text, sure }, j) => (
              <span key={j} className={cn("transition-colors", !sure && "text-muted-foreground")}>
                {j > 0 && " "}
                {text}
              </span>
            ))}
          </p>
        ))}
      </div>
    </div>
  );
}

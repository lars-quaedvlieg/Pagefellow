import { CloudOff, LoaderCircle, Mic, Square, TriangleAlert, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { problemOf } from "@/api";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useMe } from "@/me";
import { Dictation, withSaid, type Dictating } from "./dictation";
import { useRecording } from "./recorder";

export interface Dictate {
  offered: boolean; // the person's, where Pagefellow records
  now: Dictating | null; // under way
  toggle: () => void; // starts, or stops
}

/**
 * Dictating into a text box: what's said goes where its cursor was, as it's said, and is done better after each
 * pause. The box is the person's again once it's all written down (`now` is null then).
 */
export function useDictate(box: RefObject<HTMLTextAreaElement | null>, text: string, setText: (text: string) => void): Dictate {
  const { recordings } = useMe();
  const [now, setNow] = useState<Dictating | null>(null);
  const current = useRef<Dictation | null>(null);
  const around = useRef({ before: "", after: "" }); // the box's text, either side of the cursor
  const written = useRef(""); // what's been said, as it's in the box now
  useEffect(() => () => current.current?.discard(), []); // the box went

  const put = (said: string) => {
    const made = withSaid(around.current.before, said, around.current.after);
    if (said !== written.current) setText(made.text);
    written.current = said;
    return made.cursor;
  };

  const start = async () => {
    const field = box.current;
    const [from, to] = [field?.selectionStart ?? text.length, field?.selectionEnd ?? text.length];
    around.current = { before: text.slice(0, from), after: text.slice(to) };
    written.current = "";
    const dictation = new Dictation({
      changed: (next) => {
        setNow(next);
        put(next.text);
      },
      done: (said, problem) => {
        current.current = null;
        setNow(null);
        const cursor = put(said);
        requestAnimationFrame(() => {
          field?.setSelectionRange(cursor, cursor);
          if (matchMedia("(pointer: fine)").matches) field?.focus(); // a phone's keyboard would cover the box
        });
        if (problem) toast.error(problem, { duration: 10_000 });
      },
    });
    current.current = dictation;
    try {
      await dictation.start();
    } catch (error) {
      current.current = null;
      setNow(null);
      toast.error(problemOf(error), { duration: 10_000 });
    }
  };

  return {
    offered: recordings,
    now,
    toggle: () => void (current.current ? current.current.stop() : start()),
  };
}

/** The microphone in a text box's corner: talk, and it's typed there; stop, and the box is yours again. */
export function DictateButton({ dictate, className }: { dictate: Dictate; className?: string }) {
  const recording = useRecording(); // the microphone is the recording's
  if (!dictate.offered) return null;
  const { now } = dictate;
  const [Icon, label, tip] = !now
    ? [Mic, "Dictate", recording ? "Recording now: dictate once it's done" : "Dictate: talk, and it's typed here"]
    : now.state === "listening"
      ? [Square, "Stop dictating", "Stop: the box is yours again once the last words are in"]
      : [LoaderCircle, "Dictating", now.state === "starting" ? "Starting the microphone…" : "Writing down the last words…"];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* A span: a disabled button gets no tooltip. */}
        <span className={className}>
          <Button
            variant={now ? "secondary" : "ghost"}
            size="icon-sm"
            onClick={dictate.toggle}
            disabled={now ? now.state !== "listening" : recording}
            aria-label={label}
            className="text-muted-foreground"
          >
            <Icon className={cn(Icon === Square && "fill-current text-status-critical", Icon === LoaderCircle && "animate-spin")} />
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  );
}

/** How a dictation goes, under its box: an icon and words. */
export function DictationStatus({ now }: { now: Dictating | null }) {
  if (!now) return null;
  const { state, connected, speech, problem, level } = now;
  let notice: [LucideIcon | null, string, string?];
  if (problem) notice = [TriangleAlert, problem, "text-status-critical"];
  else if (connected === false)
    notice = [CloudOff, "No connection. Just go on: the words follow once there is one.", "text-status-warning"];
  else if (speech?.state === "off") notice = [TriangleAlert, `It can't be written down: ${speech.problem}.`, "text-status-warning"];
  else if (speech?.state === "waiting") notice = [LoaderCircle, "A recording is written down first: your words follow."];
  else if (state === "finishing") notice = [LoaderCircle, "Writing down the last words…"];
  else if (state === "starting") notice = [LoaderCircle, "Starting the microphone…"];
  else if (speech?.state !== "on") notice = [LoaderCircle, "Just talk: the words start in a few seconds."];
  else notice = [null, "Listening. The words get better after each pause."];
  const [Icon, text, className] = notice;
  return (
    <p role="status" aria-label="Dictation" className="flex items-start gap-2 text-sm text-muted-foreground">
      {Icon ? (
        <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", className, Icon === LoaderCircle && "animate-spin")} />
      ) : (
        <span aria-hidden className="flex size-4 shrink-0 items-center justify-center self-center">
          {/* That it hears you. */}
          <Mic className="size-4 text-status-critical transition-transform" style={{ transform: `scale(${0.8 + level * 0.5})` }} />
        </span>
      )}
      <span>{text}</span>
    </p>
  );
}

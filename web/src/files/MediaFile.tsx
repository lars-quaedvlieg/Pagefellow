import { Film, Mic, Music } from "lucide-react";
import { useState } from "react";
import { isRecording } from "@/files/figures";
import { useMe } from "@/me";
import { DeleteRecording } from "@/recordings/DeleteRecording";
import { WriteUp } from "@/recordings/WriteUp";
import { FileBar } from "./FileBar";
import { FileProblem } from "./FileProblem";
import type { FigureActions } from "./PlotlyFigure";

interface Props {
  src: string;
  alt: string;
  height?: string | null;
  actions?: FigureActions;
}

const UNPLAYABLE = "This browser can't play it: download it to play it with an app.";

/** A video in a page (`/file`): the browser's player, as wide as the page (or its size), at most most of the window high. */
export function VideoFile({ src, alt, height, actions }: Props) {
  const [failed, setFailed] = useState<string | null>(null);
  const name = alt || "Video";
  return (
    <div className="not-prose overflow-hidden rounded-lg border bg-card">
      <FileBar icon={Film} name={name} src={src} actions={actions} />
      {failed === src ? (
        <FileProblem>{UNPLAYABLE}</FileProblem>
      ) : (
        <video
          src={src}
          controls
          preload="metadata"
          playsInline
          aria-label={name}
          className="block w-full bg-black"
          style={{ maxHeight: height ?? "75dvh" }}
          onError={() => setFailed(src)}
        />
      )}
    </div>
  );
}

/** A sound in a page (`/file`), or a recording made in Pagefellow: its name, and the browser's player. */
export function AudioFile({ src, alt, actions }: Props) {
  const { guest, recordings } = useMe();
  const [failed, setFailed] = useState<string | null>(null);
  const recording = isRecording(src);
  const name = alt || (recording ? "Recording" : "Sound");
  const unplayable = !recording
    ? UNPLAYABLE
    : guest
      ? "The recording itself isn't shared, only its text."
      : "It can't be played now: there's no connection, or it's deleted.";
  return (
    <div className="not-prose overflow-hidden rounded-lg border bg-card">
      <FileBar icon={recording ? Mic : Music} name={name} src={src} actions={actions}>
        {recording && !guest && <DeleteRecording src={src} />}
      </FileBar>
      {failed === src ? (
        <FileProblem>{unplayable}</FileProblem>
      ) : (
        <audio src={src} controls preload="metadata" aria-label={name} className="block w-full p-2" onError={() => setFailed(src)} />
      )}
      {recording && recordings && <WriteUp src={src} />}
    </div>
  );
}

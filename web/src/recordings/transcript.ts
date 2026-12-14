import type { Schemas } from "@/api";

type Piece = Schemas["RecordingPiece"];

/** What Pagefellow says over a recording's connection (`pagefellow/recordings/schemas.py`). */
export type FromHub =
  | Schemas["RecordingHave"]
  | Schemas["RecordingSpeech"]
  | Schemas["RecordingWords"]
  | Piece
  | Schemas["RecordingMade"]
  | Schemas["RecordingDictated"];

/** What's been said: the pieces up to the last pause (heard live, then done better), and the words since. */
export interface Transcript {
  pieces: Piece[];
  words: string;
}

export const NOTHING_SAID: Transcript = { pieces: [], words: "" };

/** The transcript after a message. The better version of a piece takes the place of the one heard live. */
export function heard(transcript: Transcript, message: FromHub): Transcript {
  switch (message.type) {
    case "words":
      return { ...transcript, words: message.text };
    case "piece": {
      const others = transcript.pieces.filter((piece) => piece.start !== message.start);
      const pieces = [...others, message].sort((a, b) => a.start - b.start);
      // A better piece was heard live before: the words since then stay.
      return { pieces, words: message.better ? transcript.words : "" };
    }
    case "speech":
      // Its text starts again from the last better piece: what was only heard live comes again.
      return message.state === "starting" ? { pieces: transcript.pieces.filter((piece) => piece.better), words: "" } : transcript;
    default:
      return transcript;
  }
}

/** `0:07`, `12:30`, `1:02:05`. */
export function clock(seconds: number): string {
  const whole = Math.floor(seconds);
  const [h, m, s] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60];
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** Now, as this device's clock has it, with its time zone: `2026-12-10T17:40:00+01:00`. */
export function localIso(now: Date): string {
  const offset = -now.getTimezoneOffset();
  const local = new Date(now.getTime() + offset * 60_000).toISOString().slice(0, 19);
  const two = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, "0");
  return `${local}${offset < 0 ? "-" : "+"}${two(offset / 60)}:${two(offset % 60)}`;
}

export interface Said {
  text: string;
  sure: boolean; // done better after a pause; until then it may still change
}

const NEW_PARAGRAPH = 2; // seconds of silence that start one, as on the page (`pagefellow/recordings/page.py`)

/** The transcript as running text: paragraphs, each a row of pieces. */
export function paragraphsOf({ pieces, words }: Transcript): Said[][] {
  const paragraphs: Said[][] = [];
  let ended = 0; // when the last one that had text did
  for (const { start, end, quiet, text, better } of pieces) {
    if (!text.trim()) continue;
    if (!paragraphs.length || start + quiet - ended >= NEW_PARAGRAPH) paragraphs.push([]);
    paragraphs.at(-1)!.push({ text: text.trim(), sure: better });
    ended = end;
  }
  if (words.trim()) {
    if (!paragraphs.length) paragraphs.push([]);
    paragraphs.at(-1)!.push({ text: words.trim(), sure: false });
  }
  return paragraphs;
}

/** The transcript as one run of text, as it goes in a box (a dictation): what's been said, and the words since. */
export function runningText({ pieces, words }: Transcript): string {
  return [...pieces.map((piece) => piece.text), words]
    .map((text) => text.trim())
    .filter(Boolean)
    .join(" ");
}

// Dictating: talk, and the words go into a box (a comment, a reply) as they're said, done better after each
// pause. It goes to Pagefellow as a recording does (`upload.ts`), but is kept in this tab only and never
// becomes a page: once it's all written down, nothing of it is left, here or in Pagefellow.
import { deleteRecording, type Schemas } from "@/api";
import { Microphone, microphoneProblem } from "./microphone";
import { loudness } from "./recorder";
import type { KeptRecording, Part } from "./sound-store";
import { heard, localIso, NOTHING_SAID, runningText, type Transcript } from "./transcript";
import { Upload } from "./upload";

/** A dictation under way, as its box shows it. */
export interface Dictating {
  state: "starting" | "listening" | "finishing";
  text: string; // what's been said so far, as it goes in the box
  level: number; // how loud the last moment was, 0 to 1
  connected: boolean | null; // to Pagefellow; null: not known yet
  speech: Schemas["RecordingSpeech"] | null; // how Pagefellow's writing down goes
  problem: string | null;
}

interface Events {
  changed: (now: Dictating) => void;
  /** It's all written down (or Pagefellow can't go on: `problem`): the text, as it stays. */
  done: (text: string, problem: string | null) => void;
}

const newId = () => crypto.randomUUID().replaceAll("-", "");
let busy = false; // one microphone: one dictation at a time

/** One dictation, from the button until its text is in the box. */
export class Dictation {
  private microphone: Microphone | null = null;
  private upload: Upload | null = null;
  private kept: KeptRecording = { id: newId(), started: localIso(new Date()), samples: 0 };
  private early: Part[] = []; // what was said before the way to Pagefellow was there
  private transcript: Transcript = NOTHING_SAID;
  private now: Dictating = { state: "starting", text: "", level: 0, connected: null, speech: null, problem: null };
  private over = false;

  constructor(private on: Events) {}

  private show(part: Partial<Dictating>) {
    if (this.over) return;
    this.now = { ...this.now, ...part };
    this.on.changed(this.now);
  }

  /** Fails with why it can't, in words for the person. */
  async start() {
    if (busy) throw new Error("Already dictating, in another box.");
    busy = true;
    this.show({});
    try {
      this.microphone = await Microphone.open({ sound: this.sound, lost: () => this.show({ problem: "The microphone stopped." }) });
    } catch (error) {
      this.over = true;
      busy = false;
      throw new Error(microphoneProblem(error), { cause: error });
    }
    if (this.over) return void this.microphone.close(); // the box went meanwhile
    this.upload = new Upload(
      this.kept,
      this.early,
      {
        message: (message) => {
          if (message.type === "speech") this.show({ speech: message });
          this.transcript = heard(this.transcript, message);
          this.show({ text: runningText(this.transcript) });
        },
        connected: (connected) => this.show({ connected }),
        over: () => this.finish(null),
        refused: (problem) => this.finish(`${problem}: what was said is in the box as far as it got`),
      },
      true,
    );
    this.show({ state: "listening" });
  }

  private sound = (sound: Int16Array<ArrayBuffer>) => {
    if (this.upload) this.upload.add(sound);
    else {
      this.early.push({ from: this.kept.samples, sound });
      this.kept.samples += sound.length;
    }
    this.show({ level: loudness(sound) });
  };

  /** That was it: the last words come, then `done`. */
  async stop() {
    if (this.now.state !== "listening") return;
    this.show({ state: "finishing", level: 0 });
    await this.microphone?.close();
    this.upload?.stop();
  }

  private finish(problem: string | null) {
    if (this.over) return;
    const text = runningText(this.transcript);
    this.letGo();
    this.on.done(text, problem);
  }

  /** Thrown away (its box went): nothing of it stays. */
  discard() {
    if (!this.over) this.letGo();
  }

  private letGo() {
    this.over = true;
    busy = false;
    this.upload?.close();
    void this.microphone?.close();
    // Else Pagefellow lets go of it itself, when it next tidies.
    void deleteRecording(this.kept.id).catch(() => {});
  }
}

/** The box's text with what's been said where the cursor was (`before` it, `after` it), a space between where
 * there's none; and where the cursor goes then, after it. */
export function withSaid(before: string, said: string, after: string): { text: string; cursor: number } {
  if (!said) return { text: before + after, cursor: before.length };
  const lead = before && !/\s$/.test(before) ? " " : "";
  const trail = after && !/^\s/.test(after) ? " " : "";
  const upTo = before + lead + said;
  return { text: upTo + trail + after, cursor: upTo.length };
}

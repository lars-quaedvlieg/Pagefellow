// Recording: the microphone's sound goes to this device's storage and to Pagefellow, and the words come back
// as they're said. The button, the panel (`RecorderPanel.tsx`) and the app's start (`main.tsx`) use it.
import { useSyncExternalStore } from "react";
import { deleteRecording, NotFound, type Schemas } from "@/api";
import { connection } from "@/offline/connection";
import { whileHeld } from "./lock";
import { Microphone, microphoneProblem, RATE } from "./microphone";
import { protect, sounds, type KeptRecording, type Part } from "./sound-store";
import { heard, localIso, NOTHING_SAID, type Transcript } from "./transcript";
import { Upload } from "./upload";

/** The recording in the panel. */
export interface Shown {
  id: string;
  state: "starting" | "recording" | "finishing";
  seconds: number;
  levels: number[]; // how loud the last few moments were, 0 to 1
  transcript: Transcript;
  connected: boolean | null; // to Pagefellow; null: not known yet
  speech: Schemas["RecordingSpeech"] | null; // how Pagefellow's writing down goes
  missed: number; // seconds the microphone heard nothing, since the browser had paused it
  unheard: boolean; // nothing but silence, from the start
  stalled: boolean; // the microphone gives nothing at all now, not even silence
  protected: boolean; // the browser won't clear what waits on this device
  unkept: boolean; // this device can't keep it: it's only in this tab
  problem: string | null;
}

const LEVELS = 24;
const PAUSED = 2; // seconds without anything from the microphone that make a pause (it comes every quarter)
const UNHEARD_AFTER = 6; // seconds
const FAINTEST = 0.004; // of the loudest there is: less, all along, is a muted microphone

const lockOf = (id: string) => `pagefellow-recording-${id}`;
const newId = () => crypto.randomUUID().replaceAll("-", "");

let shown: Shown | null = null;
const listeners = new Set<() => void>();
const madeListeners = new Set<(page: string, shown: boolean) => void>();

function show(next: Shown | null) {
  shown = next;
  listeners.forEach((listener) => listener());
}

/** How loud a moment of sound was, 0 to 1 as it looks right: a quiet voice shows, a loud one isn't off the scale. */
export function loudness(sound: Int16Array): number {
  let sum = 0;
  for (const sample of sound) sum += (sample / 32768) ** 2;
  const decibels = 10 * Math.log10(sum / (sound.length || 1) + 1e-10);
  return Math.min(1, Math.max(0, (decibels + 55) / 45));
}

/** One recording, from the button until it's a page. */
class Recording {
  private microphone: Microphone | null = null;
  private upload: Upload | null = null;
  private kept: KeptRecording = { id: newId(), started: localIso(new Date()), samples: 0 };
  private loudest = 0;
  private lastSound = 0; // when, in ms
  private unkept = false;
  private watching: ReturnType<typeof setInterval> | undefined;
  private over = () => {}; // lets go of its lock: another tab, or a later start, may finish it

  get id() {
    return this.kept.id;
  }

  private show(part: Partial<Shown>) {
    if (shown?.id === this.id) show({ ...shown, ...part });
  }

  async start() {
    const nothing = { seconds: 0, levels: [], transcript: NOTHING_SAID, missed: 0, unheard: false, stalled: false, problem: null };
    show({ id: this.id, state: "starting", connected: null, speech: null, protected: false, unkept: false, ...nothing });
    try {
      this.microphone = await Microphone.open({
        sound: this.sound,
        lost: () => this.show({ problem: "The microphone stopped. What was said until then is kept." }),
      });
    } catch (error) {
      show(null);
      throw new Error(microphoneProblem(error), { cause: error });
    }
    void protect().then((agreed) => this.show({ protected: agreed })); // Firefox asks the person: don't wait for it
    this.kept.started = localIso(new Date());
    this.lastSound = Date.now();
    await new Promise<void>((held) => {
      void whileHeld(lockOf(this.id), {}, () => {
        held();
        return new Promise<void>((over) => (this.over = over));
      });
    });
    await sounds.note({ ...this.kept });
    this.upload = new Upload(this.kept, this.early, {
      message: (message) => {
        if (message.type === "speech") this.show({ speech: message });
        if (shown?.id === this.id) this.show({ transcript: heard(shown.transcript, message) });
      },
      connected: (connected) => this.show({ connected }),
      over: (page, rest) => void this.finished(page, rest),
      refused: (problem) => this.show({ problem: `${problem}. It's kept on this device.` }),
      unkept: this.cantKeep,
    });
    window.addEventListener("beforeunload", this.leaving);
    this.watching = setInterval(() => {
      const stalled = Date.now() - this.lastSound > PAUSED * 1000;
      if (shown?.id === this.id && shown.stalled !== stalled) this.show({ stalled });
    }, 1000);
    this.show({ state: "recording" });
  }

  private early: Part[] = []; // what was said while it was starting

  private sound = (sound: Int16Array<ArrayBuffer>) => {
    if (this.upload) this.upload.add(sound);
    else {
      const part = { from: this.kept.samples, sound };
      this.early.push(part);
      this.kept.samples += sound.length;
      void sounds.add({ ...this.kept }, part).then((kept) => kept || this.cantKeep());
    }
    if (shown?.id !== this.id) return;
    const now = Date.now();
    const gap = (now - this.lastSound) / 1000;
    this.lastSound = now;
    for (const sample of sound) this.loudest = Math.max(this.loudest, Math.abs(sample) / 32768);
    const seconds = this.kept.samples / RATE;
    this.show({
      seconds,
      levels: [...shown.levels, loudness(sound)].slice(-LEVELS),
      missed: shown.missed + (gap > PAUSED && shown.state === "recording" ? gap : 0),
      unheard: seconds > UNHEARD_AFTER && this.loudest < FAINTEST,
    });
  };

  private leaving = (event: BeforeUnloadEvent) => event.preventDefault();

  private cantKeep = () => {
    if (!this.unkept) this.show({ unkept: true });
    this.unkept = true;
  };

  async stop() {
    this.show({ state: "finishing" });
    await this.hush();
    this.upload?.stop();
  }

  /** No more sound: the last of it has come. */
  private async hush() {
    clearInterval(this.watching);
    if (!this.unkept) window.removeEventListener("beforeunload", this.leaving); // else closing the tab loses it still
    await this.microphone?.close();
  }

  /** Its page is made (or Pagefellow lost its beginning): nothing of it stays here, but what Pagefellow doesn't have. */
  private async finished(page: string | null, rest: Part[]) {
    await this.hush(); // it may be going on still: another tab, or a day, ended it
    await letGo(this.kept, rest);
    window.removeEventListener("beforeunload", this.leaving);
    this.over();
    const wasShown = shown?.id === this.id;
    if (wasShown) show(null);
    if (page) madeListeners.forEach((listener) => listener(page, wasShown));
    void sendKept();
  }

  async discard() {
    show(null);
    this.upload?.close();
    await this.hush();
    window.removeEventListener("beforeunload", this.leaving);
    await discard(this.kept);
    this.over();
  }
}

async function letGo(recording: KeptRecording, rest: Part[]) {
  if (!rest.length) return sounds.remove(recording.id);
  const from = rest[0].from;
  const samples = rest.reduce((sum, part) => sum + part.sound.length, 0);
  const started = localIso(new Date(Date.parse(recording.started) + (from / RATE) * 1000));
  await sounds.split(recording, rest, { id: newId(), started, samples });
}

async function discard(recording: KeptRecording) {
  await sounds.note({ ...recording, discarded: true }); // Pagefellow is told later, if it can't be now
  try {
    await deleteRecording(recording.id);
  } catch (error) {
    if (!(error instanceof NotFound)) return;
  }
  await sounds.remove(recording.id);
}

/**
 * Sends the recordings that are still on this device: stopped without a connection, or cut off when the
 * tab or the browser closed. One another tab is at work on is left to it.
 */
async function sendKept(): Promise<void> {
  if (connection.get().reach !== "online") return;
  for (const { id } of await sounds.all())
    void whileHeld(lockOf(id), { ifAvailable: true }, async () => {
      const kept = (await sounds.all()).find((recording) => recording.id === id);
      if (!kept) return; // another tab just did it
      if (kept.discarded) return discard(kept);
      if (!kept.samples) return sounds.remove(id);
      const parts = await sounds.parts(id);
      await new Promise<void>((over) => {
        const upload = new Upload(kept, parts, {
          message: () => {},
          connected: () => {},
          over: (page, rest) => {
            void letGo(kept, rest).then(() => {
              over();
              if (page) madeListeners.forEach((listener) => listener(page, false));
              if (rest.length) void sendKept();
            });
          },
          refused: () => over(), // it stays here: the next start tries again
        });
        upload.stop();
      });
    });
}

/** Once, as the app starts (the person's, where Pagefellow records). */
export function startSendingKept() {
  connection.onBack(() => void sendKept());
  void sendKept();
}

let current: Recording | null = null;

export const recorder = {
  get: () => shown,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  /** Starts a recording; fails with why it can't, in words for the person. One that's being finished goes on by itself. */
  async start() {
    if (shown && shown.state !== "finishing") return;
    current = new Recording();
    await current.start();
  },
  /** That was it: Pagefellow writes down the rest, and makes its page. */
  stop: () => current?.stop(),
  /** Thrown away, here and in Pagefellow. */
  discard: () => current?.discard(),
  /** The panel closes; the recording is finished by itself. */
  hide: () => show(null),
  /** A recording has become a page: `shown`, if it was the one in the panel. */
  onMade(listener: (page: string, shown: boolean) => void) {
    madeListeners.add(listener);
    return () => void madeListeners.delete(listener);
  },
};

export const useRecorder = () => useSyncExternalStore(recorder.subscribe, recorder.get);
/** Whether its panel is open. */
export const useRecorderOpen = () => useSyncExternalStore(recorder.subscribe, () => shown !== null);
/** Whether it's recording now (for what doesn't need every moment of it). */
export const useRecording = () => useSyncExternalStore(recorder.subscribe, () => shown !== null && shown.state !== "finishing");

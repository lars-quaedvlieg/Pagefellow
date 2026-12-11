import workletUrl from "./capture-worklet.js?url&no-inline";

export const RATE = 16_000; // samples a second, as Pagefellow takes them

interface Events {
  /** The next of the sound: a quarter of a second, as it was just said. */
  sound: (sound: Int16Array<ArrayBuffer>) => void;
  /** The microphone went (unplugged, or a phone call took it), and it doesn't come back by itself. */
  lost: () => void;
}

/** Why the microphone didn't start, in words for the person. */
export function microphoneProblem(error: unknown): string {
  switch (error instanceof DOMException ? error.name : "") {
    case "NotAllowedError":
      return "Pagefellow may not use the microphone: allow it in the browser's settings for this site.";
    case "NotFoundError":
      return "There's no microphone on this device.";
    case "NotReadableError":
      return "The microphone can't be used: another app may have it.";
    default:
      return `The microphone didn't start: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/**
 * The microphone, as 16 kHz sound. A phone lets a page listen only while it's on the screen: the screen is
 * kept on, and when the page is back after all, it listens on.
 */
export class Microphone {
  private source: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;
  private screen: WakeLockSentinel | null = null;
  private ended: (() => void) | null = null;
  private closed = false;

  private constructor(
    private context: AudioContext,
    private node: AudioWorkletNode,
    private on: Events,
  ) {
    node.port.onmessage = ({ data }: MessageEvent<Int16Array<ArrayBuffer> | null>) => {
      if (data) on.sound(data);
      else this.ended?.();
    };
    document.addEventListener("visibilitychange", this.back);
  }

  /** Asks for the microphone, and listens. Fails as the browser does (`microphoneProblem`). */
  static async open(on: Events): Promise<Microphone> {
    if (!navigator.mediaDevices || !window.AudioWorkletNode) throw new Error("this browser can't record here");
    const stream = await Microphone.ask();
    const contexts: AudioContext[] = [];
    try {
      const listen = async (options?: AudioContextOptions) => {
        const context = new AudioContext(options);
        contexts.push(context);
        const source = context.createMediaStreamSource(stream);
        await context.audioWorklet.addModule(workletUrl);
        const node = new AudioWorkletNode(context, "capture", { channelCount: 1, channelCountMode: "explicit" });
        node.connect(context.destination); // silence: some browsers run only what's heard
        return { context, source, node };
      };
      // Firefox takes a microphone only at its own rate.
      const made = await listen({ sampleRate: RATE }).catch(() => listen());
      const microphone = new Microphone(made.context, made.node, on);
      microphone.connect(stream, made.source);
      microphone.back();
      for (const context of contexts) if (context !== made.context) void context.close();
      return microphone;
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop());
      for (const context of contexts) void context.close();
      throw error;
    }
  }

  private static ask = () =>
    navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, noiseSuppression: true, autoGainControl: true, echoCancellation: false },
    });

  private connect(stream: MediaStream, source: MediaStreamAudioSourceNode) {
    this.source?.disconnect();
    this.stream = stream;
    this.source = source;
    source.connect(this.node);
    stream.getAudioTracks()[0].onended = () => void this.again();
  }

  /** The browser ended it (a phone call, the screen off for long): ask again, once the page is on the screen. */
  private async again() {
    if (this.closed || document.visibilityState === "hidden") return; // `back` comes here
    try {
      const stream = await Microphone.ask();
      if (this.closed) return stream.getTracks().forEach((track) => track.stop());
      this.connect(stream, this.context.createMediaStreamSource(stream));
    } catch {
      this.on.lost();
    }
  }

  /** On the screen (again): keep it on, and listen. */
  private back = () => {
    if (this.closed || document.visibilityState === "hidden") return;
    if (this.context.state !== "running") void this.context.resume().catch(() => {});
    if (this.stream?.getAudioTracks()[0].readyState === "ended") void this.again();
    navigator.wakeLock?.request("screen").then(
      (screen) => {
        if (this.closed) void screen.release();
        else this.screen = screen;
      },
      () => {}, // not allowed (the battery is low): the panel says what's missed, if the screen goes off
    );
  };

  /** The last of the sound comes (through `sound`), and it's closed. */
  async close() {
    if (this.closed) return;
    this.closed = true;
    document.removeEventListener("visibilitychange", this.back);
    // A context that's been stopped doesn't answer: don't wait for it for long.
    const last = new Promise<void>((done) => {
      this.ended = done;
      setTimeout(done, 500);
    });
    this.node.port.postMessage("stop");
    await last;
    this.stream?.getTracks().forEach((track) => track.stop());
    void this.screen?.release().catch(() => {});
    void this.context.close().catch(() => {});
  }
}

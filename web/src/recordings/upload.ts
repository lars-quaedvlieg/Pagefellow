import type { Schemas } from "@/api";
import { sounds, type KeptRecording, type Part } from "./sound-store";
import type { FromHub } from "./transcript";
import { retryDelay } from "@/lib/retry";

const MAX_RETRY_MS = 15_000;
const ENOUGH_UNDERWAY = 1 << 20; // bytes given to the socket and not gone yet: the rest waits
const FOR_GOOD: Record<number, string> = {
  1007: "Pagefellow didn't understand the recording",
  4409: "Pagefellow's other version (dev or live) is working on this recording",
  4422: "Pagefellow didn't accept the recording",
};

interface Events {
  message: (message: FromHub) => void;
  connected: (connected: boolean) => void;
  /** Its page is made (a dictation: it's all written down), or Pagefellow can't go on with it. `rest`: the sound
   *  Pagefellow doesn't have (this device was away for so long that Pagefellow finished without it, or Pagefellow
   *  lost the beginning). */
  over: (page: string | null, rest: Part[]) => void;
  /** Pagefellow won't have it: trying again is no use. The sound stays on this device. */
  refused: (why: string) => void;
  /** This device couldn't keep the sound: until Pagefellow has it, it's only in this tab. */
  unkept?: () => void;
}

/**
 * A recording's way to Pagefellow. Sound goes in (`add`), is kept on this device, and is sent when there's a
 * connection; Pagefellow says how much it has, and that much is let go here. The connection comes back by
 * itself, and goes on from where Pagefellow is. A dictation (said into a box) is kept in the tab only: its
 * text is no use once the box is gone.
 */
export class Upload {
  private socket: WebSocket | null = null;
  private retries = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sent = 0; // the next sample to send, on this connection
  private have: number | null = null; // how much Pagefellow has, as it said on this connection
  private later: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private stopSent = false;
  private closed = false;
  private connected: boolean | null = null; // not known yet

  constructor(
    readonly recording: KeptRecording,
    private parts: Part[], // what Pagefellow doesn't have, in order
    private on: Events,
    private dictation = false,
  ) {
    window.addEventListener("online", this.now);
    document.addEventListener("visibilitychange", this.now);
    this.connect();
  }

  /** The next of the sound. */
  add(sound: Int16Array<ArrayBuffer>) {
    const part = { from: this.recording.samples, sound };
    this.recording.samples += sound.length;
    this.parts.push(part);
    if (!this.dictation) void sounds.add({ ...this.recording }, part).then((kept) => kept || this.on.unkept?.());
    this.send();
  }

  /** That was all of it. */
  stop() {
    this.stopped = true;
    this.send();
  }

  /** No more of this: it's thrown away, or a page. */
  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.later);
    window.removeEventListener("online", this.now);
    document.removeEventListener("visibilitychange", this.now);
    this.socket?.close();
  }

  private now = () => {
    if (this.socket || this.closed || document.visibilityState === "hidden") return;
    clearTimeout(this.timer);
    this.connect();
  };

  private connect() {
    const url = new URL(`/api/recordings/${this.recording.id}/live`, window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = (this.socket = new WebSocket(url));
    this.have = null;
    this.stopSent = false;
    socket.onopen = () => {
      this.tell({ type: "start", started: this.recording.started, dictation: this.dictation });
    };
    socket.onmessage = (event) => this.receive(JSON.parse(event.data as string) as FromHub);
    socket.onclose = ({ code }) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.setConnected(false);
      if (this.closed) return;
      if (FOR_GOOD[code]) {
        this.close();
        return this.on.refused(FOR_GOOD[code]);
      }
      this.timer = setTimeout(() => this.connect(), retryDelay(this.retries++, MAX_RETRY_MS));
    };
  }

  private setConnected(connected: boolean) {
    if (connected === this.connected) return;
    this.connected = connected;
    this.on.connected(connected);
  }

  private receive(message: FromHub) {
    if (message.type === "have") {
      if (this.have === null) {
        this.retries = 0;
        this.sent = message.samples;
        this.setConnected(true);
      }
      this.have = message.samples;
      const before = this.parts.length;
      this.parts = this.parts.filter(({ from, sound }) => from + sound.length > message.samples);
      if (this.parts.length < before && !this.dictation) void sounds.drop(this.recording.id, this.parts[0]?.from ?? message.samples);
      this.send();
    }
    this.on.message(message);
    if (message.type === "made" || message.type === "dictated") {
      this.close();
      this.on.over(message.type === "made" ? message.page : null, this.parts);
    }
  }

  private tell(message: Schemas["RecordingStart"] | Schemas["RecordingStop"]) {
    this.socket?.send(JSON.stringify(message));
  }

  /** What Pagefellow doesn't have yet, each part with where it goes; after the last one, that it stopped. */
  private send() {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN || this.have === null || this.closed) return;
    if (this.stopped && this.parts.length && this.parts[0].from > this.have) {
      this.close();
      return this.on.over(null, this.parts); // it's gone here, and not there either: the two don't join up
    }
    for (const { from, sound } of this.parts) {
      if (from + sound.length <= this.sent) continue;
      if (socket.bufferedAmount > ENOUGH_UNDERWAY) {
        clearTimeout(this.later);
        this.later = setTimeout(() => this.send(), 100);
        return;
      }
      const frame = new Uint8Array(4 + sound.byteLength);
      new DataView(frame.buffer).setUint32(0, from, true);
      frame.set(new Uint8Array(sound.buffer, sound.byteOffset, sound.byteLength), 4);
      socket.send(frame);
      this.sent = from + sound.length;
    }
    if (this.stopped && !this.stopSent) {
      this.stopSent = true;
      this.tell({ type: "stop", samples: this.recording.samples });
    }
  }
}

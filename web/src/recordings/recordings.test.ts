import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { loudness } from "./recorder";
import { forgetSounds, protect, sounds, type Part } from "./sound-store";
import { withSaid } from "./dictation";
import { clock, heard, localIso, NOTHING_SAID, paragraphsOf, runningText, type FromHub } from "./transcript";
import { Upload } from "./upload";

const piece = (start: number, end: number, text: string, better = false, quiet = 0): FromHub => ({
  type: "piece",
  start,
  end,
  quiet,
  text,
  better,
});
const words = (text: string): FromHub => ({ type: "words", text });
const speech = (state: "starting" | "on"): FromHub => ({ type: "speech", state, problem: null });
const after = (...messages: FromHub[]) => messages.reduce(heard, NOTHING_SAID);
const read = (...messages: FromHub[]) =>
  paragraphsOf(after(...messages)).map((paragraph) => paragraph.map(({ text, sure }) => (sure ? text : `(${text})`)).join(" "));

describe("the transcript", () => {
  test("as it goes in a box: one run of text, the words since the last pause at its end", () => {
    expect(runningText(after(piece(0, 2, "Hello world.", true), piece(2, 5, ""), piece(5, 7, "And"), words("and you")))).toBe(
      "Hello world. And and you",
    );
    expect(runningText(NOTHING_SAID)).toBe("");
  });

  test("the better version takes the place of what was heard live, and the words since stay", () => {
    expect(read(words("helo"), words("helo word"))).toEqual(["(helo word)"]);
    expect(read(words("helo word"), piece(0, 2, "helo word"))).toEqual(["(helo word)"]);
    expect(read(piece(0, 2, "helo word"), words("and"), piece(0, 2, "Hello world.", true))).toEqual(["Hello world. (and)"]);
  });

  test("a longer silence starts a paragraph, as on the page", () => {
    expect(read(piece(0, 2, "One.", true), piece(2, 4, "Two.", true, 0.5), piece(4, 9, "Three.", true, 3))).toEqual([
      "One. Two.",
      "Three.",
    ]);
    expect(read(piece(0, 2, "One.", true), piece(2, 60, "", true))).toEqual(["One."]);
  });

  test("the speech program starts again from the last better piece: what was only heard live comes again", () => {
    expect(read(piece(0, 2, "One.", true), piece(2, 4, "to"), words("three"), speech("starting"))).toEqual(["One."]);
    expect(read(piece(0, 2, "one"), words("two"), speech("on"))).toEqual(["(one) (two)"]);
  });

  test("a connection that came back says it all again, once", () => {
    const one = piece(0, 2, "One.", true);
    expect(read(one, one)).toEqual(["One."]);
  });
});

test("times as people write them", () => {
  expect([0, 7.9, 750, 3725].map(clock)).toEqual(["0:00", "0:07", "12:30", "1:02:05"]);
  expect(localIso(new Date("2026-12-10T16:40:05Z"))).toMatch(/^2026-12-1\dT\d\d:\d\d:05[+-]\d\d:\d\d$/);
  expect(Date.parse(localIso(new Date("2026-07-10T16:40:05Z")))).toBe(Date.parse("2026-07-10T16:40:05Z"));
});

test("loudness: silence is nothing, a voice is in between", () => {
  const tone = (level: number) => Int16Array.from({ length: 1600 }, (_, i) => level * 32767 * Math.sin(i / 5));
  expect(loudness(tone(0))).toBe(0);
  expect(loudness(tone(0.05))).toBeGreaterThan(0.3);
  expect(loudness(tone(0.05))).toBeLessThan(0.9);
  expect(loudness(tone(1))).toBe(1);
});

// ---- On this device, and to Pagefellow --------------------------------------------------------------------

const sound = (...samples: number[]) => Int16Array.from(samples);
const about = (samples = 0) => ({ id: "abcdefabcdef", started: "2026-12-10T16:40:00+01:00", samples });

describe("the sound on this device", () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    forgetSounds();
  });

  test("is kept in order until Pagefellow has it", async () => {
    for (const [from, part] of [sound(1, 2), sound(3, 4), sound(5)].entries())
      await sounds.add(about(from), { from: from * 2, sound: part });
    await sounds.add({ ...about(), id: "other" }, { from: 0, sound: sound(9) });
    await sounds.drop("abcdefabcdef", 2);
    expect((await sounds.parts("abcdefabcdef")).map(({ from, sound }) => [from, ...sound])).toEqual([
      [2, 3, 4],
      [4, 5],
    ]);
    await sounds.remove("abcdefabcdef");
    expect((await sounds.all()).map(({ id }) => id)).toEqual(["other"]);
    expect(await sounds.parts("abcdefabcdef")).toEqual([]);
    expect(await sounds.parts("other")).toHaveLength(1);
  });

  test("a device that can't keep it says so", async () => {
    expect(await sounds.add(about(1), { from: 0, sound: sound(1) })).toBe(true);
    const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(await sounds.add(about(2), { from: 1, sound: sound(2) })).toBe(false);
    put.mockRestore();
    expect(await sounds.parts("abcdefabcdef")).toHaveLength(1); // what it had, it has
    vi.stubGlobal("indexedDB", { open: () => { throw new DOMException("private window", "SecurityError"); } }); // prettier-ignore
    forgetSounds();
    expect(await sounds.add(about(1), { from: 0, sound: sound(1) })).toBe(false);
    vi.unstubAllGlobals();
  });

  test("the browser is asked to keep it, once it hasn't agreed yet", async () => {
    const asked = vi.fn(() => Promise.resolve(true));
    const storage = (persisted: boolean) => ({ storage: { persisted: () => Promise.resolve(persisted), persist: asked } });
    vi.stubGlobal("navigator", storage(true));
    expect(await protect()).toBe(true);
    expect(asked).not.toHaveBeenCalled();
    vi.stubGlobal("navigator", storage(false));
    expect(await protect()).toBe(true);
    expect(asked).toHaveBeenCalledOnce();
    vi.stubGlobal("navigator", {}); // a browser without it
    expect(await protect()).toBe(false);
    vi.unstubAllGlobals();
  });

  test("what Pagefellow never got becomes a recording of its own", async () => {
    await sounds.add(about(3), { from: 0, sound: sound(1, 2, 3) });
    await sounds.add(about(5), { from: 3, sound: sound(4, 5) });
    await sounds.split(about(5), [{ from: 3, sound: sound(4, 5) }], { ...about(2), id: "rest" });
    expect(await sounds.all()).toEqual([{ ...about(2), id: "rest" }]);
    expect((await sounds.parts("rest")).map(({ from, sound }) => [from, ...sound])).toEqual([[0, 4, 5]]);
  });
});

/** The browser's WebSocket, with the test as Pagefellow. */
class Socket {
  static OPEN = 1;
  static all: Socket[] = [];
  readyState = 0;
  bufferedAmount = 0;
  sent: (object | [number, ...number[]])[] = [];
  onopen = () => {};
  onmessage = (_: { data: string }) => {};
  onclose = (_: { code: number }) => {};
  constructor(readonly url: URL) {
    Socket.all.push(this);
  }
  send(data: string | Uint8Array<ArrayBuffer>) {
    if (typeof data === "string") this.sent.push(JSON.parse(data));
    else this.sent.push([new DataView(data.buffer).getUint32(0, true), ...new Int16Array(data.buffer.slice(4))]);
  }
  close() {
    this.drop(1005);
  }
  open() {
    this.readyState = 1;
    this.onopen();
  }
  say(message: FromHub) {
    this.onmessage({ data: JSON.stringify(message) });
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose({ code });
  }
}

describe("to Pagefellow", () => {
  const have = (samples: number): FromHub => ({ type: "have", samples });
  const start = { type: "start", started: "2026-12-10T16:40:00+01:00", dictation: false };
  let on: { message: FromHub[]; connected: boolean[]; over: [string | null, Part[]][]; refused: string[] };
  const upload = (parts: Part[] = [], samples = 0, dictation = false) =>
    new Upload(
      about(samples),
      parts,
      {
        message: (message) => on.message.push(message),
        connected: (connected) => on.connected.push(connected),
        over: (...over) => on.over.push(over),
        refused: (why) => on.refused.push(why),
      },
      dictation,
    );
  const socket = () => Socket.all.at(-1)!;

  beforeEach(() => {
    vi.useFakeTimers();
    Socket.all = [];
    on = { message: [], connected: [], over: [], refused: [] };
    vi.stubGlobal("window", Object.assign(new EventTarget(), { location: { href: "https://hub.example.com/notes" } }));
    vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
    vi.stubGlobal("WebSocket", Socket);
  });

  test("the sound goes as it comes, once Pagefellow said where it is; then that it stopped", () => {
    const going = upload();
    expect(socket().url.href).toBe("wss://hub.example.com/api/recordings/abcdefabcdef/live");
    going.add(sound(1, 2));
    socket().open();
    expect(socket().sent).toEqual([start]);
    socket().say(have(0));
    going.add(sound(3));
    going.stop();
    expect(socket().sent).toEqual([start, [0, 1, 2], [2, 3], { type: "stop", samples: 3 }]);
    socket().say(have(3));
    socket().say({ type: "made", page: "recordings/one" });
    expect(on.over).toEqual([["recordings/one", []]]);
    expect(Socket.all).toHaveLength(1); // and it doesn't connect again
    vi.advanceTimersByTime(60_000);
    expect(Socket.all).toHaveLength(1);
  });

  test("after a lost connection it goes on from what Pagefellow has", () => {
    const going = upload();
    socket().open();
    socket().say(have(0));
    going.add(sound(1, 2));
    going.add(sound(3, 4));
    socket().say(have(2)); // the second was underway
    socket().drop();
    going.add(sound(5));
    expect(on.connected).toEqual([true, false]);
    vi.advanceTimersByTime(1_000);
    expect(Socket.all).toHaveLength(2);
    socket().open();
    socket().say(have(2));
    expect(socket().sent).toEqual([start, [2, 3, 4], [4, 5]]);
    expect(on.connected).toEqual([true, false, true]);
  });

  test("Pagefellow finished without the end: that's handed back, not lost", () => {
    const rest = [{ from: 4, sound: sound(5, 6) }];
    const going = upload(rest, 6);
    going.stop();
    socket().open();
    socket().say(have(4));
    socket().say({ type: "made", page: "recordings/one" });
    expect(on.over).toEqual([["recordings/one", rest]]);
  });

  test("Pagefellow lost the beginning, and it's gone here too: the rest is handed back", () => {
    const rest = [{ from: 4, sound: sound(5, 6) }];
    upload(rest, 6).stop();
    socket().open();
    socket().say(have(0));
    expect(on.over).toEqual([[null, rest]]);
  });

  test("a connection that's full gets the rest a little later", () => {
    const going = upload();
    socket().open();
    socket().say(have(0));
    socket().bufferedAmount = 2 ** 21;
    going.add(sound(1));
    expect(socket().sent).toEqual([start]);
    socket().bufferedAmount = 0;
    vi.advanceTimersByTime(100);
    expect(socket().sent).toEqual([start, [0, 1]]);
  });

  test("a dictation says it is one, keeps nothing on this device, and is over once it's all written down", async () => {
    globalThis.indexedDB = new IDBFactory();
    forgetSounds();
    const going = upload([], 0, true);
    socket().open();
    socket().say(have(0));
    going.add(sound(1, 2));
    going.stop();
    expect(socket().sent).toEqual([{ ...start, dictation: true }, [0, 1, 2], { type: "stop", samples: 2 }]);
    socket().say(have(2));
    socket().say({ type: "dictated" });
    expect(on.over).toEqual([[null, []]]);
    vi.useRealTimers();
    expect(await sounds.all()).toEqual([]);
  });

  test("Pagefellow won't have it: no use trying again", () => {
    upload();
    socket().open();
    socket().drop(4409);
    vi.advanceTimersByTime(60_000);
    expect(on.refused).toHaveLength(1);
    expect(Socket.all).toHaveLength(1);
  });
});

// ---- The microphone's sound, in the rate Pagefellow takes ---------------------------------------------------

describe("the microphone's sound", () => {
  /** A second of a tone, as it comes out of the worklet when the microphone is at `rate`. */
  async function captured(rate: number, tone: number) {
    type Worklet = { process: (inputs: Float32Array[][]) => boolean; port: { onmessage: () => void } };
    let Made: (new () => Worklet) | undefined;
    const out: number[] = [];
    vi.stubGlobal("sampleRate", rate);
    vi.stubGlobal(
      "AudioWorkletProcessor",
      class {
        port = { postMessage: (part: Int16Array | null) => part && out.push(...part), onmessage: () => {} };
      },
    );
    vi.stubGlobal("registerProcessor", (_: string, processor: new () => Worklet) => (Made = processor));
    vi.resetModules();
    // @ts-expect-error the audio thread's own file, plain JavaScript
    await import("./capture-worklet.js");
    const capture = new Made!();
    const samples = Float32Array.from({ length: rate }, (_, i) => 0.5 * Math.sin((2 * Math.PI * tone * i) / rate));
    for (let i = 0; i + 128 <= rate; i += 128) capture.process([[samples.slice(i, i + 128)]]);
    capture.port.onmessage();
    expect(capture.process([[samples.slice(0, 128)]])).toBe(false);
    return out;
  }
  const level = (samples: number[]) =>
    Math.sqrt(samples.slice(1000, -1000).reduce((sum, s) => sum + (s / 32767) ** 2, 0) / (samples.length - 2000));

  test.each([16_000, 44_100, 48_000])("at %i Hz: a second is a second, and as loud as it was", async (rate) => {
    const out = await captured(rate, 440);
    expect(Math.abs(out.length - 16_000)).toBeLessThan(150);
    expect(level(out)).toBeCloseTo(0.5 / Math.SQRT2, 2);
  });

  test("what 16 kHz can't hold is gone, rather than a tone that was never there", async () => {
    expect(level(await captured(48_000, 11_000))).toBeLessThan(0.002);
  });
});

describe("dictating into a box", () => {
  test("what's said goes where the cursor was, a space between where there's none; the cursor after it", () => {
    expect(withSaid("", "Hello.", "")).toEqual({ text: "Hello.", cursor: 6 });
    expect(withSaid("Look:", "Hello.", "")).toEqual({ text: "Look: Hello.", cursor: 12 });
    expect(withSaid("@agent ", "Look it up.", "")).toEqual({ text: "@agent Look it up.", cursor: 18 });
    expect(withSaid("One", "two", "three")).toEqual({ text: "One two three", cursor: 7 });
    expect(withSaid("One\n", "two", " three")).toEqual({ text: "One\ntwo three", cursor: 7 });
    expect(withSaid("One ", "", "three")).toEqual({ text: "One three", cursor: 4 }); // nothing said yet: the box as it was
  });
});

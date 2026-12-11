// The sound of a recording on this device, from the microphone until Pagefellow has it: so a lost
// connection, a closed tab or a flat battery loses nothing. In an IndexedDB of its own. Where there's
// none (a private window) or no room, the sound is only in the tab's memory, and the panel says so.
import type { DBSchema } from "idb";
import { SHORT_NAME } from "@/brand";
import { forgivingDatabase } from "@/offline/database";

export interface KeptRecording {
  id: string;
  started: string; // ISO 8601, with this device's time zone
  samples: number; // how long it is so far
  discarded?: boolean; // thrown away, and Pagefellow doesn't know yet
}

export interface Part {
  from: number; // its first sample, in the recording
  sound: Int16Array<ArrayBuffer>;
}

interface Sounds extends DBSchema {
  recordings: { key: string; value: KeptRecording };
  sound: { key: [string, number]; value: Int16Array<ArrayBuffer> }; // [recording, first sample]
}

const { run, forget } = forgivingDatabase<Sounds>(`${SHORT_NAME}-recordings`, 1, (db) => {
  db.createObjectStore("recordings", { keyPath: "id" });
  db.createObjectStore("sound");
});

/**
 * Asks the browser not to clear what Pagefellow keeps here when the device is nearly full: otherwise it may,
 * a recording that still waits too. Whether it agreed. Chrome and Safari decide by themselves (more likely
 * yes for an installed app), and may say otherwise the next time; Firefox asks the person.
 */
export async function protect(): Promise<boolean> {
  try {
    return (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch {
    return false; // a browser without it
  }
}

const partsOf = (id: string, before = Infinity) => IDBKeyRange.bound([id, 0], [id, before], false, true);

export const sounds = {
  /** A recording starts; or what's known of it changes. */
  note: (recording: KeptRecording) => run(async (db) => void (await db.put("recordings", recording)), undefined),
  /** The next of its sound; and so how long it is. False: this device can't keep it (it's full, or a private window). */
  add: (recording: KeptRecording, part: Part) =>
    run(async (db) => {
      const change = db.transaction(["recordings", "sound"], "readwrite");
      void change.objectStore("sound").put(part.sound, [recording.id, part.from]);
      void change.objectStore("recordings").put(recording);
      await change.done;
      return true;
    }, false),
  /** Pagefellow has what comes before sample `before`. */
  drop: (id: string, before: number) => run((db) => db.delete("sound", partsOf(id, before)), undefined),
  remove: (id: string) =>
    run(async (db) => {
      await db.delete("sound", partsOf(id));
      await db.delete("recordings", id);
    }, undefined),
  /** What's left of one, as a recording of its own: `into`. */
  split: (recording: KeptRecording, rest: Part[], into: KeptRecording) =>
    run(async (db) => {
      const change = db.transaction(["recordings", "sound"], "readwrite");
      void change.objectStore("recordings").put(into);
      for (const { from, sound } of rest) void change.objectStore("sound").put(sound, [into.id, from - rest[0].from]);
      void change.objectStore("sound").delete(partsOf(recording.id));
      void change.objectStore("recordings").delete(recording.id);
      await change.done;
    }, undefined),
  all: () => run((db) => db.getAll("recordings"), [] as KeptRecording[]),
  parts: (id: string) =>
    run(async (db) => {
      const keys = await db.getAllKeys("sound", partsOf(id));
      const found = await db.getAll("sound", partsOf(id));
      return keys.map(([, from], i) => ({ from, sound: found[i] }));
    }, [] as Part[]),
};

/** For tests: forget the open database (after fake-indexeddb is reset). */
export const forgetSounds = forget;

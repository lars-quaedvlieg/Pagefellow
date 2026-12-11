// Sounds from another recorder: shared to Pagefellow from a phone (`src/offline/share-target.js` takes them), or
// chosen here. Each waits in a cache on this device, goes to Pagefellow in parts, and is let go once its page
// is there. `SharedFiles.tsx` shows how it goes.
import { deleteRecording, getRecording, NotFound, Offline, problemOf, Refused, sendSoundFile } from "@/api";
import { SHORT_NAME } from "@/brand";
import { whileHeld } from "./lock";
import { localIso } from "./transcript";

const CACHE = `${SHORT_NAME}-shared`; // as in share-target.js
const PART = 4 << 20; // bytes
const ASK_AGAIN_MS = 2_000;

export interface SharedFile {
  id: string; // the recording it becomes
  name: string;
  state:
    | { is: "sending"; part: number } // how much of it Pagefellow has, 0 to 1
    | { is: "reading" } // Pagefellow has it
    | { is: "waiting" } // for a connection
    | { is: "made"; page: string; textFollows: boolean }
    | { is: "refused"; why: string };
}

type Told = (file: SharedFile) => void;

const addressOf = (id: string) => `/.share/${id}`;
const letGo = async (id: string) => void (await (await caches.open(CACHE)).delete(addressOf(id)));

async function all() {
  if (!("caches" in window)) return [];
  const cache = await caches.open(CACHE);
  const found = await Promise.all(
    (await cache.keys()).map(async (request) => {
      const kept = await cache.match(request);
      if (!kept) return []; // another tab just finished it
      const id = new URL(request.url).pathname.split("/").pop()!;
      const name = decodeURIComponent(kept.headers.get("X-Name") ?? "Recording");
      return { id, name, started: localIso(new Date(Number(kept.headers.get("X-Made")) || Date.now())), sound: await kept.blob() };
    }),
  );
  return found.flat();
}

/** Keeps files the person chose, as the service worker does with shared ones. */
export async function keepFiles(files: File[]) {
  try {
    const cache = await caches.open(CACHE);
    for (const file of files) {
      const headers = { "X-Name": encodeURIComponent(file.name), "X-Made": String(file.lastModified) };
      await cache.put(addressOf(crypto.randomUUID().replaceAll("-", "")), new Response(file, { headers }));
    }
  } catch (error) {
    throw new Error("This device has no room to keep that file while it's sent", { cause: error });
  }
}

const cancelled = new Set<string>();

/** Not that one after all: it goes, here and at Pagefellow. */
export async function cancelFile(id: string) {
  cancelled.add(id);
  await letGo(id);
  await deleteRecording(id).catch(() => {}); // it never came there, or Pagefellow clears it away itself after a day
}

/** Sends what waits on this device, and tells how each goes. One tab at a time: the next finds what's left. */
export const sendFiles = (tell: Told) =>
  whileHeld("pagefellow-shared-files", {}, async () => {
    const files = await all();
    const sent = [];
    for (const file of files) if (await attempt(file, tell, () => send(file, tell))) sent.push(file); // all of them first: the app may be closed any moment
    for (const file of sent) await attempt(file, tell, () => followed(file, tell));
  });

/** Says of what waits here that it can't go to Pagefellow, and lets it go. */
export const refuseFiles = (tell: Told, why: string) =>
  whileHeld("pagefellow-shared-files", {}, async () => {
    for (const { id, name } of await all()) {
      await letGo(id);
      tell({ id, name, state: { is: "refused", why } });
    }
  });

type Kept = Awaited<ReturnType<typeof all>>[number];

/** Whether that worked. Without a connection the file stays, for the next time; anything else is the end of it here. */
async function attempt({ id, name }: Kept, tell: Told, work: () => Promise<void>): Promise<boolean> {
  try {
    await work();
    if (!cancelled.has(id)) return true;
    await deleteRecording(id).catch(() => {}); // what was still on its way there as it was cancelled
    return false;
  } catch (error) {
    if (cancelled.has(id)) return false;
    if (error instanceof Offline) {
      tell({ id, name, state: { is: "waiting" } });
      return false;
    }
    await letGo(id);
    if (!(error instanceof NotFound)) tell({ id, name, state: { is: "refused", why: problemOf(error) } }); // else: deleted meanwhile
    return false;
  }
}

async function send({ id, name, started, sound }: Kept, tell: Told) {
  if (!sound.size) throw new Refused("It's an empty file.");
  tell({ id, name, state: { is: "sending", part: 0 } });
  let { have } = await sendSoundFile(id, started, sound.size, 0, new Blob()); // some of it may be there
  while (have < sound.size && !cancelled.has(id)) {
    tell({ id, name, state: { is: "sending", part: have / sound.size } });
    ({ have } = await sendSoundFile(id, started, sound.size, have, sound.slice(have, have + PART)));
  }
  if (!cancelled.has(id)) tell({ id, name, state: { is: "reading" } });
}

/** Until it has a page, or Pagefellow says why not. */
async function followed({ id, name }: Kept, tell: Told) {
  while (!cancelled.has(id)) {
    const { page, heard, problem } = await getRecording(id);
    if (page !== null) {
      await letGo(id);
      return tell({ id, name, state: { is: "made", page, textFollows: heard !== null } });
    }
    if (problem !== null) {
      await cancelFile(id);
      return tell({ id, name, state: { is: "refused", why: problem } });
    }
    await new Promise((done) => setTimeout(done, ASK_AGAIN_MS));
  }
}

import { toast } from "sonner";
import {
  EditConflict,
  fromHub,
  getInfo,
  getOfflineIndex,
  getRecent,
  getSources,
  getStarred,
  getTree,
  listConnectors,
  NotFound,
  Offline,
  problemOf,
  Refused,
  send,
  SignedOut,
  type OfflineIndex,
  type Page,
} from "@/api";
import { SHORT_NAME } from "@/brand";
import { hubChanges } from "@/changes";
import { rebaseText } from "@/editor/sync";
import { connection } from "./connection";
import { Drafts } from "./drafts";
import { kept, offline, type Draft } from "./store";

/** The service worker's cache of files in pages (`vite.config.ts`): what's put here, it serves offline. */
const FILES_CACHE = `${SHORT_NAME}-files`;

const PROBE_MS = 20_000; // offline: how often to see whether Pagefellow can be reached again
const EVERY_MS = 10 * 60_000; // online: catch up this often anyway (besides on changes)
const SOON_MS = 4_000; // after Pagefellow says something changed
const FIRST_MS = 5_000; // after the app starts: the page it opened comes first
const BATCH = 50; // pages (and pages' comments) fetched in one request

let running: Promise<void> | null = null;
let again = false;

/**
 * Catches up with Pagefellow: sends what was kept offline (comments, then edits), then fetches what
 * changed — pages, comments, the tree, files in pages — so the device has it all next time it's
 * offline. One at a time; asked again while running, it runs once more after.
 */
export function refresh(): Promise<void> {
  if (!offline.enabled) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        again = false;
        await oneTabAtATime(catchUp);
      } while (again);
    } finally {
      running = null;
      connection.set({ syncing: false });
      await recount();
    }
  })();
  return running;
}

let soon: ReturnType<typeof setTimeout> | undefined;
/** Pagefellow said something changed: catch up in a moment (changes come in bursts). */
export function refreshSoon() {
  clearTimeout(soon);
  soon = setTimeout(() => void refresh(), SOON_MS);
}

/** Several tabs of Pagefellow catch up one after the other, not all at once (each finds little left to do). */
function oneTabAtATime(work: () => Promise<void>): Promise<void> {
  if (!navigator.locks) return work();
  return navigator.locks.request("pagefellow-sync", work);
}

async function catchUp() {
  let index: OfflineIndex;
  try {
    index = await getOfflineIndex();
  } catch (error) {
    if (error instanceof Offline) return; // nothing to do until it's back (`connection.onBack`)
    throw error;
  }
  connection.set({ syncing: true });
  try {
    const sent = (await sendQueued()) + (await sendDrafts());
    await fetchChanged(index);
    await Promise.all([getTree(), getStarred(), getRecent(), listConnectors(), getInfo(), getSources()].map((p) => p.catch(() => {})));
    const files = await keepFiles(index.files);
    const synced = { at: new Date().toISOString(), kept: { pages: Object.keys(index.pages).length, files } };
    connection.set({ synced: synced.at, kept: synced.kept });
    void kept.putMeta("synced", synced);
    if (sent > 0) hubChanges.tell(); // what was kept here is on Pagefellow now: show Pagefellow's
  } catch (error) {
    if (!(error instanceof Offline)) console.warn("Catching up with Pagefellow:", error);
  }
}

/** Comments written offline, in the order they were written; how many. */
async function sendQueued(): Promise<number> {
  const queued = await kept.queued();
  for (const [key, op] of queued) {
    try {
      await send(op);
    } catch (error) {
      if (error instanceof Offline) throw error; // stop: the rest waits
      toast.error(`A comment written offline couldn't be posted: ${problemOf(error)}`);
    }
    await kept.unqueue(key);
  }
  return queued.length;
}

/** Edits made offline to pages not open in an editor (an open one saves its own); how many. */
async function sendDrafts(): Promise<number> {
  const waiting = Drafts.all().filter((draft) => !Drafts.isEditing(draft.path));
  for (const draft of waiting) await sendDraft(draft);
  return waiting.length;
}

/**
 * One page's edits: merged onto the page as Pagefellow has it now, as the editor merges (so edits
 * made meanwhile, by agents or on another device, stay). A page made offline is made; one deleted
 * meanwhile is made again (the edits are kept, not lost); one moved is saved where it went.
 */
async function sendDraft(draft: Draft) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let current: Page | null = null;
    try {
      current = await fromHub.page(draft.path);
    } catch (error) {
      if (!(error instanceof NotFound)) throw error;
    }
    try {
      let saved: Page;
      if (current === null) saved = await fromHub.make(draft.path, draft.content);
      else {
        const merged = rebaseText(draft.base.content, draft.content, current.content);
        saved = merged === current.content ? current : await fromHub.save(current.path, merged, current.version);
      }
      Drafts.remove(draft.path);
      void kept.putPage(saved);
      return;
    } catch (error) {
      if (error instanceof EditConflict || (error instanceof Refused && current === null)) continue; // changed meanwhile: again
      throw error;
    }
  }
}

/** Pages and comments that changed since this device last had them: fetched a batch at a time. */
async function fetchChanged(index: OfflineIndex) {
  const have = await kept.versions();
  const pages = Object.entries(index.pages).flatMap(([path, version]) => (have[path] === version ? [] : [path]));
  const hashes = await kept.commentHashes();
  const comments = Object.entries(index.comments).flatMap(([page, hash]) => (hashes[page] === hash ? [] : [page]));
  for (let at = 0; at < Math.max(pages.length, comments.length); at += BATCH) {
    const got = await fromHub.many(pages.slice(at, at + BATCH), comments.slice(at, at + BATCH));
    for (const page of got.pages) await kept.putPage(page);
    for (const [page, threads] of Object.entries(got.comments)) await kept.putThreads(page, threads, index.comments[page] ?? null);
  }
  for (const path of Object.keys(have)) if (!(path in index.pages)) await kept.deletePage(path);
  for (const page of Object.keys(hashes)) if (!(page in index.comments)) await kept.deleteThreads(page);
}

/** Every file a page shows, in the service worker's cache (it serves them from there); none that no page shows. */
async function keepFiles(files: string[]): Promise<number> {
  if (!("caches" in window) || !(await navigator.serviceWorker?.getRegistration())) return 0; // no worker: nothing would serve them
  const cache = await caches.open(FILES_CACHE);
  const wanted = new Set(files);
  for (const request of await cache.keys()) if (!wanted.has(new URL(request.url).pathname)) await cache.delete(request);
  let count = 0;
  await inTurn(files, 3, async (url) => {
    if (await cache.match(url)) return void count++;
    let response: Response;
    try {
      response = await fetch(url, { redirect: "manual" });
    } catch {
      throw new Offline();
    }
    if (response.type === "opaqueredirect") throw new SignedOut();
    if (response.ok) {
      await cache.put(url, response);
      count++;
    }
  });
  return count;
}

/** `work` on each item, `at` a time. */
async function inTurn<T>(items: readonly T[], at: number, work: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(at, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
    }),
  );
}

async function recount() {
  connection.set({ waiting: Drafts.size + (await kept.queuedCount()) });
}

/** Starts keeping the device in step with Pagefellow (the person's app, once it knows who's using it). */
export async function startSyncing() {
  const synced = await kept.meta<{ at: string; kept: { pages: number; files: number } }>("synced");
  if (synced) connection.set({ synced: synced.at, kept: synced.kept });
  connection.onBack(() => void refresh());
  Drafts.subscribe(() => void recount());
  window.addEventListener("online", () => void getInfo().catch(() => {})); // a request tells whether it's really back
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refresh();
  });
  setInterval(() => {
    if (connection.get().reach !== "online") void getInfo().catch(() => {});
  }, PROBE_MS);
  setInterval(() => void refresh(), EVERY_MS);
  await recount();
  setTimeout(() => void refresh(), FIRST_MS);
}

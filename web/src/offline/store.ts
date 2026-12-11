// What this device keeps of Pagefellow, so it works without a connection: the pages (as Pagefellow last
// gave them: the base offline edits start from), their comments, the tree and the rest of what the
// app shows, live blocks' last data, edits not yet saved (drafts) and comments not yet sent (the
// outbox). In IndexedDB, through `idb`. Only for the person (`offline.enabled`): a guest's browser
// keeps nothing.
//
// Every call is forgiving: where IndexedDB isn't there (a private window, storage cleared), reads
// find nothing and writes do nothing — the app works as it did before, online only.
import type { DBSchema } from "idb";
import type { AgentChoice, Page, Schemas, Thread } from "@/api";
import { SHORT_NAME } from "@/brand";
import { forgivingDatabase } from "./database";

type LiveUpdate = Schemas["LiveUpdate"];

/** An edit not yet saved to Pagefellow: the version it started from (its base), and the text now. */
export interface Draft {
  path: string;
  base: { content: string; version: string };
  content: string;
  create?: boolean; // a page made offline: Pagefellow doesn't have it yet
  at: string;
}

/** A comment written offline, sent when the connection is back (in order). Ids are chosen here, so sending it twice posts it once. */
export type Op =
  | {
      kind: "start";
      page: string;
      body: string;
      anchor: Schemas["Anchor"] | null;
      id: string;
      comment: string;
      agent?: AgentChoice | null;
      origin?: Schemas["AnswerRef"] | null; // the agent's answer in another thread it goes on from
    }
  | { kind: "reply"; page: string; thread: string; body: string; id: string; agent?: AgentChoice | null; parent?: string | null }
  | { kind: "resolve"; page: string; thread: string; resolved: boolean };

interface Kept extends DBSchema {
  pages: { key: string; value: Page };
  comments: { key: string; value: { page: string; threads: Thread[]; hash: string | null } };
  drafts: { key: string; value: Draft };
  outbox: { key: number; value: Op };
  meta: { key: string; value: unknown };
  panels: { key: string; value: LiveUpdate };
}

const { run, forget } = forgivingDatabase<Kept>(SHORT_NAME, 1, (db) => {
  db.createObjectStore("pages", { keyPath: "path" });
  db.createObjectStore("comments", { keyPath: "page" });
  db.createObjectStore("drafts", { keyPath: "path" });
  db.createObjectStore("outbox", { autoIncrement: true });
  db.createObjectStore("meta");
  db.createObjectStore("panels");
});

/** Whether this device keeps Pagefellow (the person's, not a guest's): set once the app knows who's using it. */
export const offline = {
  enabled: false,
};

/** Addresses a page may be asked for by: its own, without a trailing slash, and its folder's index. */
const candidates = (path: string) => {
  const bare = path.replace(/\/+$/, "");
  return [path, bare, `${bare}/index`, bare === "" ? "index" : null].filter((p): p is string => p !== null);
};

export const kept = {
  // ---- Pages -----------------------------------------------------------------------------------
  page: (path: string) =>
    run(async (db) => {
      for (const candidate of candidates(path)) {
        const page = await db.get("pages", candidate);
        if (page) return page;
      }
      return undefined;
    }, undefined),
  putPage: (page: Page) => run((db) => db.put("pages", page), undefined),
  deletePage: (path: string) => run((db) => db.delete("pages", path), undefined),
  pages: () => run((db) => db.getAll("pages"), [] as Page[]),
  versions: () =>
    run(
      async (db) => Object.fromEntries((await db.getAll("pages")).map((page) => [page.path, page.version])),
      {} as Record<string, string>,
    ),

  // ---- Comments --------------------------------------------------------------------------------
  threads: (page: string) => run(async (db) => (await db.get("comments", page))?.threads, undefined),
  putThreads: (page: string, threads: Thread[], hash: string | null = null) =>
    run((db) => db.put("comments", { page, threads, hash }), undefined),
  deleteThreads: (page: string) => run((db) => db.delete("comments", page), undefined),
  commentHashes: () =>
    run(async (db) => Object.fromEntries((await db.getAll("comments")).map((c) => [c.page, c.hash])), {} as Record<string, string | null>),

  // ---- The rest the app shows (the tree, who's using it, starred and recent, connectors) ----------
  meta: <T>(key: string) => run(async (db) => (await db.get("meta", key)) as T | undefined, undefined),
  putMeta: (key: string, value: unknown) => run((db) => db.put("meta", value, key), undefined),

  // ---- Live blocks' last data --------------------------------------------------------------------
  panel: (block: string) => run((db) => db.get("panels", block), undefined),
  putPanel: (block: string, update: LiveUpdate) => run((db) => db.put("panels", update, block), undefined),

  // ---- Edits and comments waiting for the connection ---------------------------------------------
  drafts: () => run((db) => db.getAll("drafts"), [] as Draft[]),
  putDraft: (draft: Draft) => run((db) => db.put("drafts", draft), undefined),
  deleteDraft: (path: string) => run((db) => db.delete("drafts", path), undefined),
  queue: (op: Op) => run((db) => db.add("outbox", op), undefined),
  queued: () =>
    run(
      async (db) => {
        const keys = await db.getAllKeys("outbox");
        const ops = await db.getAll("outbox");
        return keys.map((key, i) => [key, ops[i]] as const);
      },
      [] as (readonly [number, Op])[],
    ),
  unqueue: (key: number) => run((db) => db.delete("outbox", key), undefined),
  queuedCount: () => run((db) => db.count("outbox"), 0),
};

/** For tests: forget the open database (after fake-indexeddb is reset). */
export const forgetDatabase = forget;

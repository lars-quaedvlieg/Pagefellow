// Types come from the backend's OpenAPI schema (`npm run gen:api` → api.gen.ts),
// so they can't drift from the Python models.
//
// Offline (the person's app, `offline/`): what Pagefellow gives is kept on the device as it arrives,
// reads fall back to it when Pagefellow can't be reached, and comments and new pages are kept to be
// sent later. Page edits are kept by the editor (`editor/sync.ts` + `offline/drafts.ts`).
import type { components } from "./api.gen";
import { connection } from "./offline/connection";
import { Drafts, titleIn } from "./offline/drafts";
import { searchIn } from "./offline/search";
import { kept, offline, type Draft, type Op } from "./offline/store";

export type Schemas = components["schemas"];

export type Info = Schemas["Info"];
export type Page = Schemas["Page"];
export type PageLink = Schemas["PageLink"];
export type Folder = Schemas["Folder"];
export type SearchHit = Schemas["SearchHit"];
export type ConnectorInfo = Schemas["ConnectorInfo"];
export type Thread = Schemas["Thread"];
export type ThreadOrigin = Schemas["ThreadOrigin"];
export type Continuation = Schemas["Continuation"];
export type Comment = Schemas["Comment"];
export type AgentRun = Schemas["AgentRun"];
// What an @agent ask runs with: model and effort, and which of the person's MCP servers (only to read with, if it says so).
export type AgentChoice = Omit<Schemas["AgentChoice"], "read_only"> & { read_only?: boolean };
export type AgentSettings = Schemas["AgentSettings"];
export type AgentAsk = Schemas["AgentAsk"]; // an ask that moved on, as it is now, and where it is
export type Trashed = Schemas["Trashed"]; // a deleted page in the trash, where it waits a week
export type ScheduledTask = Schemas["ScheduledTask"]; // an ask of @agent that comes by itself, once or again and again
export type ScheduledTaskChange = Schemas["ScheduledTaskChange"];
export type InboxThread = Omit<Schemas["InboxThread"], "thread"> & { thread: Thread }; // in the person's inbox: with its page, and when they read it
export type RunAction = "approve" | "decline" | "stop" | "retry" | "resume" | "fresh";
export type Me = Schemas["Me"];
export type GuestAccess = Schemas["GuestAccess"];
export type Shared = Schemas["Shared"];
export type ShareChange = Schemas["ShareChange"];
export type ConnectorProblem = Schemas["ConnectorProblem"];
export type LinkTitle = Schemas["LinkTitle"];
export type Panel = Schemas["Panel"];
export type View = Panel["views"][number];
export type Status = NonNullable<Schemas["Note"]["status"]>;
export type Cell = Schemas["Table"]["rows"][number][string];

export class NotFound extends Error {}

/** A save started from an old version: the page changed meanwhile. Here it is now. */
export class EditConflict extends Error {
  constructor(public current: Page) {
    super(`${current.path} changed meanwhile`);
  }
}

/** Pagefellow refused, saying why (a name already taken, a path it can't use, …). */
export class Refused extends Error {}

/** Pagefellow can't be reached (no network, or its computer is off): what this device keeps is used instead. */
export class Offline extends Error {
  constructor(message = "You're offline: that needs a connection.") {
    super(message);
  }
}

/** Pagefellow's sign-in wants the person to sign in again: nothing reaches Pagefellow until then. */
export class SignedOut extends Offline {
  constructor() {
    super("Signed out of Pagefellow: sign in again to sync.");
  }
}

/** What to tell the person when Pagefellow said no (a name taken, an address it can't use) or failed. */
export const problemOf = (error: unknown) =>
  error instanceof Refused || error instanceof Offline ? error.message : `That didn't work (${String(error)}).`;

const isJson = (response: Response) => response.headers.get("content-type")?.includes("json") ?? false;

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    // Not following redirects: the only one an API call gets is the sign-in's, to its sign-in page.
    response = await fetch(url, { redirect: "manual", ...init });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    connection.lost("offline");
    throw new Offline();
  }
  if (response.type === "opaqueredirect" || ((response.status === 401 || response.status === 403) && !isJson(response))) {
    connection.lost("signed-out");
    throw new SignedOut();
  }
  if (response.status >= 500 && !isJson(response)) {
    connection.lost("offline"); // a proxy's error page, not Pagefellow's (it answers in JSON): Pagefellow, or the way to it, is down
    throw new Offline("Pagefellow isn't answering (its computer may be off): that needs it.");
  }
  connection.reached();
  if (response.ok) return (response.status === 204 ? undefined : response.json()) as Promise<T>;
  if (response.status === 404) throw new NotFound(url);
  const detail = (await response.json().catch(() => null))?.detail;
  if (response.status === 409 && detail?.version) throw new EditConflict(detail as Page);
  if (typeof detail === "string") throw new Refused(detail);
  throw new Error(`${url}: ${response.status}`);
}

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const pageUrl = (path: string) => `/api/pages/${encodePath(path)}`;
const json = (method: string, body: unknown, init?: RequestInit): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
  ...init,
});

/** How long to wait for Pagefellow before showing what the device kept: it answers in well under a second. Not at
 * all once a request found it can't be reached: the answer still counts if it comes. */
export const PATIENCE_MS = 5_000;
const LATE = Symbol("late");

/**
 * Pagefellow's `answer`; or, if Pagefellow can't be reached, what the device `kept` (if it has some). Can't
 * be reached includes not answering: a connection that's up but leads nowhere (Wi-Fi whose internet is down)
 * neither answers nor fails, for minutes. So after `PATIENCE_MS` without an answer the device's copy, and
 * Pagefellow counts as offline until a request gets through (this one, or the probe: `offline/sync.ts`).
 */
async function answerOrKept<T>(answer: Promise<T>, kept: () => Promise<T | undefined>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const patience = connection.get().reach === "online" ? PATIENCE_MS : 0;
  const late = new Promise<typeof LATE>((resolve) => (timer = setTimeout(() => resolve(LATE), patience)));
  try {
    const first = await Promise.race([answer, late]);
    if (first !== LATE) return first;
  } catch (error) {
    if (!(error instanceof Offline)) throw error;
    const value = await kept();
    if (value === undefined) throw error;
    return value;
  } finally {
    clearTimeout(timer);
  }
  const value = await kept();
  if (value === undefined) return answer; // nothing to show meanwhile: wait for it
  answer.catch(() => {}); // what it brings is still kept on the device, but nobody waits for it
  connection.lost("offline");
  return value;
}

/**
 * From Pagefellow, kept on this device as it arrives; when Pagefellow can't be reached, what the device
 * kept (if it has it). Only for the person (`offline.enabled`).
 */
async function keptOr<T>(load: () => Promise<T>, keep: (value: T) => unknown, fallback: () => Promise<T | undefined>): Promise<T> {
  if (!offline.enabled) return load();
  const answer = load().then((value) => {
    void keep(value);
    return value;
  });
  return answerOrKept(answer, fallback);
}

const metaOr = <T>(key: string, load: () => Promise<T>) =>
  keptOr(
    load,
    (value) => kept.putMeta(key, value),
    () => kept.meta<T>(key),
  );

export const getInfo = () => metaOr("info", () => request<Info>("/api/info"));

/** A web page's title, which Pagefellow loads: for a URL pasted into a page. */
export const getLinkTitle = (url: string) => request<LinkTitle>(`/api/link-title?url=${encodeURIComponent(url)}`);

/** The page tree; offline, as kept, with the pages made offline in it. */
export const getTree = () =>
  keptOr(
    () => request<Folder>("/api/tree"),
    (tree) => kept.putMeta("tree", tree),
    async () => {
      const tree = await kept.meta<Folder>("tree");
      return tree && Drafts.all().reduce((shown, draft) => (draft.create ? withPage(shown, draft) : shown), tree);
    },
  );

/** A page made offline, in the tree where its address puts it (at the top if its folder isn't there). */
function withPage(tree: Folder, draft: Draft): Folder {
  const link: PageLink = { path: draft.path, title: titleIn(draft.content), locked: false, icon: null };
  const folder = draft.path.split("/").slice(0, -1).join("/");
  const insert = (at: Folder): Folder | null => {
    if (at.path === folder) return at.pages.some((p) => p.path === draft.path) ? at : { ...at, pages: [...at.pages, link] };
    for (const [i, child] of at.folders.entries()) {
      const changed = folder.startsWith(`${child.path}/`) || folder === child.path ? insert(child) : null;
      if (changed) return { ...at, folders: at.folders.map((f, j) => (j === i ? changed : f)) };
    }
    return null;
  };
  return insert(tree) ?? (tree.pages.some((p) => p.path === draft.path) ? tree : { ...tree, pages: [...tree.pages, link] });
}

/** A page made offline, as Pagefellow would have it before its first save: empty (its text is the draft's). */
const draftBase = (draft: Draft): Page => ({
  path: draft.path,
  title: titleIn(draft.content),
  content: draft.base.content,
  version: draft.base.version,
  locked: false,
  icon: null,
});

export const getPage = async (path: string): Promise<Page> => {
  const answer = request<Page>(pageUrl(path)).then((page) => {
    if (offline.enabled) void kept.putPage(page);
    return page;
  });
  if (!offline.enabled) return answer;
  const madeHere = () => {
    const draft = Drafts.get(path);
    return draft?.create ? draftBase(draft) : undefined; // made offline, not sent yet
  };
  try {
    return await answerOrKept(answer, async () => (await kept.page(path)) ?? madeHere());
  } catch (error) {
    const made = madeHere();
    if (error instanceof NotFound && made) return made;
    if (!(error instanceof Offline)) throw error;
    throw new Offline("This page isn't on this device: it wasn't kept before the connection went.");
  }
};

/** Saves a page's new content; `base` is the version the edit started from (else `EditConflict`). A page made offline is made now. */
export const savePage = async (path: string, content: string, base: string, init?: RequestInit): Promise<Page> => {
  const draft = offline.enabled ? Drafts.get(path) : undefined;
  if (draft?.create && base === draft.base.version) return makeOfflinePage(path, content, init);
  const saved = await request<Page>(pageUrl(path), json("PUT", { content, base }, init));
  if (offline.enabled) void kept.putPage(saved);
  return saved;
};

async function makeOfflinePage(path: string, content: string, init?: RequestInit): Promise<Page> {
  let made: Page;
  try {
    made = await request<Page>("/api/pages", json("POST", { path, content }, init));
  } catch (error) {
    // Someone made a page there meanwhile: ours merges onto theirs, as any edit made elsewhere.
    if (error instanceof Refused) throw new EditConflict(await request<Page>(pageUrl(path)));
    throw error;
  }
  const draft = Drafts.get(path);
  if (draft) Drafts.put({ ...draft, create: false, base: { content, version: made.version } });
  void kept.putPage(made);
  return made;
}

/** A new page; a folder is made by creating its `index` page (`notes/index`). Offline, it's kept and made later. */
export const createPage = async (path: string, content: string): Promise<Page> => {
  try {
    const page = await request<Page>("/api/pages", json("POST", { path, content }));
    if (offline.enabled) void kept.putPage(page);
    return page;
  } catch (error) {
    if (!(error instanceof Offline) || !offline.enabled) throw error;
    const draft: Draft = { path, base: { content: "", version: "" }, content, create: true, at: new Date().toISOString() };
    Drafts.put(draft);
    return draftBase(draft);
  }
};

export const movePage = (path: string, to: string) => request<void>(pageUrl(path), json("PATCH", { to }));

/** Into the trash (where it waits a week): needs a connection. */
export const deletePage = (path: string) => request<Trashed>(pageUrl(path), { method: "DELETE" });

/** A recording's sound, really gone; its page keeps the text (`pagefellow/recordings/`). */
export const deleteRecording = (id: string) => request<void>(recordingUrl(id), { method: "DELETE" });

const recordingUrl = (id: string) => `/api/recordings/${id}`;

/** The next part of a sound file that becomes a recording, from byte `at` of `size`; how much of it Pagefellow has then. */
export const sendSoundFile = (id: string, started: string, size: number, at: number, part: Blob) =>
  request<Schemas["RecordingFile"]>(`${recordingUrl(id)}/file?${new URLSearchParams({ started, size: String(size), at: String(at) })}`, {
    method: "POST",
    body: part,
  });

/** What there is to know of a recording beside its page: how far it's written down, whether Claude is writing it up, and
 * the folder it may belong in. */
export const getRecording = (id: string) => request<Schemas["RecordingState"]>(recordingUrl(id));

/** Has Claude write a recording up again, after that didn't work. */
export const writeUpRecording = (id: string) => request<Schemas["RecordingState"]>(`${recordingUrl(id)}/write-up`, { method: "POST" });

/** Moves a recording's page to the folder it may belong in; `keepRecordingHere` says it's fine where it is. */
export const moveRecording = (id: string) => request<Schemas["RecordingMoved"]>(`${recordingUrl(id)}/place`, { method: "POST" });
export const keepRecordingHere = (id: string) => request<void>(`${recordingUrl(id)}/place`, { method: "DELETE" });

const folderUrl = (path: string) => `/api/folders/${encodePath(path)}`;

export const moveFolder = (path: string, to: string) => request<void>(folderUrl(path), json("PATCH", { to }));

export const deleteFolder = (path: string) => request<Trashed>(folderUrl(path), { method: "DELETE" });

const trashUrl = (id?: string) => `/api/trash${id ? `/${encodeURIComponent(id)}` : ""}`;

/** What's in the trash, newest first; offline, as this device last saw it. */
export const listTrash = () => metaOr("trash", () => request<Trashed[]>(trashUrl()));

/** Back where it was (or numbered beside it, if that's taken now): its page's path. These need a connection. */
export const restoreFromTrash = (id: string) => request<Schemas["Restored"]>(`${trashUrl(id)}/restore`, { method: "POST" });
export const deleteForGood = (id: string) => request<void>(trashUrl(id), { method: "DELETE" });
export const emptyTrash = () => request<void>(trashUrl(), { method: "DELETE" });

export const searchPages = (query: string) =>
  keptOr(
    () => request<SearchHit[]>(`/api/search?q=${encodeURIComponent(query)}`),
    () => {},
    async () => searchIn(await kept.pages(), query),
  );

export const listConnectors = () => metaOr("connectors", () => request<ConnectorInfo[]>("/api/connectors"));

// Blocks get their data over the live connection (connectors/live.ts), not one run at a time.

// ---- What @agent asks run with: the models and efforts there are, and the person's defaults ----

export const getAgentSettings = () => metaOr("agent-settings", () => request<AgentSettings>("/api/agent-settings"));

/** The same, with where the person's MCP servers stand asked of the agent program again (some seconds): needs a connection. */
export async function checkAgentServers(): Promise<AgentSettings> {
  const checked = await request<AgentSettings>("/api/agent-settings/servers", { method: "POST" });
  await kept.putMeta("agent-settings", checked);
  return checked;
}

/** Changes the defaults (kept by Pagefellow, for every device): needs a connection. */
export type AgentDefaultsChange = Pick<Schemas["AgentSettingsChange"], "after_limit"> &
  Record<"person" | "guest", AgentChoice> & { helper?: AgentChoice | null };

export async function setAgentDefaults(defaults: AgentDefaultsChange): Promise<AgentSettings> {
  const saved = await request<AgentSettings>("/api/agent-settings", json("PUT", defaults));
  await kept.putMeta("agent-settings", saved);
  return saved;
}

// ---- Notifications on this device (`notifications.ts`): each needs a connection ----------------

/** This device gets notifications: its browser's subscription. */
export const addNotificationDevice = (subscription: Schemas["PushSubscription"]) =>
  request<void>("/api/notifications/devices", json("PUT", subscription));

export const forgetNotificationDevice = (endpoint: string) => request<void>("/api/notifications/devices", json("DELETE", { endpoint }));

/** One to this device, shown even while the app is open there. */
export const testNotification = (endpoint: string) => request<void>("/api/notifications/test", json("POST", { endpoint }));

// ---- Scheduled tasks: kept on the device to read offline; changing one needs a connection ----------

export const listSchedules = () => metaOr("schedules", () => request<ScheduledTask[]>("/api/schedules"));

const scheduleUrl = (task: string, ...rest: string[]) => `/api/schedules/${[task, ...rest].map(encodeURIComponent).join("/")}`;

export const changeSchedule = (task: string, change: ScheduledTaskChange) =>
  request<ScheduledTask>(scheduleUrl(task), json("PATCH", change));

/** Runs it now, paused or not: a new thread on its page. */
export const runSchedule = (task: string) => request<ScheduledTask>(scheduleUrl(task, "run"), { method: "POST" });

export const deleteSchedule = (task: string) => request<void>(scheduleUrl(task), { method: "DELETE" });

// ---- Comments (the page goes in the query: its path has slashes of its own) ----------------

const commentsUrl = (page: string, ...rest: string[]) =>
  `/api/comments${rest.map((part) => `/${encodeURIComponent(part)}`).join("")}?page=${encodeURIComponent(page)}`;

export const getComments = (page: string) =>
  keptOr(
    () => request<Thread[]>(commentsUrl(page)),
    (threads) => kept.putThreads(page, threads),
    () => kept.threads(page),
  );

/** An id for a comment, chosen here: a comment written offline and sent twice is posted once. */
const newId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
};

/** Sends a comment change (now, or later from the outbox). */
export function send(op: Op): Promise<Thread> {
  switch (op.kind) {
    case "start":
      return request<Thread>(
        commentsUrl(op.page),
        json("POST", {
          body: op.body,
          anchor: op.anchor,
          id: op.id,
          comment: op.comment,
          agent: op.agent ?? null,
          origin: op.origin ?? null,
        }),
      );
    case "reply":
      return request<Thread>(
        commentsUrl(op.page, op.thread, "replies"),
        json("POST", { body: op.body, id: op.id, agent: op.agent ?? null, parent: op.parent ?? null }),
      );
    case "resolve":
      return request<Thread>(commentsUrl(op.page, op.thread), json("PATCH", { resolved: op.resolved }));
  }
}

const YOU: Comment["author"] = { name: "You", agent: false, guest: false };

/** Sends it; offline (the person's), keeps it to send later and shows it in the page's threads now. */
async function sendOrKeep(op: Op, shown: (threads: Thread[]) => Thread[], made: (threads: Thread[]) => Thread): Promise<Thread> {
  try {
    return await send(op);
  } catch (error) {
    if (!(error instanceof Offline) || !offline.enabled) throw error;
    const threads = shown((await kept.threads(op.page)) ?? []);
    await kept.putThreads(op.page, threads);
    await kept.queue(op);
    connection.set({ waiting: connection.get().waiting + 1 });
    return made(threads);
  }
}

/**
 * A new thread on a passage (`anchor`), or on the whole page (null); `agent`: what an @agent in it
 * runs with (null: the defaults); `origin`: the agent's answer in another thread it goes on from.
 */
export const startThread = (
  page: string,
  body: string,
  anchor: Schemas["Anchor"] | null,
  agent: AgentChoice | null = null,
  origin: ThreadOrigin | null = null,
) => {
  const from = origin && { page: origin.page, thread: origin.thread, comment: origin.comment };
  const op: Op = { kind: "start", page, body, anchor, id: newId(), comment: newId(), agent, origin: from };
  const thread: Thread = {
    id: op.id,
    anchor,
    resolved: false,
    comments: [{ id: op.comment, author: YOU, created: new Date().toISOString(), body }],
    runs: [],
    origin,
    continued: [],
  };
  return sendOrKeep(
    op,
    (threads) => [...threads, thread],
    () => thread,
  );
};

/**
 * A reply after `parent` (a branch from there; null: after the thread's latest); `agent`: what an
 * @agent in it runs with (null: what the answer it follows ran with, or the defaults).
 */
export const replyTo = (page: string, thread: string, body: string, agent: AgentChoice | null = null, parent: string | null = null) => {
  const op: Op = { kind: "reply", page, thread, body, id: newId(), agent, parent };
  const comment = { id: op.id, author: YOU, created: new Date().toISOString(), body, parent };
  return sendOrKeep(
    op,
    (threads) => threads.map((t) => (t.id === thread ? { ...t, comments: [...t.comments, comment] } : t)),
    (threads) => threads.find((t) => t.id === thread)!,
  );
};

export const setResolved = (page: string, thread: string, resolved: boolean) =>
  sendOrKeep(
    { kind: "resolve", page, thread, resolved },
    (threads) => threads.map((t) => (t.id === thread ? { ...t, resolved } : t)),
    (threads) => threads.find((t) => t.id === thread)!,
  );

/** Accepts a suggestion (its text goes into the page, as its suggester's change) or rejects it; either resolves it. */
export const decideSuggestion = (page: string, thread: string, accept: boolean) =>
  request<Thread>(commentsUrl(page, thread, accept ? "accept" : "reject"), { method: "POST" });

/** Deletes a reply, or (without `comment`) the whole thread. */
export const deleteComment = (page: string, thread: string, comment?: string) =>
  request<void>(commentsUrl(page, thread, ...(comment ? [comment] : [])), { method: "DELETE" });

/** An @agent ask: approve a guest's (or decline it), stop it, try a failed one again, or say how a cold follow-up goes on. The person's only. */
export const changeRun = (run: string, action: RunAction) =>
  request<AgentRun>(`/api/agent-runs/${encodeURIComponent(run)}/${action}`, { method: "POST" });

export type RunSteps = Schemas["RunSteps"];
export type RunStep = Schemas["RunStep"];
export type RunNote = Schemas["RunNote"];
export type RunNow = Schemas["RunNow"];

/** What an ask's agent did, step by step on a clock (needs a connection: a run's log is on Pagefellow's computer). */
export const getRunSteps = (run: string) => request<RunSteps>(`/api/agent-runs/${encodeURIComponent(run)}/steps`);

/** What a running ask's agent runs now: its processes, its jobs in the background (needs a connection). */
export const getRunNow = (run: string) => request<RunNow>(`/api/agent-runs/${encodeURIComponent(run)}/processes`);

export type AgentHelper = Schemas["AgentHelper"];

/** The helpers an ask's agent asked, with @agent in its comments (needs a connection). */
export const getRunHelpers = (run: string) => request<AgentHelper[]>(`/api/agent-runs/${encodeURIComponent(run)}/helpers`);

// ---- The inbox: every thread on every page (the person's) ------------------------------------

/**
 * Every open thread on every page, and the latest resolved; offline, the last ones this device saw.
 * `shown`: what the app has of it (null: it just started, so what the device kept). Pagefellow sends
 * only the threads that are new or changed since.
 */
export const getInbox = (shown: InboxThread[] | null) =>
  metaOr("inbox", async () => {
    const have = new Map((shown ?? (await kept.meta<InboxThread[]>("inbox")) ?? []).map((item) => [item.version, item.thread]));
    const versions = [...have.keys()].filter(Boolean); // "": an ask in it moved on since it came (`inbox/store.ts`)
    const items = await request<Schemas["InboxThread"][]>("/api/inbox", json("POST", { versions }));
    return items.map((item): InboxThread => ({ ...item, thread: item.thread ?? have.get(item.version)! }));
  });

/**
 * The person read a thread up to `upTo` (the newest comment's or run's time it showed); null: unread
 * again. Needs a connection: offline it's lost, and the thread shows as new until it's read again.
 */
export const markRead = (page: string, thread: string, upTo: string | null) =>
  request<void>("/api/inbox/read", json("PUT", { page, thread, up_to: upTo }));

// ---- Versions (the page in the query, as for comments) ---------------------------------------

export type PageHistory = Schemas["PageHistory"];
export type Version = Schemas["Version"];
export type VersionText = Schemas["VersionText"];

const historyUrl = (page: string, ...rest: string[]) =>
  `/api/history${rest.map((part) => `/${encodeURIComponent(part)}`).join("")}?page=${encodeURIComponent(page)}`;

export const getHistory = (page: string) => request<PageHistory>(historyUrl(page));

/** A version's text and the one before it, or `against` another (older) version; `now`: the page as it is. */
export const getVersionText = (page: string, version: string, against?: string) =>
  request<VersionText>(historyUrl(page, version) + (against ? `&against=${encodeURIComponent(against)}` : ""));

/** The page goes back to a version (a new change on top: undoable). */
export const restoreVersion = (page: string, version: string) => request<Page>(historyUrl(page, version, "restore"), { method: "POST" });

// ---- Files in pages (images) ------------------------------------------------------------------

export type StoredFile = Schemas["StoredFile"];

const MAX_FILE_MB = 25; // as Pagefellow takes them (`files.MAX_BYTES`)
export const TOO_BIG = `Files can be at most ${MAX_FILE_MB} MB`;
export const isTooBig = (file: File) => file.size > MAX_FILE_MB * 1024 * 1024;

/** Keeps a picture or figure for a page in Pagefellow — or with `anyFile`, any file (`/file`); its `url` is what a page links to.
 *  One that's too big isn't sent at all: a phone's video could take minutes to be refused, by a proxy that doesn't say why. */
export async function uploadFile(file: File, { anyFile = false, signal }: { anyFile?: boolean; signal?: AbortSignal } = {}) {
  if (isTooBig(file)) throw new Refused(TOO_BIG);
  return request<StoredFile>(`/api/files?name=${encodeURIComponent(file.name)}${anyFile ? "&any_file=true" : ""}`, {
    method: "POST",
    body: file,
    headers: { "content-type": "application/octet-stream" },
    signal,
  });
}

// ---- How folders show: their order, spaces ----------------------------------------------------

export type FolderChange = Schemas["FolderChange"];

/** Changes how a folder ("" for the top) shows: `order` (folders as `name/`), whether it's a space. */
export const changeFolder = (folder: string, change: FolderChange) =>
  request<void>(`/api/folder-settings?folder=${encodeURIComponent(folder)}`, json("PATCH", change));

/** The page's address follows its title (once it's done being typed); the old one leads on. The page, where it is now. */
export const followTitle = (page: string) => request<Page>(`/api/page-address?page=${encodeURIComponent(page)}`, { method: "POST" });

/** Locks a page for agents (they may read it, not change it), or unlocks it: `locked: true` in its front matter. */
export const setLocked = (page: string, locked: boolean) =>
  request<Page>(`/api/page-lock?page=${encodeURIComponent(page)}`, json("PUT", { locked }));

// ---- Sources: what pages cite (`pagefellow.sources`) -------------------------------------------------------

export type Source = Schemas["Source"];
export type Library = Schemas["Library"];
export type FoundSource = Schemas["FoundSource"];

/** Every source and which pages cite it (a guest: those the pages shared with them cite); offline, as kept. */
export const getSources = () => metaOr("sources", () => request<Library>("/api/sources"));

/** A source's details from a DOI, an arXiv link or a web address, to check before adding it. Needs a connection. */
export const lookUpSource = (identifier: string) => request<FoundSource>("/api/sources/lookup", json("POST", { identifier }));

/** Adds a source (its `id`, if given, is the key it gets); it comes back with its key. Needs a connection. */
export const addSource = (source: Source) => request<Source>("/api/sources", json("POST", source));

export const changeSource = (key: string, source: Source) => request<Source>(`/api/sources/${encodePath(key)}`, json("PUT", source));

export const removeSource = (key: string) => request<void>(`/api/sources/${encodePath(key)}`, { method: "DELETE" });

// ---- The person's starred and recent pages (shared by their devices) ---------------------------

export const getStarred = () => metaOr("starred", () => request<PageLink[]>("/api/starred"));

export const setStarred = (path: string, starred: boolean) =>
  request<void>(`/api/starred/${encodePath(path)}`, { method: starred ? "PUT" : "DELETE" });

/** Every page in Recent Pagefellow keeps (the sidebar shows the first few of the space it's in). */
export const getRecent = () => metaOr("recent", () => request<PageLink[]>("/api/recent?limit=50"));

/** The person opened a page: it goes to the top of Recent. */
export const recordVisit = (path: string) => request<void>(`/api/recent/${encodePath(path)}`, { method: "POST" });

// ---- Who's using Pagefellow, and sharing -----------------------------------------------------------

/** Who's using Pagefellow. The person's app keeps Pagefellow on the device (`offline.enabled`); offline, it starts from what it kept. */
export const getMe = async (): Promise<Me> => {
  const answer = request<Me>("/api/me").then((me) => {
    offline.enabled = !me.guest;
    if (!me.guest) void kept.putMeta("me", me);
    return me;
  });
  const me = await answerOrKept(answer, () => kept.meta<Me>("me")); // only the person's is ever kept
  if (!me.guest) offline.enabled = true;
  return me;
};

// ---- Offline: what Pagefellow has now, to fetch only what changed (`offline/sync.ts`) ------------------

export type OfflineIndex = Schemas["OfflineIndex"];

export const getOfflineIndex = () => request<OfflineIndex>("/api/offline");

/** Straight from Pagefellow, never what the device kept: for sending what was kept (`offline/sync.ts`). */
export const fromHub = {
  page: (path: string) => request<Page>(pageUrl(path)),
  save: (path: string, content: string, base: string) => request<Page>(pageUrl(path), json("PUT", { content, base })),
  make: (path: string, content: string) => request<Page>("/api/pages", json("POST", { path, content })),
  comments: (page: string) => request<Thread[]>(commentsUrl(page)),
  /** Many pages and pages' comments in one request (at most 200 of each). */
  many: (pages: string[], comments: string[]) => request<Schemas["OfflinePages"]>("/api/offline", json("POST", { pages, comments })),
};

/** Where signing in again goes: through Pagefellow's sign-in (a page load, not the app's cache), back here. */
export const signInUrl = (back: string) => `/api/signin?next=${encodeURIComponent(back)}`;

/** A folder ("" is the top) or a page: what can be shared. */
export interface ShareTarget {
  kind: "folder" | "page";
  path: string;
  title: string;
}

const sharesUrl = (target: Pick<ShareTarget, "kind" | "path">, rest = "") =>
  `/api/shares${rest}?kind=${target.kind}&path=${encodeURIComponent(target.path)}`;

export const getShares = () => request<Shared[]>("/api/shares");

export const setShare = (target: ShareTarget, change: ShareChange) => request<Shared>(sharesUrl(target), json("PUT", change));

export const stopSharing = (target: ShareTarget) => request<void>(sharesUrl(target), { method: "DELETE" });

/** The connectors the pages of a folder (or a page) use: what guests would see live. */
export const getShareBlocks = (target: ShareTarget) => request<string[]>(sharesUrl(target, "/blocks"));

import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  createPage,
  getPage,
  getTree,
  NotFound,
  Offline,
  Refused,
  savePage,
  send,
  SignedOut,
  startThread,
  getComments,
  type Page,
} from "@/api";
import { connection } from "./connection";
import { Drafts } from "./drafts";
import { searchIn } from "./search";
import { forgetDatabase, kept, offline } from "./store";

const page = (path: string, content: string, version = "v1"): Page => ({ path, title: path, content, version, locked: false, icon: null });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let hub: ((url: string, init?: RequestInit) => Promise<Response>) | null;
const down = () => {
  hub = null; // every request fails, as with no network
};

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory(); // an empty device
  forgetDatabase();
  for (const draft of Drafts.all()) Drafts.remove(draft.path);
  offline.enabled = true;
  connection.set({ reach: "online", waiting: 0 });
  hub = null;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (hub ? hub(url, init) : Promise.reject(new TypeError("Failed to fetch"))));
});
afterEach(() => vi.unstubAllGlobals());

describe("what Pagefellow gives is kept, and used when it can't be reached", () => {
  test("a page opened online opens offline, also by its folder's address", async () => {
    hub = async () => json(page("notes/index", "# Notes"));
    await getPage("notes/");
    await vi.waitFor(async () => expect(await kept.page("notes/index")).toBeTruthy());
    down();
    expect((await getPage("notes")).content).toBe("# Notes");
    expect(connection.get().reach).toBe("offline");
  });

  test("a page this device never got says so", async () => {
    down();
    await expect(getPage("never")).rejects.toThrow("This page isn't on this device");
  });

  test("a guest's browser keeps nothing and falls back to nothing", async () => {
    offline.enabled = false;
    hub = async () => json(page("p", "x"));
    await getPage("p");
    down();
    await expect(getPage("p")).rejects.toBeInstanceOf(Offline);
    expect(await kept.page("p")).toBeUndefined();
  });

  test("the sign-in asking to sign in again, or a proxy's error page when Pagefellow is off, is offline; Pagefellow's own refusals aren't", async () => {
    hub = async () => ({ type: "opaqueredirect", status: 0, ok: false, headers: new Headers() }) as Response;
    await expect(getComments("p")).rejects.toBeInstanceOf(SignedOut);
    expect(connection.get().reach).toBe("signed-out");
    hub = async () => new Response("<html>Origin unreachable</html>", { status: 530, headers: { "content-type": "text/html" } });
    await expect(savePage("p", "x", "v1")).rejects.toThrow("Pagefellow isn't answering");
    hub = async () => json({ detail: "Comments aren't open to you on this page" }, 403);
    await expect(savePage("p", "x", "v1")).rejects.toBeInstanceOf(Refused);
    expect(connection.get().reach).toBe("online");
  });
});

describe("made offline, sent later", () => {
  test("a new page: kept as a draft, in the tree, opened empty (its text is the draft's); made with its first save", async () => {
    hub = async () => json({ name: "", path: "", title: "Home", space: false, icon: null, folders: [], pages: [], order: [] });
    await getTree();
    await vi.waitFor(async () => expect(await kept.meta("tree")).toBeTruthy());
    down();
    const made = await createPage("plane", "# Plane notes\n\n");
    expect(made).toMatchObject({ path: "plane", title: "Plane notes", content: "", version: "" });
    expect(Drafts.get("plane")).toMatchObject({ create: true, content: "# Plane notes\n\n" });
    expect((await getTree()).pages.map((p) => p.title)).toEqual(["Plane notes"]);
    expect((await getPage("plane")).content).toBe("");

    const sent: { url: string; method?: string; body: unknown }[] = [];
    hub = async (url, init) => {
      sent.push({ url, method: init?.method, body: JSON.parse(String(init?.body)) });
      return json(page("plane", "# Plane notes\n\nSeat 23A.", "v7"), 201);
    };
    const saved = await savePage("plane", "# Plane notes\n\nSeat 23A.", "");
    expect(saved.version).toBe("v7");
    expect(sent).toEqual([{ url: "/api/pages", method: "POST", body: { path: "plane", content: "# Plane notes\n\nSeat 23A." } }]);
    expect(Drafts.get("plane")).toMatchObject({ create: false, base: { version: "v7" } });
  });

  test("a page made offline that Pagefellow doesn't have yet still opens online", async () => {
    down();
    await createPage("plane", "# Plane\n");
    hub = async () => json({ detail: "No page" }, 404);
    expect((await getPage("plane")).path).toBe("plane");
    hub = async () => json({ detail: "No page" }, 404);
    Drafts.remove("plane");
    await expect(getPage("plane")).rejects.toBeInstanceOf(NotFound);
  });

  test("a comment: shown in the page's threads now, queued, and posted with the ids (and the agent's model) chosen here", async () => {
    down();
    const quick = { model: "claude-haiku-5-5", effort: "low" } as const;
    const thread = await startThread("p", "@agent on a plane", null, quick);
    expect((await kept.threads("p"))?.map((t) => t.id)).toEqual([thread.id]);
    const [[, op]] = await kept.queued();
    expect(op).toMatchObject({
      kind: "start",
      page: "p",
      body: "@agent on a plane",
      id: thread.id,
      comment: thread.comments[0].id,
      agent: quick,
    });
    expect(connection.get().waiting).toBe(1);
    let body: unknown;
    hub = async (_, init) => {
      body = JSON.parse(String(init?.body));
      return json(thread, 201);
    };
    await send(op);
    expect(body).toEqual({
      body: "@agent on a plane",
      anchor: null,
      id: thread.id,
      comment: thread.comments[0].id,
      agent: quick,
      origin: null,
    });
  });

  test("a new thread that goes on from an answer elsewhere: sent with which answer", async () => {
    down();
    const ran = { model: null, effort: null, read_only: false };
    const origin = { page: "q", thread: "t0", comment: "c0", run: "r0", title: "Q", said: "An answer.", ...ran };
    const thread = await startThread("p", "On from there", null, null, origin);
    expect(thread.origin).toEqual(origin); // shown so at once
    const [[, op]] = await kept.queued();
    let body: { origin?: unknown } = {};
    hub = async (_, init) => {
      body = JSON.parse(String(init?.body));
      return json(thread, 201);
    };
    await send(op);
    expect(body.origin).toEqual({ page: "q", thread: "t0", comment: "c0" });
  });
});

test("searching what the device keeps: title matches first, then more matches, with their lines", () => {
  const pages = [page("a", "x\nfourier here\nand fourier again"), page("Fourier", "nothing"), page("c", "no match")];
  expect(searchIn(pages, "Fourier").map((h) => [h.path, h.matches.map((m) => m.line)])).toEqual([
    ["Fourier", []],
    ["a", [2, 3]],
  ]);
  expect(searchIn(pages, "  ")).toEqual([]);
});

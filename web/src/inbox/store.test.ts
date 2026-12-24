import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentRun, Schemas } from "@/api";

// The app and Pagefellow, stood in for: which threads the app says it has, and what it's then sent.

type Sent = Schemas["InboxThread"];
const run = (activity: string): AgentRun => ({
  id: "r1",
  comment: "c1",
  asker: "Sam",
  guest: false,
  status: "running",
  activity,
  fresh: false,
  read_only: false,
  model: null,
  effort: null,
  session: null,
  created: "2026-12-10T10:00:00+00:00",
  started: null,
  finished: null,
  steers: [],
  helpers: 0,
  listens: false,
});
/** A thread as Pagefellow has it: its version is what it says. */
const on = (page: string, said: string, runs: AgentRun[] = []): Sent => {
  const comment = { id: "c1", author: { name: "Sam", agent: false, guest: false }, created: "2026-12-10T10:00:00+00:00", body: said };
  const thread = { id: `t-${page}`, anchor: null, resolved: false, comments: [comment], runs, continued: [] };
  return { page, title: page, icon: null, read: null, version: [said, ...runs.map((r) => r.activity)].join(), thread };
};

let hub: Sent[]; // what it has
let has: string[][]; // the versions the app said it had, at each load
let answer: (items: Sent[]) => Promise<Sent[]>; // how it answers

let inbox: (typeof import("./store"))["inbox"];
let hubChanges: (typeof import("@/changes"))["hubChanges"];
let stop = () => {};

/** The app, started (again): what it showed before is gone, what the device kept is there. */
async function start() {
  stop();
  vi.resetModules();
  (await import("@/offline/store")).offline.enabled = true;
  ({ hubChanges } = await import("@/changes"));
  ({ inbox } = await import("./store"));
  stop = inbox.subscribe(() => {});
}
const shown = () => inbox.get()?.map((item) => [item.page, item.thread.comments[0].body, ...item.thread.runs.map((r) => r.activity)]);
const step = (activity: string) => hubChanges.tell({ paths: [], asks: [{ page: "a", thread: "t-a", run: run(activity) }] });

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  vi.stubGlobal(
    "EventSource",
    class {
      close() {}
    },
  );
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  has = [];
  answer = async (items) => items;
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    const { versions } = JSON.parse(String(init.body)) as Schemas["InboxHeld"];
    has.push(versions);
    const items = await answer(hub.map((item) => (versions.includes(item.version) ? { ...item, thread: null } : item)));
    return new Response(JSON.stringify(items), { headers: { "content-type": "application/json" } });
  });
});
afterEach(() => {
  stop();
  vi.unstubAllGlobals();
});

test("a change in one thread loads that one; so does the app's next start, from what the device kept", async () => {
  hub = [on("a", "First"), on("b", "Second")];
  await start();
  await vi.waitFor(() =>
    expect(shown()).toEqual([
      ["a", "First"],
      ["b", "Second"],
    ]),
  );
  hub = [on("a", "First"), on("b", "Changed")];
  hubChanges.tell({ paths: ["b"], asks: [] });
  await vi.waitFor(() =>
    expect(shown()).toEqual([
      ["a", "First"],
      ["b", "Changed"],
    ]),
  );

  hub = [on("c", "New"), ...hub];
  await start();
  await vi.waitFor(() =>
    expect(shown()).toEqual([
      ["c", "New"],
      ["a", "First"],
      ["b", "Changed"],
    ]),
  );
  expect(has).toEqual([[], ["First", "Second"], ["First", "Changed"]]);
});

test("an agent's step shows with nothing loaded; the thread it's in comes whole with the next load", async () => {
  hub = [on("a", "Ask", [run("Starting")]), on("b", "Other")];
  await start();
  await vi.waitFor(() =>
    expect(shown()).toEqual([
      ["a", "Ask", "Starting"],
      ["b", "Other"],
    ]),
  );
  step("Reading the page");
  expect(shown()).toEqual([
    ["a", "Ask", "Reading the page"],
    ["b", "Other"],
  ]);

  hub = [on("a", "Ask", [run("Writing")]), on("b", "Other")];
  hubChanges.tell({ paths: ["elsewhere"], asks: [] });
  await vi.waitFor(() =>
    expect(shown()).toEqual([
      ["a", "Ask", "Writing"],
      ["b", "Other"],
    ]),
  );
  expect(has).toEqual([[], ["Other"]]); // the first load, and this one
});

test("a step told while the inbox loads isn't lost: what's on its way may be from before it", async () => {
  hub = [on("a", "Ask", [run("Starting")])];
  let arrive = () => {};
  answer = (items) => new Promise((resolve) => (arrive = () => resolve(items)));
  await start();
  await vi.waitFor(() => expect(has).toHaveLength(1));
  hub = [on("a", "Ask", [run("Reading the page")])];
  step("Reading the page");
  answer = async (items) => items;
  arrive();
  await vi.waitFor(() => expect(shown()).toEqual([["a", "Ask", "Reading the page"]]));
});

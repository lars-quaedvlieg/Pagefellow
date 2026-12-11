import { EditorState } from "@codemirror/state";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { EditConflict, NotFound, Refused, type Page } from "@/api";
import { PageSync, rebaseText, RETRY_AFTER_MS, SAVE_AFTER_MS } from "./sync";

/** A page file on a fake hub: versions count up; a save over an old version is refused. */
class FakeServer {
  file: Page;
  saves: { content: string; keepalive: boolean }[] = [];
  offline = false;
  deleted = false;
  refusing: string | null = null; // Pagefellow says no to saves containing this (a guest changing a live block)
  private count = 0;
  private gate: Promise<void> | null = null; // while set, saves wait for it

  constructor(content: string) {
    this.file = this.page(content);
  }

  /** Someone else (an agent) writes the file. */
  write(content: string) {
    this.file = this.page(content);
  }

  /** Holds saves on their way until `release()` — a slow network. */
  hold(): () => void {
    let release!: () => void;
    this.gate = new Promise((resolve) => (release = resolve));
    return () => {
      this.gate = null;
      release();
    };
  }

  save = async (content: string, base: string, { keepalive }: { keepalive: boolean }): Promise<Page> => {
    await this.gate;
    if (this.offline) throw new TypeError("Failed to fetch");
    if (this.deleted) throw new NotFound("p");
    if (this.refusing && content.includes(this.refusing)) throw new Refused("Not saved: live blocks are the owner's");
    if (base !== this.file.version) throw new EditConflict(this.file);
    this.saves.push({ content, keepalive });
    return (this.file = this.page(content));
  };

  load = async (): Promise<Page> => {
    if (this.offline) throw new TypeError("Failed to fetch");
    return this.file;
  };

  private page(content: string): Page {
    return { path: "p", title: "P", locked: false, content, version: `v${this.count++}` };
  }
}

/** An editor on `server`'s page (or on `base`, with a `draft` kept on the device), synced; `type` edits it like a person would. */
function open(server: FakeServer, base: Page = server.file, draft?: string) {
  let state: EditorState;
  const sync = new PageSync(base, server, (changes) => (state = state.update({ changes }).state), draft);
  state = EditorState.create({ doc: sync.text });
  return {
    sync,
    text: () => state.doc.toString(),
    /** Inserts `text` at `at` (default: the end). */
    type(text: string, at = state.doc.length) {
      const tr = state.update({ changes: { from: at, insert: text } });
      state = tr.state;
      sync.edited(tr.changes);
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const pause = (ms = SAVE_AFTER_MS) => vi.advanceTimersByTimeAsync(ms);

test("a refused save says why, keeps the text, and is tried again only after the next edit", async () => {
  const server = new FakeServer("# Notes\n");
  server.refusing = "```machine-status";
  const editor = open(server);
  editor.type("```machine-status\n```\n");
  await pause();
  expect([editor.sync.getStatus(), editor.sync.problem]).toEqual(["refused", "Not saved: live blocks are the owner's"]);
  await pause(RETRY_AFTER_MS * 2);
  expect(server.saves).toEqual([]); // not again by itself: it would be refused again
  expect(editor.text()).toBe("# Notes\n```machine-status\n```\n"); // nothing lost
  server.refusing = null; // (or the edit takes the block out again)
  editor.type("x");
  await pause();
  expect([editor.sync.getStatus(), editor.sync.problem]).toEqual(["saved", null]);
});

test("settled: saves what's left now, then says whether everything is saved", async () => {
  const server = new FakeServer("# Notes\n");
  const editor = open(server);
  await expect(editor.sync.settled()).resolves.toBe(true); // nothing to save
  editor.type("# Better notes", 0);
  const settled = editor.sync.settled(); // without waiting for typing to pause
  await vi.advanceTimersByTimeAsync(0);
  await expect(settled).resolves.toBe(true);
  expect(server.saves).toHaveLength(1);
  server.refusing = "Refused";
  editor.type("Refused");
  await expect(editor.sync.settled()).resolves.toBe(false); // not saved: the address doesn't follow
});

test("saves once typing pauses", async () => {
  const server = new FakeServer("# Notes\n");
  const editor = open(server);
  editor.type("a");
  editor.type("b");
  expect(editor.sync.getStatus()).toBe("unsaved");
  await pause();
  expect(server.saves.map((s) => s.content)).toEqual(["# Notes\nab"]);
  expect(editor.sync.getStatus()).toBe("saved");
});

describe("someone else edits the page meanwhile", () => {
  test("their change comes in while you type, and both are kept", async () => {
    const server = new FakeServer("one\ntwo\n");
    const editor = open(server);
    editor.type("mine ", 0); // unsaved
    server.write("one\ntwo\nthree\n"); // an agent appends
    editor.sync.fileChanged(server.file.version);
    await pause(0);
    expect(editor.text()).toBe("mine one\ntwo\nthree\n");
    await pause();
    expect(server.file.content).toBe("mine one\ntwo\nthree\n");
  });

  test("they saved first: your save is refused, merged, and saved again", async () => {
    const server = new FakeServer("one\ntwo\n");
    const editor = open(server);
    editor.type("!"); // "one\ntwo\n!"
    server.write("ONE\ntwo\n"); // no notification yet
    await pause();
    expect(server.file.content).toBe("ONE\ntwo\n!");
    expect(editor.text()).toBe("ONE\ntwo\n!");
    expect(editor.sync.getStatus()).toBe("saved");
  });

  test("a reload never takes back what you just saved", async () => {
    const server = new FakeServer("start\n");
    const editor = open(server);
    editor.type("typed\n");
    const release = server.hold();
    await pause(); // the save is on its way
    const before = server.file.version;
    editor.sync.fileChanged(before); // a reload announcing the old text, as it raced the save
    release();
    await pause(0);
    expect(editor.text()).toBe("start\ntyped\n");
    expect(server.file.content).toBe("start\ntyped\n");
  });
});

test("offline: keeps the edits and tries again", async () => {
  const server = new FakeServer("x");
  const editor = open(server);
  server.offline = true;
  editor.type("y");
  await pause();
  expect(editor.sync.getStatus()).toBe("offline");
  server.offline = false;
  await pause(RETRY_AFTER_MS);
  expect(server.file.content).toBe("xy");
  expect(editor.sync.getStatus()).toBe("saved");
});

test("closing the page saves what's left, in a request that may outlive the tab", async () => {
  const server = new FakeServer("x");
  const editor = open(server);
  editor.type("y");
  editor.sync.close();
  await pause(0);
  expect(server.saves).toEqual([{ content: "xy", keepalive: true }]);
});

test("files with Windows line endings are edited and saved with \\n", async () => {
  const server = new FakeServer("a\r\nb\r\n");
  const editor = open(server);
  expect(editor.text()).toBe("a\nb\n");
  editor.type("c");
  await pause();
  expect(server.file.content).toBe("a\nb\nc");
});

test("the page was moved or deleted elsewhere: says so, keeps the text, stops trying", async () => {
  const server = new FakeServer("x");
  const editor = open(server);
  server.deleted = true;
  editor.type("y");
  await pause();
  expect(editor.sync.getStatus()).toBe("gone");
  expect(editor.text()).toBe("xy");
  await pause(RETRY_AFTER_MS * 3);
  expect(server.saves).toEqual([]);
  expect(editor.sync.getStatus()).toBe("gone");
});

describe("offline: what isn't saved is kept on the device, and merged when it's sent", () => {
  test("the edits not yet saved, with the version they started from; none once saved", async () => {
    const server = new FakeServer("x");
    const editor = open(server);
    expect(editor.sync.unsavedNow()).toBeNull();
    server.offline = true;
    editor.type("y");
    expect(editor.sync.unsavedNow()).toEqual({ base: { content: "x", version: "v0" }, content: "xy" });
    await pause();
    expect(editor.sync.unsavedNow()).toEqual({ base: { content: "x", version: "v0" }, content: "xy" }); // the save failed
    server.offline = false;
    await pause(RETRY_AFTER_MS);
    expect(editor.sync.unsavedNow()).toBeNull();
  });

  test("a save on its way still counts as not saved", async () => {
    const server = new FakeServer("x");
    const editor = open(server);
    const release = server.hold();
    editor.type("y");
    await pause();
    expect(editor.sync.getStatus()).toBe("saving");
    expect(editor.sync.unsavedNow()?.content).toBe("xy");
    release();
    await pause(0);
    expect(editor.sync.unsavedNow()).toBeNull();
  });

  test("opened with a draft: it shows, and is merged onto what Pagefellow has now, then saved", async () => {
    const server = new FakeServer("One.\n\nTwo.");
    const base = server.file;
    server.write("One.\n\nTwo, edited by an agent."); // while the device was offline
    const editor = open(server, base, "One, edited on a plane.\n\nTwo.");
    expect(editor.text()).toBe("One, edited on a plane.\n\nTwo.");
    expect(editor.sync.getStatus()).toBe("unsaved");
    editor.sync.fileChanged(server.file.version); // the app loaded the page as it is now
    await pause();
    expect(server.file.content).toBe("One, edited on a plane.\n\nTwo, edited by an agent.");
    expect(editor.text()).toBe(server.file.content);
    expect(editor.sync.unsavedNow()).toBeNull();
  });

  test("when the page moves on, what's kept starts from the new version (or it would be merged twice)", async () => {
    const server = new FakeServer("a");
    const editor = open(server);
    server.offline = true;
    editor.type("b");
    await pause();
    const seen: (string | undefined)[] = [];
    editor.sync.subscribe(() => seen.push(editor.sync.unsavedNow()?.base.version));
    server.offline = false;
    server.write("za");
    editor.sync.fileChanged(server.file.version);
    await pause(0);
    expect(seen).toContain("v1");
  });
});

describe("rebaseText: mine and theirs, both from the same base", () => {
  test("changes to different places are both kept", () => {
    expect(rebaseText("a\nb\nc", "A\nb\nc", "a\nb\nC")).toBe("A\nb\nC");
  });
  test("Pagefellow has mine already (its last save got there): once, not twice", () => {
    expect(rebaseText("a", "ab", "ab")).toBe("ab");
  });
  test("only one side changed: that side", () => {
    expect(rebaseText("a", "a", "b")).toBe("b");
    expect(rebaseText("a", "b", "a")).toBe("b");
  });
  test("nothing is lost where both wrote at the same place", () => {
    const merged = rebaseText("x", "x mine", "x theirs");
    expect(merged).toContain("mine");
    expect(merged).toContain("theirs");
  });
  test("a page made offline onto one made meanwhile: both texts", () => {
    const merged = rebaseText("", "# Mine\n", "# Theirs\n");
    expect(merged).toContain("# Mine");
    expect(merged).toContain("# Theirs");
  });
});

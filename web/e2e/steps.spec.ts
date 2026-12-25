import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { settled } from "./settled";
import { NAME, SHORT_NAME, STATE } from "../src/brand";

// What an ask's agent did, step by step on a clock (from its log), and, while it runs, what it's
// doing now on a clock and what its unit runs. The e2e hub runs no agents: a finished run's log is
// written here, and a running one is Pagefellow's answer with what a following hub would add to it.
const content = process.env.E2E_CONTENT!;
const logs = process.env.E2E_AGENT_LOGS!;

// The page may ask for the comments once more just as a test ends: an answer a test was still changing
// then (`route.fetch`) would fail the whole run.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+Z$/, "+00:00");
const person = { name: "Ada", agent: false, guest: false };
const agent = { name: "Agent", agent: true, guest: false };
const at = (base: number, seconds: number) => new Date(base + seconds * 1000).toISOString();

function setUp(name: string, run: string, { running = false, later = [] as object[], after = [] as object[] } = {}) {
  mkdirSync(join(content, "notes", "steps"), { recursive: true });
  mkdirSync(join(content, ".comments", "notes", "steps"), { recursive: true });
  writeFileSync(join(content, "notes", "steps", `${name}.md`), "# Steps\n\nHow long does it take?\n");
  const thread = {
    id: `th-${run}`,
    anchor: null,
    resolved: false,
    comments: [
      { id: `ask-${run}`, author: person, created: ago(20), body: "@agent how long does the install take?" },
      ...(running ? [] : [{ id: `ans-${run}`, author: agent, created: ago(8), body: "About ten minutes.", parent: `ask-${run}`, run }]),
      ...later,
    ],
  };
  writeFileSync(join(content, ".comments", "notes", "steps", `${name}.json`), JSON.stringify({ threads: [thread] }));
  const insert =
    "import sqlite3, sys; db = sqlite3.connect(sys.argv[1], timeout=10); " +
    "db.execute('INSERT OR REPLACE INTO agent_runs (id, path, thread, comment, asker, guest, status, activity, session, created, started, finished, fresh, model, effort)" +
    ' VALUES (?, ?, ?, ?, "Ada", 0, ?, "", "sess", ?, ?, NULLIF(?, ""), 0, "claude-opus-5-6", "high")\', sys.argv[2:]); db.commit()';
  const db = join(content, STATE, "state.sqlite");
  const ask = [run, `notes/steps/${name}`, `th-${run}`, `ask-${run}`, running ? "running" : "answered"];
  execFileSync("python3", ["-c", insert, db, ...ask, ago(20), ago(19), running ? "" : ago(8)]);
  const base = Date.now() - 19 * 60_000;
  const call = (s: number, id: string, name: string, input: object) => ({
    type: "assistant",
    timestamp: at(base, s),
    message: { content: [{ type: "tool_use", id, name, input }] },
  });
  const done = (s: number, id: string, failed = false) => ({
    type: "user",
    timestamp: at(base, s),
    message: { content: [{ type: "tool_result", tool_use_id: id, is_error: failed }] },
  });
  const events = [
    { type: "system", subtype: "init", written_at: at(base, 0) },
    { type: "system", subtype: "thinking_tokens", estimated_tokens: 9500 },
    { type: "assistant", timestamp: at(base, 30), thinking_duration_ms: 30_000, message: { content: [{ type: "thinking" }] } },
    { type: "assistant", timestamp: at(base, 31), message: { content: [{ type: "text", text: "Installing it to time it." }] } },
    call(32, "r1", `mcp__${SHORT_NAME}__read_page`, { path: "notes/steps/run" }),
    done(32.5, "r1"),
    call(32.6, "r2", `mcp__${SHORT_NAME}__read_page`, { path: "notes/steps/setup" }),
    done(32.8, "r2", true),
    call(33, "b1", "Bash", { command: "pip install x", description: "Install the package" }),
    done(633, "b1"),
    { type: "assistant", timestamp: at(base, 640), message: { content: [{ type: "text", text: "About ten minutes." }] } },
    { type: "result", subtype: "success", result: "About ten minutes.", written_at: at(base, 640) },
    ...after, // turns it took after its answer
  ];
  writeFileSync(join(logs, `${run}.jsonl`), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
}

test("an answered ask's steps: where its time went, each step on a clock", async ({ page }) => {
  setUp("done", "r-done");
  await page.goto("/notes/steps/done");
  await page.getByRole("button", { name: /Comments/ }).click();
  const status = page.getByLabel("Agent: Answered");
  await expect(status).toContainText("11 min"); // from its start to its answer
  await status.getByRole("button", { name: "Steps" }).click();
  await expect(status).toContainText("thinking 30 s, tools 10 min");
  await expect(status).toContainText("longest: Running: Install the package (10:00)");
  const steps = status.getByRole("list", { name: "Steps" });
  // The agent's notes head what it did after them, folded: read down, they tell how it got on.
  await expect(steps.getByRole("listitem")).toHaveCount(3); // what it did before its first note, the note, its answer
  const opening = steps.getByRole("button", { name: "Before its first note" });
  await expect(steps.getByRole("listitem").first()).toContainText("30 s"); // its think, up to writing the note
  await opening.click(); // opened: the think
  await expect(steps.getByRole("listitem")).toHaveCount(4);
  await expect(steps).toContainText("~9.5k tokens");
  await opening.click();
  await expect(steps.getByRole("listitem")).toHaveCount(3);
  const note = steps.getByRole("button", { name: /Installing it to time it\./ });
  await expect(note).toHaveAttribute("aria-expanded", "false");
  await expect(steps.getByRole("listitem").nth(1)).toContainText("3 calls1 failed · 10:03"); // the two reads and the install; from writing it to writing its answer
  await expect(steps.getByRole("listitem").filter({ hasText: "About ten minutes." })).toContainText("7 s"); // writing its answer
  await note.click(); // opened: what it did after it
  await expect(note).toHaveAttribute("aria-expanded", "true");
  await expect(steps.getByRole("listitem")).toHaveCount(5); // and under it, the two quick reads in one row and the install
  await expect(steps.getByRole("listitem").filter({ hasText: "Install the package" })).toContainText("10:00");
  // Quick calls of one kind share a row: their kind, how many, the first, and how many failed.
  const reads = steps.getByRole("button", { name: /^Pages · 2 calls\s*Read page notes\/steps\/run\s*1 failed/ });
  await reads.click(); // opened: its calls under it
  await expect(reads).toHaveAttribute("aria-expanded", "true");
  await expect(steps.getByRole("listitem")).toHaveCount(7);
  await expect(steps.getByRole("listitem").filter({ hasText: /^Read page notes\/steps\/setup\s*failed/ })).toBeVisible();
  await note.click(); // closed again: all of it folds up
  await expect(steps.getByRole("listitem")).toHaveCount(3);
});

test("a message another agent sent it after its answer, and what it said back, show in its steps; with which agent it's from", async ({
  page,
}) => {
  const base = Date.now() - 5 * 60_000;
  const message = (uuid: string, s: number, name: string, body: string) => ({
    type: "user",
    isReplay: true,
    isSynthetic: true,
    uuid,
    timestamp: at(base, s),
    origin: { kind: "peer", name, body },
    message: { role: "user", content: "Another Claude session sent a message: …" },
  });
  const says = (s: number, text: string) => [
    { type: "assistant", timestamp: at(base, s), message: { content: [{ type: "text", text }] } },
    { type: "result", subtype: "success", result: text, written_at: at(base, s) },
  ];
  setUp("sender", "r-sender"); // the agent that sends it: its session's name says its run
  setUp("message", "r-message", {
    after: [
      { type: "system", subtype: "init", written_at: at(base, 0) },
      message("m-1", 1, `${NAME}: Steps · r-sender`, "I'm deploying now: please don't merge into dev."),
      ...says(9, "Noted: I'll leave dev alone."),
      { type: "system", subtype: "init", written_at: at(base, 20) },
      message("m-2", 21, "Fixing the build", "Which run failed?"), // a terminal's: its name is all
      ...says(25, "None of mine."),
    ],
  });
  await page.goto("/notes/steps/message");
  await page.getByRole("button", { name: /Comments/ }).click();
  const status = page.getByLabel("Agent: Answered");
  await status.getByRole("button", { name: "Steps" }).click();
  const steps = status.getByRole("list", { name: "Steps" });
  const got = steps.getByRole("listitem").filter({ has: page.getByLabel("A message from another agent") });
  await expect(got).toHaveCount(2);
  await expect(got.first()).toContainText("I'm deploying now: please don't merge into dev.");
  // Who from, under it: the agent by what it was asked, a link to its thread.
  await expect(got.first()).toContainText("From the agent asked “how long does the install take?” on Steps");
  const sender = got.first().getByRole("link", { name: "“how long does the install take?”" });
  await expect(sender).toHaveAttribute("href", "/.inbox/th-r-sender/notes/steps/sender");
  await expect(got.last()).toContainText("From another session: Fixing the build");
  // Each message, then what it said back: in that order.
  const rows = await steps.getByRole("listitem").allTextContents();
  const where = (text: string) => rows.findIndex((row) => row.includes(text));
  const order = ["please don't merge into dev", "Noted: I'll leave dev alone.", "Which run failed?", "None of mine."].map(where);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(order[0]).toBeGreaterThan(-1);
  await expect(steps.getByRole("listitem").filter({ hasText: "Noted: I'll leave dev alone." }).getByLabel("The agent wrote")).toBeVisible();
  await sender.click(); // to the thread of the agent that sent it
  await expect(page).toHaveURL(/\/\.inbox\/th-r-sender\/notes\/steps\/sender$/);
  await expect(page.getByRole("article", { name: "Thread on Steps" })).toContainText("how long does the install take?");
});

test("a thinking ask: its think going on now is the newest step, on a clock", async ({ page }) => {
  setUp("think", "r-think");
  await page.route("**/api/comments?page=notes%2Fsteps%2Fthink", async (route) => {
    const threads = await (await route.fetch()).json();
    const since = new Date(Date.now() - 45_000).toISOString();
    threads[0].runs[0] = { ...threads[0].runs[0], status: "running", finished: null, phase: "thinking", since, tokens: 4200 };
    await route.fulfill({ json: threads });
  });
  await page.route("**/api/agent-runs/r-think/processes", (route) => route.fulfill({ json: { processes: [], jobs: [] } }));
  await page.goto("/notes/steps/think");
  await page.getByRole("button", { name: /Comments/ }).click();
  const status = page.getByLabel("Agent: Working");
  await expect(status.getByLabel("Now")).toContainText("Thinking");
  await status.getByRole("button", { name: "Steps" }).click();
  const last = status.getByRole("list", { name: "Steps" }).getByRole("listitem").last();
  await expect(last).toContainText("~4.2k tokens");
  await expect(last).toContainText(/\d s so far|0:\d\d so far/);
});

test("a running ask: what it does now on a clock, its note, and what its unit runs", async ({ page }) => {
  setUp("live", "r-live");
  const since = new Date(Date.now() - 150_000).toISOString(); // 2.5 minutes ago: past the two
  await page.route("**/api/comments?page=notes%2Fsteps%2Flive", async (route) => {
    const threads = await (await route.fetch()).json();
    threads[0].runs[0] = {
      ...threads[0].runs[0],
      status: "running",
      finished: null,
      phase: "tool",
      since,
      activity: "Running: Install the package",
      note: "Installing it to time it.",
    };
    await route.fulfill({ json: threads });
  });
  await page.route("**/api/agent-runs/r-live/processes", (route) =>
    route.fulfill({
      json: {
        processes: [
          { pid: 4242, command: "python bench.py base", seconds: 58, cpu: 128.4, memory: 1_200_000_000, count: 3, left: false },
          { pid: 77, command: "python3 -m http.server 8765", seconds: 300, cpu: 0, memory: 20_000_000, count: 1, left: true },
        ],
        jobs: [{ label: "Deploy Pagefellow", seconds: 30, output: "Building…\nChecks pass." }],
      },
    }),
  );
  await page.goto("/notes/steps/live");
  await page.getByRole("button", { name: /Comments/ }).click();
  const status = page.getByLabel("Agent: Working");
  const now = status.getByLabel("Now");
  await expect(now).toContainText("Running: Install the package");
  await expect(now).toContainText(/2:3\d/);
  await expect(now.locator("p").first()).toHaveText("Installing it to time it."); // what it wrote leads, as a sentence
  await expect(now.getByRole("button", { name: "Show all" })).toHaveCount(0); // short: nothing more to show
  await expect(now.getByTitle("This step has gone on for over two minutes")).toBeVisible();

  await status.getByRole("button", { name: "Steps" }).click();
  const running = status.getByRole("list", { name: "Processes" });
  await expect(running).toContainText("python bench.py base");
  await expect(running).toContainText("128% CPU · 1.2 GB · for 58 s · 3 processes"); // one program, and what it started
  await expect(running.getByRole("listitem").filter({ hasText: "http.server" })).toContainText("left running");
  await expect(status).toContainText("In the background: Deploy Pagefellow");
  await expect(status).toContainText("Checks pass.");
});

test("a running ask's long note: its first lines, and all of it on a click", async ({ page }) => {
  setUp("long", "r-long");
  const long = `Found it. ${"The install waits on a lock that the other build holds, so I'm checking which one. ".repeat(6)}The end.`;
  await page.route("**/api/comments?page=notes%2Fsteps%2Flong", async (route) => {
    const threads = await (await route.fetch()).json();
    const since = new Date(Date.now() - 20_000).toISOString();
    threads[0].runs[0] = {
      ...threads[0].runs[0],
      status: "running",
      finished: null,
      phase: "tool",
      since,
      activity: "Running: Wait",
      note: long,
    };
    await route.fulfill({ json: threads });
  });
  await page.route("**/api/agent-runs/r-long/processes", (route) => route.fulfill({ json: { processes: [], jobs: [] } }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/notes/steps/long");
  await page.getByRole("button", { name: /Comments/ }).click();
  const now = page.getByLabel("Agent: Working").getByLabel("Now");
  const text = now.locator("p").first();
  const lines = async () => text.evaluate((p) => Math.round(p.clientHeight / parseFloat(getComputedStyle(p).lineHeight)));
  await expect(text).toContainText("Found it.");
  expect(await lines()).toBe(3); // its first three lines
  await now.getByRole("button", { name: "Show all" }).click();
  expect(await lines()).toBeGreaterThan(3);
  await expect(text).toHaveText(long);
  await now.getByRole("button", { name: "Show less" }).click();
  expect(await lines()).toBe(3);
  // In its steps too: the note heads the steps after it, and opened, it's whole.
  await page.getByLabel("Agent: Working").getByRole("button", { name: "Steps" }).click();
  const steps = page.getByRole("list", { name: "Steps" });
  await expect(steps.getByRole("button", { name: /About ten minutes\./ })).toHaveAttribute("aria-expanded", "true"); // the latest, at work
});

test("an agent's step shows as Pagefellow tells of it, in the inbox and in the thread, with nothing loaded for it", async ({ page }) => {
  setUp("told", "r-told", { running: true });
  // Pagefellow's events are the test's to tell, on a connection that's open from the start and stays so.
  await page.clock.install(); // the inbox's wait to load runs when the test says
  await page.addInitScript(() => {
    class Told {
      static readonly CLOSED = 2;
      readyState = 1;
      onopen = () => {};
      onmessage = (_: { data: string }) => {};
      constructor() {
        queueMicrotask(() => this.onopen());
        Object.assign(window, { tell: (change: object) => this.onmessage({ data: JSON.stringify(change) }) });
      }
      close() {}
    }
    Object.assign(window, { EventSource: Told });
  });
  const tell = (change: object) => page.evaluate((change) => (window as unknown as { tell(_: object): void }).tell(change), change);
  await page.goto("/.inbox/th-r-told/notes/steps/told");
  const status = page.getByLabel("Agent: Working");
  await expect(status).toBeVisible();
  const row = page.getByRole("list", { name: "Working" }).getByRole("link", { name: /@agent how long does the install take/ });
  await expect(row).toBeVisible();

  const { runs } = (await (await page.request.get("/api/comments?page=notes/steps/told")).json())[0];
  const loaded: string[] = [];
  page.on("request", (request) => loaded.push(new URL(request.url()).pathname));
  const run = { ...runs[0], phase: "tool", since: new Date().toISOString(), activity: "Running: Install the package" };
  await tell({ paths: [], asks: [{ page: "notes/steps/told", thread: "th-r-told", run }] });
  await expect(status.getByLabel("Now")).toContainText("Running: Install the package");
  await expect(row).toContainText("Working: Running: Install the package");
  await page.clock.runFor(5_000); // after a change, the inbox waits half a second before it loads: that's long past
  await settled(page);
  expect(loaded.filter((path) => path === "/api/comments" || path === "/api/inbox")).toEqual([]);
});

test("an ask that goes on after its answer: in the inbox at work, at the thread's end what it does now, and Stop", async ({ page }) => {
  const later = [
    { id: "more-r-on", author: person, created: ago(6), body: "Only for one person.", parent: "ans-r-on" },
    { id: "noted-r-on", author: agent, created: ago(5), body: "Noted.", parent: "more-r-on" },
  ];
  setUp("on", "r-on", { later });
  // As the hub that runs it tells of it: answered, and building since.
  let going = true;
  const building = {
    phase: "tool",
    since: new Date(Date.now() - 65_000).toISOString(),
    activity: "Running: Build the app",
    note: "Now the app.",
  };
  const asItIs = (thread: { runs: object[] }) => ({
    ...thread,
    runs: thread.runs.map((run) => ({ ...run, ...(going ? building : { activity: "then stopped" }) })),
  });
  await page.route("**/api/comments?page=notes%2Fsteps%2Fon", async (route) =>
    route.fulfill({ json: (await (await route.fetch()).json()).map(asItIs) }),
  );
  await page.route("**/api/inbox", async (route) => {
    const items = await (await route.fetch({ postData: { versions: [] } })).json();
    const mine = (item: { page: string }) => item.page === "notes/steps/on";
    const shown = items.map((item: { page: string; thread: { runs: object[] } }) =>
      mine(item) ? { ...item, version: `going ${going}`, read: new Date().toISOString(), thread: asItIs(item.thread) } : item,
    );
    await route.fulfill({ json: shown });
  });
  await page.route("**/api/agent-runs/r-on/processes", (route) => route.fulfill({ json: { processes: [], jobs: [] } }));
  await page.route("**/api/agent-runs/r-on/stop", async (route) => {
    going = false;
    await route.fulfill({ json: {} });
  });

  await page.goto("/.inbox");
  const row = (group: string) => page.getByRole("list", { name: group, exact: true }).getByRole("link", { name: /Steps: Agent: Noted/ });
  await expect(row("Working")).toContainText("Working: Running: Build the app");
  await row("Working").click();
  const now = page.getByLabel("Agent: Still working");
  await expect(now).toContainText("on “how long does the install take?”"); // more was written since
  await expect(now.getByLabel("Now")).toContainText("Running: Build the app");
  await expect(now.getByLabel("Now")).toContainText(/1:0\d/);
  await expect(now.getByLabel("Now").locator("p").first()).toHaveText("Now the app."); // what it wrote leads
  const last = page.locator('[data-comment="noted-r-on"]');
  expect((await now.boundingBox())!.y).toBeGreaterThan((await last.boundingBox())!.y); // where its next message comes
  await now.getByRole("button", { name: "Steps" }).click();
  await expect(now.getByRole("list", { name: "Steps" })).toContainText("Installing it to time it."); // its notes, what it did folded under them

  const answered = page.getByLabel("Agent: Answered");
  await expect(answered).toContainText("Answered, still working");
  await expect(answered.getByRole("button", { name: /Stop|Continue in a terminal/ })).toHaveCount(0);

  await now.getByRole("button", { name: "Stop" }).click();
  await expect(now).toHaveCount(0);
  await expect(answered).toContainText("then stopped");
  await expect(answered).not.toContainText("still working");
  await expect(answered.getByRole("button", { name: "Continue in a terminal" })).toHaveAttribute("title", /^cd ~ && claude --resume \S+$/);
});

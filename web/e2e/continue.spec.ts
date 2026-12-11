import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// An agent's answer goes on in a new thread of its own (on this page or another): the new thread's
// asks fork that answer's conversation, and each thread links to the other.
const content = process.env.E2E_CONTENT!;

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+Z$/, "+00:00");
const person = { name: "Ada", agent: false, guest: false };
const agent = { name: "Agent", agent: true, guest: false };

/** An answered run, as Pagefellow keeps it (the e2e hub runs no agents). */
function answered(run: string, page: string, thread: string, comment: string) {
  const insert =
    "import sqlite3, sys; db = sqlite3.connect(sys.argv[1], timeout=10); " +
    "db.execute('INSERT INTO agent_runs (id, path, thread, comment, asker, guest, status, activity, session, created, started, finished, fresh, model, effort)" +
    ' VALUES (?, ?, ?, ?, "Ada", 0, "answered", "", ?, ?, NULL, ?, 0, "claude-haiku-5-5", "low")\', sys.argv[2:]); db.commit()';
  execFileSync("python3", [
    "-c",
    insert,
    join(content, ".pagefellow", "state.sqlite"),
    run,
    page,
    thread,
    comment,
    `sess-${run}`,
    ago(9),
    ago(8),
  ]);
}

test("an answer goes on in a new thread on another page, each linking to the other", async ({ page }) => {
  mkdirSync(join(content, "notes", "cont"), { recursive: true });
  mkdirSync(join(content, ".comments", "notes", "cont"), { recursive: true });
  writeFileSync(join(content, "notes", "cont", "source.md"), "# Source\n\nWhere it started.\n");
  writeFileSync(join(content, "notes", "cont", "target.md"), "# Target\n\nWhere it goes on.\n");
  const thread = {
    id: "th-src",
    anchor: null,
    resolved: false,
    comments: [
      { id: "ask-1", author: person, created: ago(10), body: "@agent how does it start?" },
      { id: "ans-1", author: agent, created: ago(8), body: "It starts with the base case.", parent: "ask-1", run: "r-src" },
    ],
  };
  writeFileSync(join(content, ".comments", "notes", "cont", "source.json"), JSON.stringify({ threads: [thread] }));
  answered("r-src", "notes/cont/source", "th-src", "ask-1");

  await page.goto("/notes/cont/source");
  await page.getByRole("button", { name: /Comments/ }).click();
  const answer = page.locator('[data-comment="ans-1"]');
  await answer.getByRole("button", { name: "Branch", exact: true }).click();
  // The latest answer: a branch from it is a reply; a new thread from it, a choice.
  await expect(page.getByRole("menu")).toContainText("This is the latest answer: a reply in this thread goes on from it.");
  await expect(page.getByRole("menuitem", { name: /Branch here/ })).toHaveCount(0);
  await page.getByRole("menuitem", { name: /Continue in a new thread/ }).click();
  await expect(page.getByText("Continues from the answer: “It starts with the base case.”")).toBeVisible();

  // To another page, in the app: the new thread waits to be written there.
  await page.evaluate(() => {
    window.history.pushState(null, "", "/notes/cont/target");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page.getByText("Continues from the answer on Source: “It starts with the base case.”")).toBeVisible();
  await page.getByLabel("Comment", { exact: true }).fill("@agent and for the target?");
  await page.keyboard.press("Control+Enter");

  const card = page.getByRole("article", { name: "Comment by Ada" });
  await expect(card.getByRole("link", { name: /Continues from an answer on Source/ })).toBeVisible();
  const [made] = JSON.parse(readFileSync(join(content, ".comments", "notes", "cont", "target.json"), "utf8")).threads;
  expect(made.origin).toEqual({ page: "notes/cont/source", thread: "th-src", comment: "ans-1", run: "r-src" });
  // Its ask runs with what the answer ran with (a model's cache is its own).
  const [here] = await (await page.request.get("/api/comments?page=notes/cont/target")).json();
  expect(here.runs[0]).toMatchObject({ model: "claude-haiku-5-5", effort: "low", status: "queued" });

  // Back to where it came from: the answer says where it went on.
  await card.getByRole("link", { name: /Continues from an answer on Source/ }).click();
  await expect(page).toHaveURL(/\/notes\/cont\/source#thread-th-src$/);
  await expect(page.locator('[data-comment="ans-1"]').getByRole("link", { name: /Continued in a thread on Target/ })).toBeVisible();
});

test("starting a new thread from an answer can be dropped; only an agent's answer can be continued", async ({ page }) => {
  mkdirSync(join(content, "notes", "cont"), { recursive: true });
  mkdirSync(join(content, ".comments", "notes", "cont"), { recursive: true });
  writeFileSync(join(content, "notes", "cont", "drop.md"), "# Drop\n\nA page.\n");
  const thread = {
    id: "th-drop",
    anchor: null,
    resolved: false,
    comments: [
      { id: "d-ask", author: person, created: ago(10), body: "@agent look" },
      { id: "d-ans", author: agent, created: ago(8), body: "Looked.", parent: "d-ask", run: "r-drop" },
      { id: "d-note", author: person, created: ago(7), body: "A note of mine.", parent: "d-ans" },
    ],
  };
  writeFileSync(join(content, ".comments", "notes", "cont", "drop.json"), JSON.stringify({ threads: [thread] }));
  answered("r-drop", "notes/cont/drop", "th-drop", "d-ask");

  await page.goto("/notes/cont/drop");
  await page.getByRole("button", { name: /Comments/ }).click();
  await expect(page.locator('[data-comment="d-note"]').getByRole("button", { name: "Branch", exact: true })).toHaveCount(0); // a person's
  await page.locator('[data-comment="d-ans"]').getByRole("button", { name: "Branch", exact: true }).click();
  await page.getByRole("menuitem", { name: /Continue in a new thread/ }).click();
  await page.getByRole("button", { name: "Don't continue from it" }).click();
  await expect(page.getByText("Continues from the answer")).toHaveCount(0);
  await expect(page.getByLabel("Comment", { exact: true })).toBeVisible(); // still a new comment, a plain one
});

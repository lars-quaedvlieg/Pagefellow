import { expect, test } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A thread is a tree: replies can branch off an earlier answer, and one branch shows at a time.
const content = process.env.E2E_CONTENT!;

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+Z$/, "+00:00");
const person = { name: "Ada", agent: false, guest: false };
const agent = { name: "Agent", agent: true, guest: false };
const comment = (id: string, minutes: number, body: string, parent: string | null, by = person) => ({
  id,
  author: by,
  created: ago(minutes),
  body,
  parent,
});

test("one branch shows at a time; a switcher shows the others, and a reply can branch from an earlier answer", async ({ page }) => {
  mkdirSync(join(content, "notes", "forks"), { recursive: true });
  mkdirSync(join(content, ".comments", "notes", "forks"), { recursive: true });
  writeFileSync(join(content, "notes", "forks", "tree.md"), "# Tree\n\nA sum that telescopes.\n");
  const file = join(content, ".comments", "notes", "forks", "tree.json");
  const thread = {
    id: "th-tree",
    anchor: null,
    resolved: false,
    comments: [
      comment("ask-1", 10, "@agent prove it", null),
      comment("ans-1", 9, "Step one: the terms cancel.", "ask-1", agent),
      comment("ask-2", 8, "@agent now bound the tail", "ans-1"),
      comment("ans-2", 7, "The tail is below one half.", "ask-2", agent),
      comment("ask-3", 6, "@agent try it with generating functions", "ans-1"),
      comment("ans-3", 5, "With generating functions: 1/(1-x).", "ask-3", agent),
    ],
  };
  writeFileSync(file, JSON.stringify({ threads: [thread] }));

  await page.goto("/.inbox/th-tree/notes/forks/tree");
  const shown = page.getByRole("article", { name: "Thread on Tree" });
  await expect(shown.getByText("With generating functions: 1/(1-x).")).toBeVisible({ timeout: 10_000 }); // the latest branch
  await expect(shown.getByText("The tail is below one half.")).toHaveCount(0);
  await expect(shown.getByRole("group", { name: "Branch 2 of 2" })).toBeVisible();

  await shown.getByRole("button", { name: "Previous branch" }).click();
  await expect(shown.getByText("The tail is below one half.")).toBeVisible();
  await expect(shown.getByText("With generating functions")).toHaveCount(0);
  await expect(shown.getByRole("group", { name: "Branch 1 of 2" })).toContainText("Newer in another branch");

  // From step one again: a third branch.
  await shown.locator('[data-comment="ans-1"]').getByRole("button", { name: "Branch", exact: true }).click(); // shown without a hover
  await page.getByRole("menuitem", { name: /Branch here, in this thread/ }).click();
  await expect(page.getByText("A new branch after Agent: “Step one: the terms cancel.”")).toBeVisible();
  await page.getByLabel("Reply", { exact: true }).fill("A third way, by hand.");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(shown.getByText("A third way, by hand.")).toBeVisible();
  await expect(shown.getByRole("group", { name: "Branch 3 of 3" })).toBeVisible();
  await expect
    .poll(() => JSON.parse(readFileSync(file, "utf8")).threads[0].comments.at(-1))
    .toMatchObject({ body: "A third way, by hand.", parent: "ans-1" });

  // Every branch from there in a list: what starts it, and when it was last written in.
  await shown.getByRole("button", { name: "Choose a branch" }).click();
  const choices = page.getByRole("menuitemradio");
  await expect(choices).toHaveCount(3);
  await expect(choices.nth(2)).toContainText("A third way, by hand.");
  await expect(choices.nth(2)).toContainText("the newest");
  await page.getByRole("menuitemradio", { name: /now bound the tail/ }).click();
  await expect(shown.getByText("The tail is below one half.")).toBeVisible();
  await expect(shown.getByRole("group", { name: "Branch 1 of 3" })).toBeVisible();

  // On the page, the thread's card shows the branch chosen, the same way.
  await page.goto("/notes/forks/tree");
  await page.getByRole("button", { name: /Comments/ }).click();
  await expect(page.getByRole("group", { name: "Branch 1 of 3" })).toBeVisible();
});

test("the branch chosen stays: the thread opened again or reloaded shows it, and something new in another is a click away", async ({
  page,
}) => {
  mkdirSync(join(content, "notes", "forks"), { recursive: true });
  mkdirSync(join(content, ".comments", "notes", "forks"), { recursive: true });
  writeFileSync(join(content, "notes", "forks", "kept.md"), "# Kept\n\nA sum that telescopes.\n");
  const file = join(content, ".comments", "notes", "forks", "kept.json");
  const thread = {
    id: "th-kept",
    anchor: null,
    resolved: false,
    comments: [
      comment("k-ask-1", 10, "@agent prove it", null),
      comment("k-ans-1", 9, "Step one: the terms cancel.", "k-ask-1", agent),
      comment("k-ask-2", 8, "@agent now bound the tail", "k-ans-1"),
      comment("k-ans-2", 7, "The tail is below one half.", "k-ask-2", agent),
      comment("k-ask-3", 6, "@agent try it with generating functions", "k-ans-1"),
      comment("k-ans-3", 5, "With generating functions: 1/(1-x).", "k-ask-3", agent),
    ],
  };
  writeFileSync(file, JSON.stringify({ threads: [thread] }));
  const shown = page.getByRole("article", { name: "Thread on Kept" });
  const open = () => page.goto("/.inbox/th-kept/notes/forks/kept");

  await open();
  await expect(shown.getByRole("group", { name: "Branch 2 of 2" })).toBeVisible({ timeout: 10_000 }); // the latest, until one is chosen
  await shown.getByRole("button", { name: "Previous branch" }).click();
  await expect(shown.getByText("The tail is below one half.")).toBeVisible();

  await page.goto("/.inbox");
  await open(); // opened again
  await expect(shown.getByRole("group", { name: "Branch 1 of 2" })).toBeVisible({ timeout: 10_000 });
  await expect(shown.getByText("The tail is below one half.")).toBeVisible();
  await page.reload(); // as after a deploy
  await expect(shown.getByRole("group", { name: "Branch 1 of 2" })).toBeVisible({ timeout: 10_000 });

  // The agent answers in the other branch: the one chosen stays, and a button goes to the answer.
  thread.comments.push(comment("k-ans-4", 0, "And the series converges to two.", "k-ans-3", agent));
  writeFileSync(file, JSON.stringify({ threads: [thread] }));
  await page.goto("/.inbox");
  await open();
  await expect(shown.getByRole("group", { name: "Branch 1 of 2" })).toBeVisible({ timeout: 10_000 });
  const answer = shown.locator('[data-comment="k-ans-4"]');
  await expect(answer).toHaveCount(0);
  await page.getByRole("button", { name: /^New in another branch · Agent: And the series converges to two\./ }).click();
  await expect(answer).toBeInViewport();
  await expect(shown.getByRole("group", { name: "Branch 2 of 2" })).toBeVisible();
  await expect(page.getByRole("button", { name: "New in another branch" })).toHaveCount(0);
});

// The e2e hub notes asks but runs none: an ask stays queued, waiting for its answer.
test("asking again while an answer is on its way reaches the agent at work, and says so before it's sent; or beside it, if asked apart", async ({
  page,
}) => {
  mkdirSync(join(content, "notes", "beside"), { recursive: true });
  mkdirSync(join(content, ".comments", "notes", "beside"), { recursive: true });
  writeFileSync(join(content, "notes", "beside", "busy.md"), "# Busy\n\nA page being worked on.\n");
  const file = join(content, ".comments", "notes", "beside", "busy.json");
  const comments = [comment("say-1", 10, "@agent step one", null), comment("did-1", 9, "Step one is done.", "say-1", agent)];
  writeFileSync(file, JSON.stringify({ threads: [{ id: "th-busy", anchor: null, resolved: false, comments }] }));
  const written = () => JSON.parse(readFileSync(file, "utf8")).threads[0].comments;

  await page.goto("/.inbox/th-busy/notes/beside/busy");
  const shown = page.getByRole("article", { name: "Thread on Busy" });
  const box = page.getByLabel("Reply", { exact: true });
  const send = page.getByRole("button", { name: "Reply", exact: true });
  const reaches = page.getByText("The agent is still at work here: this reaches it at its next step.");
  const beside = page.getByText("The agent is still answering here.");
  const chip = page.getByRole("button", { name: /^Model and effort for this ask/ }); // what an ask of its own runs with

  // Nothing waits: an ask goes on at the end.
  await box.fill("@agent build a button");
  await expect(reaches).toHaveCount(0);
  await send.click();
  await expect(shown.getByText("build a button")).toBeVisible();
  await expect.poll(() => written().at(-1)).toMatchObject({ body: "@agent build a button", parent: "did-1" });
  const button = written().at(-1).id;

  // It waits now: a plain reply goes under it, and so does another ask, which reaches its agent.
  await box.fill("Take your time");
  await expect(reaches).toHaveCount(0);
  await box.fill("@agent oh wait, make it blue");
  await expect(reaches).toBeVisible();
  await expect(page.getByText("It's working on “build a button”")).toBeVisible();
  await expect(chip).toHaveCount(0); // it reaches an agent that runs already: nothing to choose
  await send.click();
  await expect.poll(() => written().at(-1)).toMatchObject({ body: "@agent oh wait, make it blue", parent: button });
  await expect(shown.getByLabel("Agent: On its way to the agent")).toBeVisible();
  // Its status shows at the end, where its next message comes: once, not under its ask too.
  await expect(shown.getByLabel("Agent: Queued")).toHaveCount(1);
  await expect(shown.getByText("on “build a button”")).toBeVisible();
  await expect(shown.getByRole("group", { name: /Branch/ })).toHaveCount(0); // one branch

  // Asked apart: beside it, as a run of its own.
  await box.fill("@agent what does step one do?");
  await page.getByRole("button", { name: "Ask separately" }).click();
  await expect(beside).toBeVisible();
  await expect(reaches).toHaveCount(0);
  await expect(chip).toBeVisible();
  await expect(page.getByText("A new branch after Agent: “Step one is done.”")).toBeVisible();
  await send.click();
  await expect(shown.getByRole("group", { name: "Branch 2 of 2" })).toBeVisible();
  await expect(shown.getByText("what does step one do?")).toBeVisible();
  await expect(shown.getByText("build a button")).toHaveCount(0);
  await expect.poll(() => written().at(-1)).toMatchObject({ body: "@agent what does step one do?", parent: "did-1" });

  // Apart, then not after all: it reaches the one at work on this branch.
  await box.fill("@agent and in blue");
  await expect(page.getByText("It's working on “what does step one do?”")).toBeVisible();
  await page.getByRole("button", { name: "Ask separately" }).click();
  await page.getByRole("button", { name: "Reply at the end instead" }).click();
  await expect(reaches).toBeVisible();
  const last = written().at(-1).id;
  await send.click();
  await expect.poll(() => written().at(-1)).toMatchObject({ body: "@agent and in blue", parent: last });
});

test("a thread's first ask at work: a reply reaches its agent, with nothing above it to ask apart from", async ({ page }) => {
  mkdirSync(join(content, "notes", "beside"), { recursive: true });
  writeFileSync(join(content, "notes", "beside", "fresh.md"), "# Fresh\n\nNothing asked yet.\n");
  const on = "/api/comments?page=notes/beside/fresh";
  await expect.poll(async () => (await page.request.get(on)).status()).toBe(200);
  const thread = await (await page.request.post(on, { data: { body: "@agent look into it" } })).json();
  await page.goto("/notes/beside/fresh");
  await page.getByRole("button", { name: /Comments/ }).click();
  await page.getByRole("article", { name: /^Comment by/ }).click();
  const box = page.getByLabel("Reply", { exact: true });
  await box.fill("@agent and how long will it take?");
  await expect(page.getByText("The agent is still at work here: this reaches it at its next step.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ask separately" })).toHaveCount(0);
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(on)).json())[0].comments[1])
    .toMatchObject({ body: "@agent and how long will it take?", parent: thread.comments[0].id });
  await expect(page.getByLabel("Agent: On its way to the agent")).toBeVisible();
  await expect.poll(async () => (await (await page.request.get(on)).json())[0].runs.length).toBe(1); // no run of its own
});

import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The e2e hub notes asks but runs none (PAGEFELLOW_AGENTS=note): an ask stays queued, which is what the
// person sees before the agent starts — and can be stopped, and tried again.
const content = process.env.E2E_CONTENT!;
const logs = process.env.E2E_AGENT_LOGS!; // where the hub keeps the person's MCP servers, as Claude Code listed them

// What asks run with (Settings) is kept once for the whole hub, the person's and guests' saved together: so the tests
// that change it are all in this file, and run one after the other.
test.describe.configure({ mode: "default" });

// The page may ask for the comments once more just as a test ends: an answer a test was still changing
// then (`route.fetch`) would fail the whole run.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

// In a folder inside `notes`, not at the top: the drag tests need the top of the tree as it is.
async function openNew(page: Page, name: string, markdown: string) {
  mkdirSync(join(content, "notes", "asks"), { recursive: true });
  writeFileSync(join(content, "notes", "asks", `${name}.md`), markdown);
  await page.goto(`/notes/asks/${name}`);
  await expect(page.locator(".cm-content")).toBeVisible();
}

test("@agent in a comment asks the agent: its status shows under the comment, and it can be stopped and tried again", async ({ page }) => {
  await openNew(page, "a-ask", "# Ask\n\nThe proof uses Parseval's identity.\n");
  await page
    .locator(".cm-content")
    .getByText("The proof")
    .dblclick({ position: { x: 8, y: 8 } });
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  const box = page.getByLabel("Comment", { exact: true });
  await box.fill("Why does this hold?");
  await page.getByRole("button", { name: "@agent" }).click(); // put where the cursor is
  await expect(box).toHaveValue("Why does this hold? @agent ");
  await page.keyboard.type("explain");
  await page.keyboard.press("Control+Enter");

  const status = page.getByLabel("Agent: Queued");
  await expect(status).toBeVisible();
  await status.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByLabel("Agent: Stopped")).toBeVisible();
  await page.getByLabel("Agent: Stopped").getByRole("button", { name: "Try again" }).click();
  await expect(page.getByLabel("Agent: Queued")).toBeVisible();
});

test("a comment without @agent asks nothing", async ({ page }) => {
  await openNew(page, "a-none", "# None\n\nPlain text here.\n");
  await page
    .locator(".cm-content")
    .getByText("Plain text")
    .dblclick({ position: { x: 8, y: 8 } });
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await page.getByLabel("Comment", { exact: true }).fill("Mail me@agent.example, or write `@agent`.");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByRole("article", { name: "Comment by Ada" })).toBeVisible();
  await expect(page.getByLabel(/^Agent:/)).toHaveCount(0);
});

test("a follow-up whose conversation went cold waits: the person resumes it or starts fresh", async ({ page }) => {
  // The e2e hub runs no agents, so no conversation goes cold here: Pagefellow's answer says this one did.
  let held = true;
  const why = "Last used 3 h ago, so its cache has expired: going on writes its 400k tokens to the cache again";
  const comments = (url: URL) => url.pathname === "/api/comments" && url.searchParams.get("page") === "notes/asks/a-cold";
  await page.route(comments, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const threads = await (await route.fetch()).json();
    const cold = (run: { status: string }) => ({ ...run, status: "cold", activity: why });
    const shown = threads.map((t: { runs: { status: string }[] }) => ({ ...t, runs: held ? t.runs.map(cold) : t.runs }));
    await route.fulfill({ json: shown });
  });
  let chosen = "";
  await page.route("**/api/agent-runs/*/fresh", async (route) => {
    chosen = "fresh";
    held = false;
    await route.fulfill({
      json: {
        id: "x",
        comment: "x",
        asker: "Ada",
        guest: false,
        status: "queued",
        activity: "",
        session: null,
        created: "",
        started: null,
        finished: null,
        fresh: true,
      },
    });
  });

  await openNew(page, "a-cold", "# Cold\n\nSome text to ask about.\n");
  await page
    .locator(".cm-content")
    .getByText("Some text")
    .dblclick({ position: { x: 8, y: 8 } });
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await page.getByLabel("Comment", { exact: true }).fill("@agent and a follow-up");
  await page.keyboard.press("Control+Enter");

  const status = page.getByLabel("Agent: Cache gone cold");
  await expect(status).toBeVisible();
  await expect(status).toContainText(why);
  await expect(status.getByRole("button", { name: "Resume" })).toBeVisible();
  await expect(status.getByRole("button", { name: "Cancel" })).toBeVisible();
  await status.getByRole("button", { name: "Start fresh" }).click();
  await expect(page.getByLabel("Agent: Queued")).toBeVisible();
  expect(chosen).toBe("fresh");
});

test("the person chooses an ask's model and effort; a reply starts from the thread's, and becomes the default from there", async ({
  page,
}) => {
  const defaults = { person: { model: "claude-opus-5-6", effort: "xhigh" }, guest: { model: "claude-sonnet-5-5", effort: "low" } };
  await page.request.put("/api/agent-settings", { data: defaults }); // as a fresh hub has them
  await openNew(page, "a-choose", "# Choose\n\nThe series converges uniformly.\n");
  await page
    .locator(".cm-content")
    .getByText("The series")
    .dblclick({ position: { x: 8, y: 8 } });
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  const box = page.getByLabel("Comment", { exact: true });
  await box.fill("Is this right?");
  await expect(page.getByRole("button", { name: /^Model and effort/ })).toHaveCount(0); // no ask, nothing to choose
  await box.fill("@agent is this right?");
  await page.getByRole("button", { name: "Model and effort for this ask: Opus 5.6, xhigh" }).click();
  await page.getByRole("radio", { name: "Haiku 5.5" }).click();
  await page.getByRole("radio", { name: "low" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Model and effort for this ask: Haiku 5.5, low" })).toBeVisible();
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(page.getByLabel("Agent: Queued")).toContainText("Haiku 5.5 · low");

  // A follow-up keeps the thread's model; another one warns that it reads the conversation again. (Stopped
  // first: a reply asking @agent while it's at work would reach it, with nothing to choose.)
  await page.getByLabel("Agent: Queued").getByRole("button", { name: "Stop" }).click();
  await expect(page.getByLabel("Agent: Stopped")).toBeVisible();
  const reply = page.getByLabel("Reply", { exact: true });
  await reply.fill("@agent and check the bound too");
  await page.getByRole("button", { name: "Model and effort for this ask: Haiku 5.5, low" }).click();
  await page.getByRole("radio", { name: "Sonnet 5.5" }).click();
  await expect(page.getByText("Another model can't use its cache")).toBeVisible();
  await page.getByRole("button", { name: "Make default" }).click();
  await expect(page.getByText("Your asks now run with Sonnet 5.5 · low unless you choose")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("combobox", { name: "Your asks: model" })).toHaveText("Sonnet 5.5");
  await expect(page.getByRole("combobox", { name: "Your asks: effort" })).toHaveText("low");
  await page.getByRole("combobox", { name: "Guests' asks: effort" }).click();
  await page.getByRole("option", { name: "medium" }).click();
  await expect.poll(async () => (await (await page.request.get("/api/agent-settings")).json()).guest.effort).toBe("medium");
  await page.request.put("/api/agent-settings", { data: defaults });
});

test("the person sets what helpers run with, and whether a run goes on by itself after the usage limit", async ({ page }) => {
  await page.goto("/notes/math");
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("combobox", { name: "Helpers: model" })).toHaveText("Sonnet 5.5");
  const goOn = page.getByRole("switch", { name: /Go on after the usage limit/ });
  await expect(goOn).toBeChecked();
  await goOn.click();
  await expect.poll(async () => (await (await page.request.get("/api/agent-settings")).json()).after_limit).toBe(false);
  await goOn.click();
  await expect.poll(async () => (await (await page.request.get("/api/agent-settings")).json()).after_limit).toBe(true);
});

test("a server on another machine says which, and is asked again as its menu opens", async ({ page }) => {
  const listed = join(logs, "servers.json");
  mkdirSync(logs, { recursive: true });
  const clo = { name: "clo3d", label: "clo3d", where: "this machine", status: "offline", machine: "laptop" };
  writeFileSync(listed, JSON.stringify({ servers: [{ ...clo, reads: [], others: [] }] }));
  try {
    let answer = () => {};
    const asked = new Promise<void>((resolve) => (answer = resolve));
    let on = false; // the laptop: off at first, on by the second look
    await page.route("**/api/agent-settings/servers", async (route) => {
      const settings = await (await page.request.get("/api/agent-settings")).json();
      if (!on) await asked;
      await route.fulfill({ json: { ...settings, servers: [{ ...clo, status: on ? "connected" : "offline" }] } });
    });
    await openNew(page, "a-machine", "# Machine\n\nThe dress, as a pattern.\n");
    await page
      .locator(".cm-content")
      .getByText("The dress")
      .dblclick({ position: { x: 8, y: 8 } });
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await page.getByLabel("Comment", { exact: true }).fill("@agent draw it");
    const menu = page.getByRole("button", { name: /^Model and effort for this ask/ });
    await menu.click();
    await expect(page.getByRole("switch", { name: "clo3d (on laptop)" })).toBeVisible();
    await expect(page.getByText("checking")).toBeVisible();
    answer();
    await expect(page.getByText("offline")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText("offline")).toHaveCount(0); // closed: opening it again asks again
    on = true;
    await menu.click();
    await expect(page.getByText("on laptop")).toBeVisible();
    await expect(page.getByText("checking")).toHaveCount(0);
    await expect(page.getByText("offline")).toHaveCount(0);
  } finally {
    rmSync(listed, { force: true });
  }
});

test("the person's MCP servers are off unless switched on: for one ask in its menu, or for every ask in Settings", async ({ page }) => {
  // What the hub that runs agents keeps of the person's servers (`AgentRuns.keep_servers`): this one runs none, so it's written here.
  const listed = join(logs, "servers.json");
  mkdirSync(logs, { recursive: true });
  writeFileSync(
    listed,
    JSON.stringify({
      servers: [
        { name: "garmin", label: "garmin", where: "this machine", status: "connected" },
        { name: "claude.ai Gmail", label: "Gmail", where: "claude.ai", status: "needs-auth" },
      ],
    }),
  );
  const none = { model: "claude-opus-5-6", effort: "xhigh", servers: [] };
  const defaults = { person: none, guest: { model: "claude-sonnet-5-5", effort: "low", servers: [] } };
  try {
    await page.request.put("/api/agent-settings", { data: defaults }); // as a fresh hub has them: none
    await openNew(page, "a-servers", "# Servers\n\nHow did I sleep last night?\n");
    await page
      .locator(".cm-content")
      .getByText("How did")
      .dblclick({ position: { x: 8, y: 8 } });
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await page.getByLabel("Comment", { exact: true }).fill("@agent how did I sleep?");
    await page.getByRole("button", { name: "Model and effort for this ask: Opus 5.6, xhigh" }).click();
    await expect(page.getByText("needs-auth")).toBeVisible(); // what Claude Code said of it, beside it
    await expect(page.getByRole("switch", { name: "Gmail (claude.ai)" })).not.toBeChecked();
    await expect(page.getByRole("switch", { name: "Read only" })).toHaveCount(0); // nothing to read with yet
    await page.getByRole("switch", { name: "garmin (this machine)" }).click();
    await page.getByRole("switch", { name: "Read only" }).click();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "Model and effort for this ask: Opus 5.6, xhigh, with garmin, read only" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(page.getByLabel("Agent: Queued")).toContainText("Opus 5.6 · xhigh · garmin, read only"); // the run says what it got

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Your asks: MCP servers, None" }).click();
    await page.getByRole("switch", { name: "Gmail (claude.ai)" }).click();
    await expect
      .poll(async () => (await (await page.request.get("/api/agent-settings")).json()).person.servers)
      .toEqual(["claude.ai Gmail"]);
    await expect(page.getByRole("button", { name: "Your asks: MCP servers, Gmail" })).toBeVisible();

    // A scheduled task has its own (here, not in schedules.spec.ts: the list is one file for the whole hub).
    const task = { name: "Morning mail", prompt: "Who wrote?", page: "notes/asks/a-servers", cron: "0 6 * * *", timezone: "Europe/London" };
    const answer = await page.request.post("/api/schedules", { data: task });
    expect(answer.status()).toBe(201);
    const made = await answer.json();
    const kept = async () => {
      const tasks: { id: string }[] = await (await page.request.get("/api/schedules")).json();
      return tasks.find((each) => each.id === made.id);
    };
    await page.goto("/.scheduled");
    const card = page.getByRole("listitem", { name: "Morning mail" });
    await card.getByRole("button", { name: "Morning mail: MCP servers, Your default's: Gmail, read only" }).click();
    await expect(page.getByRole("switch", { name: "Gmail (claude.ai)" })).toBeChecked(); // what applies until it has its own
    await page.getByRole("switch", { name: "garmin (this machine)" }).click();
    await page.getByRole("switch", { name: "Gmail (claude.ai)" }).click(); // at once: goes on from the first
    await expect.poll(kept).toMatchObject({ servers: ["garmin"], read_only: true });
    await page.getByRole("switch", { name: "Gmail (claude.ai)" }).click();
    await expect.poll(kept).toMatchObject({ servers: ["claude.ai Gmail", "garmin"], read_only: true });
    await expect(page.getByRole("switch", { name: "Read only" })).toBeChecked(); // unless the person says otherwise
    await page.getByRole("switch", { name: "Read only" }).click();
    await expect.poll(kept).toMatchObject({ servers: ["claude.ai Gmail", "garmin"], read_only: false });
    await page.keyboard.press("Escape");
    await expect(card.getByRole("button", { name: "Morning mail: MCP servers, Gmail +1", exact: true })).toBeVisible();
    await page.request.delete(`/api/schedules/${made.id}`);
  } finally {
    rmSync(listed, { force: true });
    await page.request.put("/api/agent-settings", { data: defaults });
  }
});

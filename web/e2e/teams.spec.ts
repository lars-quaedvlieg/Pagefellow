import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STATE } from "../src/brand";

// Agent teams (an agent at work asks helpers, in a folder the person made a team) and runs the plan's usage
// limit stopped. The e2e hub runs no agents: the runs are written here as a hub running them would keep them.
const content = process.env.E2E_CONTENT!;

const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString().replace(/\.\d+Z$/, "+00:00");
const person = { name: "Ada", agent: false, guest: false };
const agent = { name: "Agent", agent: true, guest: false };

function setUp() {
  rmSync(join(content, "crew"), { recursive: true, force: true });
  mkdirSync(join(content, "crew"), { recursive: true });
  mkdirSync(join(content, ".comments", "crew"), { recursive: true });
  writeFileSync(join(content, "crew", "index.md"), "# Crew\n");
  writeFileSync(join(content, "crew", "plan.md"), "# Plan\n\nWhat to build.\n");
  const thread = (id: string, comments: object[]) => ({ id, anchor: null, resolved: false, comments });
  const threads = [
    thread("th-lead", [
      { id: "ask-lead", author: person, created: at(-20), body: "@agent plan it, with helpers" },
      { id: "ans-lead", author: agent, created: at(-5), body: "Planned; a helper checked the numbers.", parent: "ask-lead", run: "r-lead" },
    ]),
    thread("th-helper", [
      { id: "ask-helper", author: agent, created: at(-15), body: "Check the plan's numbers" },
      { id: "ans-helper", author: agent, created: at(-10), body: "The numbers add up.", parent: "ask-helper", run: "r-helper" },
    ]),
    thread("th-limited", [{ id: "ask-limited", author: person, created: at(-10), body: "@agent write the long report" }]),
  ];
  writeFileSync(join(content, ".comments", "crew", "plan.json"), JSON.stringify({ threads }));
  const insert =
    "import sqlite3, sys, json; db = sqlite3.connect(sys.argv[1], timeout=10)\n" +
    "for r in json.loads(sys.argv[2]):\n" +
    "    db.execute('INSERT OR REPLACE INTO agent_runs (id, path, thread, comment, asker, guest, status, activity, session, created, started," +
    ' finished, fresh, model, effort, lead, told, resumes, carry_on) VALUES (?, "crew/plan", ?, ?, "Ada", 0, ?, ?, "sess", ?, ?, ?, 0,' +
    " ?, ?, ?, ?, ?, ?)', r)\n" +
    "db.execute(\"DELETE FROM agent_teams WHERE path = 'crew'\")\n" +
    "db.commit()";
  const runs = [
    ["r-lead", "th-lead", "ask-lead", "answered", "", at(-20), at(-20), at(-5), "claude-opus-5-5", "xhigh", null, null, null, 0],
    [
      "r-helper",
      "th-helper",
      "ask-helper",
      "answered",
      "",
      at(-15),
      at(-15),
      at(-10),
      "claude-sonnet-5-5",
      "medium",
      "r-lead",
      at(-10),
      null,
      0,
    ],
    [
      "r-limited",
      "th-limited",
      "ask-limited",
      "limited",
      "The plan's usage limit stopped it",
      at(-10),
      at(-10),
      at(-8),
      "claude-opus-5-5",
      "xhigh",
      null,
      null,
      at(125),
      1,
    ],
  ];
  execFileSync("python3", ["-c", insert, join(content, STATE, "state.sqlite"), JSON.stringify(runs)]);
}

async function openComments(page: Page) {
  await page.goto("/crew/plan");
  await page.getByRole("button", { name: /Comments/ }).click();
}

test("an agent's helpers show under its answer, each with its thread; a helper says it is one", async ({ page }) => {
  setUp();
  await openComments(page);
  const lead = page.getByLabel("Agent: Answered").filter({ has: page.getByRole("button", { name: "1 helper" }) });
  await lead.getByRole("button", { name: "1 helper" }).click();
  const helpers = lead.getByRole("list", { name: "Helpers" });
  await expect(helpers.getByRole("listitem")).toContainText("Answered");
  await expect(helpers.getByRole("link", { name: /Plan · Sonnet 5\.5/ })).toBeVisible();
  await helpers.getByRole("link", { name: /Plan/ }).click();
  await expect(page).toHaveURL(/#thread-th-helper$|\/crew\/plan$/);
  await expect(page.getByText("The numbers add up.")).toBeVisible();
  await expect(page.getByLabel("Agent: Answered").filter({ hasText: "· helper" })).toBeVisible();
});

test("a run the usage limit stopped says when it goes on by itself, and can go on now", async ({ page }) => {
  setUp();
  await openComments(page);
  const limited = page.getByLabel("Agent: Usage limit reached");
  await expect(limited).toContainText(/It goes on by itself at .+, when the limit resets\./);
  await limited.getByRole("button", { name: "Go on now" }).click();
  await expect(page.getByLabel("Agent: Queued")).toBeVisible(); // nothing runs agents here: it stays queued
});

test("the person makes a folder an agent team from its menu, and sets what helpers run with", async ({ page }) => {
  setUp();
  await page.goto("/crew/plan");
  const tree = page.getByRole("list", { name: "Page tree" });
  await tree.getByRole("link", { name: "Crew", exact: true }).hover();
  await page.getByRole("button", { name: "More for Crew", exact: true }).click();
  await page.getByRole("menuitem", { name: "Make it an agent team" }).click();
  await expect(page.getByText("Crew is an agent team: agents at work in it ask helpers without your OK")).toBeVisible();
  expect(await (await page.request.get("/api/agent-teams")).json()).toContain("crew");
  await tree.getByRole("link", { name: "Crew", exact: true }).hover();
  await page.getByRole("button", { name: "More for Crew", exact: true }).click();
  await page.getByRole("menuitem", { name: "Stop being an agent team" }).click();
  await expect(page.getByText("Crew is no longer an agent team")).toBeVisible();
  expect(await (await page.request.get("/api/agent-teams")).json()).not.toContain("crew");

  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("combobox", { name: "Helpers: model" })).toHaveText("Sonnet 5.5");
  const goOn = page.getByRole("switch", { name: /Go on after the usage limit/ });
  await expect(goOn).toBeChecked();
  await goOn.click();
  await expect.poll(async () => (await (await page.request.get("/api/agent-settings")).json()).after_limit).toBe(false);
  await goOn.click();
  await expect.poll(async () => (await (await page.request.get("/api/agent-settings")).json()).after_limit).toBe(true);
});

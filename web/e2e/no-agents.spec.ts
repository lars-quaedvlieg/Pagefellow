import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A hub without agents (`PAGEFELLOW_AGENTS` not set): comments work as ever, and nothing offers to ask one.
// The e2e hub has them, so here it says it doesn't, as such a hub does (tests/test_agents.py).
const content = process.env.E2E_CONTENT!;

const comment = (id: string, minute: number, body: string, parent: string | null, agent = false) => ({
  id,
  author: { name: agent ? "Agent" : "Ada", agent, guest: false },
  created: `2026-12-09T10:0${minute}:00+00:00`,
  body,
  parent,
});

test("a hub without agents offers none: not in comments, the settings or a share; what one answered before stays", async ({ page }) => {
  mkdirSync(join(content, "notes", "quiet"), { recursive: true });
  mkdirSync(join(content, ".comments", "notes", "quiet"), { recursive: true });
  writeFileSync(join(content, "notes", "quiet", "q-page.md"), "# Quiet\n\nNobody to ask.\n");
  const comments = [
    comment("q-ask", 1, "@agent why?", null),
    comment("q-ans", 2, "Because.", "q-ask", true),
    comment("q-thx", 3, "Thanks!", "q-ans"),
  ];
  const thread = { id: "th-quiet", anchor: null, resolved: false, comments };
  writeFileSync(join(content, ".comments", "notes", "quiet", "q-page.json"), JSON.stringify({ threads: [thread] }));
  await page.route("**/api/me", async (route) => {
    const me = await (await route.fetch()).json();
    await route.fulfill({ json: { ...me, agents: false } });
  });
  const asked: string[] = [];
  page.on("request", (request) => void (request.url().includes("/api/agent-") && asked.push(request.url())));

  // In the thread: the answer is there, a reply is a reply.
  await page.goto("/.inbox/th-quiet/notes/quiet/q-page");
  const shown = page.getByRole("article", { name: "Thread on Quiet" });
  await expect(shown.getByText("Because.")).toBeVisible();
  await expect(shown.getByRole("button", { name: "Branch", exact: true })).toHaveCount(0);
  const reply = page.getByLabel("Reply", { exact: true });
  await expect(reply).toHaveAttribute("placeholder", "Reply…");
  await reply.fill("@agent still there?"); // only text here
  await expect(page.getByRole("button", { name: "@agent" })).toHaveCount(0);
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(shown.getByText("@agent still there?")).toBeVisible();

  // Beside the page, in the settings, in a share.
  await page.goto("/notes/quiet/q-page");
  await page.getByRole("button", { name: /Comments/ }).click();
  await expect(page.getByRole("article", { name: "Comment by Ada" })).toBeVisible();
  await page.getByRole("button", { name: "Share page" }).click();
  const share = page.getByRole("dialog", { name: "Share Quiet" });
  await share.getByLabel("They can comment").click();
  await expect(share.getByText("They can resolve their own threads")).toBeVisible();
  await expect(share.getByText("They can ask @agent")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+,");
  await expect(page.getByRole("heading", { name: "Theme" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Agents" })).toHaveCount(0);
  expect(asked).toEqual([]);
});

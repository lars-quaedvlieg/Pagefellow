import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Scheduled tasks: asks of @agent that come by themselves. The e2e hub runs no agents (PAGEFELLOW_AGENTS=note),
// so nothing comes due by itself here; "Run now" makes the thread and its ask all the same, which stays queued.
const content = process.env.E2E_CONTENT!;

test("the person sees a scheduled task, pauses it, runs it now, reads its thread and deletes it", async ({ page }) => {
  mkdirSync(join(content, "notes", "tasks"), { recursive: true });
  writeFileSync(join(content, "notes", "tasks", "s-weekly.md"), "# Weekly notes\n\nWhat happened this week.\n");
  const made = await page.request.post("/api/schedules", {
    data: {
      name: "Weekly tidy-up",
      prompt: "Look through **this week's** changes and tidy up.",
      page: "notes/tasks/s-weekly",
      cron: "0 9 * * 1",
      timezone: "Europe/London",
    },
  });
  expect(made.status()).toBe(201);

  await page.goto("/");
  await page.getByRole("link", { name: "Scheduled" }).click();
  await expect(page.getByRole("heading", { name: "Scheduled", level: 1 })).toBeVisible();
  const card = page.getByRole("listitem", { name: "Weekly tidy-up" });
  await expect(card).toContainText("At 09:00 on Monday");
  await expect(card).toContainText("Not yet");
  await expect(card).toContainText("Look through this week's changes and tidy up."); // the prompt, as Markdown
  await expect(card).not.toContainText("**");

  await card.getByRole("button", { name: "Pause" }).click();
  await expect(card.getByText("Paused", { exact: true })).toBeVisible();
  await expect(card.getByText("Next")).toHaveCount(0);
  await card.getByRole("button", { name: "Resume" }).click();
  await expect(card.getByText("Paused", { exact: true })).toHaveCount(0);
  await expect(card.getByText("Next")).toBeVisible();

  await card.getByRole("button", { name: "Run now" }).click();
  await expect(card).toContainText("Queued");
  await card.getByRole("link", { name: "Open its thread" }).click();
  // The thread's first comment is the task's: its name and "Scheduled", not the person's name.
  const ask = page.locator("li[data-comment]").first();
  await expect(ask).toContainText("Weekly tidy-up");
  await expect(ask).toContainText("Scheduled");
  await expect(ask).toContainText("Look through this week's changes and tidy up.");
  await expect(page.getByLabel("Agent: Queued")).toBeVisible();

  await page.getByRole("link", { name: "Scheduled" }).click();
  await card.getByRole("button", { name: "Delete Weekly tidy-up" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(card).toHaveCount(0);
});

test("with none, the view says how to set one up", async ({ page }) => {
  await page.route("**/api/schedules", (route) => route.fulfill({ json: [] }));
  await page.goto("/.scheduled");
  await expect(page.getByText("No scheduled tasks yet")).toBeVisible();
  await expect(page.getByText(/ask @agent in any comment/)).toBeVisible();
});

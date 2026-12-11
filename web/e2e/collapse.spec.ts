import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The comments beside a page stay short: a long thread shows its ends until it's selected, a long
// comment shows its first lines, and a thread folds to a line (per device) until something new comes.
const content = process.env.E2E_CONTENT!;

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+Z$/, "+00:00");
const person = { name: "Ada", agent: false, guest: false };
const agent = { name: "Agent", agent: true, guest: false };
const comment = (id: string, minutes: number, body: string, by = person) => ({ id, author: by, created: ago(minutes), body });
const long = Array.from({ length: 30 }, (_, i) => `- Step ${i + 1} of the long answer.`).join("\n");

test("long threads show their ends, long comments their start, and threads fold", async ({ page }) => {
  mkdirSync(join(content, "notes", "fold"), { recursive: true });
  mkdirSync(join(content, ".comments", "notes", "fold"), { recursive: true });
  writeFileSync(join(content, "notes", "fold", "long.md"), "# Long\n\nA page with a long thread.\n");
  const threads = [
    {
      id: "th-long",
      anchor: null,
      resolved: false,
      comments: [
        comment("c1", 10, "How does the proof start?"),
        comment("c2", 9, "With the base case.", agent),
        comment("c3", 8, "And then?"),
        comment("c4", 7, "The step.", agent),
        comment("c5", 6, "Write it all out."),
        comment("c6", 5, `All of it:\n\n${long}`, agent),
      ],
    },
    { id: "th-short", anchor: null, resolved: false, comments: [comment("s1", 4, "A short one.", agent)] },
  ];
  writeFileSync(join(content, ".comments", "notes", "fold", "long.json"), JSON.stringify({ threads }));

  await page.goto("/notes/fold/long");
  await page.getByRole("button", { name: /Comments/ }).click();
  const card = page.getByRole("article", { name: "Comment by Ada" });

  // Not selected: its first comment and latest two, and how many between.
  await expect(card.getByText("How does the proof start?")).toBeVisible();
  await expect(card.getByRole("button", { name: "3 earlier replies" })).toBeVisible();
  await expect(card.getByText("With the base case.")).toHaveCount(0);
  await expect(card.getByText("Write it all out.")).toBeVisible();

  // The long answer shows its start; "Show all" the rest.
  const last = card.getByText("Step 30 of the long answer.");
  await expect(card.getByText("Step 1 of the long answer.")).toBeInViewport();
  await expect(card.getByRole("button", { name: "Show all" })).toBeVisible();
  const cut = await card.locator('[data-comment="c6"]').boundingBox();
  expect(cut!.height).toBeLessThan(400);
  await card.getByRole("button", { name: "Show all" }).click();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await card.getByRole("button", { name: "Show less" }).click();
  await expect(card.getByRole("button", { name: "Show all" })).toBeVisible();

  // Selected, it shows whole.
  await card.getByRole("button", { name: "3 earlier replies" }).click();
  await expect(card.getByText("With the base case.")).toBeVisible();
  await expect(card.getByLabel("Reply", { exact: true })).toBeVisible();

  // Folded: a line, kept on this device.
  await card.getByRole("button", { name: "Collapse thread" }).click();
  await expect(card).toContainText("Ada: How does the proof start?");
  await expect(card).toContainText("5 replies");
  await expect(card.getByText("Write it all out.")).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: /Comments/ }).click();
  await expect(card.getByRole("button", { name: "Expand thread" })).toBeVisible();
  await expect(card.getByText("Write it all out.")).toHaveCount(0);

  // Something new in it unfolds it: a reply is never hidden.
  const replied = await page.request.post("/api/comments/th-long/replies?page=notes/fold/long", { data: { body: "One more thing." } });
  expect(replied.ok()).toBe(true);
  await page.reload();
  await page.getByRole("button", { name: /Comments/ }).click();
  await expect(card.getByText("One more thing.")).toBeVisible();

  // All at once.
  await page.getByRole("button", { name: "Collapse all" }).click();
  await expect(page.getByRole("button", { name: "Expand thread" })).toHaveCount(2);
  await page.getByRole("button", { name: "Expand all" }).click();
  await expect(page.getByRole("button", { name: "Collapse thread" })).toHaveCount(2);

  // A folded thread opens again by clicking it.
  await card.getByRole("button", { name: "Collapse thread" }).click();
  await card.click();
  await expect(card.getByLabel("Reply", { exact: true })).toBeVisible();
});

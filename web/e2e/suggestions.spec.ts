import { expect, test } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const content = process.env.E2E_CONTENT!;

/** A page with an agent's suggestion on it, as Pagefellow keeps one (`.comments/<page>.json`). */
function withSuggestion(name: string, text: string, original: string, replacement: string): string {
  const file = join(content, `${name}.md`);
  writeFileSync(file, text);
  const at = text.indexOf(original);
  const thread = {
    id: `s-${name}`,
    anchor: {
      quote: original,
      prefix: text.slice(Math.max(0, at - 32), at),
      suffix: text.slice(at + original.length, at + original.length + 32),
      start: at,
    },
    resolved: false,
    comments: [{ id: "c1", author: { name: "Claude Code", agent: true }, created: "2026-10-04T08:00:00+00:00", body: "Friendlier" }],
    suggestion: { original, replacement, outcome: null },
  };
  mkdirSync(join(content, ".comments"), { recursive: true });
  writeFileSync(join(content, ".comments", `${name}.json`), JSON.stringify({ threads: [thread] }));
  return file;
}

test("an agent's suggestion shows in the page like a tracked change, and accepting puts it in", async ({ page }) => {
  const file = withSuggestion("suggested", "# Suggested\n\nHello there, reader.\n", "Hello there", "Hi");
  await page.goto("/suggested");
  await expect(page.locator(".cm-suggested")).toHaveText("Hello there"); // struck through
  await expect(page.locator(".cm-suggested-insert")).toHaveText("Hi"); // the new text after it
  await page.locator(".cm-suggested-insert").click(); // opens its thread
  const card = page.getByRole("article", { name: "Suggestion by Claude Code" });
  await expect(card).toContainText("Suggested change");
  await card.getByRole("button", { name: "Accept" }).click();
  await expect.poll(() => readFileSync(file, "utf8")).toBe("# Suggested\n\nHi, reader.\n");
  await expect(page.getByText("Accepted Claude Code's suggestion")).toBeVisible(); // resolved now: the notice says so
  await expect(page.locator(".cm-suggested")).toHaveCount(0);
});

test("rejecting a suggestion leaves the page as it is", async ({ page }) => {
  const file = withSuggestion("rejected", "# Rejected\n\nKeep these words.\n", "these words", "those words");
  await page.goto("/rejected");
  await page.locator(".cm-suggested").click();
  const card = page.getByRole("article", { name: "Suggestion by Claude Code" });
  await card.getByRole("button", { name: "Reject" }).click();
  await expect(page.getByText("Rejected Claude Code's suggestion")).toBeVisible();
  await page.getByRole("button", { name: /Show resolved/ }).click();
  await expect(card.locator('[data-slot="badge"]', { hasText: "Rejected" })).toBeVisible(); // and the thread keeps what was decided
  expect(readFileSync(file, "utf8")).toBe("# Rejected\n\nKeep these words.\n");
});

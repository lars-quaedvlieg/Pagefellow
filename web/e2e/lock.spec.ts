import { expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const content = process.env.E2E_CONTENT!;

test("a page locked for agents: its menu locks it, the page and the tree say so, and it unlocks again", async ({ page }) => {
  const file = join(content, "lockable.md");
  writeFileSync(file, "# Lockable\n\nKeep this as it is.\n");
  await page.goto("/lockable");
  const tree = page.getByRole("list", { name: "Page tree" });
  const item = tree.getByRole("link", { name: "Lockable" });
  await item.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Lock for agents" }).click();

  await expect.poll(() => readFileSync(file, "utf8")).toBe("---\nlocked: true\n---\n# Lockable\n\nKeep this as it is.\n");
  await expect(page.getByLabel("Page properties")).toContainText("Locked for agents"); // its front matter, as a row
  await expect(tree.getByLabel("Locked for agents")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Lockable", level: 1 })).toHaveCount(1); // the title, once

  await item.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Unlock for agents" }).click();
  await expect.poll(() => readFileSync(file, "utf8")).toBe("# Lockable\n\nKeep this as it is.\n");
  await expect(page.getByLabel("Page properties")).toHaveCount(0);
});

import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { openNew } from "./files";

const read = (file: string) => readFileSync(file, "utf8");

test("a page's icon shows before its title, in the sidebar and the tab; not among its properties", async ({ page }) => {
  await openNew(page, "icon-shown", "---\nicon: 🚀\ntags: [a]\n---\n# Launch plan\n\nText.\n");
  await expect(page.locator(".cm-title-icon")).toHaveText("🚀");
  await expect(page.locator(".cm-properties")).not.toContainText("icon");
  for (const where of [page.getByRole("list", { name: "Page tree" }), page.getByRole("navigation", { name: "breadcrumb" })])
    await expect(where.getByRole("link", { name: "Launch plan" }).locator('[data-icon="page"]')).toHaveText("🚀");
  await expect(page).toHaveTitle(/^🚀 Launch plan/);
  // The tab's icon stays Pagefellow's own: the page's emoji is in its title.
  const icons = await page
    .locator('link[rel="icon"]')
    .evaluateAll((links) => links.map((l) => (l as HTMLLinkElement).getAttribute("href")));
  expect(icons).toEqual(["/favicon.ico", "/icon.png"]);
});

test("Add icon picks an emoji into the front matter; clicking the icon changes or removes it", async ({ page }) => {
  const file = await openNew(page, "icon-pick", "# Plans\n\nText.\n");
  await page.getByText("Text.").click(); // editing
  await page.getByRole("button", { name: "Add icon" }).click();
  await page.getByRole("searchbox", { name: "Search emoji" }).fill("rocket");
  await page.locator('[data-slot="emoji-picker-emoji"]', { hasText: /^🚀$/ }).click();
  await expect.poll(() => read(file)).toBe("---\nicon: 🚀\n---\n# Plans\n\nText.\n");
  await expect(page.locator(".cm-title-icon")).toHaveText("🚀");
  await expect(page.getByRole("button", { name: "Add icon" })).toHaveCount(0);
  await page.getByRole("button", { name: "Change the page's icon" }).click();
  await page.getByRole("button", { name: "Remove" }).click();
  await expect.poll(() => read(file)).toBe("# Plans\n\nText.\n");
});

test("/icon opens the picker too", async ({ page }) => {
  const file = await openNew(page, "icon-slash", "---\ntags: [a]\n---\n# Notes\n\nText.\n");
  await page.getByText("Text.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/icon");
  await page.getByRole("option", { name: /Page icon/ }).click();
  await expect(page.getByRole("searchbox", { name: "Search emoji" })).toBeFocused(); // ready to type in
  await page.keyboard.type("turtle");
  await page.locator('[data-slot="emoji-picker-emoji"]', { hasText: /^🐢$/ }).click();
  await expect.poll(() => read(file)).toBe("---\nicon: 🐢\ntags: [a]\n---\n# Notes\n\nText.\n\n");
});

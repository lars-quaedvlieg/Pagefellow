import { expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const content = process.env.E2E_CONTENT!;

test("the theme follows the device until one is chosen in the settings, and the choice is remembered", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const html = page.locator("html");
  await expect(html).toHaveClass(/\bdark\b/);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("radio", { name: "Light" }).click();
  await expect(html).not.toHaveClass(/\bdark\b/);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Test home" })).toBeVisible();
  await expect(html).not.toHaveClass(/\bdark\b/);
  await page.keyboard.press("Control+,");
  await page.getByRole("radio", { name: "System" }).click();
  await expect(html).toHaveClass(/\bdark\b/);
});

test("bionic reading bolds the start of each word in the text, never in the page's file", async ({ page }) => {
  const markdown = "# Reading\n\nPlain words with `some code` and a [link](https://example.com) here.\n";
  writeFileSync(join(content, "bionic.md"), markdown);
  await page.goto("/bionic");
  await expect(page.locator(".cm-content")).toContainText("Plain words");
  await expect(page.locator(".cm-bionic")).toHaveCount(0);

  const bionicSwitch = page.getByRole("switch", { name: "Bionic reading" });
  await page.getByRole("button", { name: "Settings" }).click();
  await bionicSwitch.click();
  await page.keyboard.press("Escape");
  const starts = ["Pla", "wor", "wi", "a", "a", "he"]; // not the heading, the code or the link
  await expect(page.locator(".cm-bionic")).toHaveText(starts);
  expect(readFileSync(join(content, "bionic.md"), "utf8")).toBe(markdown);

  await page.reload();
  await expect(page.locator(".cm-bionic")).toHaveText(starts);
  await page.keyboard.press("Control+,");
  await bionicSwitch.click();
  await expect(page.locator(".cm-bionic")).toHaveCount(0);
});

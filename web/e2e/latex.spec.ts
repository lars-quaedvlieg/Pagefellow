import { expect, test, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const content = process.env.E2E_CONTENT!;

/** A page with `body`, the cursor on a new line after it. */
async function writeIn(page: Page, name: string, body = "First line."): Promise<string> {
  const file = join(content, `${name}.md`);
  writeFileSync(file, `# ${name}\n\n${body}\n`);
  await page.goto(`/${name}`);
  await page.locator(".cm-line").last().click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  return file;
}

const read = (file: string) => readFileSync(file, "utf8");

test("\\ in a formula being typed offers LaTeX commands; a fraction's fields are filled with Tab", async ({ page }) => {
  const file = await writeIn(page, "latex-frac");
  await page.keyboard.type("Half: $x = \\fr");
  const option = page.getByRole("option", { name: /\\frac\{…\}\{…\}/ });
  await expect(option).toBeVisible();
  await expect(page.getByRole("option", { name: /\\forall/ })).toHaveCount(0); // no fuzzy matches
  await option.click();
  await page.keyboard.type("1");
  await page.keyboard.press("Tab");
  await page.keyboard.type("2");
  await page.keyboard.press("Tab"); // out of the braces
  await page.keyboard.type(" + \\alpha$ done");
  await expect.poll(() => read(file)).toContain("Half: $x = \\frac{1}{2} + \\alpha$ done");
});

test("the page's own macros come first, with what they stand for", async ({ page }) => {
  const file = await writeIn(page, "latex-macros", "Defined: $\\gdef\\Var{\\operatorname{Var}} \\Var(X)$.");
  await page.keyboard.type("Then $\\Va");
  const option = page.getByRole("option").first();
  await expect(option).toContainText("\\Var");
  await expect(option).toContainText("\\operatorname{Var}");
  await option.click();
  await page.keyboard.type("(Y)$");
  await expect.poll(() => read(file)).toContain("Then $\\Var(Y)$");
});

test("an environment goes on lines of its own in display math", async ({ page }) => {
  const file = await writeIn(page, "latex-matrix");
  await page.keyboard.type("$$");
  await page.keyboard.press("Enter");
  await page.keyboard.type("\\pmat");
  await page.getByRole("option", { name: /\\begin\{pmatrix\}/ }).click();
  await page.keyboard.type("a & b");
  await expect.poll(() => read(file)).toContain("$$\n\\begin{pmatrix}\na & b\n\\end{pmatrix}");
});

test("no menu for \\ outside math, or after \\\\", async ({ page }) => {
  await page.clock.install(); // the menu's wait to open (CodeMirror's) runs when the test says
  await writeIn(page, "latex-plain");
  await page.keyboard.type("A backslash \\fr in text");
  await page.clock.runFor(1_000); // well past when it would open
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("$$");
  await page.keyboard.press("Enter");
  await page.keyboard.type("a \\\\");
  await page.clock.runFor(1_000);
  await expect(page.getByRole("listbox")).toHaveCount(0);
});

import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const content = process.env.E2E_CONTENT!;

/** A page with one line of text, the cursor on a new line below it. */
async function writeIn(page: Page, name: string): Promise<string> {
  const file = join(content, `${name}.md`);
  writeFileSync(file, `# ${name}\n\nFirst line.\n`);
  await page.goto(`/${name}`);
  await page.getByText("First line.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  return file;
}

const read = (file: string) => readFileSync(file, "utf8");

test("/table picks a size on a grid and puts the table in, its first header ready to type over", async ({ page }) => {
  const file = await writeIn(page, "slash-table");
  await page.keyboard.type("/tab");
  await page.getByRole("option", { name: /Table/ }).click(); // (Enter works too, from 75 ms after the menu opens)
  const grid = page.getByRole("group", { name: /Table size/ });
  await expect(grid).toBeFocused();
  await page.keyboard.press("ArrowLeft"); // 2 columns
  await page.keyboard.press("Enter"); // 3 rows: a header and two
  await page.keyboard.type("Name");
  await expect
    .poll(() => read(file))
    .toBe("# slash-table\n\nFirst line.\n\n| Name | Column 2 |\n| --- | --- |\n|    |    |\n|    |    |\n");
});

test("/columns puts in fenced columns, the cursor in the first", async ({ page }) => {
  const file = await writeIn(page, "slash-columns");
  await page.keyboard.type("/col");
  await page.getByRole("option", { name: /3 columns/ }).click();
  await page.keyboard.type("Left");
  await expect.poll(() => read(file)).toContain("::: columns\n::: column\nLeft\n:::\n::: column\n\n:::\n::: column\n\n:::\n:::\n");
});

test("the menu links to another page, relative to this one", async ({ page }) => {
  mkdirSync(join(content, "linkables"), { recursive: true });
  writeFileSync(join(content, "linkables", "target.md"), "# Linked target\n");
  const file = await writeIn(page, "slash-link");
  await page.keyboard.type("/linked");
  await page.getByRole("option", { name: /Linked target/ }).click();
  await expect.poll(() => read(file)).toContain("[Linked target](linkables/target)");
});

test("a live block, and line things like a checklist", async ({ page }) => {
  const file = await writeIn(page, "slash-blocks");
  await page.keyboard.type("/machine-st");
  await page.getByRole("option", { name: /Machine status/ }).click();
  await expect.poll(() => read(file)).toContain("```machine-status\n\n```");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  // Its data first: coming in while the menu is open, it moves the line below, and the menu, off the screen.
  await expect(page.getByText("Temperature", { exact: true })).toBeVisible();
  await page.keyboard.type("/todo");
  await page.getByRole("option", { name: /Checklist/ }).click();
  await page.keyboard.type("Buy milk");
  await expect.poll(() => read(file)).toContain("- [ ] Buy milk");
});

test("in code, / is just a slash", async ({ page }) => {
  const file = await writeIn(page, "slash-code");
  await page.keyboard.type("`a /b");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page.keyboard.type("`");
  await expect.poll(() => read(file)).toContain("`a /b`");
});

const COLUMNS = '::: columns\n::: column\n## Left side\n\nLeft **text**.\n:::\n::: {.column width="40%"}\nRight text.\n:::\n:::';

test("columns show side by side, drawn like the page; a click in one edits its Markdown", async ({ page }) => {
  const file = join(content, "columns-shown.md");
  writeFileSync(file, `# Columns shown\n\nAbove.\n\n${COLUMNS}\n\nBelow.\n`);
  await page.goto("/columns-shown");
  const left = page.locator(".cm-column").first();
  const right = page.locator(".cm-column").nth(1);
  await expect(left.getByRole("heading", { name: "Left side" })).toBeVisible();
  await expect(left.locator("strong, .tok-strong").first()).toHaveText("text"); // rendered, not **text**
  const [a, b] = [(await left.boundingBox())!, (await right.boundingBox())!];
  expect(b.x).toBeGreaterThan(a.x + a.width - 1); // beside it
  expect(b.width / (a.width + b.width)).toBeCloseTo(0.4, 1);

  await right.getByText("Right text.").click();
  await expect(page.getByText(":::").first()).toBeVisible(); // its Markdown, to edit
  await page.keyboard.type("More ");
  await expect.poll(() => readFileSync(file, "utf8")).toContain('::: {.column width="40%"}\nMore Right text.\n:::');
});

test("on a phone, columns go one under another", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  writeFileSync(join(content, "columns-phone.md"), `# Columns on a phone\n\n${COLUMNS}\n`);
  await page.goto("/columns-phone");
  const [a, b] = [(await page.locator(".cm-column").first().boundingBox())!, (await page.locator(".cm-column").nth(1).boundingBox())!];
  expect(b.y).toBeGreaterThan(a.y + a.height - 1);
});

test("``` and a live block's name: its settings beside it, then offered inside it", async ({ page }) => {
  const file = await writeIn(page, "fence-settings");
  await page.keyboard.type("```machine-s");
  const settings = page.getByLabel("Machine status settings");
  await expect(settings).toContainText("show");
  await expect(settings).toContainText("text · default /");
  await page.getByRole("option", { name: /machine-status/ }).click(); // the name, and on into the block
  await page.keyboard.type("di");
  await page.getByRole("option", { name: /disk/ }).click();
  await page.keyboard.type("/home");
  await expect.poll(() => read(file)).toContain("```machine-status\ndisk: /home\n```");
});

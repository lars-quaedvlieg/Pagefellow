import { expect, test } from "@playwright/test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clickOnHover } from "./pointer";

const content = process.env.E2E_CONTENT!;
const trash = join(content, ".trash");
const inTrash = () => (existsSync(trash) ? readdirSync(trash) : []);

// One trash for every test (they share a hub): these take turns, as one of them empties it.
test.describe.configure({ mode: "serial" });

test("Move to trash takes a page away at once, and Undo brings it back where it was", async ({ page }) => {
  mkdirSync(join(content, "bin-trip"), { recursive: true });
  writeFileSync(join(content, "bin-trip", "index.md"), "# Bin trip\n");
  writeFileSync(join(content, "bin-trip", "day.md"), "# Bin day\n\nSunny.\n");
  await page.goto("/bin-trip/day");
  const tree = page.getByRole("list", { name: "Page tree" });
  await clickOnHover(
    tree.getByRole("link", { name: "Bin trip", exact: true }),
    page.getByRole("button", { name: "More for Bin trip", exact: true }),
  );
  await page.getByRole("menuitem", { name: "Move to trash" }).click();
  const notice = page.getByText("Moved “Bin trip” to the trash with the page inside");
  await expect(notice).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await expect(tree.getByRole("link", { name: "Bin trip", exact: true })).toHaveCount(0);
  expect(existsSync(join(content, "bin-trip"))).toBe(false);
  expect(inTrash().some((item) => item.endsWith("-bin-trip"))).toBe(true);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page).toHaveURL(/\/bin-trip\/day$/); // back on the page it was on
  await expect(page.locator(".cm-content")).toContainText("Sunny.");
  expect(existsSync(join(content, "bin-trip", "day.md"))).toBe(true);
  expect(inTrash().some((item) => item.endsWith("-bin-trip"))).toBe(false);
});

test("the trash lists deleted pages, to restore or delete for good, and empties", async ({ page, request }) => {
  for (const name of ["a", "b", "c"]) {
    writeFileSync(join(content, `bin-${name}.md`), `# Bin ${name.toUpperCase()}\n`);
    expect((await request.delete(`/api/pages/bin-${name}`)).ok()).toBe(true);
  }
  await page.goto("/");
  await page.getByRole("button", { name: "Trash", exact: true }).click();
  await expect(page).toHaveURL(/\/\.trash$/);
  await expect(page.getByRole("heading", { name: "Trash" })).toBeVisible();
  const list = page.getByRole("list", { name: "Deleted pages" });
  const a = list.getByRole("listitem", { name: "Bin A" });
  await expect(a).toContainText("/bin-a");
  await expect(a).toContainText("goes for good in 7 days");

  await a.getByRole("button", { name: "Restore" }).click();
  await expect(page.getByText("Restored “Bin A”")).toBeVisible();
  await expect(a).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Page tree" }).getByRole("link", { name: "Bin A" })).toBeVisible();
  expect(existsSync(join(content, "bin-a.md"))).toBe(true);

  await list.getByRole("listitem", { name: "Bin B" }).getByRole("button", { name: "Delete Bin B for good" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("It can't be restored after this.");
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete for good" }).click();
  await expect(list.getByRole("listitem", { name: "Bin B" })).toHaveCount(0);
  expect(inTrash().some((item) => item.endsWith("-bin-b"))).toBe(false);

  await page.getByRole("button", { name: "Empty trash" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Empty trash" }).click();
  await expect(page.getByText("The trash is empty")).toBeVisible();
  expect(inTrash()).toEqual([]);
});

test("a page deleted elsewhere shows in the open trash at once", async ({ page, request }) => {
  await page.goto("/.trash");
  await expect(page.getByRole("heading", { name: "Trash" })).toBeVisible();
  writeFileSync(join(content, "bin-elsewhere.md"), "# Bin elsewhere\n");
  await request.delete("/api/pages/bin-elsewhere");
  await expect(page.getByRole("list", { name: "Deleted pages" }).getByRole("listitem", { name: "Bin elsewhere" })).toBeVisible();
});

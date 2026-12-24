import { expect, test, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { drag } from "./drag";
import { clickOnHover } from "./pointer";

const content = process.env.E2E_CONTENT!;
/** What a file says; nothing while it isn't written yet, so a test can wait for it. */
const read = (path: string) => (existsSync(join(content, path)) ? readFileSync(join(content, path), "utf8") : "");

/** A folder of pages for one test (tests share Pagefellow, so each makes its own), as new: also for a second try. */
function folder(name: string, title: string, pages: Record<string, string>) {
  rmSync(join(content, name), { recursive: true, force: true });
  mkdirSync(join(content, name), { recursive: true });
  writeFileSync(join(content, name, "index.md"), `# ${title}\n`);
  for (const [file, pageTitle] of Object.entries(pages)) writeFileSync(join(content, name, `${file}.md`), `# ${pageTitle}\n`);
}

const treeOf = (page: Page) => page.getByRole("list", { name: "Page tree" });
/** The titles in a folder of the tree, in the order they show. */
const titlesIn = (page: Page, folderTitle: string) =>
  treeOf(page)
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: folderTitle, exact: true }) })
    .getByRole("list")
    .getByRole("link");

test("a page with pages inside shows as a folder: a click opens its page, its chevron opens and closes it", async ({ page }) => {
  folder("atlas", "World atlas", { maps: "Maps" });
  mkdirSync(join(content, "plain-box"), { recursive: true });
  writeFileSync(join(content, "plain-box", "leaf.md"), "# Leaf\n");
  await page.goto("/");
  const tree = treeOf(page);
  await expect(tree.getByRole("link", { name: "World atlas", exact: true }).locator("[data-icon=folder]")).toBeVisible();
  // A folder whose page isn't written yet is a page all the same: named after its address, blank.
  await tree.getByRole("link", { name: "plain-box", exact: true }).click();
  await expect(page).toHaveURL(/\/plain-box\/$/);
  await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toHaveText("plain-box");
  await tree.getByRole("link", { name: "World atlas", exact: true }).click();
  await expect(page).toHaveURL(/\/atlas\/$/);
  await expect(tree.getByRole("link", { name: "Maps" })).toBeVisible(); // opening its page opens it
  await tree.getByRole("button", { name: "Close World atlas" }).click();
  await expect(tree.getByRole("link", { name: "Maps" })).toBeHidden();
});

test("starring a page puts it at the top of the sidebar, on every device", async ({ page, browser }) => {
  writeFileSync(join(content, "keeper.md"), "# Keeper\n");
  await page.goto("/keeper");
  await page.getByRole("button", { name: "Star page" }).click();
  await expect(page.getByRole("button", { name: "Star page" })).toHaveAttribute("aria-pressed", "true");
  const starred = page.getByRole("list", { name: "Starred" });
  await expect(starred.getByRole("link", { name: "Keeper" })).toBeVisible();

  const other = await browser.newPage(); // another device: Pagefellow keeps them
  await other.goto("/");
  await expect(other.getByRole("list", { name: "Starred" }).getByRole("link", { name: "Keeper" })).toBeVisible();
  await other.close();

  await clickOnHover(starred.getByRole("link", { name: "Keeper" }), page.getByRole("button", { name: "Unstar Keeper" }));
  await expect(page.getByRole("button", { name: "Star page" })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("list", { name: "Starred" }).getByRole("link", { name: "Keeper" })).toHaveCount(0);
});

test("Recent lists the pages opened lately, the latest first", async ({ page, request }) => {
  writeFileSync(join(content, "first-visit.md"), "# First visit\n");
  writeFileSync(join(content, "second-visit.md"), "# Second visit\n");
  await page.goto("/first-visit");
  await expect(page.getByRole("heading", { level: 1, name: "First visit" })).toBeVisible();
  await page.goto("/second-visit");
  await expect(page.getByRole("list", { name: "Recent" }).getByRole("link", { name: "Second visit" })).toBeVisible();
  await expect
    .poll(async () => {
      const recent = ((await (await request.get("/api/recent")).json()) as { path: string }[]).map((p) => p.path);
      return recent.indexOf("second-visit") !== -1 && recent.indexOf("second-visit") < recent.indexOf("first-visit");
    })
    .toBe(true);
});

test("a space has a page tree of its own, chosen from the switcher", async ({ page }) => {
  folder("orbit", "Orbit project", { plan: "Launch plan" });
  writeFileSync(join(content, "elsewhere.md"), "# Elsewhere\n");
  await page.goto("/orbit/plan");
  await page.getByRole("button", { name: "Star page" }).click(); // starred in the space…
  await page.goto("/elsewhere");
  await page.getByRole("button", { name: "Star page" }).click(); // …and outside it
  const starred = page.getByRole("list", { name: "Starred" });
  await expect(starred.getByRole("link", { name: "Elsewhere" })).toBeVisible();
  const tree = treeOf(page);
  await clickOnHover(
    tree.getByRole("link", { name: "Orbit project", exact: true }),
    page.getByRole("button", { name: "More for Orbit project", exact: true }),
  );
  await page.getByRole("menuitem", { name: "Make it a space" }).click();
  await expect.poll(() => read("orbit/.folder.yaml")).toContain("space: true");

  await page.getByRole("button", { name: "Space: All pages" }).click();
  await page.getByRole("menuitem", { name: /Orbit project/ }).click();
  await expect(page).toHaveURL(/\/orbit\/$/); // its own page
  await expect(tree.getByRole("link", { name: "Launch plan" })).toBeVisible();
  await expect(tree.getByRole("link", { name: "Elsewhere" })).toHaveCount(0); // not in the space
  await expect(starred.getByRole("link", { name: "Launch plan" })).toBeVisible(); // its stars only
  await expect(starred.getByRole("link", { name: "Elsewhere" })).toHaveCount(0);
  const recent = page.getByRole("list", { name: "Recent" });
  await expect(recent.getByRole("link", { name: "Launch plan" })).toBeVisible(); // and its recent pages only
  await expect(recent.getByRole("link", { name: "Elsewhere" })).toHaveCount(0);

  await page.getByRole("button", { name: "Space: Orbit project" }).click();
  await page.getByRole("menuitem", { name: "All pages" }).click();
  await expect(tree.getByRole("link", { name: "Elsewhere" })).toBeVisible();
  await expect(starred.getByRole("link", { name: "Elsewhere" })).toBeVisible(); // every star again
  await expect(page.getByRole("list", { name: "Recent" }).getByRole("link", { name: "Elsewhere" })).toBeVisible();

  // Opening a page never moves the tree into its space: only the switcher does.
  await tree.locator('a[href="/orbit/plan"]').click(); // (another test has a page of the same name)
  await expect(page).toHaveURL(/\/orbit\/plan$/);
  await expect(page.getByRole("button", { name: "Space: All pages" })).toBeVisible();
  await expect(tree.getByRole("link", { name: "Elsewhere" })).toBeVisible();
  // The space chosen stays, also for a page outside it opened afresh.
  await page.getByRole("button", { name: "Space: All pages" }).click();
  await page.getByRole("menuitem", { name: /Orbit project/ }).click();
  await page.goto("/elsewhere");
  await expect(page.getByRole("button", { name: "Space: Orbit project" })).toBeVisible();
  await expect(tree.getByRole("link", { name: "Elsewhere" })).toHaveCount(0);
  await expect(page.locator(".cm-content")).toContainText("Elsewhere"); // the page itself opened
});

test("typing in the tree filters it; Escape shows everything again", async ({ page }) => {
  folder("pantry", "Pantry", { flour: "Flour sacks", sugar: "Sugar jar" });
  await page.goto("/pantry/");
  const tree = treeOf(page);
  await tree.getByRole("link", { name: "Sugar jar" }).focus();
  await page.keyboard.type("flour");
  await expect(page.getByLabel("Filter pages")).toHaveValue("flour");
  await expect(tree.getByRole("link", { name: "Flour sacks" })).toBeVisible();
  await expect(tree.getByRole("link", { name: "Sugar jar" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(tree.getByRole("link", { name: "Sugar jar" })).toBeVisible();
});

test("Close all folders closes every folder", async ({ page }) => {
  folder("drawer", "Drawer", { socks: "Socks" });
  await page.goto("/drawer/socks");
  const tree = treeOf(page);
  await expect(tree.getByRole("link", { name: "Socks" })).toBeVisible();
  await page.getByRole("button", { name: "Close all folders" }).click();
  await expect(tree.getByRole("link", { name: "Socks" })).toBeHidden();
});

test("pages keep the order they're put in: Move down, dragging", async ({ page }) => {
  folder("bookcase", "Ordered shelf", { a: "Alpha book", b: "Beta book", c: "Gamma book" });
  await page.goto("/bookcase/");
  const tree = treeOf(page);
  const titles = titlesIn(page, "Ordered shelf");
  await expect(titles).toHaveText(["Alpha book", "Beta book", "Gamma book"]);

  await tree.getByRole("link", { name: "Alpha book" }).click({ button: "right" }); // the right-click menu
  await page.getByRole("menuitem", { name: "Move down" }).click();
  await expect(titles).toHaveText(["Beta book", "Alpha book", "Gamma book"]);
  expect(read("bookcase/.folder.yaml")).toContain("order:\n- b\n- a\n- c\n");

  await drag(page, tree.getByRole("link", { name: "Gamma book" }), tree.getByRole("link", { name: "Beta book" }), 0.1); // its upper edge
  await expect(titles).toHaveText(["Gamma book", "Beta book", "Alpha book"]);
});

// Starred gets a line more while a page is dragged. In a tall window the rows move down with it; in a short one the
// sidebar is scrolled, the browser keeps the rows where they are by scrolling on, and what was measured before is off.
for (const [height, how] of [
  [1200, "the rows move"],
  [500, "the scrolled sidebar scrolls on"],
] as const) {
  test(`a page dragged while the lists above the tree change still lands where it's dropped: ${how}`, async ({ page, request }) => {
    const name = `rack-${height}`;
    folder(name, `Rack ${height}`, { a: "Alpha tome", b: "Beta tome", c: "Gamma tome" });
    writeFileSync(join(content, `starred-${height}.md`), `# Starred meanwhile ${height}\n`);
    await page.setViewportSize({ width: 1280, height });
    await page.goto(`/${name}/`);
    const tree = treeOf(page);
    const titles = titlesIn(page, `Rack ${height}`);
    await expect(titles).toHaveText(["Alpha tome", "Beta tome", "Gamma tome"]);

    const rack = tree.getByRole("listitem").filter({ has: page.getByRole("link", { name: `Rack ${height}`, exact: true }) });
    const starred = page.getByRole("list", { name: "Starred" }).getByRole("link", { name: `Starred meanwhile ${height}` });
    const alpha = rack.getByRole("link", { name: "Alpha tome" });
    await alpha.evaluate((row) => row.scrollIntoView({ block: "center" })); // not at the list's edge, where a drag scrolls it
    await drag(page, rack.getByRole("link", { name: "Gamma tome" }), alpha, 0.1, async () => {
      await request.put(`/api/starred/starred-${height}`); // on another device
      await expect(starred).toBeAttached();
    });
    await request.delete(`/api/starred/starred-${height}`);
    await expect(titles).toHaveText(["Gamma tome", "Alpha tome", "Beta tome"]); // before the row it was let go on
  });
}

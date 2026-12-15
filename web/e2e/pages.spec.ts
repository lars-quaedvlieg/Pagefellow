import { expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NAME } from "../src/brand";

const content = process.env.E2E_CONTENT!;

test("renders math and code, navigating through the sidebar", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Test home" })).toBeVisible();
  await page.getByRole("link", { name: "notes", exact: true }).click(); // its page (blank: not written): opening it opens the folder
  await page.getByRole("list", { name: "Page tree" }).getByRole("link", { name: "Math" }).click(); // (not the Recent list's: other tests have opened it)
  await expect(page).toHaveURL(/\/notes\/math$/);
  await expect(page.locator(".katex").first()).toBeVisible();
  await expect(page.locator(".katex-display")).toBeVisible();
  await expect(page.locator("pre.shiki")).toContainText("return 42"); // highlighted by Shiki
});

test("a folder's address shows its index page, and relative links work from it", async ({ page }) => {
  await page.goto("/projects/demo");
  await expect(page).toHaveURL(/\/projects\/demo\/$/); // canonical: with the slash
  await expect(page.getByRole("heading", { level: 1, name: "Demo project" })).toBeVisible();
  await page.getByRole("link", { name: "Its notes" }).click({ modifiers: ["ControlOrMeta"] }); // editing: Ctrl+click follows
  await expect(page).toHaveURL(/\/projects\/demo\/notes$/);
});

test("a block's number tiles go by its own width: three in a row, two in a column of the page", async ({ page }) => {
  const block = "```machine-status\nshow: [temperature, fan, load]\n```\n";
  writeFileSync(join(content, "notes", "tiles-wide.md"), `# Tiles, wide\n\n${block}`);
  writeFileSync(
    join(content, "notes", "tiles-column.md"),
    `# Tiles, in a column\n\n::: columns\n::: column\n${block}:::\n::: column\nText beside it.\n:::\n:::\n`,
  );
  const tops = async () => {
    const labels = ["Temperature", "Fan", "Load"].map((name) => page.getByText(name, { exact: true }));
    for (const label of labels) await expect(label).toBeVisible();
    return Promise.all(labels.map(async (label) => Math.round((await label.locator("../..").boundingBox())!.y)));
  };
  await page.goto("/notes/tiles-wide");
  const wide = await tops();
  expect(new Set(wide).size).toBe(1);
  await page.goto("/notes/tiles-column");
  const [temperature, fan, load] = await tops();
  expect(fan).toBe(temperature);
  expect(load).toBeGreaterThan(temperature!);
});

test("blocks that end columns side by side end level", async ({ page }) => {
  const block = (show: string) => "```machine-status\nshow: [" + show + "]\n```\n";
  writeFileSync(
    join(content, "notes", "level-columns.md"),
    `# Level columns\n\n::: columns\n::: column\n${block("temperature")}:::\n::: column\n${block("temperature, fan, load, memory, disk")}:::\n:::\n`,
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/notes/level-columns");
  const cards = page.locator(".cm-column [data-slot=card]");
  await expect(cards).toHaveCount(2);
  await expect(page.locator(".cm-column").nth(1).getByText("Memory")).toBeVisible();
  const [short, tall] = await Promise.all([0, 1].map(async (i) => (await cards.nth(i).boundingBox())!));
  expect(Math.abs(short!.y + short!.height - (tall!.y + tall!.height))).toBeLessThan(2);
  expect(short!.height).toBeGreaterThan(200); // grown: one tile alone is far shorter
});

test("without a top-level page, the root address and Home open the first page in the sidebar", async ({ page }) => {
  // As if every page were in a folder, `projects/` first: the test hub's top-level page hidden.
  await page.route("**/api/tree", async (route) => {
    // Under load, a `goto` can drop a tree request before its answer is read: nothing to change then.
    const tree = await route
      .fetch()
      .then((response) => response.json())
      .catch(() => null);
    if (!tree) return route.continue().catch(() => {});
    const pages = tree.pages.filter((p: { path: string }) => p.path !== "index");
    await route.fulfill({ json: { ...tree, pages, order: ["projects/", ...tree.order] } });
  });
  await page.route("**/api/pages/index", (route) => route.fulfill({ status: 404, json: { detail: "No such page" } }));
  await page.goto("/");
  await expect(page).toHaveURL(/\/projects\/demo\/$/);
  await expect(page.getByRole("heading", { level: 1, name: "Demo project" })).toBeVisible();
  await expect(page.getByText("No page here")).toHaveCount(0);

  await page.goto("/notes/math");
  const crumbs = page.getByRole("navigation", { name: "breadcrumb" });
  await expect(crumbs).toContainText("Math");
  await expect(crumbs.getByRole("link", { name: "Home" })).toHaveCount(0); // it'd be a folder's page
  await page.getByRole("link", { name: NAME, exact: true }).click();
  await expect(page).toHaveURL(/\/projects\/demo\/$/);
  await page.goBack(); // past the root address, not back to it
  await expect(page).toHaveURL(/\/notes\/math$/);
});

test("Ctrl+P jumps to a page", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.keyboard.press("Control+p");
  await page.getByPlaceholder("Go to page…").fill("demo notes");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/projects\/demo\/notes$/);
});

test("connector blocks show live data, and config mistakes explain themselves", async ({ page }) => {
  await page.goto("/status");
  await expect(page.getByText("Temperature")).toBeVisible();
  await expect(page.getByText(/Updated/)).toBeVisible();
  const problem = page.getByRole("alert");
  await expect(problem).toContainText("config needs fixing");
  await expect(problem).toContainText("users");
});

test("a page updates by itself when its file changes", async ({ page }) => {
  const file = join(content, "live.md");
  writeFileSync(file, "# Live\n\nFirst version.\n");
  const connected = page.waitForResponse((r) => r.url().endsWith("/api/events")); // Pagefellow's side of the event stream
  await page.goto("/live");
  await expect(page.getByText("First version.")).toBeVisible();
  await connected;
  writeFileSync(file, "# Live\n\nSecond version.\n");
  await expect(page.getByText("Second version.")).toBeVisible();
  // …and a new page shows up in the sidebar the same way.
  writeFileSync(join(content, "fresh.md"), "# Fresh page\n");
  await expect(page.getByRole("link", { name: "Fresh page" })).toBeVisible();
});

test("an unknown address says so", async ({ page }) => {
  await page.goto("/nope/nothing");
  await expect(page.getByRole("heading", { name: "No page here" })).toBeVisible();
});

test("a page that isn't there can be made there", async ({ page }) => {
  await page.goto("/notes/made-on-the-spot");
  await page.getByRole("button", { name: "Make this page" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Made on the spot" })).toBeVisible();
  await expect(page).toHaveURL(/\/notes\/made-on-the-spot$/);
  expect(readFileSync(join(content, "notes/made-on-the-spot.md"), "utf8")).toContain("# Made on the spot");
});

test("Ctrl+Shift+F finds text and opens the page at that line", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.keyboard.press("Control+Shift+F");
  await page.getByPlaceholder("Search in pages…").fill("return 42");
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/notes\/math#L9$/);
  await expect(page.locator(".line-target")).toContainText("return 42"); // the code block holding line 9
});

test("a #L address scrolls to and highlights its line", async ({ page }) => {
  await page.goto("/notes/math#L3");
  await expect(page.locator(".line-target")).toContainText("Inline");
});

test("a wide table scrolls by itself; the page keeps its width", async ({ page }) => {
  const long = "`" + "x".repeat(150) + "`";
  writeFileSync(join(content, "wide-table.md"), `# Wide\n\n| A | B |\n|---|---|\n| one | ${long} |\n\nAfter the table.\n`);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/wide-table");
  const table = page.locator(".cm-table");
  await expect(table).toBeVisible();
  const widths = await page.evaluate(() => ({
    editor: document.querySelector(".page-editor")!.getBoundingClientRect().width,
    content: document.querySelector(".cm-content")!.getBoundingClientRect().width,
    table: document.querySelector(".cm-table")!.clientWidth,
    tableContent: document.querySelector(".cm-table")!.scrollWidth,
  }));
  expect(widths.content).toBe(widths.editor);
  expect(widths.table).toBe(widths.editor);
  expect(widths.tableContent).toBeGreaterThan(widths.editor); // its own scroll
});

test("the tab shows Pagefellow's icon", async ({ page }) => {
  await page.goto("/");
  const icons = await page.locator('link[rel="icon"]').evaluateAll((links) => links.map((l) => (l as HTMLLinkElement).href));
  expect(icons.length).toBeGreaterThan(0);
  for (const href of [...icons, "/favicon.ico"]) {
    const response = await page.request.get(href);
    expect(response.status(), href).toBe(200);
    expect(response.headers()["content-type"], href).toMatch(/^image\//);
  }
});

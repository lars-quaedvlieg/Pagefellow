import { expect, test } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { drag } from "./drag";
import { settled } from "./settled";
import { clickOnHover } from "./pointer";

const content = process.env.E2E_CONTENT!;
const read = (path: string) => readFileSync(join(content, path), "utf8");

test("a new page from the sidebar opens ready to write", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New page" }).click();
  await page.getByLabel("Title").fill("Brand new idea");
  await expect(page.getByText("/brand-new-idea")).toBeVisible(); // where it will live
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/brand-new-idea$/);
  await expect(page.locator(".cm-content")).toBeFocused();
  await page.keyboard.type("Written straight away.");
  await expect.poll(() => read("brand-new-idea.md")).toBe("# Brand new idea\n\nWritten straight away.");
});

test("renaming a page changes its title and its address with it — and links to it follow", async ({ page }) => {
  writeFileSync(join(content, "old-name.md"), "# Old name\n\nBody.\n");
  writeFileSync(join(content, "links-to-it.md"), "# Links to it\n\nSee [it](old-name).\n");
  await page.goto("/old-name");
  const tree = page.getByRole("list", { name: "Page tree" });
  await clickOnHover(tree.getByRole("link", { name: "Old name" }), page.getByRole("button", { name: "More for Old name" }));
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  await page.getByLabel("Title").fill("New name");
  await expect(page.getByRole("dialog").getByText("/new-name")).toBeVisible(); // the address it gets
  await page.getByRole("button", { name: "Rename" }).click();
  await expect(page).toHaveURL(/\/new-name$/); // the open page follows
  await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toHaveText("New name");
  expect(read("new-name.md")).toBe("# New name\n\nBody.\n");
  expect(existsSync(join(content, "old-name.md"))).toBe(false);
  expect(read("links-to-it.md")).toBe("# Links to it\n\nSee [it](new-name).\n");
});

test("a name that's taken is explained, not overwritten", async ({ page }) => {
  writeFileSync(join(content, "taken.md"), "# Taken\n");
  await page.goto("/");
  await page.getByRole("button", { name: "New page" }).click();
  await page.getByLabel("Title").fill("Taken");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("alert")).toHaveText("'taken' already exists");
  expect(read("taken.md")).toBe("# Taken\n");
});

test("a page with pages inside goes into the trash with them", async ({ page }) => {
  mkdirSync(join(content, "doomed"), { recursive: true });
  writeFileSync(join(content, "doomed", "index.md"), "# Doomed\n");
  writeFileSync(join(content, "doomed", "page.md"), "# Inside\n");
  await page.goto("/doomed/page");
  await clickOnHover(
    page.getByRole("list", { name: "Page tree" }).getByRole("link", { name: "Doomed", exact: true }), // a folder shows its page's title
    page.getByRole("button", { name: "More for Doomed", exact: true }),
  );
  await page.getByRole("menuitem", { name: "Move to trash" }).click();
  await expect(page.getByText("Moved “Doomed” to the trash with the page inside")).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  expect(existsSync(join(content, "doomed"))).toBe(false); // the trash has it: e2e/trash.spec.ts
});

test("Move to… puts a page in another folder, and Undo puts it back", async ({ page }) => {
  mkdirSync(join(content, "shelf"), { recursive: true });
  writeFileSync(join(content, "shelf", "index.md"), "# Shelf\n");
  writeFileSync(join(content, "loose.md"), "# Loose\n");
  await page.goto("/loose");
  const tree = page.getByRole("list", { name: "Page tree" });
  await clickOnHover(tree.getByRole("link", { name: "Loose" }), page.getByRole("button", { name: "More for Loose" }));
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  await page.getByPlaceholder("Move inside…").fill("shelf");
  await page.getByRole("option", { name: /^Shelf/ }).click();
  await expect(page).toHaveURL(/\/shelf\/loose$/); // the open page follows
  expect(existsSync(join(content, "shelf", "loose.md"))).toBe(true);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page).toHaveURL(/\/loose$/);
  await expect.poll(() => existsSync(join(content, "loose.md"))).toBe(true);
});

test("Add page inside turns a page into one with pages inside: the same page at the same address", async ({ page }) => {
  writeFileSync(join(content, "trip.md"), "# Trip\n\nSee [the plan](plan).\n");
  writeFileSync(join(content, "plan.md"), "# Plan\n\nBack to [the trip](trip).\n");
  await page.goto("/trip");
  const tree = page.getByRole("list", { name: "Page tree" });
  await clickOnHover(tree.getByRole("link", { name: "Trip", exact: true }), page.getByRole("button", { name: "More for Trip" }));
  await page.getByRole("menuitem", { name: "Add page inside" }).click();
  await expect(page.getByRole("dialog")).toContainText("Inside “Trip”.");
  await page.getByLabel("Title").fill("Day one");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/trip\/day-one$/);
  await expect(tree.getByRole("link", { name: "Trip", exact: true }).locator("[data-icon=folder]")).toBeVisible();
  expect(read("trip/index.md")).toBe("# Trip\n\nSee [the plan](../plan).\n"); // its links, from its folder
  expect(read("plan.md")).toBe("# Plan\n\nBack to [the trip](trip).\n"); // links to it: untouched, still right
  expect(existsSync(join(content, "trip.md"))).toBe(false);
  await tree.getByRole("link", { name: "Trip", exact: true }).click();
  await expect(page).toHaveURL(/\/trip\/$/);
  await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toHaveText("Trip");
});

test("renaming a page with pages inside changes its title and address together, and they go along", async ({ page }) => {
  mkdirSync(join(content, "meetups"), { recursive: true });
  writeFileSync(join(content, "meetups", "index.md"), "# Meetups\n");
  writeFileSync(join(content, "meetups", "first.md"), "# First\n");
  await page.goto("/meetups/first");
  const tree = page.getByRole("list", { name: "Page tree" });
  await clickOnHover(
    tree.getByRole("link", { name: "Meetups", exact: true }),
    page.getByRole("button", { name: "More for Meetups", exact: true }),
  );
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  await page.getByLabel("Title").fill("Talks 2026");
  await page.getByRole("button", { name: "Rename" }).click();
  await expect(page).toHaveURL(/\/talks-2026\/first$/); // the open page, inside, follows
  await expect(tree.getByRole("link", { name: "Talks 2026", exact: true })).toBeVisible();
  expect(read("talks-2026/index.md")).toBe("# Talks 2026\n");
  expect(read("talks-2026/first.md")).toBe("# First\n");
});

test("a title typed in the page takes the address along once you're done with it; the old address still opens it", async ({ page }) => {
  writeFileSync(join(content, "first-draft.md"), "# First draft\n\nThe body.\n");
  await page.clock.install(); // the page's timers (autosave) run when the test says
  await page.goto("/first-draft");
  const heading = page.getByRole("main").getByRole("heading", { level: 1 });
  await heading.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" of the plan");
  await page.clock.runFor(10_000); // saved meanwhile (well past autosave): still being typed, so it stays where it is
  await expect(page.getByRole("status", { name: "Save status" })).toHaveText("Saved");
  await expect(page).toHaveURL(/\/first-draft$/);
  await page.getByText("The body.").click(); // done with the title
  await expect(page).toHaveURL(/\/first-draft-of-the-plan$/);
  await expect.poll(() => existsSync(join(content, "first-draft-of-the-plan.md"))).toBe(true);
  await page.keyboard.press("End");
  await page.keyboard.type(" Still typing."); // the same editor, where it was
  await expect.poll(() => read("first-draft-of-the-plan.md")).toBe("# First draft of the plan\n\nThe body. Still typing.\n");
  await page.goto("/first-draft"); // the old address
  await expect(page).toHaveURL(/\/first-draft-of-the-plan$/);
  await expect(heading).toHaveText("First draft of the plan");
});

test("a page without a title is called by its address, never “index”", async ({ page }) => {
  mkdirSync(join(content, "nameless"), { recursive: true });
  writeFileSync(join(content, "nameless", "index.md"), "\n\n");
  writeFileSync(join(content, "nameless", "inside.md"), "# Inside\n");
  await page.goto("/nameless/inside");
  const tree = page.getByRole("list", { name: "Page tree" });
  await expect(tree.getByRole("link", { name: "nameless", exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "breadcrumb" })).toContainText("nameless");
  await expect(page.getByRole("navigation", { name: "breadcrumb" })).not.toContainText("index");
});

test("a right-click's own release picks nothing from the menu, even when it opens under the pointer", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 450 }); // too short for the menu: it opens over the item
  mkdirSync(join(content, "context-box"), { recursive: true });
  writeFileSync(join(content, "context-box", "index.md"), "# Context box\n");
  writeFileSync(join(content, "context-box", "inner.md"), "# Inner\n");
  await page.goto("/");
  await page.getByRole("list", { name: "Page tree" }).getByRole("link", { name: "Context box", exact: true }).click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
  await settled(page); // the release has been handled
  await expect(page.getByRole("menu")).toBeVisible(); // still open: nothing was picked
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test.describe(() => {
  // Room for the whole tree: the other tests' folders and pages make it long, and a drag needs both ends on screen.
  test.use({ viewport: { width: 1280, height: 2000 } }); // (the inbox above the tree took 1600's last room, 2026-12-08)

  test("dragging a page onto a folder moves it there", async ({ page }) => {
    mkdirSync(join(content, "bin"), { recursive: true });
    writeFileSync(join(content, "bin", "index.md"), "# Bin\n");
    writeFileSync(join(content, "dragme.md"), "# Drag me\n");
    await page.goto("/");
    const tree = page.getByRole("list", { name: "Page tree" });
    await drag(page, tree.getByRole("link", { name: "Drag me" }), tree.getByRole("link", { name: "Bin", exact: true }));
    await expect.poll(() => existsSync(join(content, "bin", "dragme.md"))).toBe(true);
    await expect(page.getByText("Moved “Drag me” to bin")).toBeVisible();
  });

  test("dragging a page onto the middle of another puts it inside", async ({ page }) => {
    // In a space of its own: only its pages show, so other tests' pages don't move the rows mid-drag.
    mkdirSync(join(content, "drag-room"), { recursive: true });
    writeFileSync(join(content, "drag-room", ".folder.yaml"), "space: true\n");
    writeFileSync(join(content, "drag-room", "index.md"), "# Drag room\n");
    writeFileSync(join(content, "drag-room", "host.md"), "# Host\n");
    writeFileSync(join(content, "drag-room", "visitor.md"), "# Visitor\n");
    await page.goto("/drag-room/");
    const tree = page.getByRole("list", { name: "Page tree" });
    await expect(tree.getByRole("link", { name: "Visitor" })).toBeVisible();
    await drag(page, tree.getByRole("link", { name: "Visitor" }), tree.getByRole("link", { name: "Host", exact: true }));
    await expect.poll(() => existsSync(join(content, "drag-room", "host", "visitor.md"))).toBe(true);
    expect(read("drag-room/host/index.md")).toBe("# Host\n");
    await expect(tree.getByRole("link", { name: "Host", exact: true }).locator("[data-icon=folder]")).toBeVisible();
  });

  test("a folder dropped into its own subfolder stays where it is", async ({ page }) => {
    mkdirSync(join(content, "outer", "inner"), { recursive: true });
    writeFileSync(join(content, "outer", "index.md"), "# Outer\n");
    writeFileSync(join(content, "outer", "inner", "index.md"), "# Inner\n");
    const moves: string[] = [];
    page.on("request", (r) => r.method() === "PATCH" && moves.push(r.url()));
    await page.goto("/outer/inner/");
    const tree = page.getByRole("list", { name: "Page tree" });
    await drag(page, tree.getByRole("link", { name: "Outer", exact: true }), tree.getByRole("link", { name: "Inner", exact: true }));
    await settled(page);
    expect(moves).toEqual([]); // nothing was asked of Pagefellow
    expect(existsSync(join(content, "outer", "inner", "index.md"))).toBe(true);
    await expect(page.getByText(/Moved/)).toHaveCount(0);
  });
});

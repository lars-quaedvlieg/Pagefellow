import { expect, test } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { visiting } from "./access";

const content = process.env.E2E_CONTENT!;
const GUEST = "guest@example.com";

/** A folder to share (with a live block in it) and a page that stays private. */
function pages() {
  mkdirSync(join(content, "shared-space"), { recursive: true });
  writeFileSync(join(content, "shared-space", "index.md"), "# Shared space\n\nWhat we're working on.\n");
  writeFileSync(
    join(content, "shared-space", "plan.md"),
    "# The plan\n\nFirst we measure the Pi.\n\n```machine-status\nshow: [load]\n```\n",
  );
  writeFileSync(join(content, "private-notes.md"), "# Private notes\n\nNot for anyone else.\n");
}

test("share a folder from its menu: the guest sees only that, reads it, and comments where allowed", async ({ page, browser }) => {
  pages();
  await page.goto("/shared-space/plan");
  const tree = page.getByRole("list", { name: "Page tree" });
  await tree.getByRole("link", { name: "Shared space" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Share…" }).click();
  const dialog = page.getByRole("dialog", { name: "Share Shared space" });
  await dialog.getByLabel("Email to share with").fill(GUEST);
  await dialog.getByRole("button", { name: "Add" }).click();
  await dialog.getByLabel("They can comment").click();
  await expect(dialog).toContainText("They'd see your live data"); // the folder has a live block: said before sharing
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.getByText(`Shared Shared space with ${GUEST}`)).toBeVisible();
  await expect(tree.getByRole("link", { name: "Shared space" }).getByLabel("Shared with others")).toBeVisible();

  const guest = await (await visiting(browser, GUEST)).newPage();
  await guest.goto("/shared-space/plan");
  const theirs = guest.getByRole("list", { name: "Page tree" });
  await expect(guest.getByText("Shared with you")).toBeVisible();
  await expect(theirs.getByRole("link")).toHaveText(["Shared space", "The plan"]); // nothing around it
  await expect(guest.locator(".cm-content")).toContainText("First we measure the Pi.");
  await expect(guest.locator(".cm-content")).toHaveAttribute("contenteditable", "false"); // read only
  await expect(guest.getByText("Machine status: live data isn't shared")).toBeVisible();
  await expect(guest.getByRole("button", { name: "Star page" })).toHaveCount(0);
  await expect(guest.getByText(GUEST)).toBeVisible(); // who they're signed in as

  // Comments are open to them on this share: their thread, under their name.
  await guest
    .locator(".cm-content")
    .getByText("First we measure", { exact: false })
    .dblclick({ position: { x: 8, y: 8 } });
  await guest.getByRole("button", { name: "Comment", exact: true }).click();
  await guest.getByLabel("Comment", { exact: true }).fill("Can I help measure?");
  await expect(guest.getByRole("button", { name: "Attach files" })).toHaveCount(0); // adding files is the person's
  await guest.keyboard.press("Control+Enter");
  await expect(guest.getByRole("article", { name: `Comment by ${GUEST}` })).toContainText("Can I help measure?");
  const stored = join(content, ".comments", "shared-space", "plan.json");
  await expect.poll(() => existsSync(stored) && JSON.parse(readFileSync(stored, "utf8")).threads[0].comments[0].author.guest).toBe(true);

  // Anything else isn't there for them.
  await guest.goto("/private-notes");
  await expect(guest.getByText("that's shared with you")).toBeVisible();
  await expect(guest.locator(".cm-content")).toHaveCount(0);
});

test("Share at the top of a folder's own page shares the folder, the way it stands in the tree", async ({ page, browser }) => {
  mkdirSync(join(content, "team-space"), { recursive: true }); // its own: tests run side by side
  writeFileSync(join(content, "team-space", "index.md"), "# Team space\n\nWhere the team's pages are.\n");
  writeFileSync(join(content, "team-space", "notes.md"), "# Team notes\n\nWe meet on Mondays.\n");
  await page.goto("/team-space/index");
  await page.getByRole("button", { name: "Share page" }).click();
  const dialog = page.getByRole("dialog", { name: "Share Team space" });
  await expect(dialog).toContainText("With the pages inside it, also ones added later.");
  await dialog.getByLabel("Email to share with").fill("team@example.com"); // typed, not added: Share takes it too
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.getByText("Shared Team space with team@example.com")).toBeVisible();

  const guest = await (await visiting(browser, "team@example.com")).newPage();
  await guest.goto("/team-space/notes"); // not only the page it was shared from
  await expect(guest.locator(".cm-content")).toContainText("We meet on Mondays.");
});

test("shared to edit: the guest changes the text, saved as theirs, but never a live block", async ({ page, browser }) => {
  mkdirSync(join(content, "edit-space"), { recursive: true }); // its own: tests run side by side
  writeFileSync(join(content, "edit-space", "index.md"), "# Edit space\n");
  writeFileSync(join(content, "edit-space", "draft.md"), "# Draft\n\nA first line.\n\n```machine-status\nshow: [load]\n```\n");
  await page.goto("/edit-space/draft");
  await page.getByRole("button", { name: "Share page" }).click();
  const dialog = page.getByRole("dialog", { name: "Share Draft" });
  await dialog.getByLabel("Email to share with").fill("editor@example.com");
  await dialog.getByLabel("They can edit").click();
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.getByText("Shared Draft with editor@example.com")).toBeVisible();

  const guest = await (await visiting(browser, "editor@example.com")).newPage();
  await guest.goto("/edit-space/draft");
  const editor = guest.getByRole("textbox", { name: "Page" });
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await guest.getByText("A first line.").click();
  await guest.keyboard.press("End");
  await guest.keyboard.type(" Theirs.");
  const draft = () => readFileSync(join(content, "edit-space", "draft.md"), "utf8");
  await expect.poll(draft).toContain("A first line. Theirs.");
  await expect(guest.getByRole("status", { name: "Save status" })).toHaveText("Saved");

  await guest.keyboard.press("Control+a"); // everything, its live block too
  await guest.keyboard.press("Delete");
  await expect(guest.getByRole("status", { name: "Save status" })).toHaveText("Not saved");
  await expect(guest.getByText("live blocks can only be added, changed or removed by the page's owner")).toBeVisible();
  expect(draft()).toContain("```machine-status"); // the file kept it
});

test("shared to add pages and resolve: the guest adds a page from the tree and resolves their own thread", async ({ page, browser }) => {
  const garden = join(content, "notes", "garden"); // inside notes: rows at the top would push other tests' rows down
  mkdirSync(garden, { recursive: true });
  writeFileSync(join(garden, "index.md"), "# Garden\n\nWhat we plant.\n");
  writeFileSync(join(garden, "beds.md"), "# Beds\n\nTomatoes in bed one.\n");
  await page.goto("/notes/garden/index");
  await page.getByRole("button", { name: "Share page" }).click();
  const dialog = page.getByRole("dialog", { name: "Share Garden" });
  await dialog.getByLabel("Email to share with").fill("gardener@example.com");
  await expect(dialog.getByLabel("They can add pages")).toHaveCount(0); // only once they can edit
  await dialog.getByLabel("They can comment").click();
  await dialog.getByLabel("They can resolve their own threads").click();
  await dialog.getByLabel("They can edit").click();
  await dialog.getByLabel("They can add pages").click();
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.getByText("Shared Garden with gardener@example.com")).toBeVisible();

  const guest = await (await visiting(browser, "gardener@example.com")).newPage();
  await guest.goto("/notes/garden/beds");
  const tree = guest.getByRole("list", { name: "Page tree" });
  await tree.getByRole("link", { name: "Garden" }).click({ button: "right" });
  await expect(guest.getByRole("menuitem")).toHaveText(["Add page inside"]); // nothing else: no moving, deleting or sharing
  await guest.getByRole("menuitem", { name: "Add page inside" }).click();
  await guest.getByLabel("Title").fill("Herbs");
  await guest.getByRole("button", { name: "Create" }).click();
  await expect(guest).toHaveURL(/\/notes\/garden\/herbs$/);
  await expect.poll(() => existsSync(join(garden, "herbs.md"))).toBe(true);
  await expect(tree.getByRole("link", { name: "Herbs" })).toBeVisible();
  await expect(guest.getByRole("textbox", { name: "Page" })).toHaveAttribute("contenteditable", "true");

  // Their own thread, resolved by them.
  await guest.goto("/notes/garden/beds");
  await guest
    .locator(".cm-content")
    .getByText("Tomatoes in bed one", { exact: false })
    .dblclick({ position: { x: 8, y: 8 } });
  await guest.getByRole("button", { name: "Comment", exact: true }).click();
  await guest.getByLabel("Comment", { exact: true }).fill("Planted them.");
  await guest.keyboard.press("Control+Enter");
  const thread = guest.getByRole("article", { name: "Comment by gardener@example.com" });
  await expect(thread).toContainText("Planted them.");
  await thread.getByRole("button", { name: "Resolve" }).click();
  await expect(thread).toHaveCount(0); // resolved threads are hidden until asked for
  const stored = join(content, ".comments", "notes", "garden", "beds.json");
  await expect.poll(() => existsSync(stored) && JSON.parse(readFileSync(stored, "utf8")).threads[0].resolved).toBe(true);
});

test("the person, through the same door, sees everything", async ({ browser }) => {
  pages();
  const person = await (await visiting(browser, "owner@example.com")).newPage();
  await person.goto("/private-notes");
  await expect(person.locator(".cm-content")).toContainText("Not for anyone else.");
  await expect(person.getByRole("button", { name: "Share page" })).toBeVisible();
});

test("nobody gets in without a valid token", async ({ browser }) => {
  const nobody = await (await browser.newContext({ baseURL: process.env.E2E_PUBLIC })).newPage();
  const response = await nobody.goto("/private-notes");
  expect(response?.status()).toBe(401);
});

test("the share dialog names Pagefellow's sign-in, and says so on a hub that has none", async ({ page }) => {
  pages();
  const open = async () => {
    await page.goto("/shared-space/plan");
    await page.getByRole("list", { name: "Page tree" }).getByRole("link", { name: "Shared space" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Share…" }).click();
    return page.getByRole("dialog", { name: "Share Shared space" });
  };
  const dialog = await open();
  await expect(dialog).toContainText("People sign in through Cloudflare Access, with the email you add here");
  await expect(dialog.getByRole("note")).toHaveCount(0);

  // A hub without a sign-in (`PAGEFELLOW_SIGNIN` not set) says it has none (tests/test_signin.py): here the e2e hub says so.
  await page.route("**/api/me", async (route) => {
    const me = await (await route.fetch()).json();
    await route.fulfill({ json: { ...me, signin: null } });
  });
  const alone = await open();
  await expect(alone.getByRole("note")).toHaveText("This hub has no sign-in set up, so it can't let them in.");
  await expect(alone).not.toContainText("sign in through");
});

test("a share whose folder is gone says so in the list of shares, and can be stopped there", async ({ page }) => {
  mkdirSync(join(content, "gone-share"), { recursive: true });
  writeFileSync(join(content, "gone-share", "index.md"), "# Gone share\n");
  writeFileSync(join(content, "gone-share", "page.md"), "# Gone page\n");
  const shared = await page.request.put("/api/shares?kind=folder&path=gone-share", { data: { people: [GUEST] } });
  expect(shared.status()).toBe(200);
  expect((await page.request.delete("/api/folders/gone-share")).status()).toBe(200); // the share stays behind
  await page.goto("/");
  await page.getByRole("button", { name: "Shared with others" }).click();
  const dialog = page.getByRole("dialog", { name: "Shared with others" });
  const item = dialog.getByRole("listitem").filter({ hasText: "gone-share" }).first();
  await expect(item).toContainText("Gone: nothing is at /gone-share any more");
  await item.getByRole("button", { name: "Stop sharing" }).click();
  await expect(page.getByText("gone-share isn't shared anymore")).toBeVisible();
  await expect(dialog.getByText("Gone: nothing is at /gone-share")).toHaveCount(0);
});

import { expect, test, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SHORT_NAME } from "../src/brand";

// The person's app works offline: it keeps every page on the device, edits and comments made
// offline are kept (through a reload), and sent when Pagefellow can be reached again.
test.use({ serviceWorkers: "allow" });

const content = process.env.E2E_CONTENT!;

/** A space of its own, inside `notes` (not at the top: the drag tests need the top of the tree as it is). */
function space(name: string) {
  mkdirSync(join(content, "notes", name), { recursive: true });
  writeFileSync(join(content, "notes", name, ".folder.yaml"), "space: true\n");
  writeFileSync(join(content, "notes", name, "index.md"), `# ${name}\n`);
}
const read = (name: string) => readFileSync(join(content, name), "utf8");
const threadsOf = (name: string) =>
  existsSync(join(content, ".comments", `${name}.json`)) ? JSON.parse(read(`.comments/${name}.json`)).threads : [];

/** How many pages, drafts and queued comments the device keeps. */
const kept = (page: Page) =>
  page.evaluate(
    (name) =>
      new Promise<Record<string, number>>((done) => {
        const open = indexedDB.open(name);
        open.onsuccess = () => {
          const stores = ["pages", "drafts", "outbox"];
          const tx = open.result.transaction(stores);
          const counts: Record<string, number> = {};
          for (const store of stores) {
            const count = tx.objectStore(store).count();
            count.onsuccess = () => {
              counts[store] = count.result;
              if (Object.keys(counts).length === stores.length) done(counts);
            };
          }
        };
      }),
    SHORT_NAME,
  );

test("signing in passes the service worker by: Cloudflare's addresses reach Cloudflare, not the app", async ({ page }) => {
  test.setTimeout(90_000); // the first visit keeps the whole app
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); // now the service worker answers this tab's navigations
  expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  // Cloudflare's sign-in ends here to set its cookie: the app served in its place (the service
  // worker's answer to page addresses) left the person signed out, looking at "a page" of that name.
  const response = await page.goto("/cdn-cgi/access/authorized?token=x");
  expect(response?.status()).toBe(404);
});

test("offline: pages open from the device; edits and comments made offline reach Pagefellow when it's back", async ({ page, context }) => {
  test.setTimeout(90_000); // the first visit keeps the whole app (~35 MB from the test hub)
  space("plane");
  writeFileSync(join(content, "notes", "plane", "first.md"), "# First\n\nOpened online.\n");
  writeFileSync(join(content, "notes", "plane", "second.md"), "# Second\n\nNever opened before going offline.\n");
  await page.goto("/notes/plane/first");
  const editor = page.getByRole("textbox", { name: "Page", exact: true });
  await expect(editor).toContainText("Opened online.");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(async () => (await kept(page)).pages, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);

  await context.setOffline(true);
  await page.goto("/notes/plane/second"); // the app from the service worker, the page from the device
  await expect(editor).toContainText("Never opened before going offline.");
  await expect(page.getByRole("status", { name: "Connection" })).toHaveText("Offline");

  await editor.getByText("Never opened").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Edited on a plane.");
  await expect(page.getByRole("status", { name: "Save status" })).toHaveText("Kept on this device");
  await page.getByRole("button", { name: /^Comments/ }).click();
  await page.getByRole("button", { name: "On the page" }).click();
  await page.getByLabel("Comment", { exact: true }).fill("Commented on a plane.");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByRole("status", { name: "Connection" })).toHaveText("Offline · 2 to sync");

  await page.reload(); // still offline: what was done is still there
  await expect(editor).toContainText("Never opened before going offline. Edited on a plane.");
  expect(read("notes/plane/second.md")).not.toContain("Edited on a plane."); // not on Pagefellow yet

  await context.setOffline(false);
  await expect
    .poll(() => read("notes/plane/second.md"), { timeout: 30_000 })
    .toContain("Never opened before going offline. Edited on a plane.");
  await expect
    .poll(() => threadsOf("notes/plane/second").map((t: { comments: { body: string }[] }) => t.comments[0].body))
    .toEqual(["Commented on a plane."]);
  await expect(page.getByRole("status", { name: "Connection" })).toHaveCount(0);
  expect(await kept(page)).toMatchObject({ drafts: 0, outbox: 0 });
});

test("a connection that leads nowhere: the app opens from the device after a few seconds, not a blank screen", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000); // the first visit keeps the whole app; coming back waits for the probe (20 s)
  space("wifi");
  writeFileSync(join(content, "notes", "wifi", "page.md"), "# Page\n\nKept on the phone.\n");
  await page.goto("/notes/wifi/page");
  const editor = page.getByRole("textbox", { name: "Page", exact: true });
  await expect(editor).toContainText("Kept on the phone.");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(async () => (await kept(page)).pages, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);

  // Wi-Fi whose internet is down: requests neither answer nor fail (2026-12-12: the app stayed blank, waiting).
  await context.route("**/api/**", () => {});
  await page.reload();
  const reloaded = Date.now();
  await expect(editor).toContainText("Kept on the phone.", { timeout: 15_000 });
  expect(Date.now() - reloaded).toBeLessThan(9_000); // one wait for Pagefellow (5 s), not one for each request
  await expect(page.getByRole("status", { name: "Connection" })).toHaveText("Offline");

  await context.unrouteAll({ behavior: "ignoreErrors" }); // the internet's back: the next probe gets through
  await expect(page.getByRole("status", { name: "Connection" })).toHaveCount(0, { timeout: 40_000 });
});

test("a page made offline is made on Pagefellow when it's back", async ({ page, context }) => {
  test.setTimeout(90_000);
  space("train");
  await page.goto("/notes/train/");
  await page.getByRole("button", { name: "Space: All pages" }).click(); // its tree, where "New page" adds pages
  await page.getByRole("menuitem", { name: /train/ }).click();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(async () => (await kept(page)).pages, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
  await context.setOffline(true);
  await page.getByRole("button", { name: "New page" }).first().click();
  await page.getByLabel("Title").fill("Made offline");
  await page.getByRole("button", { name: "Create" }).click();
  const editor = page.getByRole("textbox", { name: "Page", exact: true });
  await expect(editor).toContainText("Made offline");
  await page.keyboard.type("Its first line.");
  await expect(page.getByRole("status", { name: "Save status" })).toHaveText("Kept on this device");
  await expect(page.getByRole("list", { name: "Page tree" }).getByRole("link", { name: "Made offline" })).toBeVisible(); // in the tree already
  expect(existsSync(join(content, "notes", "train", "made-offline.md"))).toBe(false);

  await context.setOffline(false);
  await expect
    .poll(() => (existsSync(join(content, "notes", "train", "made-offline.md")) ? read("notes/train/made-offline.md") : ""), {
      timeout: 30_000,
    })
    .toBe("# Made offline\n\nIts first line.");
});

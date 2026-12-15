import { expect, test, type Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { handOver, openNew } from "./files";
import { clickOnHover } from "./pointer";

const content = process.env.E2E_CONTENT!;
// A 1×1 PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
const IMAGE_LINE = /^!\[dot\]\(\/\.files\/dot-[0-9a-f]{8}\.png\)$/m;

const shownImage = (page: Page) => page.locator(".cm-image img");
const loaded = (page: Page) => shownImage(page).evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0);

test("a pasted image goes up to Pagefellow, into the page's Markdown, and shows", async ({ page }) => {
  const file = await openNew(page, "img-paste", "# Paste\n\nBefore.\n");
  await page.getByText("Before.").click();
  await page.keyboard.press("End");
  await handOver(page, "paste", "dot.png", PNG, "image/png");
  await expect.poll(() => readFileSync(file, "utf8")).toMatch(IMAGE_LINE);
  expect(readFileSync(file, "utf8")).toMatch(/^Before\.\n\n!\[dot\]/m); // a paragraph of its own
  await page.getByRole("heading", { level: 1 }).click(); // the cursor away from the image's line
  await expect(shownImage(page)).toHaveAttribute("alt", "dot");
  await expect.poll(() => loaded(page)).toBe(true);
});

test("a dropped image too, where it's dropped — beside the text counts", async ({ page }) => {
  const file = await openNew(page, "img-drop", "# Drop\n\nOnto this.\n\nNot here.\n");
  const line = (await page.getByText("Onto this.").boundingBox())!;
  await handOver(page, { x: line.x + line.width + 40, y: line.y + line.height / 2 }, "dot.png", PNG, "image/png"); // past the end
  await expect.poll(() => readFileSync(file, "utf8")).toMatch(/Onto this\.\n\n!\[dot\]\(\/\.files\/dot-[0-9a-f]{8}\.png\)\n\nNot here/);
});

test("/image picks images from the device", async ({ page }) => {
  const file = await openNew(page, "img-slash", "# Slash\n\nHere.\n");
  await page.getByText("Here.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/ima");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("option", { name: /Image/ }).click();
  await (await chooser).setFiles({ name: "dot.png", mimeType: "image/png", buffer: Buffer.from(PNG, "base64") });
  await expect.poll(() => readFileSync(file, "utf8")).toMatch(IMAGE_LINE);
  expect(readFileSync(file, "utf8")).not.toContain("/ima");
});

test("/image refuses something that isn't an image, and says why (pasted, it's a file)", async ({ page }) => {
  const file = await openNew(page, "img-refused", "# Refused\n\nHere.\n");
  await page.getByText("Here.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/ima");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("option", { name: /Image/ }).click();
  await (await chooser).setFiles({ name: "notes.png", mimeType: "image/png", buffer: Buffer.from("just text") }); // the name and type lie
  await expect(page.getByText(/Couldn't add notes\.png: That isn't an image/)).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Uploading" })).toHaveCount(0);
  await expect.poll(() => readFileSync(file, "utf8")).toBe("# Refused\n\nHere.\n\n"); // only the line "/ima" was on
});

test("an image in a page shows; editing, a click on it shows its Markdown", async ({ page, request }) => {
  const upload = await request.post("/api/files?name=dot.png", { data: Buffer.from(PNG, "base64") });
  const { url } = await upload.json();
  await openNew(page, "img-shown", `# Shown\n\nText.\n\n![A dot](${url})\n`);
  await expect(shownImage(page)).toHaveAttribute("alt", "A dot");
  await expect.poll(() => loaded(page)).toBe(true);
  await shownImage(page).click();
  await expect(page.locator(".cm-content")).toContainText(`![A dot](${url})`);
});

test("deleting an image's line deletes the image; undoing brings it back", async ({ page, request }) => {
  const { name, url } = await (await request.post("/api/files?name=gone.png", { data: Buffer.from(PNG, "base64") })).json();
  const stored = join(content, ".files", name);
  const file = await openNew(page, "img-delete", `# Delete\n\nText.\n\n![gone](${url})\n`);
  await shownImage(page).click(); // its Markdown, with the cursor in it
  await page.keyboard.press("End");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("Backspace");
  await expect.poll(() => readFileSync(file, "utf8")).not.toContain(url);
  await expect.poll(() => existsSync(stored)).toBe(false);

  await page.keyboard.press("Control+z");
  await expect.poll(() => readFileSync(file, "utf8")).toContain(url);
  await expect.poll(() => existsSync(stored)).toBe(true);
  await page.getByText("Text.").click(); // away from its line: the image shows
  await expect.poll(() => loaded(page)).toBe(true);
});

test("an image's size and caption: shown, and set with the buttons under it while it's edited", async ({ page, request }) => {
  const upload = await request.post("/api/files?name=dot.png", { data: Buffer.from(PNG, "base64") });
  const { url } = await upload.json();
  const file = await openNew(page, "img-sized", `# Sized\n\n![A dot|50%](${url} "A caption")\n\nAfter.\n`);
  const figure = page.locator("figure.cm-image-block");
  await expect(figure.locator(".cm-image-box")).toHaveAttribute("style", /width: 50%/); // the picture's box, the button in its corner
  const widths = () => figure.evaluate((frame) => frame.querySelector("img")!.clientWidth / frame.clientWidth);
  await expect.poll(widths).toBeCloseTo(0.5, 1);
  await expect(figure.locator("figcaption")).toHaveText("A caption");

  await figure.getByRole("img").click(); // editing it: its Markdown, and the buttons
  const tools = page.getByRole("toolbar", { name: "Image size and caption" });
  await expect(tools.getByRole("button", { name: "50%" })).toHaveAttribute("aria-pressed", "true");
  await tools.getByRole("button", { name: "25%" }).click();
  await tools.getByRole("button", { name: "Edit caption" }).click();
  await page.keyboard.type("Smaller");
  await expect.poll(() => readFileSync(file, "utf8")).toContain(`![A dot|25%](${url} "Smaller")`);
  await page.getByRole("toolbar", { name: "Image size and caption" }).getByRole("button", { name: "Full" }).click();
  await expect.poll(() => readFileSync(file, "utf8")).toContain(`![A dot](${url} "Smaller")`);
});

test("reading on a phone, a click on an image shows it full size; beside it, the ✕ or Escape closes it", async ({ page, request }) => {
  await page.setViewportSize({ width: 400, height: 800 });
  const { url } = await (await request.post("/api/files?name=dot.png", { data: Buffer.from(PNG, "base64") })).json();
  await openNew(page, "img-view-read", `# Read\n\n![A dot|50%](${url} "A caption")\n`);
  const viewer = page.getByRole("dialog", { name: "A dot" });

  await shownImage(page).click();
  await expect(viewer.getByRole("img", { name: "A dot" })).toBeVisible();
  await expect(viewer.getByText("A caption")).toBeVisible();
  await page.mouse.click(8, 400); // beside it
  await expect(viewer).toBeHidden();

  await shownImage(page).click();
  await viewer.getByRole("button", { name: "Close" }).click();
  await expect(viewer).toBeHidden();

  await shownImage(page).click();
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(page.locator(".cm-content")).not.toContainText("![A dot"); // still reading
});

test("editing, a click on an image edits it; its corner button or Ctrl/⌘ + click shows it full size", async ({ page, request }) => {
  const { url } = await (await request.post("/api/files?name=dot.png", { data: Buffer.from(PNG, "base64") })).json();
  await openNew(page, "img-view-edit", `# Edit\n\nText.\n\n![A dot|300](${url})\n`);
  const viewer = page.getByRole("dialog", { name: "A dot" });
  const fullSize = page.getByRole("button", { name: "View full size" });

  await shownImage(page).hover();
  await expect(fullSize).toBeVisible();
  await fullSize.click();
  await expect(viewer.getByRole("img", { name: "A dot" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();

  await shownImage(page).click({ modifiers: ["ControlOrMeta"] });
  await expect(viewer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".cm-content")).not.toContainText("![A dot"); // neither of them edited it

  await shownImage(page).click();
  await expect(viewer).toBeHidden();
  await expect(page.locator(".cm-content")).toContainText(`![A dot|300](${url})`);
});

test("full size, a picture bigger than the window fits it; a click on it shows its real size", async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const wide = `<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="300"><rect width="3000" height="300" fill="orange"/></svg>`;
  const { url } = await (await request.post("/api/files?name=wide.svg", { data: Buffer.from(wide) })).json();
  await openNew(page, "img-view-real", `# Wide\n\nText.\n\n![Wide](${url})\n`);
  await shownImage(page).click({ modifiers: ["ControlOrMeta"] });
  const shown = page.getByRole("dialog", { name: "Wide" }).getByRole("img");
  const width = () => shown.evaluate((image: HTMLImageElement) => image.clientWidth);
  await expect.poll(width).toBeLessThan(1280);
  await shown.click();
  await expect.poll(width).toBe(3000);
  await shown.click();
  await expect.poll(width).toBeLessThan(1280);
});

test("an image in a table's cell shows at its size; editing, Ctrl/⌘ + click shows it full size and a click its Markdown", async ({
  page,
  request,
}) => {
  const { url } = await (await request.post("/api/files?name=dot.png", { data: Buffer.from(PNG, "base64") })).json();
  await openNew(
    page,
    "img-cells", // not "Table": the "/" menu offers pages as links, and slash.spec.ts looks for its "Table"
    `# Cells\n\n| Before | After |\n|---|---|\n| ![Old look\\|60](${url} "The old one") | ![Bad](javascript:alert(1)) |\n`,
  );
  const inTable = page.locator(".cm-table .cm-image img");
  await expect(inTable).toHaveCount(1);
  await expect(inTable).toHaveAttribute("style", /width: 60px/);
  await expect(page.locator(".cm-table td").nth(1)).toHaveText("Bad"); // a src that isn't safe: its alt text, no picture
  await inTable.click({ modifiers: ["ControlOrMeta"] });
  const viewer = page.getByRole("dialog", { name: "Old look" });
  await expect(viewer.getByText("The old one")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await inTable.click();
  await expect(page.locator(".cm-content")).toContainText("![Old look\\|60]");
});

test("an image in columns opens full size too: the corner button or Ctrl/⌘ + click editing, a click reading", async ({ page, request }) => {
  const { url } = await (await request.post("/api/files?name=dot.png", { data: Buffer.from(PNG, "base64") })).json();
  await openNew(
    page,
    "img-view-columns",
    `# Columns\n\nText.\n\n::: columns\n::: column\n![A dot|200](${url})\n:::\n::: column\nBeside it.\n:::\n:::\n`,
  );
  const viewer = page.getByRole("dialog", { name: "A dot" });
  const inColumn = page.locator(".cm-column .cm-image img");

  await clickOnHover(inColumn, page.getByRole("button", { name: "View full size" }));
  await expect(viewer.getByRole("img", { name: "A dot" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();

  await inColumn.click({ modifiers: ["ControlOrMeta"] });
  await expect(viewer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".cm-content").first()).not.toContainText("::: columns"); // neither edited them

  await page.setViewportSize({ width: 400, height: 800 }); // a phone: reading
  await page.reload();
  await inColumn.click();
  await expect(viewer).toBeVisible();
});

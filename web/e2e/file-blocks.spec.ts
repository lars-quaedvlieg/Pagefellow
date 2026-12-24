import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { handOver, openNew, pdfOf } from "./files";

const PDF = pdfOf(["Hello from page one", "Page two", "Page three"]);
const PDF_LINE = /^!\[Report 2026\.pdf\]\(\/\.files\/report-2026-[0-9a-f]{8}\.pdf\)$/m;
const XLSX = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, ...Array(200).fill(0)]); // a zip's start, as Office files are

async function uploaded(page: Page, name: string, data: Buffer): Promise<string> {
  const response = await page.request.post(`/api/files?name=${encodeURIComponent(name)}&any_file=true`, { data });
  return (await response.json()).url;
}

test("/file puts a PDF in the page: its pages, with text to select, and a download", async ({ page }) => {
  const file = await openNew(page, "file-pdf", "# PDF\n\nHere.\n");
  await page.getByText("Here.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/fil");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("option", { name: /^File/ }).click();
  await (await chooser).setFiles({ name: "Report 2026.pdf", mimeType: "application/pdf", buffer: PDF });
  await expect.poll(() => readFileSync(file, "utf8")).toMatch(PDF_LINE);
  await page.getByRole("heading", { level: 1 }).click(); // away from its line

  const pdf = page.getByRole("document", { name: "Report 2026.pdf, 3 pages" });
  await expect(pdf.locator(".pdf-page")).toHaveCount(3);
  await expect(pdf.locator(".pdf-page").first().locator("canvas")).toBeVisible();
  const words = pdf.locator(".textLayer").first();
  await expect(words).toContainText("Hello from page one"); // its text, over the picture of it
  await words.getByText("Hello from page one").dblclick({ position: { x: 12, y: 10 } }); // on its first word
  expect(await page.evaluate(() => getSelection()?.toString().trim())).toBe("Hello"); // selected, to copy
  await expect(page.locator(".cm-content")).not.toContainText("![Report"); // a click in it is the PDF's, not editing

  const download = page.getByRole("link", { name: "Download Report 2026.pdf" });
  await expect(download).toHaveAttribute("download", "Report 2026.pdf");
  await expect(download).toHaveAttribute("href", /^\/\.files\/report-2026-[0-9a-f]{8}\.pdf$/);
});

test("a long PDF draws only the pages near the view, and draws them again when its width changes", async ({ page }) => {
  const url = await uploaded(page, "long.pdf", pdfOf(Array.from({ length: 12 }, (_, i) => `Page ${i + 1}`)));
  await openNew(page, "file-long", `# Long\n\n![long.pdf](${url})\n`);
  const pdf = page.getByRole("document", { name: "long.pdf, 12 pages" });
  const drawn = pdf.locator(".pdf-page:has(canvas)");
  await expect(pdf.locator('.pdf-page[data-page="1"] canvas')).toBeVisible();
  expect(await drawn.count()).toBeLessThan(5); // not all twelve

  await pdf.evaluate((box) => box.scrollTo(0, box.scrollHeight));
  await expect(pdf.locator('.pdf-page[data-page="12"] canvas')).toBeVisible();
  await expect(pdf.locator('.pdf-page[data-page="1"] canvas')).toHaveCount(0); // gone, far from the view
  await expect(pdf.locator('.pdf-page[data-page="12"] .textLayer')).toContainText("Page 12");

  const width = () => pdf.locator('.pdf-page[data-page="12"] canvas').evaluate((canvas: HTMLCanvasElement) => canvas.width);
  const before = await width();
  await page.setViewportSize({ width: 600, height: 800 });
  await expect.poll(width).toBeLessThan(before);
});

test("its Edit button shows its Markdown; in running text it's a chip that opens it full size", async ({ page }) => {
  const url = await uploaded(page, "paper.pdf", PDF);
  await openNew(page, "file-chip", `# Chip\n\nRead ![The paper.pdf](${url}) first.\n\n![The paper.pdf](${url})\n`);
  await page.getByRole("button", { name: "Edit its Markdown" }).click();
  await expect(page.locator(".cm-line", { hasText: `![The paper.pdf](${url})` })).toBeVisible();

  await page.getByRole("heading", { level: 1 }).click();
  const chip = page.locator(".cm-figure-chip", { hasText: "The paper.pdf" });
  await chip.click({ modifiers: ["ControlOrMeta"] }); // editing, as links follow
  const viewer = page.getByRole("dialog");
  await expect(viewer.locator(".pdf-page")).toHaveCount(3);
  await expect(viewer.locator(".textLayer").first()).toContainText("Hello from page one");
});

test("a link to a file, in a page or a comment, opens the file in a new tab: it isn't a page", async ({ page }) => {
  const url = await uploaded(page, "notes.txt", Buffer.from("Only words.\n"));
  await openNew(page, "file-link", `# Link\n\nSee [the notes](${url}) first.\n`);
  const follow = async (name: string, modifiers: "ControlOrMeta"[]) => {
    const opened = page.waitForEvent("popup");
    await page.getByRole("link", { name }).click({ modifiers });
    const tab = await opened;
    await expect(tab.getByText("Only words.")).toBeVisible();
    expect(new URL(tab.url()).pathname).toBe(url);
    await tab.close();
    await expect(page.getByRole("heading", { name: "Link", level: 1 })).toBeVisible(); // still there
  };
  await follow("the notes", ["ControlOrMeta"]); // editing, as links follow
  const said = await page.request.post("/api/comments?page=file-link", { data: { body: `Or [from here](${url}).` } });
  await page.goto(`/file-link#thread-${(await said.json()).id}`);
  await follow("from here", []);
});

test("dropped, text shows what it says and anything else is a card to download it", async ({ page }) => {
  const file = await openNew(page, "file-drop", "# Drop\n\nOnto this.\n");
  const line = (await page.getByText("Onto this.").boundingBox())!;
  const at = { x: line.x + 10, y: line.y + line.height / 2 };
  await handOver(page, at, "main.py", Buffer.from("def hello():\n    print('hi')\n").toString("base64"), "text/x-python");
  await expect.poll(() => readFileSync(file, "utf8")).toMatch(/^!\[main\.py\]\(\/\.files\/main-[0-9a-f]{8}\.py\)$/m);
  await handOver(
    page,
    "paste",
    "Budget 2026.xlsx",
    XLSX.toString("base64"),
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  await expect.poll(() => readFileSync(file, "utf8")).toMatch(/^!\[Budget 2026\.xlsx\]\(\/\.files\/budget-2026-[0-9a-f]{8}\.xlsx\)$/m);
  await page.getByRole("heading", { level: 1 }).click();

  const code = page.getByRole("region", { name: "main.py" });
  await expect(code).toContainText("print('hi')");
  await expect(page.locator(".cm-figure-plot", { hasText: "main.py" })).toContainText("2 lines");
  const card = page.locator(".cm-figure-plot", { hasText: "Budget 2026.xlsx" });
  await expect(card).toContainText("Spreadsheet (XLSX) · 206 bytes");
  await expect(card.getByRole("link", { name: "Download" })).toHaveAttribute("download", "Budget 2026.xlsx");
});

test("a video the browser can't play says so, and can still be downloaded", async ({ page }) => {
  const url = await uploaded(page, "clip.mp4", Buffer.from("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00not really a video", "latin1"));
  await openNew(page, "file-video", `# Video\n\n![clip.mp4](${url})\n`);
  const block = page.locator(".cm-figure-plot", { hasText: "clip.mp4" });
  await expect(block.getByRole("alert")).toContainText("This browser can't play it");
  await expect(block.getByRole("link", { name: "Download clip.mp4" })).toBeVisible();
});

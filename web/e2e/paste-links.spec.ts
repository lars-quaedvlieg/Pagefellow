import { expect, test, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openNew } from "./files";

const content = process.env.E2E_CONTENT!;
const read = (file: string) => readFileSync(file, "utf8");

/** Pastes text into the page as the browser would hand it over; `plain`: with Ctrl+Shift+V. */
async function paste(page: Page, text: string, { plain = false } = {}) {
  await page.locator(".cm-content").evaluate(
    (editor, { text, plain }) => {
      if (plain)
        editor.dispatchEvent(new KeyboardEvent("keydown", { key: "V", code: "KeyV", ctrlKey: true, shiftKey: true, bubbles: true }));
      const data = new DataTransfer();
      data.setData("text/plain", text);
      editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    },
    { text, plain },
  );
}

/** Opens a page with the cursor at the end of its "See:" line. */
async function openAtSee(page: Page, name: string): Promise<string> {
  const file = await openNew(page, name, "# Links\n\nSee:\n");
  await page.getByText("See:").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" ");
  return file;
}

test("a pasted URL gets the web page's title as its name; Ctrl+Z gives the URL back", async ({ page }) => {
  let answer: (title: string) => void = () => {};
  await page.route("**/api/link-title?*", (route) =>
    new Promise<string>((resolve) => (answer = resolve)).then((title) => route.fulfill({ json: { title } })),
  );
  const file = await openAtSee(page, "paste-title");
  await paste(page, "https://arxiv.org/abs/1706.03762");
  await expect(page.locator(".cm-link-looking-up")).toHaveText("https://arxiv.org/abs/1706.03762"); // as pasted, while it's looked up
  answer("Attention Is All You [Need]");
  await expect.poll(() => read(file)).toBe("# Links\n\nSee: [Attention Is All You \\[Need\\]](https://arxiv.org/abs/1706.03762)\n");
  await page.keyboard.press("Control+z");
  await expect.poll(() => read(file)).toBe("# Links\n\nSee: https://arxiv.org/abs/1706.03762\n");
});

test("without a title, a pasted URL is called by its address, shortened", async ({ page }) => {
  await page.route("**/api/link-title?*", (route) => route.fulfill({ json: { title: null } }));
  const file = await openAtSee(page, "paste-untitled");
  await paste(page, "https://arxiv.org/abs/1706.03762");
  await expect.poll(() => read(file)).toBe("# Links\n\nSee: [arxiv.org/…/1706.03762](https://arxiv.org/abs/1706.03762)\n");
});

test("Ctrl+Shift+V pastes the URL as it is", async ({ page }) => {
  let lookups = 0;
  await page.route("**/api/link-title?*", () => void lookups++); // never answers: a link would stay looked up
  const file = await openAtSee(page, "paste-plain");
  await paste(page, "https://arxiv.org/abs/1706.03762", { plain: true });
  await expect.poll(() => read(file)).toBe("# Links\n\nSee: https://arxiv.org/abs/1706.03762\n");
  await expect(page.locator(".cm-link-looking-up")).toHaveCount(0);
  expect(lookups).toBe(0);
});

test("GitHub links get their short names, hub pages their titles, linked as pages link", async ({ page }) => {
  writeFileSync(join(content, "paste-target.md"), "# The target page\n");
  const file = await openAtSee(page, "paste-known");
  await paste(page, "https://github.com/example-org/hub/pull/12");
  await expect.poll(() => read(file)).toBe("# Links\n\nSee: [example-org/hub#12](https://github.com/example-org/hub/pull/12)\n");
  await page.keyboard.type(" and ");
  await paste(page, `${new URL(page.url()).origin}/paste-target#L1`);
  await expect.poll(() => read(file)).toContain("and [The target page](paste-target#L1)\n");
});

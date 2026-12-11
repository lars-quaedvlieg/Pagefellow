import { expect, test } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const content = process.env.E2E_CONTENT!;
const filler = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1} of filler, long enough to scroll past.`).join("\n\n");

/** A long page with sections, so there's something to jump between. */
function longPage(name: string) {
  writeFileSync(
    join(content, `${name}.md`),
    `# Long read\n\n## Opening\n\n${filler}\n\n## Middle part\n\n${filler}\n\n### A **detail**\n\n${filler}\n\n## Ending\n\n${filler}\n`,
  );
}

test.describe("on a wide screen", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the outline lists the page's sections and jumps to one", async ({ page }) => {
    longPage("outline-wide");
    await page.goto("/outline-wide");
    const outline = page.getByRole("navigation", { name: "On this page" });
    await expect(outline.getByRole("link")).toHaveText(["Opening", "Middle part", "A detail", "Ending"]);
    await expect(outline.getByRole("link", { name: "Opening" })).toHaveAttribute("aria-current", "location");

    await outline.getByRole("link", { name: "Ending" }).click();
    const ending = page.getByRole("heading", { name: "Ending" });
    await expect.poll(async () => (await ending.boundingBox())!.y).toBeLessThan(150); // at the top, under the bar
    await expect(outline.getByRole("link", { name: "Ending" })).toHaveAttribute("aria-current", "location");
    await expect(outline.getByRole("link", { name: "Ending" })).toHaveAttribute("href", /\/outline-wide#L\d+$/);
  });

  test("the comments take the outline's place while they're open", async ({ page }) => {
    longPage("outline-comments");
    await page.goto("/outline-comments");
    const outline = page.getByRole("navigation", { name: "On this page" });
    await expect(outline).toBeVisible();
    await page.getByRole("button", { name: /^Comments/ }).click();
    await expect(page.getByRole("complementary", { name: "Comments" })).toBeVisible();
    await expect(outline).toHaveCount(0);
  });
});

test("a tablet held sideways shows it; upright, there's no room", async ({ page }) => {
  longPage("outline-tablet");
  await page.setViewportSize({ width: 1138, height: 712 }); // the size Chrome gives a tablet like the Tab S7, sideways
  await page.goto("/outline-tablet");
  const outline = page.getByRole("navigation", { name: "On this page" });
  await expect(outline.getByRole("link", { name: "Ending" })).toBeVisible();
  await page.setViewportSize({ width: 712, height: 1138 }); // turned upright
  await expect(outline).toHaveCount(0);
});

test("a phone has no room for it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  longPage("outline-phone");
  await page.goto("/outline-phone");
  await expect(page.getByRole("heading", { name: "Opening" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "On this page" })).toHaveCount(0);
});

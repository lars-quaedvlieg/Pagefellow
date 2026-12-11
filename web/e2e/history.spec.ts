import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SHORT_NAME } from "../src/brand";

const content = process.env.E2E_CONTENT!;
/** Git in the test pages' folder. Pagefellow commits there too (other tests' saves), so its lock is waited out. */
function git(...args: string[]) {
  for (let attempt = 0; ; attempt++) {
    try {
      return execFileSync("git", args, { cwd: content, stdio: "pipe" });
    } catch (error) {
      const stderr = String((error as { stderr?: Buffer }).stderr ?? "");
      if (attempt >= 50 || !stderr.includes("index.lock")) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); // 0.1 s, for Pagefellow's commit to finish
    }
  }
}

/** A page with two versions in the history: Ada wrote it, an agent changed it. */
function twoVersions(name: string): string {
  const file = join(content, `${name}.md`);
  writeFileSync(file, `# ${name}\n\nFirst words.\n`);
  git("add", `${name}.md`);
  git("commit", "-q", "-m", `Create ${name}`, "--", `${name}.md`);
  writeFileSync(file, `# ${name}\n\nSecond words.\n`);
  git("commit", "-q", "-m", `Edit ${name}`, "--author", `Claude Code <agent@${SHORT_NAME}.invalid>`, "--", `${name}.md`);
  return file;
}

const versions = (page: Page) => page.getByRole("navigation", { name: "Versions" }).getByRole("button");

test("the save status opens the page's versions: who changed what, and what it changed", async ({ page }) => {
  twoVersions("versioned");
  await page.goto("/versioned");
  await expect(page.locator(".cm-content")).toContainText("Second words.");
  await page.getByRole("button", { name: "Version history" }).click();

  await expect(versions(page)).toHaveCount(2);
  await expect(versions(page).first()).toContainText("Claude CodeAIEdited");
  await expect(versions(page).nth(1)).toContainText("AdaCreated");
  // The newest is shown: what the agent's change did.
  const diff = page.getByRole("region", { name: "Version" });
  await expect(diff.locator(".cm-deletedChunk")).toContainText("First words.");
  await expect(diff.locator(".cm-changedLine")).toContainText("Second words.");
  await expect(page.getByRole("button", { name: "Restore this version" })).toHaveCount(0); // it's the page as it is

  await page.keyboard.press("Escape");
  await expect(page.getByRole("navigation", { name: "Versions" })).toHaveCount(0);
  await expect(page.locator(".cm-content")).toContainText("Second words.");
});

test("restoring a version puts the page back, as a new change", async ({ page }) => {
  const file = twoVersions("restorable");
  await page.goto("/restorable");
  await page.getByRole("button", { name: "Version history" }).click();
  await versions(page).nth(1).click();
  await expect(page.getByRole("region", { name: "Version" })).toContainText("First words.");
  await page.getByRole("button", { name: "Restore this version" }).click();
  await expect(page.getByText(/Restored the version of/)).toBeVisible();
  await expect(page.locator(".cm-content")).toContainText("First words."); // back on the page, which has it
  expect(readFileSync(file, "utf8")).toBe("# restorable\n\nFirst words.\n");

  // Not in the history yet (it records after a minute of quiet), but listed as Now.
  await page.getByRole("button", { name: "Version history" }).click();
  await expect(versions(page).first()).toContainText("NowSaved, not in the history yet");
  await expect(versions(page)).toHaveCount(3);
});

test("closing the versions comes back to where the page was, not its top", async ({ page }) => {
  const paragraphs = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}, long enough to need scrolling.`).join("\n\n");
  twoVersions("scrolled-history");
  writeFileSync(join(content, "scrolled-history.md"), `# scrolled-history\n\n${paragraphs}\n`);
  git("commit", "-q", "-m", "Lengthen scrolled-history", "--", "scrolled-history.md"); // only its own: other tests' changes are pending
  await page.goto("/scrolled-history");
  await expect(page.getByText("Paragraph 1,")).toBeVisible();
  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, 1500); // the editor draws only what's on screen: scroll by distance
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
  const before = await page.evaluate(() => window.scrollY);

  const saveStatus = page.getByRole("button", { name: "Version history", exact: true });
  for (const close of [() => saveStatus.click(), () => page.keyboard.press("Escape")]) {
    await saveStatus.click();
    await expect(page.getByRole("navigation", { name: "Versions" })).toBeVisible();
    await close();
    await expect(page.getByRole("navigation", { name: "Versions" })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(before, -1); // within a few pixels
  }
});

test("any two versions compare: the newest against the first", async ({ page }) => {
  const file = twoVersions("comparable");
  writeFileSync(file, "# comparable\n\nThird words.\n");
  git("commit", "-q", "-m", "Edit comparable", "--", "comparable.md");
  await page.goto("/comparable");
  await page.getByRole("button", { name: "Version history" }).click();
  const diff = page.getByRole("region", { name: "Version" });
  await expect(diff.locator(".cm-deletedChunk")).toContainText("Second words."); // what the newest change did
  await page.getByRole("combobox", { name: "Compared with" }).click();
  await page.getByRole("option", { name: /Ada/ }).click(); // the first version
  await expect(diff.locator(".cm-deletedChunk")).toContainText("First words.");
  await expect(diff.locator(".cm-changedLine")).toContainText("Third words.");
});

test("above the title: who changed the page last, whether agents wrote it, and a way into its versions", async ({ page }) => {
  twoVersions("bylined");
  await page.goto("/bylined");
  const last = page.getByRole("button", { name: /^Last change: Claude Code \(AI\)/ });
  await expect(last).toContainText("edited");
  await expect(page.getByText("AI-assisted")).toBeVisible(); // Ada wrote it, an agent changed it
  await last.click();
  await expect(page.getByRole("navigation", { name: "Versions" })).toBeVisible();
});

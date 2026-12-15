import { expect, test, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { settled } from "./settled";

const content = process.env.E2E_CONTENT!;

/** A fresh page for one test, opened in the browser; returns its file. */
async function openNew(page: Page, name: string, markdown: string): Promise<string> {
  const file = join(content, `${name}.md`);
  writeFileSync(file, markdown);
  await page.goto(`/${name}`);
  await expect(page.getByRole("textbox", { name: "Page" })).toBeVisible(); // not a column's, inside it
  return file;
}

const read = (file: string) => readFileSync(file, "utf8");

test("the Markdown shows where you click, and renders again when you leave", async ({ page }) => {
  await openNew(page, "edit-reveal", "# Reveal\n\n## A heading\n\nSome **bold** text.\n");
  const heading = page.getByRole("main").getByRole("heading", { level: 2 });
  await expect(heading).toHaveText("A heading");
  await heading.click();
  await expect(heading).toHaveText("## A heading");
  await page.getByText("bold", { exact: true }).click(); // into the bold word: its `**` shows instead
  await expect(heading).toHaveText("A heading");
  await expect(page.locator(".cm-content")).toContainText("Some **bold** text.");
});

/** Double-clicks `word`, the first one in `root` (a word, not wherever the middle of its element is). */
async function doubleClickWord(page: Page, root: string, word: string) {
  // (A diagram is drawn again now and then, and is empty for a moment: look until the word is there.)
  const find = () =>
    page.evaluate(
      ([root, word]) => {
        const texts = document.createTreeWalker(document.querySelector(root)!, NodeFilter.SHOW_TEXT);
        for (let node = texts.nextNode(); node; node = texts.nextNode()) {
          const start = node.textContent!.indexOf(word);
          if (start < 0) continue;
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, start + word.length);
          const box = range.getBoundingClientRect();
          return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        }
        return null;
      },
      [root, word],
    );
  await expect.poll(find, { message: `"${word}" in ${root}` }).not.toBeNull();
  const at = (await find())!;
  await page.mouse.dblclick(at.x, at.y);
}

test("text in a table, a diagram or columns can be selected and copied; a click shows the Markdown", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.clock.install(); // the click's wait to show the Markdown runs when the test says
  const columns = "::: columns\n::: column\nLeft words.\n:::\n::: column\nRight words.\n:::\n:::";
  const diagram = "```mermaid\ngraph TD\n  A[Delta echo] --> B[Foxtrot]\n```";
  const file = await openNew(
    page,
    "edit-select",
    `# Select\n\nIntro.\n\n| Name | Thing |\n| --- | --- |\n| alpha | bravo charlie |\n\n${diagram}\n\n${columns}\n`,
  );
  await expect(page.locator(".cm-block svg")).toBeVisible();
  await expect(page.locator(".cm-block")).toContainText("Delta echo"); // the diagram's labels are drawn
  const selected = () => page.evaluate(() => getSelection()!.toString());
  await page.getByText("Intro.").click(); // editing, elsewhere on the page

  await doubleClickWord(page, ".cm-table", "charlie");
  await page.keyboard.press("Control+c");
  await page.clock.runFor(1_000); // longer than a click waits to show the Markdown
  expect(await selected()).toBe("charlie");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("charlie");
  await doubleClickWord(page, ".cm-block", "Delta");
  await page.clock.runFor(1_000);
  expect(await selected()).toBe("Delta");
  await doubleClickWord(page, ".cm-columns", "Right");
  await page.clock.runFor(1_000);
  expect(await selected()).toBe("Right");
  await expect(page.locator(".cm-table, .cm-block svg, .cm-columns")).toHaveCount(3); // all still drawn

  await page.locator(".cm-table").getByText("alpha").click();
  await page.keyboard.type("X"); // straight away: not lost while the click waits to be a double-click
  await expect(page.getByRole("textbox", { name: "Page" })).toContainText("| alpha | bravo charlie |");
  await expect.poll(() => read(file)).toContain("\n\nX| Name | Thing |\n");
});

test("typing saves to the page's file", async ({ page }) => {
  const file = await openNew(page, "edit-save", "# Save\n\nFirst line.\n");
  await page.getByText("First line.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Typed here.");
  await expect.poll(() => read(file)).toBe("# Save\n\nFirst line. Typed here.\n");
  await expect(page.getByRole("status", { name: "Save status" })).toHaveText("Saved");
});

test("an agent's edit comes in while you type, and both are kept", async ({ page }) => {
  const file = await openNew(page, "edit-merge", "# Merge\n\nMine:\n");
  await page.getByText("Mine:").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" one");
  writeFileSync(file, read(file).replace("# Merge", "# Merged by an agent")); // the agent rewrites the title
  await page.keyboard.type(" two");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Merged by an agent");
  await expect(page.getByRole("status", { name: "Save status" })).toHaveText("Saved");
  await expect.poll(() => read(file)).toBe("# Merged by an agent\n\nMine: one two\n");
});

test("ticking a task edits the Markdown", async ({ page }) => {
  const file = await openNew(page, "edit-task", "# Tasks\n\n- [ ] Write tests\n");
  await page.getByRole("checkbox", { name: "Not done" }).click();
  await expect(page.getByRole("checkbox", { name: "Done" })).toBeChecked();
  await expect.poll(() => read(file)).toBe("# Tasks\n\n- [x] Write tests\n");
});

test("Tab nests a list item under the one above, Shift+Tab takes it back; elsewhere Tab stays in the page", async ({ page }) => {
  const file = await openNew(page, "edit-tab", "# Tab\n\n- [ ] Plan\n- [ ] Write tests\n\nAfter.\n");
  await page.getByText("Write tests").click();
  await page.keyboard.press("Tab");
  await expect.poll(() => read(file)).toBe("# Tab\n\n- [ ] Plan\n  - [ ] Write tests\n\nAfter.\n");
  await expect(page.locator(".cm-list-item").nth(1)).toHaveAttribute("style", /--depth: 1/); // drawn nested
  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => read(file)).toBe("# Tab\n\n- [ ] Plan\n- [ ] Write tests\n\nAfter.\n");
  await page.getByText("After.").click();
  await page.keyboard.press("Tab");
  await page.keyboard.type("!");
  await expect.poll(() => read(file)).toBe("# Tab\n\n- [ ] Plan\n- [ ] Write tests\n\nAfter.!\n");
});

test("Ctrl+B and Ctrl+I make text bold and italic, and take it back; outside the page's text Ctrl+B is the sidebar's", async ({ page }) => {
  const file = await openNew(page, "edit-bold", "# Bold\n\nOne two three.\n\n- an item\n- another\n");
  const sidebar = page.locator("[data-slot=sidebar]");
  await doubleClickWord(page, ".cm-content", "two");
  await page.keyboard.press("Control+b");
  await expect(page.locator(".cm-content .tok-strong").filter({ hasText: "two" })).toBeVisible();
  await page.keyboard.press("Control+i");
  await expect.poll(() => read(file)).toContain("\nOne ***two*** three.\n");
  await page.keyboard.press("Control+i");
  await page.keyboard.press("Control+b");
  await expect.poll(() => read(file)).toContain("\nOne two three.\n");

  // Typed: on an empty line too, where `****` would be a rule across the page.
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+b");
  await expect(page.locator(".cm-rule")).toHaveCount(0);
  await page.keyboard.type("Note:");
  await page.keyboard.press("Control+b");
  await page.keyboard.type(" done.");
  await expect.poll(() => read(file)).toMatch(/\n\*\*Note:\*\* done\.$/);
  await page.keyboard.press("Control+z"); // undone step by step, as any edit
  await expect.poll(() => read(file)).not.toContain("done");

  // Several lines at once: each item its own, inside its bullet.
  await page.getByText("an item").click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press("Control+b");
  await expect.poll(() => read(file)).toContain("\n- **an item**\n- **another**\n");

  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await page.getByRole("textbox", { name: "Page" }).blur();
  await page.keyboard.press("Control+b");
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
});

test("editing, a click on a link edits it; Ctrl+click or Open follows it", async ({ page }) => {
  await openNew(page, "edit-links", "# Links\n\nSee [the math notes](notes/math).\n");
  const link = page.getByRole("link", { name: "the math notes" });
  await link.click();
  await expect(page).toHaveURL(/\/edit-links$/); // still here, editing
  await expect(page.locator(".cm-content")).toContainText("[the math notes](notes/math)");
  await page.getByRole("button", { name: "Open", exact: true }).click(); // the card above the cursor
  await expect(page).toHaveURL(/\/notes\/math$/);
  await page.goBack();
  await page.getByRole("link", { name: "the math notes" }).click({ modifiers: ["ControlOrMeta"] });
  await expect(page).toHaveURL(/\/notes\/math$/);
});

test("reading on a phone, a click on a link follows it", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await openNew(page, "read-links", "# Links\n\nSee [the math notes](notes/math).\n");
  await page.getByRole("link", { name: "the math notes" }).click();
  await expect(page).toHaveURL(/\/notes\/math$/);
});

test("typing ``` opens a code block with its closing fence, so the rest of the page stays as it was", async ({ page }) => {
  const file = await openNew(page, "edit-fence", "# Fence\n\nBefore.\n\nAfter, still **rendered**.\n");
  await page.getByText("Before.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("```py");
  await expect(page.locator(".cm-content")).toContainText("After, still rendered."); // not turned into code
  await page.keyboard.press("Enter");
  await page.keyboard.type("x = 1");
  await expect.poll(() => read(file)).toBe("# Fence\n\nBefore.\n\n```py\nx = 1\n```\n\nAfter, still **rendered**.\n");
});

test("typing ``` inside an open code block just closes it", async ({ page }) => {
  const file = await openNew(page, "edit-fence-close", "# Fence\n\n```py\nx = 1\n");
  await page.locator(".cm-content").click(); // into the open block (it runs to the end)
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("```");
  await expect.poll(() => read(file)).toBe("# Fence\n\n```py\nx = 1\n\n```");
});

test("Ctrl+F finds text anywhere in a long page, also parts not drawn yet", async ({ page }) => {
  const filler = Array.from({ length: 300 }, (_, i) => `Line ${i + 1} of filler.`).join("\n\n");
  await openNew(page, "find-long", `# Long\n\n${filler}\n\nThe needle is here.\n`);
  await page.keyboard.press("Control+f");
  await page.keyboard.type("needle");
  await expect(page.getByRole("status", { name: "Matches" })).toHaveText("1 of 1");
  await expect(page.getByText("The needle is here.")).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("Find in page")).toHaveCount(0);
});

test("Ctrl+F while editing: what's typed right after goes into the find bar, not into the page", async ({ page }) => {
  const markdown = "# Find\n\nSome words to find.\n";
  await page.clock.install(); // autosave's wait runs when the test says
  const saves: string[] = [];
  page.on("request", (r) => r.method() === "PUT" && r.url().includes("/api/pages/") && saves.push(r.url()));
  const file = await openNew(page, "find-editing", markdown);
  await page.getByText("Some words").click();
  await page.keyboard.press("Control+f");
  await page.keyboard.type("words"); // no waiting for the bar
  await expect(page.getByLabel("Find in page")).toHaveValue("words");
  await expect(page.getByRole("status", { name: "Matches" })).toHaveText("1 of 1");
  await page.clock.runFor(10_000); // far longer than autosave takes
  await settled(page);
  expect(saves).toEqual([]); // nothing was sent
  expect(read(file)).toBe(markdown);
});

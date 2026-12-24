import { expect, test, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const content = process.env.E2E_CONTENT!;
/** Picks a menu option the way a person does: not in the first moments it's open, which CodeMirror
 *  ignores (its interaction delay, 75 ms), so a click that early would do nothing. */
async function pick(page: Page, name: RegExp) {
  const option = page.getByRole("option", { name });
  await expect(option).toBeVisible();
  // Until the click has taken (the option's gone): an early one does nothing, and is made again. One that took,
  // on a busy machine only after its second was over, isn't: there's nothing left to click.
  await expect(async () => {
    if (await option.count()) await option.click({ timeout: 1_000 });
    await expect(option).toHaveCount(0, { timeout: 1_000 });
  }).toPass();
}

const library = () =>
  existsSync(join(content, ".sources", "library.json")) ? readFileSync(join(content, ".sources", "library.json"), "utf8") : "";

test("sources: a page's citations, its references, adding a source from them or from the [@ menu, and the Sources list", async ({
  page,
}) => {
  // A second try starts as the first did: without the sources that one added.
  for (const key of ["mertikopoulos2018", "sutton2019"]) await page.request.delete(`/api/sources/${key}`);
  mkdirSync(join(content, "notes", "reading"), { recursive: true }); // inside notes: rows at the top would push other tests' rows down
  const file = join(content, "notes", "reading", "self-play.md");
  writeFileSync(
    file,
    "# Self-play\n\nSelf-play orbits the equilibrium [@mertikopoulos2018, p. 3].\n\n| Claim | Source |\n|---|---|\n| Cycles | [@mertikopoulos2018] |\n",
  );
  await page.goto("/notes/reading/self-play");
  const editor = page.getByRole("textbox", { name: "Page" });
  await expect(editor).toContainText("Self-play orbits");

  // Cited before it's in the sources: the key shows as it is, and the references say so.
  const references = page.getByRole("region", { name: "References" });
  await expect(references).toContainText("Cited, but not in the sources");
  await references.getByRole("button", { name: "Add a source as mertikopoulos2018" }).click();
  const form = page.getByRole("dialog", { name: "Add a source" });
  await expect(form.getByLabel("Key")).toHaveValue("mertikopoulos2018");
  await form.getByLabel("Title").fill("Cycles in adversarial regularized learning");
  await form.getByLabel("Authors").fill("Panayotis Mertikopoulos\nChristos Papadimitriou\nGeorgios Piliouras");
  await form.getByLabel("Year").fill("2018");
  await form.getByLabel("Journal, conference or site").fill("SODA");
  await form.getByLabel("Web address", { exact: true }).fill("https://arxiv.org/abs/1709.02738");
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("Added: cite it as [@mertikopoulos2018]")).toBeVisible();
  expect(library()).toContain('"id": "mertikopoulos2018"');

  // The citation now reads author–year, and the references list the source.
  await expect(editor).toContainText("(Mertikopoulos et al., 2018, p. 3)");
  await expect(page.locator(".cm-table")).toContainText("Cycles(Mertikopoulos et al., 2018)"); // in a table's cell too
  await expect(references).toContainText(
    "Mertikopoulos, Papadimitriou and Piliouras (2018). Cycles in adversarial regularized learning. SODA.",
  );
  await expect(references.getByRole("link", { name: "Cycles in adversarial regularized learning" })).toHaveAttribute(
    "href",
    "https://arxiv.org/abs/1709.02738",
  );
  await expect(references).not.toContainText("not in the sources");

  // A click on a citation jumps to its reference, which offers the way back; it isn't editing.
  const cited = editor.getByText("Mertikopoulos et al., 2018, p. 3");
  await cited.click();
  const entry = references.getByRole("listitem").filter({ hasText: "Cycles in adversarial" });
  await expect(entry.getByRole("button", { name: "Back to the text" })).toBeVisible();
  await expect(editor).toContainText("(Mertikopoulos et al., 2018, p. 3)"); // still drawn: not its Markdown
  await entry.getByRole("button", { name: "Back to the text" }).click();
  await expect(entry.getByRole("button", { name: "Back to the text" })).toHaveCount(0);
  // The middle button opens the source itself; a double-click edits the citation.
  await page.evaluate(() => {
    const opened: string[] = [];
    Object.assign(window, { opened, open: (url: string) => void opened.push(url) });
  });
  await cited.click({ button: "middle" });
  expect(await page.evaluate(() => (window as unknown as { opened: string[] }).opened)).toEqual(["https://arxiv.org/abs/1709.02738"]);
  await cited.dblclick();
  await expect(editor).toContainText("[@mertikopoulos2018, p. 3]");

  // `[@` lists the sources; one more, added from the menu, goes in where it was typed.
  await page.getByText("Self-play orbits").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" The bitter lesson [@sut");
  await pick(page, /Add a source/);
  const adding = page.getByRole("dialog", { name: "Add a source" });
  await adding.getByLabel("Title").fill("The bitter lesson");
  await adding.getByLabel("Authors").fill("Rich Sutton");
  await adding.getByLabel("Year").fill("2019");
  await adding.getByRole("button", { name: "Add and cite" }).click();
  await expect(adding).toBeHidden();
  await expect.poll(() => readFileSync(file, "utf8")).toContain("The bitter lesson [@sutton2019");
  await page.keyboard.type("]. Again [@merti");
  await pick(page, /Mertikopoulos et al., 2018/);
  await page.keyboard.type("].");
  await expect.poll(() => readFileSync(file, "utf8")).toContain("The bitter lesson [@sutton2019]. Again [@mertikopoulos2018].");
  await page.getByRole("heading", { name: "Self-play" }).first().click(); // the cursor away: it all renders
  await expect(editor).toContainText("The bitter lesson (Sutton, 2019). Again (Mertikopoulos et al., 2018).");
  await expect(references.getByRole("listitem")).toHaveText([/^Mertikopoulos/, /^Sutton \(2019\)\. The bitter lesson\./]);

  // The Sources list: found by what's typed, with the pages citing each.
  await page.getByRole("button", { name: "Sources" }).click();
  const sources = page.getByRole("dialog", { name: "Sources" });
  const listed = sources.getByRole("list", { name: "Sources" }).getByRole("listitem");
  await expect(listed.filter({ hasText: /Mertikopoulos|Sutton/ })).toHaveCount(2); // (other tests add theirs to the same library)
  await sources.getByLabel("Search the sources").fill("bitter");
  const found = sources.getByRole("list", { name: "Sources" }).getByRole("listitem");
  await expect(found).toHaveCount(1);
  await expect(found).toContainText("Cited on Self-play");
  await expect(sources).toContainText(/1 of \d+ sources/);
});

test("a citation's jump reaches its reference on a long page whose blocks are measured on the way", async ({ page }) => {
  // Added through Pagefellow, as the person would: the library is shared with the other tests.
  const added = await page.request.post("/api/sources", {
    data: { id: "far2020", type: "article", title: "A source far down", author: [{ family: "Far" }], issued: { "date-parts": [[2020]] } },
  });
  expect(added.status()).toBe(201);
  // Code blocks, formulas and tables: drawn as they come into view, each taller than the editor guessed.
  const code = Array.from({ length: 18 }, (_, i) => `line_${i} = compute(${i})`).join("\n");
  const block = (i: number) =>
    `## Part ${i}\n\n\`\`\`python\n${code}\n\`\`\`\n\n$$\n\\begin{aligned} a &= b \\\\ c &= d \\\\ e &= f \\\\ g &= h \\end{aligned}\n$$\n\n| A | B |\n|---|---|\n${"| x | y |\n".repeat(8)}`;
  mkdirSync(join(content, "notes", "long"), { recursive: true });
  writeFileSync(
    join(content, "notes", "long", "far.md"),
    `# Far\n\nAs shown far below [@far2020].\n\n${Array.from({ length: 40 }, (_, i) => block(i)).join("\n")}\n`,
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/notes/long/far");
  const cited = page.getByRole("textbox", { name: "Page" }).getByText("Far, 2020");
  await cited.click();
  const entry = page.getByRole("region", { name: "References" }).getByRole("listitem").first();
  await expect(entry).toBeInViewport({ timeout: 8000 });
  await expect(entry.getByRole("button", { name: "Back to the text" })).toBeVisible();
  // And back: to the citation, wherever the page's height has settled since.
  await entry.getByRole("button", { name: "Back to the text" }).click();
  await expect(cited).toBeInViewport({ timeout: 8000 });
});

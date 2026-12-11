import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { openNew } from "./files";

const fence = (body: string, info = "") => "```algorithm" + (info && ` ${info}`) + "\n" + body + "\n```";

const SEARCH = String.raw`\caption{Search at $x$}
\State sample $h_1, \dots, h_K$ \Comment{the same for every move}
\ForAll{$a \in A(x)$}
  \State $\hat q(a) \gets \E_k[v_k]$
\EndFor
\State \Return a move`;

test("an ```algorithm block is set as a paper's algorithm: numbered, nested, its math drawn", async ({ page }) => {
  const markdown = [
    "# Algorithms",
    "Macros: $\\gdef\\E{\\mathbb{E}}\\E[x]$.",
    fence("\\caption{Training}\n\\State train"),
    fence(SEARCH),
    fence("\\While{$b \\neq 0$}\n\\State swap\n\\EndWhile", "noend"),
  ].join("\n\n");
  await openNew(page, "algo-shown", markdown + "\n");
  const algorithms = page.locator("figure.algorithm");
  await expect(algorithms).toHaveCount(3);
  await expect(algorithms.locator("figcaption")).toHaveText(["Algorithm 1 Training", /^Algorithm 2 Search at/]);

  const search = algorithms.nth(1);
  await expect(search.locator("[data-line]")).toHaveCount(5); // sample, for all, its line, end for, return
  await expect(search.locator('[data-line="2"]')).toContainText("for all");
  await expect(search.locator('[data-line="4"]')).toHaveText(/end for/);
  await expect(search.locator('[data-line="1"]')).toContainText("▷ the same for every move");
  await expect(search.locator(".katex-error")).toHaveCount(0); // \E comes from the page's own macros
  await expect(search.locator('[data-line="3"] .katex')).toHaveCount(1);

  const noEnd = algorithms.nth(2);
  await expect(noEnd.locator("figcaption")).toHaveCount(0); // no caption: not numbered
  await expect(noEnd).not.toContainText("end while");

  await search.click(); // its source, to edit
  await expect(page.locator(".cm-line", { hasText: "\\ForAll{$a \\in A(x)$}" })).toBeVisible();
});

test("an algorithm with a mistake says what is wrong and on which line", async ({ page }) => {
  await openNew(page, "algo-broken", `# Broken\n\n${fence("\\For{$i$}\n\\If{a}\n\\State b\n\\EndFor")}\n`);
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("This algorithm has an error");
  await expect(alert).toContainText("\\EndFor on line 4 doesn't close the \\If on line 2: that needs \\EndIf first.");
});

test("/algorithm puts in an algorithm, the cursor in its caption", async ({ page }) => {
  const file = await openNew(page, "algo-slash", "# Slash\n\nFirst line.\n");
  await page.getByText("First line.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/algo");
  await page.getByRole("option", { name: /^Algorithm pseudocode/ }).click();
  await page.keyboard.type("Damped self-play");
  await expect.poll(() => readFileSync(file, "utf8")).toContain("```algorithm\n\\caption{Damped self-play}\n\\State \n```");
});

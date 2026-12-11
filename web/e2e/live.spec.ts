import { expect, test, type Page } from "@playwright/test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const content = process.env.E2E_CONTENT!;
const projects = process.env.E2E_PROJECTS!;

/** A page with one block, opened in the browser. */
async function openBlock(page: Page, name: string, fence: string) {
  writeFileSync(join(content, `${name}.md`), `# ${name}\n\n${fence}\n`);
  await page.goto(`/${name}`);
}

const status = (page: Page) => page.getByRole("status", { name: "Data status" });

test("a live block takes in new data as it comes: a metrics file growing", async ({ page }) => {
  mkdirSync(join(projects, "runs"), { recursive: true });
  const file = join(projects, "runs", "grow.jsonl");
  writeFileSync(file, '{"step": 1, "loss": 0.9}\n');
  await openBlock(page, "live-metrics", "```metrics\nfile: runs/grow.jsonl\ntitle: Training\n```");
  const latest = page.getByRole("list", { name: "Latest values" });
  await expect(latest).toHaveText("loss0.9"); // one series: its value, no key
  await expect(status(page)).toContainText("Live");

  appendFileSync(file, '{"step": 2, "loss": 0.7, "accuracy": 0.5}\n');
  await expect(latest).toContainText("loss0.7"); // no reload: Pagefellow sends it
  await expect(latest).toContainText("accuracy0.5");

  await page.getByRole("button", { name: "Show as table" }).click();
  const rows = page.getByRole("table").getByRole("row");
  await expect(rows).toHaveText(["steplossaccuracy", "20.70.5", "10.9–"]); // newest first; – where there's no value
});

test("a chart draws a line per series, with each one's latest value as text", async ({ page }) => {
  await openBlock(page, "live-pi", "```machine-chart\nevery: 0.5\nshow: [cpu, memory]\n```");
  const chart = page.getByRole("figure", { name: "CPU and memory" });
  await expect(chart.locator(".recharts-line")).toHaveCount(2);
  await expect(chart.getByRole("list", { name: "Latest values" })).toContainText(/CPU\s*[\d.]+ %/);
});

test("a lost live connection says so, and comes back by itself", async ({ page }) => {
  const sockets: { close: () => Promise<void> }[] = [];
  await page.routeWebSocket("**/api/live", (socket) => {
    socket.connectToServer();
    sockets.push(socket);
  });
  await openBlock(page, "live-lost", "```machine-chart\nevery: 0.5\nshow: [memory]\n```");
  await expect(status(page)).toContainText("Live");
  await sockets[0].close(); // the connection drops (Pagefellow restarting, the phone switching networks)
  await expect(status(page)).toContainText("Reconnecting to Pagefellow");
  await expect(status(page)).toContainText("Live", { timeout: 10_000 });
  expect(sockets).toHaveLength(2);
});

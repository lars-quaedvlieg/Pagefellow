import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const content = process.env.E2E_CONTENT!;

/** A connector as an agent writes one: a file in `.connectors/`. */
const greet = (greeting: string) => `
from pagefellow.connectors import ConnectorConfig, connector
from pagefellow.views import Note, Panel


class GreetConfig(ConnectorConfig):
    who: str = "world"


@connector("greet", title="Greeting")
def greet(config: GreetConfig) -> Panel:
    return Panel(views=[Note(text=f"${greeting}, {config.who}")])
`;

test("a connector written as a file shows in pages, and its changes reach an open page", async ({ page }) => {
  mkdirSync(join(content, ".connectors"), { recursive: true });
  writeFileSync(join(content, ".connectors", "greet.py"), greet("Hello"));
  writeFileSync(join(content, "greeting.md"), "# Greeting\n\n```greet\nwho: Ada\n```\n");
  await page.goto("/greeting");
  await expect(page.getByText("Hello, Ada")).toBeVisible({ timeout: 15_000 }); // it may arrive just after the page

  writeFileSync(join(content, ".connectors", "greet.py"), greet("Hi"));
  await expect(page.getByText("Hi, Ada")).toBeVisible({ timeout: 15_000 }); // no reload: the block starts over with the new code
});

test("a connector that comes while the page is still opening shows in it", async ({ page }) => {
  let listen = () => {};
  const held = new Promise<void>((resolve) => (listen = resolve));
  await page.route("**/api/events", async (route) => {
    await held; // the app loads everything before it's connected
    // Connected, and told of nothing: another test's connector, announced to every page, would make up for this one.
    await route.fulfill({ contentType: "text/event-stream", body: 'retry: 3600000\ndata: {"paths": [], "asks": []}\n\n' });
  });
  mkdirSync(join(content, ".connectors"), { recursive: true });
  writeFileSync(join(content, "welcome.md"), "# Welcome\n\n```welcome\nwho: Ada\n```\n");
  await page.goto("/welcome");
  await expect(page.getByText("who: Ada")).toBeVisible(); // no connector of that name yet: code
  writeFileSync(join(content, ".connectors", "welcome.py"), greet("Hello").replace('"greet"', '"welcome"'));
  const names = async () => ((await (await page.request.get("/api/connectors")).json()) as { name: string }[]).map((each) => each.name);
  await expect.poll(names, { timeout: 15_000 }).toContain("welcome"); // Pagefellow has said so, and the app didn't hear it
  listen();
  await expect(page.getByText("Hello, Ada")).toBeVisible({ timeout: 15_000 });
});

const REPORT = `
from pagefellow.connectors import ConnectorConfig, connector
from pagefellow.views import Code, Image, Markdown, Panel, Vega

DOT = b'<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="8" fill="#eb6834"/></svg>'


class ReportConfig(ConnectorConfig):
    pass


@connector("report", title="Report")
def report(config: ReportConfig) -> Panel:
    rows = [{"run": "a", "loss": 0.4}, {"run": "b", "loss": 0.2}]
    return Panel(views=[
        Markdown(text="Loss is $\\\\ell$.\\n\\n| run | best |\\n|---|---|\\n| a | 0.04 |\\n"),
        Code(text="$ echo done\\ndone", language="bash", title="last output"),
        Image.of_bytes(DOT, "image/svg+xml", alt="An orange dot", caption="A picture"),
        Vega(spec={"title": "Loss per run", "data": {"values": rows}, "mark": "bar",
                   "encoding": {"x": {"field": "run", "type": "nominal"}, "y": {"field": "loss", "type": "quantitative"}}}),
    ])
`;

test("a connector can show Markdown, code, a picture and any Vega-Lite chart", async ({ page }) => {
  mkdirSync(join(content, ".connectors"), { recursive: true });
  writeFileSync(join(content, ".connectors", "report.py"), REPORT);
  writeFileSync(join(content, "report-page.md"), "# Report page\n\n```report\n```\n");
  await page.goto("/report-page");
  const block = page.locator('[data-slot="card"]').filter({ hasText: "Report" });
  await expect(block.getByRole("table").first()).toContainText("best", { timeout: 15_000 }); // Markdown: a real table
  await expect(block.locator(".katex").first()).toBeVisible(); // and math
  await expect(block.getByText("last output")).toBeVisible();
  await expect(block.getByRole("img", { name: "An orange dot" })).toBeVisible();
  await expect(block.getByText("A picture")).toBeVisible();
  await block.getByRole("img", { name: "An orange dot" }).click(); // full size
  const viewer = page.getByRole("dialog", { name: "An orange dot" });
  await expect(viewer.getByText("A picture")).toBeVisible();
  await viewer.getByRole("button", { name: "Close" }).click();
  await expect(viewer).toBeHidden();
  const chart = block.getByRole("figure", { name: "Loss per run" });
  await expect(chart.locator("svg .marks, svg.marks").first()).toBeVisible();
  await chart.getByRole("button", { name: "Show as table" }).click();
  await expect(chart.getByRole("row")).toHaveText(["runloss", "a0.4", "b0.2"]);
});

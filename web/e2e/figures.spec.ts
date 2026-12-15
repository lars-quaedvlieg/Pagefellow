import { expect as plain, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { handOver, openNew } from "./files";
import { clickOnHover } from "./pointer";

// Plotly is a 4.5 MB script that loads when the first figure shows, and draws after it: seconds on a busy machine. What's
// waited for (a figure drawn, a file written) is waited for as long as it takes, up to this; a quick one doesn't wait longer.
const expect = plain.configure({ timeout: 30_000 });
test.describe.configure({ timeout: 90_000 });

const content = process.env.E2E_CONTENT!;
// A Plotly Express bar chart as plotly.py writes it (`fig.write_json`): Plotly's template and colours in it.
const FIGURE = readFileSync("../testdata/figures/bar.plotly.json");
const SERIES_1 = { light: "rgb(42, 120, 214)", dark: "rgb(57, 135, 229)" }; // --series-1

async function uploaded(request: APIRequestContext, name = "firms.plotly.json"): Promise<string> {
  return (await (await request.post(`/api/files?name=${name}`, { data: FIGURE })).json()).url;
}

const drawn = (where: Page | Locator) => where.locator(".main-svg").first(); // Plotly has drawn it
const firstBarFill = (where: Page | Locator) =>
  where
    .locator(".trace.bars .point path")
    .first()
    .evaluate((bar) => getComputedStyle(bar).fill);
const plotState = (plot: Locator) =>
  plot.evaluate((element) => {
    const layout = (element as HTMLElement & { _fullLayout: { dragmode: unknown; xaxis: { autorange: boolean } } })._fullLayout;
    return { dragmode: layout.dragmode, autorange: layout.xaxis.autorange };
  });
const toolbar = async (plot: Locator) => {
  await expect(plot.locator(".modebar-btn").first()).toBeAttached(); // Plotly builds its toolbar once it has drawn
  return plot.locator(".modebar-btn").evaluateAll((buttons) => buttons.map((b) => b.getAttribute("data-title")));
};

test("a Plotly figure in a page draws interactive, in Pagefellow's colours, light or dark", async ({ page, request }) => {
  const url = await uploaded(request);
  await openNew(page, "fig-shown", `# Shown\n\nText.\n\n![Firms by sector](${url} "Source: test numbers")\n`);
  const figure = page.locator("figure.cm-figure");
  await expect(drawn(figure)).toBeVisible();
  await expect(figure.locator("figcaption")).toHaveText("Source: test numbers");
  await expect(figure.getByRole("figure", { name: "Firms by sector" })).toBeVisible();
  await expect.poll(() => firstBarFill(figure)).toBe(SERIES_1.light); // Plotly's #636efa, swapped for Pagefellow's

  const bar = (await figure.locator(".trace.bars .point path").first().boundingBox())!;
  await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
  await expect(figure.locator(".hoverlayer .hovertext")).toContainText("firms=41");

  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => firstBarFill(figure)).toBe(SERIES_1.dark);
});

test("editing, the figure takes its own clicks and drags; its toolbar shows its Markdown", async ({ page, request }) => {
  const url = await uploaded(request);
  const file = await openNew(page, "fig-edit", `# Edit\n\nText.\n\n![Firms by sector](${url})\n\nAfter.\n`);
  const plot = page.locator(".cm-figure .js-plotly-plot");
  await expect(drawn(page)).toBeVisible();

  const box = (await plot.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.6, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await plotState(plot)).autorange).toBe(false); // zoomed in
  await expect(page.locator(".cm-content").first()).not.toContainText("![Firms"); // not edited

  await clickOnHover(plot, page.locator('.cm-figure [data-title="Edit its Markdown"]'));
  await expect(page.locator(".cm-content").first()).toContainText(`![Firms by sector](${url})`);
  const tools = page.getByRole("toolbar", { name: "Image size and caption" });
  await tools.getByRole("button", { name: "50%" }).click();
  await expect.poll(() => readFileSync(file, "utf8")).toContain(`![Firms by sector|50%](${url})`);
  await expect(page.locator(".cm-figure .cm-figure-plot")).toHaveAttribute("style", /width: 50%/);
});

test("full size, a figure fills the window; a click on it is the figure's, beside it closes", async ({ page, request }) => {
  const url = await uploaded(request);
  await openNew(page, "fig-full", `# Full\n\n![Firms by sector](${url} "Source: test numbers")\n`);
  await expect(drawn(page)).toBeVisible();
  await clickOnHover(page.locator(".cm-figure .js-plotly-plot"), page.locator('.cm-figure [data-title="View full size"]'));
  const viewer = page.getByRole("dialog", { name: "Firms by sector" });
  await expect(drawn(viewer)).toBeVisible();
  await expect(viewer.getByText("Source: test numbers")).toBeVisible();
  expect(await toolbar(viewer.locator(".js-plotly-plot"))).not.toContain("View full size"); // it is

  const box = (await viewer.locator(".js-plotly-plot").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(viewer).toBeVisible();
  await page.mouse.click(4, 4); // beside it
  await expect(viewer).toBeHidden();
});

test("a figure pasted into a page goes up to Pagefellow and shows; JSON that isn't a figure is a file, its text shown", async ({
  page,
}) => {
  const file = await openNew(page, "fig-paste", "# Paste\n\nBefore.\n");
  await page.getByText("Before.").click();
  await page.keyboard.press("End");
  await handOver(page, "paste", "firms.plotly.json", FIGURE.toString("base64"), "application/json");
  await expect.poll(() => readFileSync(file, "utf8")).toMatch(/^!\[firms\]\(\/\.files\/firms-[0-9a-f]{8}\.plotly\.json\)$/m);
  await page.getByRole("heading", { level: 1 }).click(); // the cursor away from its line
  await expect(drawn(page)).toBeVisible();

  await page.getByText("Before.").click();
  await handOver(page, "paste", "rows.json", btoa('{"rows": [1, 2]}'), "application/json");
  await expect.poll(() => readFileSync(file, "utf8")).toMatch(/^!\[rows\.json\]\(\/\.files\/rows-[0-9a-f]{8}\.json\)$/m);
  await page.getByRole("heading", { level: 1 }).click();
  await expect(page.getByRole("region", { name: "rows.json" })).toContainText('{"rows": [1, 2]}');
});

test("in running text a figure is a chip that opens it full size; a missing one says so", async ({ page, request }) => {
  const url = await uploaded(request);
  await openNew(page, "fig-inline", `# Inline\n\nSee ![Firms](${url}) here.\n\n![Gone](/.files/gone-00000000.plotly.json)\n`);
  await expect(page.getByText("Figure not found: Gone")).toBeVisible();
  const chip = page.locator(".cm-figure-chip");
  await expect(chip).toHaveText("Firms");
  await chip.click({ modifiers: ["ControlOrMeta"] }); // editing: as a link follows
  await expect(drawn(page.getByRole("dialog", { name: "Firms" }))).toBeVisible();
});

test("a connector can show a Plotly figure, in Pagefellow's look", async ({ page }) => {
  mkdirSync(join(content, ".connectors"), { recursive: true });
  writeFileSync(
    join(content, ".connectors", "firms.py"),
    `
from pagefellow.connectors import ConnectorConfig, connector
from pagefellow.views import Panel, Plotly


@connector("firms", title="Firms")
def firms(config: ConnectorConfig) -> Panel:
    bars = {"type": "bar", "x": ["Food", "Metals"], "y": [41, 37], "marker": {"color": "#636efa"}}
    return Panel(views=[Plotly.of_figure({"data": [bars], "layout": {"title": {"text": "From a connector"}}})])
`,
  );
  writeFileSync(join(content, "fig-connector.md"), "# Connector\n\n```firms\n```\n");
  await page.goto("/fig-connector");
  const figure = page.getByRole("figure", { name: "From a connector" });
  await expect(drawn(figure)).toBeVisible(); // a connector file's first run may take a moment
  await expect.poll(() => firstBarFill(figure)).toBe(SERIES_1.light);
  await clickOnHover(figure, figure.locator('[data-title="View full size"]'));
  await expect(drawn(page.getByRole("dialog", { name: "From a connector" }))).toBeVisible();
});

test("a live connector's figure keeps what the person opened in it as new data comes in", async ({ page }) => {
  mkdirSync(join(content, ".connectors"), { recursive: true });
  writeFileSync(
    join(content, ".connectors", "ticking.py"),
    `
import time

from pagefellow.connectors import ConnectorConfig, connector
from pagefellow.views import Panel, Plotly


@connector("ticking", title="Ticking", refresh=1)
def ticking(config: ConnectorConfig) -> Panel:
    tiles = {"type": "treemap", "ids": ["all", "a", "a1", "a2", "b"], "parents": ["", "all", "a", "a", "all"],
             "labels": ["All", "Alpha", "One", "Two", "Beta"], "values": [0, 0, 5, 4, 3 + time.time() % 2]}
    return Panel(views=[Plotly.of_figure({"data": [tiles], "layout": {"title": {"text": "Ticking"}, "uirevision": "kept"}})])
`,
  );
  writeFileSync(join(content, "fig-ticking.md"), "# Ticking\n\n```ticking\n```\n");
  await page.goto("/fig-ticking");
  const figure = page.getByRole("figure", { name: "Ticking" });
  await expect(drawn(figure)).toBeVisible();
  const level = () => figure.evaluate((plot) => (plot as HTMLElement & { _fullData: { level?: string }[] })._fullData[0].level ?? "");
  await figure
    .locator(".slice", { hasText: "Alpha" })
    .first()
    .click({ position: { x: 20, y: 8 } }); // its header
  await expect.poll(level).toBe("a");
  const updates = () => figure.evaluate((plot) => (plot as HTMLElement & { data: { values: number[] }[] }).data[0].values[4]);
  const before = await updates();
  await expect.poll(updates, { timeout: 10_000 }).not.toBe(before); // new data came in
  expect(await level()).toBe("a"); // and Alpha is still open
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true });

  test("a figure in a page scrolls with it: a drag doesn't zoom, its toolbar is short; full size, it's all there", async ({
    page,
    request,
  }) => {
    const url = await uploaded(request);
    await openNew(page, "fig-phone", `# Phone\n\n![Firms by sector](${url})\n`);
    const plot = page.locator(".cm-figure .js-plotly-plot");
    await expect(drawn(page)).toBeVisible();
    await expect.poll(async () => (await plotState(plot)).dragmode).toBe(false);
    expect(await toolbar(plot)).toEqual(["View full size", "Download plot as a PNG"]);

    await page.locator('.cm-figure [data-title="View full size"]').tap();
    const full = page.getByRole("dialog", { name: "Firms by sector" }).locator(".js-plotly-plot");
    await expect(drawn(full)).toBeVisible();
    await expect.poll(async () => (await plotState(full)).dragmode).toBe("zoom");
    expect(await toolbar(full)).toContain("Zoom");
  });
});

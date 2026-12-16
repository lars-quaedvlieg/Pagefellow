import { expect, test, type Page, type Request } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openNew } from "./files";
import { clickOnHover } from "./pointer";

/** Keeps an explainer in Pagefellow, as an upload or add_image does; gives its address. */
async function add(page: Page, name: string, html: string): Promise<string> {
  const response = await page.request.post(`/api/files?name=${name}`, {
    data: html,
    headers: { "content-type": "application/octet-stream" },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).url;
}

const KIT = '<link rel="stylesheet" href="/assets/kit/pagefellow.css" /><script src="/assets/kit/pagefellow.js"></script>';

const COUNTER = `<!doctype html>
<html lang="en">
  <head>
    ${KIT}
    <script src="/assets/kit/d3@7/d3.min.js"></script>
  </head>
  <body>
    <button class="primary" id="more">More</button> <output id="count">0</output>
    <p id="theme"></p>
    <p id="tools"></p>
    <p id="where"></p>
    <div style="height: 200px"></div>
    <script>
      let n = 0;
      more.onclick = () => (count.textContent = ++n);
      const show = () => (theme.textContent = (pagefellow.dark ? "dark " : "light ") + pagefellow.color("series-1"));
      show();
      pagefellow.onTheme(show);
      tools.textContent = "d3 " + d3.version;
      where.textContent = "on " + pagefellow.page;
    </script>
  </body>
</html>`;

test("an explainer runs in the page, as tall as it is, in the page's theme; full size and its Markdown are a click away", async ({
  page,
}) => {
  const url = await add(page, "counter.html", COUNTER);
  await openNew(page, "explainer-counter", `# Counting\n\n![Counting, interactive](${url})\n\nAfter it.\n`);
  const frame = page.frameLocator('iframe[title="Counting, interactive"]');
  await frame.getByRole("button", { name: "More" }).click();
  await frame.getByRole("button", { name: "More" }).click();
  await expect(frame.locator("#count")).toHaveText("2");
  await expect(frame.locator("#tools")).toHaveText("d3 7.9.0"); // the kit's libraries load
  await expect(frame.locator("#theme")).toHaveText("light #2a78d6"); // Pagefellow's colours
  await expect(frame.locator("#where")).toHaveText(/^on (.+\/)?explainer-counter$/); // the page it's on (`pagefellow.page`)

  const box = page.locator('iframe[title="Counting, interactive"]');
  await expect.poll(async () => (await box.boundingBox())!.height).toBeLessThan(400); // its own height, not the 450 px it starts at
  expect((await box.boundingBox())!.height).toBeGreaterThan(250);

  await page.emulateMedia({ colorScheme: "dark" }); // Pagefellow follows the device's theme, and the explainer Pagefellow
  await expect(frame.locator("#theme")).toHaveText("dark #3987e5");
  await expect(frame.locator("#count")).toHaveText("2"); // told, not loaded again

  await clickOnHover(box, page.getByRole("button", { name: "View full size" }));
  const viewed = page.getByRole("dialog").frameLocator("iframe");
  await expect(viewed.locator("#theme")).toHaveText("dark #3987e5");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await clickOnHover(box, page.getByRole("button", { name: "Edit its Markdown" }));
  await expect(page.locator(".cm-line").filter({ hasText: "![Counting, interactive](" })).toBeVisible();
});

test("an explainer whose Markdown wrapped onto two lines (copied from a terminal) still shows in the page", async ({ page }) => {
  const url = await add(page, "wrapped.html", COUNTER);
  await openNew(page, "explainer-wrapped", `# Wrapped\n\n![Counting,\n    interactive](${url})\n`);
  await expect(page.frameLocator('iframe[title="Counting, interactive"]').locator("#tools")).toHaveText("d3 7.9.0");
  await expect(page.locator(".cm-figure-chip")).toHaveCount(0);
});

const PROBE = `<!doctype html>
<html>
  <head><script src="/assets/kit/pagefellow.js"></script></head>
  <body>
    <ul id="out"></ul>
    <script type="module">
      const out = document.getElementById("out");
      async function attempt(what, action) {
        let result;
        try {
          result = \`allowed (\${String(await action()).slice(0, 30)})\`;
        } catch {
          result = "blocked";
        }
        out.insertAdjacentHTML("beforeend", \`<li>\${what}: \${result}</li>\`);
      }
      const load = (src) =>
        new Promise((loaded, failed) => document.head.append(Object.assign(document.createElement("script"), { src, onload: loaded, onerror: failed })));
      await attempt("the API", () => fetch("/api/tree").then((response) => response.status));
      await attempt("cookies", () => document.cookie);
      await attempt("storage", () => localStorage.length);
      await attempt("the page around it", () => parent.document.title);
      await attempt("a script from elsewhere", () => load("https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js"));
      await attempt("eval", () => eval("1 + 1"));
      // In a page, the page around it; by itself, it's its own tab, which it may navigate.
      if (top !== self)
        await attempt("leaving", () => {
          top.location.href = "/elsewhere";
          return "moved";
        });
      await attempt("importing from the kit", () => import("/assets/kit/d3@7/d3.min.js")); // a sign-in would stop it: so here too
      await attempt("the kit", () => load("/assets/kit/d3@7/d3.min.js").then(() => d3.version));
      out.dataset.done = "yes";
    </script>
  </body>
</html>`;

test("an explainer can't reach Pagefellow: no API, cookies, storage, page around it, other sites' scripts or eval", async ({ page }) => {
  const url = await add(page, "probe.html", PROBE);
  await openNew(page, "explainer-probe", `# Probe\n\n![Probe](${url})\n`);
  const results = page.frameLocator('iframe[title="Probe"]').locator("#out");
  await expect(results).toHaveAttribute("data-done", "yes");
  await expect(results.locator("li")).toHaveText([
    "the API: blocked",
    "cookies: blocked",
    "storage: blocked",
    "the page around it: blocked",
    "a script from elsewhere: blocked",
    "eval: blocked",
    "leaving: blocked",
    "importing from the kit: blocked",
    "the kit: allowed (7.9.0)",
  ]);
  await expect(page).toHaveURL(/\/explainer-probe$/);

  await page.goto(url); // opened by itself, outside any page: Pagefellow's policy sandboxes it all the same
  const alone = page.locator("#out");
  await expect(alone).toHaveAttribute("data-done", "yes");
  for (const what of ["the API", "cookies", "storage", "a script from elsewhere", "eval"])
    await expect(alone.locator("li").filter({ hasText: `${what}:` })).toHaveText(`${what}: blocked`);
});

const guide = readFileSync(new URL("../../src/pagefellow/files/explainers.md", import.meta.url), "utf8");

test("the libraries load the way the agents' guide says, and each request carries the sign-in's cookie", async ({ page, context }) => {
  // Cloudflare's sign-in knows a visitor by a cookie like this one, and stops what comes without it. The browser
  // decides what carries it: from a sandboxed page, plain scripts and styles do, and what a module imports doesn't.
  const signedIn = { name: "CF_Authorization", value: "yes", domain: "127.0.0.1", path: "/" };
  await context.addCookies([{ ...signedIn, httpOnly: true, secure: true, sameSite: "None" }]);
  const asked = new Map<string, Request>(); // each kit file's first request
  page.on("request", (request) => {
    if (request.url().includes("/assets/kit/") && !asked.has(request.url())) asked.set(request.url(), request);
  });

  const tags = [...new Set(guide.match(/<link [^>]*\/assets\/kit\/[^>]*>|<script src="\/assets\/kit\/[^>]*><\/script>/g))];
  expect(tags).toHaveLength(7); // the kit's own two, D3, three.js, and KaTeX's three
  const url = await add(
    page,
    "libraries.html",
    `<!doctype html>
<html lang="en">
  <head>${tags.join("")}</head>
  <body>
    <p id="said"></p>
    <script>
      new THREE.OrbitControls(new THREE.PerspectiveCamera(), document.body);
      said.textContent = ["D3 " + d3.version, "three.js " + THREE.REVISION, "KaTeX " + katex.version].join(", ");
    </script>
  </body>
</html>`,
  );
  await openNew(page, "explainer-libraries", `# Libraries\n\n![The libraries](${url})\n`);
  await expect(page.frameLocator('iframe[title="The libraries"]').locator("#said")).toHaveText(/^D3 7\..+, three\.js 186, KaTeX 0\.18\./);
  expect(asked.size).toBe(tags.length);
  for (const [url, request] of asked) expect(await request.headerValue("cookie"), url).toContain("CF_Authorization=yes");
});

test("every kit file the agents' guide names is there", async ({ page }) => {
  const named = [...new Set(guide.match(/\/assets\/kit\/[^\s"'`)<]+/g))].filter((path) => !path.endsWith("/"));
  expect(named.length).toBeGreaterThan(6);
  for (const path of named) expect((await page.request.get(path)).status(), path).toBe(200);
});

/** A connector as an agent writes one, whose words an explainer shows its own way. */
const words = (greeting: string) => `
from pagefellow.connectors import ConnectorConfig, connector
from pagefellow.views import Note, Panel


class WordsConfig(ConnectorConfig):
    who: str = "world"


@connector("words", title="Words")
def words(config: WordsConfig) -> Panel:
    return Panel(views=[Note(text=f"${greeting}, {config.who}")])
`;

const LIVE = `<!doctype html>
<html lang="en">
  <head>${KIT}</head>
  <body>
    <p id="said">…</p>
    <p id="wrong"></p>
    <script>
      pagefellow.live("words", "who: Ada", (panel) => (said.textContent = panel ? panel.views[0].text : "none"));
      pagefellow.live("no-such-block", "", (panel, problem) => (wrong.textContent = problem || ""));
    </script>
  </body>
</html>`;

test("an explainer draws a block's live data its own way, again each time it changes", async ({ page }) => {
  const content = process.env.E2E_CONTENT!;
  mkdirSync(join(content, ".connectors"), { recursive: true });
  writeFileSync(join(content, ".connectors", "words.py"), words("Hello"));
  const url = await add(page, "live.html", LIVE);
  await openNew(page, "live-explainer", `# Live\n\n![Words, live](${url})\n`);
  const frame = page.frameLocator('iframe[title="Words, live"]');
  await expect(frame.locator("#said")).toHaveText("Hello, Ada", { timeout: 15_000 }); // the block isn't in the page: the person may
  writeFileSync(join(content, ".connectors", "words.py"), words("Hi"));
  await expect(frame.locator("#said")).toHaveText("Hi, Ada", { timeout: 15_000 }); // it changed: the explainer hears of it
  await expect(frame.locator("#wrong")).not.toBeEmpty(); // a block Pagefellow doesn't have: why, as words
});

test("an explainer knows the page it's on, also after the page moves while it's open", async ({ page }) => {
  const content = process.env.E2E_CONTENT!;
  mkdirSync(join(content, "where-to"), { recursive: true });
  writeFileSync(join(content, "where-to", "index.md"), "# Where to\n");
  const url = await add(
    page,
    "where.html",
    `<!doctype html><html><head>${KIT}</head><body><p id="where"></p><script>where.textContent = "on " + pagefellow.page;</script></body></html>`,
  );
  await openNew(page, "explainer-where", `# Where\n\n![Where it is](${url})\n`);
  const frame = page.frameLocator('iframe[title="Where it is"]');
  await expect(frame.locator("#where")).toHaveText("on explainer-where");
  const tree = page.getByRole("list", { name: "Page tree" });
  await clickOnHover(
    tree.getByRole("link", { name: "Where", exact: true }),
    page.getByRole("button", { name: "More for Where", exact: true }),
  );
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  await page.getByPlaceholder("Move inside…").fill("where to");
  await page.getByRole("option", { name: /^Where to/ }).click();
  await expect(page).toHaveURL(/\/where-to\/explainer-where$/);
  await expect(frame.locator("#where")).toHaveText("on where-to/explainer-where"); // a new frame, on its new page
});

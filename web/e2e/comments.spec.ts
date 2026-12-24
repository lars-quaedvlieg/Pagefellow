import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { handOver, pdfOf } from "./files";
import { settled } from "./settled";

const content = process.env.E2E_CONTENT!;
const commentsOf = (name: string) => join(content, ".comments", `${name}.json`);
const threadsOf = (name: string) => (existsSync(commentsOf(name)) ? JSON.parse(readFileSync(commentsOf(name), "utf8")).threads : []);

async function openNew(page: Page, name: string, markdown: string) {
  writeFileSync(join(content, `${name}.md`), markdown);
  await page.goto(`/${name}`);
  await expect(page.locator(".cm-content")).toBeVisible();
}

/** Selects a word in the page and starts a comment on it. */
async function commentOn(page: Page, word: string, body: string) {
  await page.locator(".cm-content").getByText(word, { exact: false }).first().dblclick({ position: wordPosition });
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await page.getByLabel("Comment", { exact: true }).fill(body);
  await page.keyboard.press("Control+Enter");
}
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="; // 1×1
const wordPosition = { x: 8, y: 8 }; // the first word of the line it's in

test("select text, comment, reply — kept beside the page, not in it", async ({ page }) => {
  await openNew(page, "c-basic", "# Basic\n\nFourier series are sums of sines.\n");
  await commentOn(page, "Fourier", "Cite a source?");
  await expect(page.getByRole("article", { name: "Comment by Ada" })).toContainText("Cite a source?");
  await expect(page.locator(".cm-comment")).toHaveText("Fourier");
  await page.getByLabel("Reply").fill("Stein & Shakarchi.");
  await page.keyboard.press("Control+Enter");
  await expect.poll(() => threadsOf("c-basic")[0]?.comments.length).toBe(2);
  expect(threadsOf("c-basic")[0].anchor.quote).toBe("Fourier");
  expect(readFileSync(join(content, "c-basic.md"), "utf8")).toBe("# Basic\n\nFourier series are sums of sines.\n");
  await expect(page.getByRole("button", { name: "Comments (1 open)" })).toBeVisible();
});

test("a comment's Markdown shows as in a page", async ({ page }) => {
  await openNew(page, "c-markdown", "# Markdown\n\nThe energy is conserved.\n");
  await commentOn(page, "The energy", "Use **Noether**, see [Basic](/c-basic) and `E = mc^2` or $E^2 = p^2 + m^2$.\n\n- one\n- two");
  const comment = page.getByRole("article", { name: "Comment by Ada" });
  await expect(comment.locator(".tok-strong", { hasText: "Noether" })).toBeVisible();
  await expect(comment.getByRole("link", { name: "Basic" })).toBeVisible();
  await expect(comment.locator(".cm-math")).toBeVisible();
  await expect(comment).not.toContainText("**"); // not its Markdown
  await expect(comment).not.toContainText("$E");
  await expect(comment.getByText("•")).toHaveCount(2); // a list
});

test("pictures side by side in a comment's table show, and a click on one shows it full size", async ({ page, request }) => {
  const { url } = await (await request.post("/api/files?name=dot.png", { data: Buffer.from(PNG, "base64") })).json();
  await openNew(page, "c-cell-images", "# Pictures\n\nTwo looks.\n");
  // As an agent writes them: alt text with quotes and brackets of its own, a caption.
  const cells = `| Light | Dark |\n|---|---|\n| ![The steps, "folded" (12 calls)\\|40](${url} "All folded") | ![One opened\\|40](${url}) |`;
  await commentOn(page, "Two", cells);
  const comment = page.getByRole("article", { name: "Comment by Ada" });
  const pictures = comment.locator(".cm-table img");
  await expect(pictures).toHaveCount(2);
  await expect(pictures.first()).toHaveAttribute("alt", 'The steps, "folded" (12 calls)');
  await expect(comment).not.toContainText("](/.files"); // not their Markdown
  await expect.poll(() => pictures.first().evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
  await pictures.first().click();
  const viewer = page.getByRole("dialog", { name: 'The steps, "folded" (12 calls)' });
  await expect(viewer.getByText("All folded")).toBeVisible();
});

/** Opens a comment on the page's first words, and gives its box. */
async function startComment(page: Page, words: string) {
  await page.locator(".cm-content").getByText(words).dblclick({ position: wordPosition });
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  return page.getByLabel("Comment", { exact: true });
}

test("a comment takes pictures and files: pasted, dropped or chosen, sent with its words", async ({ page }) => {
  await openNew(page, "c-attach", "# Attach\n\nSome words.\n");
  const box = await startComment(page, "Some words.");
  await box.fill("Like this?");
  await handOver(page, "paste", "hers_front.png", PNG, "image/png", box);
  await handOver(page, { x: 0, y: 0 }, "wrong.png", PNG, "image/png", box);
  const choosing = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files" }).click();
  await (await choosing).setFiles({ name: "Sizes [EU].csv", mimeType: "text/csv", buffer: Buffer.from("size,cm\nM,96\n") });
  const attached = page.getByRole("list", { name: "Attached" });
  await expect(attached.getByRole("listitem")).toHaveCount(3);
  await expect(attached.getByRole("img", { name: "hers_front.png" })).toBeVisible(); // the pictures, as themselves
  await expect(attached.getByRole("img", { name: "wrong.png" })).toBeVisible();
  await expect(attached.getByText("Sizes [EU].csv")).toBeVisible();
  await expect(box).toHaveValue("Like this?"); // their links aren't in the way while writing
  await page.getByRole("button", { name: "Remove wrong.png" }).click();
  const uploads: string[] = [];
  page.on("request", (request) => request.url().includes("/api/files?") && uploads.push(new URL(request.url()).searchParams.get("name")!));
  await box.press("Control+Enter");
  const comment = page.getByRole("article", { name: "Comment by Ada" });
  await expect(comment).toContainText("Like this?");
  await expect(comment.getByRole("img", { name: "hers front" })).toBeVisible();
  await expect(comment.getByText("Sizes [EU].csv")).toBeVisible();
  expect(uploads).toEqual(["hers_front.png", "Sizes [EU].csv"]); // not the one that was removed
  expect(threadsOf("c-attach")[0].comments[0].body).toMatch(
    /^Like this\?\n\n!\[hers front\]\(\/\.files\/hers-front-\w+\.png\)\n!\[Sizes \\\[EU\\\]\.csv\]\(\/\.files\/sizes-eu-\w+\.csv\)$/,
  );
  // A reply can be a picture alone; then its box is empty again.
  await handOver(page, "paste", "back.png", PNG, "image/png", page.getByLabel("Reply"));
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect.poll(() => threadsOf("c-attach")[0].comments[1]?.body).toMatch(/^!\[back\]\(\/\.files\/back-\w+\.png\)$/);
  await expect(attached).toHaveCount(0);
});

/** Keeps a drawing of this size in Pagefellow, and gives its address. */
async function drawing(request: APIRequestContext, name: string, width: number, height: number): Promise<string> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="teal"/></svg>`;
  return (await (await request.post(`/api/files?name=${name}.svg`, { data: Buffer.from(svg) })).json()).url;
}

/** Opens a page with a comment on it that has two pictures and a PDF attached. */
async function openWithAttachments(page: Page, request: APIRequestContext, name: string) {
  const [beach, door] = [await drawing(request, "beach", 1600, 900), await drawing(request, "door", 700, 900)];
  const pdf = (await (await request.post("/api/files?name=sizes.pdf&any_file=true", { data: pdfOf(["Size M"]) })).json()).url;
  writeFileSync(join(content, `${name}.md`), "# Attached\n\nSome words.\n");
  const body = `Which one?\n\n![beach](${beach})\n![door](${door})\n![Sizes.pdf](${pdf})`;
  await request.post(`/api/comments?page=${name}`, { data: { body } });
  await page.goto(`/${name}`);
  await page.getByRole("button", { name: "Comments (1 open)" }).click();
  const comment = page.getByRole("article", { name: "Comment by Ada" });
  await expect(comment).toContainText("Which one?");
  return comment;
}

test("what's attached to a comment shows small: pictures side by side, another file as a card that opens it", async ({ page, request }) => {
  const comment = await openWithAttachments(page, request, "c-attached-row");
  const box = async (name: string) => (await comment.getByRole("img", { name }).boundingBox())!;
  await expect.poll(async () => (await box("door")).width / (await box("door")).height).toBeCloseTo(700 / 900, 1); // loaded, and whole
  const [beach, door] = [await box("beach"), await box("door")];
  expect(Math.abs(beach.y - door.y)).toBeLessThan(2);
  expect(Math.abs(beach.height - door.height)).toBeLessThan(3);
  expect(door.x).toBeGreaterThan(beach.x + beach.width);
  expect(beach.height).toBeLessThanOrEqual(224);

  const card = comment.getByRole("list", { name: "Files" }).getByRole("button", { name: "Sizes.pdf" });
  await expect(card).toContainText(/PDF · \d+ bytes/);
  await card.click();
  await expect(page.getByRole("dialog", { name: "Sizes.pdf" }).getByText("Size M")).toBeAttached(); // its page's text
});

test("a comment's pictures open full size together: the arrows, their keys and the count go through them", async ({ page, request }) => {
  const comment = await openWithAttachments(page, request, "c-attached-steps");
  await comment.getByRole("img", { name: "beach" }).click();
  const [beach, door] = ["beach", "door"].map((name) => page.getByRole("dialog", { name }).getByRole("img", { name }));
  await expect(beach).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("status")).toHaveText("1 / 2"); // the PDF isn't one of them
  await page.getByRole("button", { name: "Next picture" }).click();
  await expect(door).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("status")).toHaveText("2 / 2");
  await page.keyboard.press("ArrowRight"); // after the last, the first
  await expect(beach).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(door).toBeVisible();
  await page.getByRole("dialog").getByRole("status").click(); // the count isn't beside the picture
  await expect(door).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(comment.getByRole("button", { name: "beach" })).toBeFocused(); // the keyboard goes on from there
});

test("an agent's answer shows its pictures as a page does; an attachment that's gone says so", async ({ page, request }) => {
  const url = await drawing(request, "plan", 1600, 900);
  writeFileSync(join(content, "c-attached-not.md"), "# Not\n\nSome words.\n");
  const said = (id: string, agent: boolean, body: string) => ({
    id,
    author: { name: agent ? "Claude" : "Ada", agent },
    created: "2026-12-10T00:46:00+00:00",
    body,
  });
  const comments = [
    said("c1", true, `The plan:\n\n![plan](${url})`),
    said("c2", false, "Mine:\n\n![lost](/.files/lost-00000000.png)\n![lost.pdf](/.files/lost-00000000.pdf)"),
  ];
  mkdirSync(dirname(commentsOf("c-attached-not")), { recursive: true });
  writeFileSync(commentsOf("c-attached-not"), JSON.stringify({ threads: [{ id: "t1", anchor: null, resolved: false, comments }] }));
  await page.goto("/c-attached-not");
  await page.getByRole("button", { name: "Comments (1 open)" }).click();
  const thread = page.getByRole("article", { name: "Comment by Claude" });
  await expect(thread.locator(".cm-image-block").getByRole("img", { name: "plan" })).toBeVisible();
  await expect(thread.getByText("Image not found: lost")).toBeVisible();
  await expect(thread.getByRole("button", { name: "lost.pdf" })).toContainText("File not found");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("a swipe shows the next of a comment's pictures; one up or down doesn't", async ({ page, request }) => {
    const comment = await openWithAttachments(page, request, "c-attached-swipe");
    await comment.getByRole("img", { name: "beach" }).tap();
    const count = page.getByRole("dialog").getByRole("status");
    await expect(count).toHaveText("1 / 2");
    const touch = await page.context().newCDPSession(page);
    const swipe = async (from: [number, number], to: [number, number]) => {
      const at = ([x, y]: [number, number]) => [{ x, y }];
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(from) });
      await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(to) });
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    await swipe([200, 300], [210, 500]);
    await expect(count).toHaveText("1 / 2");
    await swipe([300, 420], [100, 430]);
    await expect(count).toHaveText("2 / 2");
    await swipe([100, 420], [300, 430]);
    await expect(count).toHaveText("1 / 2");
  });
});

test("an attachment that can't be uploaded says so, and the comment waits with all of it", async ({ page }) => {
  await openNew(page, "c-attach-fails", "# Attach\n\nOther words.\n");
  const box = await startComment(page, "Other words.");
  await box.fill("Look:");
  await handOver(page, "paste", "photo.png", PNG, "image/png", box);
  await page.route("**/api/files?*", (route) => route.fulfill({ status: 413, json: { detail: "Files can be at most 25 MB" } }));
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(page.getByText("Couldn't attach photo.png: Files can be at most 25 MB")).toBeVisible();
  await expect(box).toHaveValue("Look:");
  await expect(page.getByRole("list", { name: "Attached" }).getByRole("img", { name: "photo.png" })).toBeVisible();
  expect(threadsOf("c-attach-fails")).toEqual([]);
  await page.unroute("**/api/files?*");
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(page.getByRole("article", { name: "Comment by Ada" }).getByRole("img", { name: "photo" })).toBeVisible();
});

test("Cancel while a file goes up: the comment isn't sent", async ({ page }) => {
  await openNew(page, "c-attach-cancel", "# Attach\n\nMore words.\n");
  const box = await startComment(page, "More words.");
  await box.fill("Never mind");
  await handOver(page, "paste", "slow.png", PNG, "image/png", box);
  let arrives = () => {};
  const waiting = new Promise<void>((resolve) => (arrives = resolve));
  await page.route("**/api/files?*", async (route) => {
    await waiting;
    await route.continue().catch(() => {}); // the app may have let go of it
  });
  const posts: string[] = [];
  page.on("request", (request) => request.method() === "POST" && request.url().includes("/api/comments") && posts.push(request.url()));
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(page.getByRole("status").getByText("Uploading slow.png…")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(box).toHaveCount(0);
  arrives();
  await page.waitForTimeout(500); // long enough for a comment that would still go
  expect(posts).toEqual([]);
  expect(threadsOf("c-attach-cancel")).toEqual([]);
});

test("Ctrl+B and Ctrl+I write a comment's bold and italic, as in a page", async ({ page }) => {
  await openNew(page, "c-bold", "# Bold\n\nSome words.\n");
  await page.locator(".cm-content").getByText("Some words.").dblclick({ position: wordPosition });
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  const box = page.getByLabel("Comment", { exact: true });
  await box.pressSequentially("Use ");
  await page.keyboard.press("Control+b");
  await page.keyboard.type("this");
  await page.keyboard.press("Control+b");
  await page.keyboard.type(" one");
  await expect(box).toHaveValue("Use **this** one");
  await page.keyboard.press("Control+Shift+ArrowLeft");
  await page.keyboard.press("Control+i");
  await expect(box).toHaveValue("Use **this** *one*");
  await page.keyboard.press("Control+z"); // the browser's own undo still works
  await expect(box).toHaveValue("Use **this** one");
  await expect(page.locator("[data-slot=sidebar]")).toHaveAttribute("data-state", "expanded");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByRole("article", { name: "Comment by Ada" }).locator(".tok-strong", { hasText: "this" })).toBeVisible();
});

test("a comment stays on its text while the page is edited around it", async ({ page }) => {
  await openNew(page, "c-follow", "# Follow\n\nThe key idea is here.\n");
  await commentOn(page, "The key idea", "Expand?");
  await expect(page.locator(".cm-comment")).toHaveText("The");
  await page.getByRole("heading", { level: 1 }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("A new paragraph before it.");
  await expect(page.locator(".cm-comment")).toHaveText("The"); // still on its word, in the editor…
  await expect.poll(() => threadsOf("c-follow")[0]?.anchor.start).toBeGreaterThan(20); // …and in Pagefellow, after the save
  expect(threadsOf("c-follow")[0].anchor.quote).toBe("The");
});

test("resolving a thread takes its highlight away; it's still there under Show resolved", async ({ page }) => {
  await openNew(page, "c-resolve", "# Resolve\n\nSomething to fix.\n");
  await commentOn(page, "Something", "Fix this.");
  await page.getByRole("button", { name: "Resolve", exact: true }).click();
  await expect(page.locator(".cm-comment")).toHaveCount(0);
  await expect(page.getByRole("article", { name: /Comment by/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Show resolved (1)" }).click();
  await expect(page.getByRole("article", { name: "Comment by Ada" })).toContainText("Resolved");
});

test("an agent's comment shows up by itself, marked as AI", async ({ page }) => {
  await openNew(page, "c-agent", "# Agent\n\nA claim without proof.\n");
  const thread = {
    id: "t1",
    anchor: { quote: "without proof", prefix: "A claim ", suffix: ".\n", start: 18 },
    resolved: false,
    comments: [{ id: "c1", author: { name: "Claude", agent: true }, created: "2026-10-03T09:00:00+00:00", body: "Add the proof?" }],
  };
  mkdirSync(dirname(commentsOf("c-agent")), { recursive: true });
  writeFileSync(commentsOf("c-agent"), JSON.stringify({ threads: [thread] })); // as the MCP server will
  await expect(page.locator(".cm-comment")).toHaveText("without proof");
  await page.locator(".cm-comment").click();
  const card = page.getByRole("article", { name: "Comment by Claude" });
  await expect(card).toContainText("Add the proof?");
  await expect(card).toContainText("AI");
});

test("what was said while the connection was gone shows once it's back", async ({ page }) => {
  // Cloudflare answers for Pagefellow while it restarts: the browser gives up on the connection then.
  let refused = 0;
  await page.route("**/api/events", (route) => {
    refused++;
    return route.fulfill({ status: 502, contentType: "text/html", body: "Bad gateway" });
  });
  const loaded = page.waitForResponse((r) => r.url().includes("/api/comments?page=c-gap")); // what the page starts with
  await openNew(page, "c-gap", "# Gap\n\nA claim without proof.\n");
  await loaded; // the comments are written only now: only the event stream could tell of them
  const thread = {
    id: "t1",
    anchor: { quote: "without proof", prefix: "A claim ", suffix: ".\n", start: 16 },
    resolved: false,
    comments: [{ id: "c1", author: { name: "Claude", agent: true }, created: "2026-12-10T00:46:00+00:00", body: "Add the proof?" }],
  };
  writeFileSync(commentsOf("c-gap"), JSON.stringify({ threads: [thread] }));
  await expect.poll(async () => (await (await page.request.get("/api/comments?page=c-gap")).json()).length).toBe(1);
  await expect.poll(() => refused).toBeGreaterThan(0); // the page asked to be told, and wasn't
  await settled(page);
  await expect(page.locator(".cm-comment")).toHaveCount(0); // nothing told the page
  await page.unroute("**/api/events");
  await expect(page.locator(".cm-comment")).toHaveText("without proof", { timeout: 15_000 });
});

test("the comments go beside the page wherever there's room, and drag wider", async ({ page }) => {
  // 1,100 px with the sidebar: too narrow by the old rule (1,280), room enough as measured.
  await page.setViewportSize({ width: 1100, height: 800 });
  await openNew(page, "c-wide", "# Wide\n\nSome text to comment on.\n");
  await commentOn(page, "Some", "A note.");
  const panel = page.getByRole("complementary", { name: "Comments" });
  await expect(panel).toBeVisible();
  const widthOf = async () => Math.round((await panel.boundingBox())!.width);
  expect(await widthOf()).toBe(320);

  // Dragged 120 px left, it's 120 px wider (in a wider window: it never leaves the text under 480 px).
  await page.setViewportSize({ width: 1400, height: 800 });
  const handle = page.getByRole("separator", { name: "Comments width" });
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 120, box.y + 200, { steps: 6 });
  await page.mouse.up();
  expect(await widthOf()).toBe(440);
  await page.reload();
  await page.getByRole("button", { name: "Comments (1 open)" }).click();
  expect(await widthOf()).toBe(440);
  await handle.focus();
  await page.keyboard.press("ArrowRight"); // narrower, by keyboard
  expect(await widthOf()).toBe(424);
  await handle.dblclick(); // its usual width again
  expect(await widthOf()).toBe(320);
  await page.setViewportSize({ width: 1100, height: 800 });
  await handle.focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowLeft");
  expect(await widthOf()).toBe(364); // 1,100 − the sidebar's 256 − the text's 480

  // Too narrow to keep the text readable beside them: they slide over the page instead.
  await page.setViewportSize({ width: 900, height: 800 });
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("dialog")).toContainText("A note.");
});

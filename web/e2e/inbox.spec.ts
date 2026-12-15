import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { settled } from "./settled";
import { clickOnHover } from "./pointer";

// The inbox: every thread of every page in one place. Other tests' threads are in it too (one hub
// for all of them), so each test finds its own by what it says.
const content = process.env.E2E_CONTENT!;

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+Z$/, "+00:00");
const person = { name: "Ada", agent: false, guest: false };
const agent = { name: "agent", agent: true, guest: false };

/** A page with one thread: the person asked, an agent answered (`said`), not read yet. */
function answered(name: string, said: string) {
  mkdirSync(join(content, "notes", "inbox"), { recursive: true });
  mkdirSync(join(content, ".comments", "notes", "inbox"), { recursive: true });
  writeFileSync(join(content, "notes", "inbox", `${name}.md`), `# ${name}\n\nThe sum telescopes to one.\n`);
  const thread = {
    id: `th-${name}`,
    anchor: { quote: "telescopes", prefix: "The sum ", suffix: " to one.", start: 18 },
    resolved: false,
    comments: [
      { id: `c1-${name}`, author: person, created: ago(5), body: "@agent why?" },
      { id: `c2-${name}`, author: agent, created: ago(4), body: said },
    ],
  };
  writeFileSync(join(content, ".comments", "notes", "inbox", `${name}.json`), JSON.stringify({ threads: [thread] }));
}

/** The agent writes in the thread of `answered`, as Pagefellow keeps it. */
function says(name: string, id: string, body: string) {
  const file = join(content, ".comments", "notes", "inbox", `${name}.json`);
  const page = JSON.parse(readFileSync(file, "utf8"));
  page.threads[0].comments.push({ id: `${id}-${name}`, author: agent, created: ago(0), body });
  writeFileSync(file, JSON.stringify(page));
}

/** A text longer than the screen. */
const long = (first: string, last: string) =>
  [first, ...Array.from({ length: 40 }, (_, i) => `Step ${i + 1} of the argument.`), last].join("\n\n");

/** A button on its row (shown while the mouse is on it). */
const onRow = (page: Page, group: string, said: RegExp, name: string) =>
  page
    .getByRole("list", { name: group })
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: said }) })
    .getByRole("button", { name, exact: true });

/** Its row in the inbox, in the group it's in. */
const row = (page: Page, group: string, said: RegExp) => page.getByRole("list", { name: group }).getByRole("link", { name: said });

/** Clicks a row's button (it shows while the pointer is on the row). */
const clickOnRow = (page: Page, group: string, said: RegExp, name: string) =>
  clickOnHover(row(page, group, said), onRow(page, group, said, name));

test("an agent's answer waits in the inbox until it's read; a reply there goes to the thread on its page", async ({ page }) => {
  answered("alpha", "Each term **cancels** the next one.");
  await page.goto("/.inbox");
  const waiting = row(page, "Needs you", /New: alpha: agent: Each term cancels/);
  await expect(waiting).toBeVisible({ timeout: 10_000 }); // Pagefellow notices the new page first
  await expect(page.getByLabel(/^\d+ need you$/)).toBeVisible(); // how many, beside the inbox in the sidebar

  await waiting.click();
  const thread = page.getByRole("article", { name: "Thread on alpha" });
  await expect(thread.getByText("Each term cancels the next one.")).toBeVisible();
  await expect(thread.getByText("New", { exact: true })).toBeVisible(); // what came since it was last read
  await expect(thread.getByLabel("The text it's on")).toContainText("telescopes");

  await thread.getByLabel("Reply", { exact: true }).fill("Thanks, clear now.");
  await thread.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(thread.getByText("Thanks, clear now.")).toBeVisible();

  await page.goto("/.inbox"); // read, and answered: open, nothing new
  await expect(row(page, "Open", /alpha: Ada: Thanks, clear now/)).toBeVisible();

  // "In the page": the page, with the thread selected beside its text.
  await row(page, "Open", /alpha: Ada: Thanks/).click();
  await page.getByRole("button", { name: "In the page" }).click();
  await expect(page).toHaveURL(/\/notes\/inbox\/alpha#thread-th-alpha$/);
  await expect(page.getByRole("article", { name: "Comment by Ada" })).toHaveAttribute("aria-current", "true");
});

/** A thread, open in the inbox: it opens at its end and follows, and leaves the person where they scroll to. */
async function follows(page: Page, name: string) {
  answered(name, long("It starts with the sum.", "And that's the first half."));
  await page.goto("/.inbox");
  const waiting = row(page, "Needs you", new RegExp(`New: ${name}: agent: It starts`));
  await expect(waiting).toBeVisible({ timeout: 10_000 });
  await waiting.click();
  const thread = page.getByRole("article", { name: `Thread on ${name}` });
  await expect(thread.getByText("It starts with the sum.")).toBeInViewport(); // new: from its first line

  await page.goto("/.inbox");
  await row(page, "Open", new RegExp(`^${name}: agent: It starts`)).click();
  await expect(thread.getByText("And that's the first half.")).toBeInViewport(); // read: at its end

  says(name, "c3", long("The second half is by symmetry.", "Which proves it.")); // it shows by itself, from its first line
  await expect(thread.getByText("The second half is by symmetry.")).toBeInViewport({ timeout: 10_000 });

  says(name, "c4", "A footnote to that."); // further down: the person hasn't come to the end
  await thread.getByRole("button", { name: "New below" }).click({ timeout: 10_000 });
  await expect(thread.getByText("A footnote to that.")).toBeInViewport();
  await expect(thread.getByRole("button", { name: "New below" })).toHaveCount(0);

  await thread.getByLabel("Reply", { exact: true }).fill("Clear.");
  await thread.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(thread.getByText("Clear.", { exact: true })).toBeInViewport();
}

test("a thread open in the inbox shows its end, and what comes as it comes", async ({ page }) => {
  await follows(page, "delta");
});

test("what comes while the app is out of sight stays new", async ({ page }) => {
  answered("epsilon", "By induction.");
  await page.goto("/.inbox/th-epsilon/notes/inbox/epsilon");
  const thread = page.getByRole("article", { name: "Thread on epsilon" });
  await expect(thread.getByText("By induction.")).toBeVisible({ timeout: 10_000 });
  await expect(row(page, "Needs you", /^epsilon: agent: By induction/)).toBeVisible(); // read: it's being looked at
  const look = (state: string) =>
    page.evaluate((state) => {
      Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
  const readUpTo = async () => {
    const threads: { thread: { id: string }; read: string | null }[] = await (await page.request.get("/api/inbox")).json();
    return Date.parse(threads.find((item) => item.thread.id === "th-epsilon")?.read ?? "");
  };
  await expect.poll(readUpTo).toBeGreaterThan(0);
  const before = await readUpTo();

  await look("hidden");
  says("epsilon", "c3", "The base case is n = 1.");
  await expect(thread.getByText("The base case is n = 1.")).toBeVisible({ timeout: 10_000 });
  expect(await readUpTo()).toBe(before);
  await look("visible");
  await expect.poll(readUpTo).toBeGreaterThan(before);
});

test("a thread that changed is sent again; one the app has already is only named", async ({ page }) => {
  answered("kappa", "By the triangle inequality.");
  answered("lambda", "It holds for every n.");
  await page.goto("/.inbox");
  const other = row(page, "Needs you", /New: lambda: agent: It holds for every n/);
  await expect(row(page, "Needs you", /New: kappa: agent: By the triangle/)).toBeVisible({ timeout: 10_000 });
  await expect(other).toBeVisible({ timeout: 10_000 });

  type Sent = { page: string; thread: { comments: object[] } | null }[];
  const answer = page.waitForResponse(async (response) => {
    const items: Sent = new URL(response.url()).pathname === "/api/inbox" ? await response.json() : [];
    return items.some((item) => item.page === "notes/inbox/kappa" && item.thread?.comments.length === 3);
  });
  says("kappa", "c3", "It's sharp at zero.");
  const items: Sent = await (await answer).json();
  expect(items.find((item) => item.page === "notes/inbox/lambda")?.thread).toBeNull();
  await expect(row(page, "Needs you", /New: kappa: agent: It's sharp at zero/)).toBeVisible();
  await expect(other).toBeVisible();
});

test("marked read, unread again, and resolved from the list", async ({ page }) => {
  answered("beta", "Because the series converges absolutely.");
  await page.goto("/.inbox");
  const unread = row(page, "Needs you", /New: beta: agent: Because/);
  await expect(unread).toBeVisible({ timeout: 10_000 });

  await clickOnRow(page, "Needs you", /New: beta: agent: Because/, "Mark read");
  const read = row(page, "Open", /^beta: agent: Because/);
  await expect(read).toBeVisible();

  await clickOnRow(page, "Open", /^beta: agent: Because/, "Mark unread");
  await expect(unread).toBeVisible();

  await clickOnRow(page, "Needs you", /New: beta: agent: Because/, "Resolve");
  await expect(page.getByText("Resolved, on beta")).toBeVisible();
  await page.getByRole("button", { name: /Resolved, the latest/ }).click();
  await expect(row(page, "Resolved", /beta: agent: Because/)).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true }); // isMobile: it zooms the page as a phone does

  test("a thread fills the screen, and Back returns to the list", async ({ page }) => {
    answered("gamma", "It's a geometric series with ratio one half.");
    await page.goto("/.inbox");
    const waiting = row(page, "Needs you", /New: gamma: agent: It's a geometric/);
    await expect(waiting).toBeVisible({ timeout: 10_000 });
    await waiting.click();
    const thread = page.getByRole("article", { name: "Thread on gamma" });
    await expect(thread.getByText("ratio one half")).toBeVisible();
    await expect(page.getByRole("list", { name: "Needs you" })).toHaveCount(0); // the thread alone
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390); // nothing wider than the screen

    await thread.getByRole("button", { name: "Inbox" }).click();
    await expect(page).toHaveURL(/\/\.inbox$/);
    await expect(row(page, "Open", /^gamma: agent: It's a geometric/)).toBeVisible(); // read now
  });

  test("the round record buttons stand aside for the reply box, and while one types", async ({ page }) => {
    answered("iota", "It's a geometric series with ratio one half.");
    const record = page.getByRole("button", { name: "Record", exact: true });
    const sound = page.getByRole("button", { name: "Write down a sound file" });
    await page.goto("/notes/inbox/iota");
    await expect(record).toBeVisible({ timeout: 10_000 });
    await expect(sound).toBeVisible();

    await page.goto("/.inbox/th-iota/notes/inbox/iota"); // the reply box is docked where they'd be
    await expect(page.getByRole("button", { name: "Reply", exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(record).toBeHidden();
    await expect(sound).toBeHidden();
    await page.getByRole("article", { name: "Thread on iota" }).getByRole("button", { name: "Inbox" }).click();
    await expect(record).toBeVisible(); // the list: nothing docked

    await page.goto("/notes/inbox/iota");
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.locator(".cm-content").click(); // typing: the keyboard is up
    await expect(record).toBeHidden();
    await page.locator(".cm-content").blur();
    await expect(record).toBeVisible();
  });

  test("a thread shows its end there too, and what comes as it comes", async ({ page }) => {
    await follows(page, "zeta");
  });

  test("a thread opened by its address shows its end, and stays there as it's drawn", async ({ page }) => {
    await page.clock.install(); // CodeMirror's timers run when the test says
    answered("theta", long("It starts with the sum.", "And that's the first half."));
    says("theta", "c3", long("The second half is by symmetry.", "Which proves the whole of it."));
    await page.goto("/.inbox/th-theta/notes/inbox/theta");
    const thread = page.getByRole("article", { name: "Thread on theta" });
    await expect(thread.getByText("It starts with the sum.")).toBeInViewport({ timeout: 10_000 }); // new: from its first line

    await page.reload(); // read now
    const end = thread.getByText("Which proves the whole of it.");
    await expect(end).toBeInViewport();
    await page.clock.runFor(2_000); // CodeMirror measures what came into view (see the page's `minimum-scale`) on timers
    await settled(page);
    await expect(end).toBeInViewport();
  });
});

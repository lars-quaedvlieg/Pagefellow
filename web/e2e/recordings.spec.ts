import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SHORT_NAME } from "../src/brand";
import { BROWSER } from "./browser";

// Recording: talk, and it becomes a page. Chromium's pretend microphone beeps about once a second;
// Pagefellow's stand-in speech program (tests/fake_speech.py) hears each tenth of a second of it as a word.
test.use({
  launchOptions: {
    executablePath: BROWSER,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  },
  permissions: ["microphone"],
});

// Pagefellow writes down one at a time: so are these tests.
test.describe.configure({ mode: "default" });

// What the stand-in for Claude answers (tests/fake_claude.py): for most of these tests nothing, so a page stays as it's made.
const claude = (answer: object) => writeFileSync(process.env.E2E_CLAUDE!, JSON.stringify(answer));
test.beforeEach(() => claude({ fail: "Not now" }));

const content = process.env.E2E_CONTENT!;
const kept = () => readdirSync(join(content, ".recordings"), { withFileTypes: true }).filter((entry) => entry.isDirectory());
const record = (page: Page) => page.getByRole("button", { name: "Record", exact: true }).click();
const panel = (page: Page) => page.getByRole("region", { name: "Recording" });
/** Seconds the panel says it has recorded: the sound's own length, which only the (pretend) microphone moves. */
const recorded_s = async (page: Page) => {
  const text = (await panel(page).textContent())!;
  const [, minutes, seconds] = text.match(/Recording (\d+):(\d\d)/) ?? [];
  if (minutes === undefined) throw new Error(`The panel doesn't say how long it has recorded: ${text}`);
  return Number(minutes) * 60 + Number(seconds);
};
const said = (page: Page) => page.getByRole("log", { name: "What's been said" });

/** The recording's connection, through the test: `cut` ends it, and keeps it from coming back until `mend`. */
async function wire(page: Page) {
  let broken = false;
  const open: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/api\/recordings\//, (socket) => {
    if (broken) return void socket.close();
    socket.connectToServer();
    open.push(socket);
  });
  return {
    cut: async () => {
      broken = true;
      for (const socket of open.splice(0)) await socket.close();
    },
    mend: () => (broken = false),
  };
}

test("talk, and read along; stop, and it's a page with the sound; the sound can be deleted", async ({ page }) => {
  await page.goto("/notes/math");
  await record(page);
  await expect(said(page)).toContainText(/Said -?\d/, { timeout: 15_000 });
  await expect(panel(page)).toContainText("Recording 0:0");
  // It goes on while the person reads something else.
  await page.getByRole("link", { name: "Status" }).first().click();
  await expect(page).toHaveURL(/status$/);
  await expect(said(page)).toContainText(/Said -?\d/);
  await page.getByRole("button", { name: "Stop" }).click();

  await expect(page).toHaveURL(/\/notes\/recordings\/recording-/, { timeout: 15_000 });
  await expect(panel(page)).toBeHidden();
  await expect(page.getByRole("heading", { name: /Recording \d+ \w+ \d+, \d+:\d+$/ }).first()).toBeVisible();
  const player = page.getByLabel(/^Recording, \d+ s$/);
  await expect(player).toBeVisible();
  await expect.poll(() => player.evaluate((audio: HTMLAudioElement) => audio.duration)).toBeGreaterThan(1);
  const file = join(content, `${new URL(page.url()).pathname}.md`);
  const address = /\(\/\.recordings\/(\w+)\.ogg\)/.exec(readFileSync(file, "utf8"))![1];

  await page.getByRole("button", { name: "Delete the recording" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(player).toBeHidden();
  expect(readFileSync(file, "utf8")).toMatch(/Said -?\d/);
  expect(readFileSync(file, "utf8")).not.toContain(".recordings");
  expect(existsSync(join(content, ".recordings", address))).toBe(false);
});

/** Records for a second or two; the page it makes is open then. */
async function recorded(page: Page) {
  await page.goto("/notes/math");
  await record(page);
  await expect(said(page)).toContainText(/Said -?\d/, { timeout: 15_000 });
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page).toHaveURL(/\/notes\/recordings\//, { timeout: 15_000 });
}

test("Claude writes it up: a title, a summary, to-dos; and the page goes where it belongs if the person says so", async ({ page }) => {
  const about = {
    title: "The oak worktop",
    summary: ["It's oak.", "The tiles are open."],
    todos: ["Measure the tiles"],
    place: "notes",
  };
  claude({ takes: 1.5, about });
  await recorded(page);
  await expect(page.getByText("Claude is writing the title and the summary…")).toBeVisible();
  await expect(page.getByText(/Said -?\d/).first()).toBeVisible(); // what was heard is there to read meanwhile
  await expect(page.getByRole("heading", { name: "The oak worktop" }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(/\/notes\/recordings\/the-oak-worktop$/);
  await expect(page.getByText("The tiles are open.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "To do" })).toBeVisible();
  await expect(page.getByText("Measure the tiles")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Transcript" })).toBeVisible();

  await expect(page.getByText("Does it belong in notes?")).toBeVisible();
  await page.getByRole("button", { name: "Move there" }).click();
  await expect(page).toHaveURL(/\/notes\/the-oak-worktop$/);
  await expect(page.getByText("Does it belong in")).toBeHidden();
  await expect(page.getByText(/SAID -?\d/).first()).toBeVisible(); // the better text
});

test("asked of the agent in a recording: a thread on its page, which runs once the person says so", async ({ page }) => {
  const asks = [{ said: "Agent, look up when the museum opens.", ask: "Look up when the museum opens." }];
  claude({ about: { title: "The museum", asks } });
  await recorded(page);
  await expect(page.getByRole("heading", { name: "The museum" }).first()).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: /^Comments/ }).click(); // a thread on the whole page: in the comments, beside it
  const ask = page.getByRole("article", { name: /^Comment by/ }).filter({ hasText: "From this recording" });
  await expect(ask).toContainText("@agent Look up when the museum opens.");
  const waiting = page.getByLabel("Agent: Waiting for your OK"); // anyone's words are in a recording: nothing runs by itself
  await waiting.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByLabel("Agent: Queued")).toBeVisible(); // the e2e hub runs no agents: queued is as far as it goes
});

test("when Claude can't, the page says why, and it can be tried again", async ({ page }) => {
  claude({ fail: "You've hit your limit · resets 7pm" });
  await recorded(page);
  await expect(page.getByText("No summary yet: You've hit your limit · resets 7pm")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Said -?\d/).first()).toBeVisible();
  claude({ about: { title: "After all", place: "notes" } });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "After all" }).first()).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Leave it here" }).click();
  await expect(page.getByText("Does it belong in")).toBeHidden();
  await expect(page).toHaveURL(/\/notes\/recordings\/after-all$/);
});

test("a lost connection costs nothing: the sound waits on the device, and the words follow", async ({ page }) => {
  const connection = await wire(page);
  await page.goto("/notes/math");
  await record(page);
  await expect(said(page)).toContainText(/Said -?\d/, { timeout: 15_000 });
  await connection.cut();
  await expect(panel(page)).toContainText("No connection");
  const before = (await said(page).textContent())!.match(/Said/g)!.length;
  const cutAt = await recorded_s(page);
  await expect.poll(() => recorded_s(page), { timeout: 15_000 }).toBeGreaterThanOrEqual(cutAt + 3); // talking on, for three seconds of sound
  connection.mend();
  await expect(panel(page)).not.toContainText("No connection", { timeout: 15_000 });
  await expect.poll(async () => (await said(page).textContent())!.match(/Said/g)!.length).toBeGreaterThan(before + 1);
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page).toHaveURL(/\/notes\/recordings\/recording-/, { timeout: 15_000 });
});

test("stopped without a connection, it's finished the next time Pagefellow is opened", async ({ page }) => {
  const connection = await wire(page);
  await page.goto("/notes/math");
  await record(page);
  await expect(panel(page)).toContainText("Recording 0:01", { timeout: 15_000 });
  await connection.cut();
  await expect(panel(page)).toContainText("No connection");
  const cutAt = await recorded_s(page);
  await expect.poll(() => recorded_s(page), { timeout: 15_000 }).toBeGreaterThanOrEqual(cutAt + 1); // talking on, for a second of sound
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(panel(page)).toContainText("It's kept on this device");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(panel(page)).toBeHidden();

  connection.mend();
  await page.goto("/notes/math"); // the tab starts again
  await expect(page.getByText("A recording is written down")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("link", { name: "Open it" }).click();
  await expect(page).toHaveURL(/\/notes\/recordings\/recording-/);
  await expect(page.locator(".cm-content").first()).toContainText(/Said -?\d/);
});

test("the browser is asked not to clear a recording that waits; if it won't promise, the panel says so", async ({ page, context }) => {
  const connection = await wire(page);
  const offline = async () => {
    await page.goto("/notes/math");
    connection.mend();
    await record(page);
    await expect(panel(page)).toContainText("Recording 0:01", { timeout: 15_000 });
    await connection.cut();
    await page.getByRole("button", { name: "Stop" }).click();
    await expect(panel(page)).toContainText("It's kept on this device");
  };
  await offline();
  expect(await page.evaluate(() => navigator.storage.persisted())).toBe(false); // it's a site it doesn't know
  await expect(panel(page)).toContainText("Don't wait too long");

  const browser = await context.newCDPSession(page); // as for an installed app
  const { browserContextId } = (await browser.send("Target.getTargetInfo")).targetInfo;
  await browser.send("Browser.grantPermissions", { permissions: ["durableStorage", "audioCapture"], browserContextId });
  await offline();
  expect(await page.evaluate(() => navigator.storage.persisted())).toBe(true);
  await expect(panel(page)).not.toContainText("Don't wait too long");
});

test("no connection and no room on the device: the panel says to leave Pagefellow open", async ({ page }) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "sound") throw new DOMException("full", "QuotaExceededError");
      return put.apply(this, args);
    };
  });
  const connection = await wire(page);
  await page.goto("/notes/math");
  await record(page);
  await expect(said(page)).toContainText(/Said -?\d/, { timeout: 15_000 });
  await expect(panel(page)).not.toContainText("no room"); // Pagefellow has it: nothing to tell
  await connection.cut();
  await expect(panel(page)).toContainText("no room to keep the sound");
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(panel(page)).toContainText("Leave Pagefellow open");
  connection.mend(); // it was in the tab all along
  await expect(page).toHaveURL(/\/notes\/recordings\/recording-/, { timeout: 20_000 });
});

test("a microphone the browser paused: the panel says so, and how much was missed", async ({ page }) => {
  // As a phone does when Pagefellow is off the screen; the test does it by hand.
  await page.addInitScript(() => {
    const made: AudioContext[] = [];
    const Context = window.AudioContext;
    window.AudioContext = class extends Context {
      constructor(options?: AudioContextOptions) {
        super(options);
        made.push(this);
      }
    };
    Object.assign(window, { pauseSound: () => Promise.all(made.map((context) => context.suspend())) });
  });
  await page.goto("/notes/math");
  await record(page);
  await expect(panel(page)).toContainText("Recording 0:01", { timeout: 15_000 });
  await page.evaluate(() => (window as unknown as { pauseSound: () => Promise<void> }).pauseSound());
  await expect(panel(page)).toContainText("The microphone gives no sound now", { timeout: 10_000 });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); // back on the screen: it listens on
  await expect(panel(page)).toContainText(/0:0\d missed/, { timeout: 10_000 });
  await expect(panel(page)).not.toContainText("The microphone gives no sound now");
  await panel(page).getByRole("button", { name: "Discard" }).click();
  await page.getByRole("button", { name: "Throw it away" }).click();
  await expect(panel(page)).toBeHidden();
});

test("thrown away: nothing of it is left", async ({ page }) => {
  await page.goto("/notes/math");
  const before = kept().map(({ name }) => name);
  await record(page);
  await expect(said(page)).toContainText(/Said -?\d/, { timeout: 15_000 });
  const deleted = page.waitForResponse((response) => response.request().method() === "DELETE");
  await panel(page).getByRole("button", { name: "Discard" }).click();
  await page.getByRole("button", { name: "Throw it away" }).click();
  await expect(panel(page)).toBeHidden();
  const response = await deleted;
  expect(response.status()).toBe(204);
  const id = response.url().split("/").at(-1)!;
  expect(kept().map(({ name }) => name)).not.toContain(id);
  expect(before).not.toContain(id);
  await expect(page).toHaveURL(/notes\/math$/);
});

test("a microphone that isn't allowed: Pagefellow says what to do", async ({ browser }) => {
  const context = await browser.newContext({ permissions: [] });
  const page = await context.newPage();
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("no", "NotAllowedError"));
  });
  await page.goto("/notes/math");
  await record(page);
  await expect(page.getByText("Pagefellow may not use the microphone")).toBeVisible();
  await expect(panel(page)).toBeHidden();
  await context.close();
});

test("on a phone: a round button of its own, and everything fits", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 375, height: 700 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.goto("/notes/math");
  await record(page);
  await expect(said(page)).toContainText(/Said -?\d/, { timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Record", exact: true })).toBeHidden();
  const stop = (await page.getByRole("button", { name: "Stop" }).boundingBox())!;
  expect(stop.x + stop.width).toBeLessThanOrEqual(375);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page).toHaveURL(/\/notes\/recordings\/recording-/, { timeout: 15_000 });
  await context.close();
});

/** A sound file as the stand-in for Pagefellow's reader takes it: a tenth of a second of each level. */
function soundFile(...levels: number[]) {
  const sound = Buffer.from(Int16Array.from(levels.flatMap((level) => Array<number>(1600).fill(level))).buffer);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + sound.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(sound.length, 40);
  return Buffer.concat([header, sound]);
}
const choose = (page: Page, name: string, buffer: Buffer) =>
  page.getByLabel("Sound files").first().setInputFiles({ name, mimeType: "audio/mp4", buffer });

test("a file from another recorder becomes a page too, dated when it was made", async ({ page }) => {
  await page.goto("/notes/math");
  await expect(page.getByRole("button", { name: "Write down a sound file" })).toBeVisible();
  await choose(page, "Meeting.m4a", soundFile(41, 42, 0));
  await expect(page.getByText("“Meeting.m4a” has its page")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("link", { name: "Open it" }).click();
  await expect(page).toHaveURL(/\/notes\/recordings\/recording-9-dec-2026/);
  await expect(page.getByLabel("Recording, 0 s", { exact: true })).toBeVisible();
  await expect(page.getByText("Said 41 42.")).toBeVisible();
  await expect(page.getByText("has its page")).toBeHidden();
});

test("a file that isn't a sound is refused, with why, and nothing of it stays", async ({ page }) => {
  await page.goto("/notes/math");
  const before = kept().length;
  await choose(page, "letter.m4a", Buffer.from("%PDF-1.7 not a sound"));
  await expect(page.getByText("“letter.m4a” isn't written down")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("It isn't a sound Pagefellow can read")).toBeVisible();
  expect(await page.evaluate(async (cache) => (await (await caches.open(cache)).keys()).length, `${SHORT_NAME}-shared`)).toBe(0);
  expect(kept().length).toBe(before);
});

test.describe("on a phone", () => {
  test.use({ serviceWorkers: "allow", viewport: { width: 400, height: 800 } });

  test("a recording shared to Pagefellow waits for a connection, and becomes a page", async ({ page, context }) => {
    test.setTimeout(90_000); // the first visit keeps the whole app
    await page.goto("/notes/math");
    await page.evaluate(() => navigator.serviceWorker.ready);
    await context.route(/\/api\/recordings\//, (route) => route.abort());
    // What the Share menu does: it opens Pagefellow with a form that has the file in it.
    await page.evaluate(
      (bytes) => {
        const form = Object.assign(document.createElement("form"), { action: "/.share", method: "post", enctype: "multipart/form-data" });
        const input = Object.assign(document.createElement("input"), { type: "file", name: "sound" });
        const files = new DataTransfer();
        files.items.add(new File([new Uint8Array(bytes)], "Café.m4a", { type: "audio/mp4" }));
        input.files = files.files;
        form.append(input);
        document.body.append(form);
        form.submit();
      },
      [...soundFile(51, 52, 0)],
    );
    await expect(page.getByText("“Café.m4a” waits for a connection")).toBeVisible({ timeout: 15_000 });
    await expect(page).not.toHaveURL(/share/);

    await context.unroute(/\/api\/recordings\//);
    await page.reload(); // the app was closed meanwhile
    await expect(page.getByText("“Café.m4a” has its page")).toBeVisible({ timeout: 15_000 });
    await page.getByRole("link", { name: "Open it" }).click();
    await expect(page.getByText("Said 51 52.")).toBeVisible();
  });
});

test("the app's Record shortcut opens it recording, at Home", async ({ page, request }) => {
  const manifest = await (await request.get("/manifest.webmanifest")).json();
  expect(manifest.shortcuts).toEqual([expect.objectContaining({ name: "Record", url: "/.record" })]);
  await page.goto("/.record"); // as a phone opens it, from the shortcut: no tap after that
  await expect(said(page)).toContainText(/Said -?\d/, { timeout: 15_000 });
  await expect(page).toHaveURL(/:\d+\/$/);
  await expect(page.getByRole("heading", { level: 1, name: "Test home" })).toBeVisible();
  await panel(page).getByRole("button", { name: "Discard" }).click();
  await page.getByRole("button", { name: "Throw it away" }).click();
  await expect(panel(page)).toBeHidden();
});

// ---- Dictating: said into a comment box -----------------------------------------------------------------

const dictation = (page: Page) => page.getByRole("status", { name: "Dictation" });

/** Dictates into a box until the better words are in it, and stops; what Pagefellow deleted then (it keeps nothing of it). */
async function dictate(page: Page, box: Locator, before: string) {
  await page.getByRole("button", { name: "Dictate", exact: true }).click();
  await expect(dictation(page)).toBeVisible();
  await expect(box).toHaveValue(new RegExp(`^${before}Said -?\\d`), { timeout: 15_000 });
  await expect(box).toHaveAttribute("readonly", ""); // the box is the dictation's until it's written down
  const deleted = page.waitForResponse(
    (response) => response.request().method() === "DELETE" && response.url().includes("/api/recordings/"),
  );
  await page.getByRole("button", { name: "Stop dictating" }).click();
  await expect(dictation(page)).toBeHidden({ timeout: 15_000 });
  await expect(box).not.toHaveAttribute("readonly");
  const response = await deleted;
  expect(response.status()).toBe(204);
  expect(existsSync(join(content, ".recordings", response.url().split("/").at(-1)!))).toBe(false);
}

test("dictated into a comment: the words go where the cursor was, and nothing of it is kept", async ({ page }) => {
  mkdirSync(join(content, "notes"), { recursive: true });
  writeFileSync(join(content, "notes", "dictated.md"), "# Dictated\n\nThe tiles are open.\n");
  await page.goto("/notes/dictated");
  await page
    .locator(".cm-content")
    .getByText("The tiles", { exact: false })
    .first()
    .dblclick({ position: { x: 8, y: 8 } });
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  const box = page.getByLabel("Comment", { exact: true });
  await box.fill("Look:");
  await dictate(page, box, "Look: ");
  await expect(box).toHaveValue(/^Look: Said -?\d[\s\S]*\.$/);
  await expect(box).toBeFocused(); // typing goes on after what was said
  await page.keyboard.type(" Right?");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByRole("article", { name: "Comment by Ada" })).toContainText(/Look: Said -?\d.*\. Right\?/);
});

test("the inbox's reply box takes dictation too", async ({ page }) => {
  mkdirSync(join(content, "notes", "inbox"), { recursive: true });
  mkdirSync(join(content, ".comments", "notes", "inbox"), { recursive: true });
  writeFileSync(join(content, "notes", "inbox", "dictated-reply.md"), "# Dictated reply\n\nThe sum telescopes.\n");
  const created = new Date().toISOString().replace(/\.\d+Z$/, "+00:00");
  const author = { name: "Ada", agent: false, guest: false };
  const thread = { id: "th-dictated", anchor: { quote: "telescopes", prefix: "The sum ", suffix: ".", start: 8 }, resolved: false };
  const comments = [{ id: "c1-dictated", author, created, body: "Why does it telescope?" }];
  const file = join(content, ".comments", "notes", "inbox", "dictated-reply.json");
  writeFileSync(file, JSON.stringify({ threads: [{ ...thread, comments }] }));
  await page.goto("/.inbox");
  await page.getByRole("link", { name: /Why does it telescope\?/ }).click();
  const box = page.getByRole("textbox", { name: "Reply" });
  await dictate(page, box, "");
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect.poll(() => JSON.parse(readFileSync(file, "utf8")).threads[0].comments.at(-1).body).toMatch(/^Said -?\d/);
});

import { expect, test, type BrowserContext, type Page, type Worker } from "@playwright/test";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { settled } from "./settled";

// Notifications (`src/notifications.ts`, `src/offline/notifications.js`; `pagefellow.notifications`). The tests' browser
// can't show any (Chromium's headless shell says they're blocked, whatever it's allowed) and has no push service (it
// would be Google's). So these stand in for the browser's parts: the permission and a push service in the page, which
// subscribes with a real key; in the service worker, what's shown; and the pushes and taps, made by the test.
test.use({ serviceWorkers: "allow" });

// Nowhere to reach: what Pagefellow sends there is refused at once, on this machine.
const ENDPOINT = "https://127.0.0.1:9/push/e2e";

/** A browser's subscription, as `PushSubscription.toJSON()` gives it: with a real P-256 key, or Pagefellow refuses it. */
function subscription() {
  const { x, y } = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(x!, "base64url"), Buffer.from(y!, "base64url")]);
  return {
    endpoint: ENDPOINT,
    expirationTime: null,
    keys: { p256dh: point.toString("base64url"), auth: randomBytes(16).toString("base64url") },
  };
}

/** In the page: the person allows notifications when asked, and a push service that remembers its subscription. */
async function standInBrowser(page: Page) {
  await page.addInitScript((made) => {
    let permission: NotificationPermission = "default";
    Object.defineProperty(Notification, "permission", { get: () => permission });
    Notification.requestPermission = async () => (permission = "granted");
    let current: PushSubscription | null = null;
    const subscribe = async (options?: PushSubscriptionOptionsInit) => {
      current = {
        endpoint: made.endpoint,
        options: { applicationServerKey: options?.applicationServerKey, userVisibleOnly: true },
        toJSON: () => made,
        unsubscribe: async () => {
          current = null;
          return true;
        },
      } as unknown as PushSubscription;
      return current;
    };
    PushManager.prototype.subscribe = subscribe as typeof PushManager.prototype.subscribe;
    PushManager.prototype.getSubscription = async () => current;
  }, subscription());
}

/** The app, its service worker answering it (the first visit keeps the whole app). */
async function installed(page: Page, path = "/") {
  await page.goto(path);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
}

interface Shown {
  title: string;
  body?: string;
  tag?: string;
  icon?: string;
  badge?: string;
  data?: { url: string };
}
type WorkerScope = { registration: ServiceWorkerRegistration; shown: Shown[]; looked: number }; // inside `evaluate`: it runs in the worker

/** The service worker, with a record of what it shows instead of the browser's notifications. */
async function serviceWorker(context: BrowserContext): Promise<Worker> {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  await worker.evaluate(() => {
    const scope = self as unknown as WorkerScope;
    scope.shown = [];
    // How often it has looked at which windows are on screen, which comes before it decides to show a message.
    scope.looked = 0;
    const worker = self as unknown as { clients: { matchAll: (options?: object) => Promise<unknown[]> } };
    const matchAll = worker.clients.matchAll.bind(worker.clients);
    worker.clients.matchAll = async (options?: object) => {
      const windows = await matchAll(options);
      scope.looked++;
      return windows;
    };
    scope.registration.showNotification = async (title: string, options?: NotificationOptions) => {
      scope.shown = [...scope.shown.filter((n) => n.tag !== options?.tag), { title, ...options } as Shown];
    };
  });
  return worker;
}

/** What the push service would bring: a message from Pagefellow, as the browser decrypted it (`Message` in messages.py). */
const push = (worker: Worker, message: object) =>
  worker.evaluate((data) => {
    self.dispatchEvent(Object.assign(new Event("push"), { data: { json: () => data }, waitUntil: () => {} }));
  }, message);

const looked = (worker: Worker) => worker.evaluate(() => (self as unknown as WorkerScope).looked);
const shown = (worker: Worker) => worker.evaluate(() => (self as unknown as WorkerScope).shown.map(({ title, body }) => ({ title, body })));

/** A tap on what's shown last. */
const tap = (worker: Worker) =>
  worker.evaluate(() => {
    const notification = { ...(self as unknown as WorkerScope).shown.at(-1), close: () => {} };
    self.dispatchEvent(Object.assign(new Event("notificationclick"), { notification, waitUntil: () => {} }));
  });

const message = (body: string) => ({ title: "Test home", body: `Agent: ${body}`, url: "/.inbox/t1/index", tag: "index#t1", always: false });

test("turned on in Settings, the device's subscription goes to Pagefellow; turned off, it's forgotten", async ({ page }) => {
  test.setTimeout(90_000);
  await standInBrowser(page);
  await installed(page);
  await page.getByRole("button", { name: "Settings" }).click();
  const toggle = page.getByRole("switch", { name: "Notifications on this device" });
  const status = page.getByRole("dialog").getByRole("status");
  await expect(status).toHaveText("Off");

  const added = page.waitForRequest((r) => r.url().endsWith("/api/notifications/devices") && r.method() === "PUT");
  await toggle.click();
  expect((await added).postDataJSON().endpoint).toBe(ENDPOINT);
  await expect(status).toHaveText("On");
  await expect(toggle).toBeChecked();

  // A test goes to the push service at once, which can't be reached here: Pagefellow says so.
  await page.getByRole("button", { name: "Send a test" }).click();
  await expect(page.getByText(/The browser's push service didn't take it/)).toBeVisible({ timeout: 20_000 });

  const forgotten = page.waitForRequest((r) => r.url().endsWith("/api/notifications/devices") && r.method() === "DELETE");
  await toggle.click();
  expect((await forgotten).postDataJSON()).toEqual({ endpoint: ENDPOINT });
  await expect(status).toHaveText("Off");
});

/** Opened from its icon on the home screen, not in a tab: the browser says it's shown `standalone`. */
async function asInstalledApp(page: Page) {
  await page.addInitScript(() => {
    const matchMedia = window.matchMedia.bind(window);
    window.matchMedia = (query: string) => {
      const list = matchMedia(query);
      return query === "(display-mode: standalone)" ? Object.defineProperty(list, "matches", { value: true }) : list;
    };
  });
}

test("the installed app offers notifications once; a tab in the browser doesn't", async ({ page }) => {
  test.setTimeout(90_000);
  await standInBrowser(page);
  await page.clock.install(); // the offer comes some seconds in: on the page's clock, which the test moves
  await installed(page); // a tab
  const offer = page.getByText("Get a notification when an agent answers?");
  await page.clock.runFor(10_000); // far past when it would ask
  await settled(page);
  await expect(offer).toHaveCount(0);

  await asInstalledApp(page);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible(); // the app has started: the offer is on its way
  await page.clock.runFor(3_000);
  await expect(offer).toBeVisible();
  const added = page.waitForRequest((r) => r.url().endsWith("/api/notifications/devices") && r.method() === "PUT");
  await page.getByRole("button", { name: "Turn on" }).click();
  expect((await added).postDataJSON().endpoint).toBe(ENDPOINT);
  await expect(page.getByText("Notifications are on for this device.")).toBeVisible();

  // Asked once: not again, also with them off again.
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("switch", { name: "Notifications on this device" }).click();
  await expect(page.getByRole("dialog").getByRole("status")).toHaveText("Off");
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await page.clock.runFor(10_000);
  await settled(page);
  await expect(offer).toHaveCount(0);
});

test("a message shows while the app is out of sight, not while it's on screen; a tap on one opens its thread", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await installed(page);
  const worker = await serviceWorker(context);

  await push(worker, message("Seen already"));
  await expect.poll(() => looked(worker)).toBe(1); // it has looked, and seen the app on screen …
  expect(await shown(worker)).toEqual([]); // … and showed nothing: the app's inbox shows it

  await page.close();
  await push(worker, message("While you were away"));
  await expect.poll(() => shown(worker)).toEqual([{ title: "Test home", body: "Agent: While you were away" }]);
  // With the app's own pictures: for one that isn't there, Chrome on Android shows a bell.
  const pictures = await worker.evaluate(() => (self as unknown as WorkerScope).shown.map(({ icon, badge }) => [icon, badge]));
  expect(pictures).toEqual([["/icon.png", "/badge.png"]]);
  for (const picture of pictures.flat()) {
    const answer = await context.request.get(picture!);
    expect(answer.headers()["content-type"], picture).toBe("image/png"); // (an address with nothing there gets the app)
  }
  await push(worker, message("And more")); // the same thread: it takes the first one's place
  await expect.poll(() => shown(worker)).toEqual([{ title: "Test home", body: "Agent: And more" }]);

  // A tap opens the thread, in the app that's open.
  const back = await context.newPage();
  await back.goto("/notes/math");
  await expect(back.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await tap(worker);
  await expect(back).toHaveURL(/\/\.inbox\/t1\/?$/);
});

test("as the app comes on screen, what was shown goes: the inbox has it", async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    const cleared: string[] = [];
    Object.assign(window, { cleared }); // (not `closed`: windows have one of their own)
    ServiceWorkerRegistration.prototype.getNotifications = async () => [{ close: () => cleared.push("one") } as unknown as Notification];
  });
  await installed(page);
  await expect.poll(() => page.evaluate(() => (window as unknown as { cleared: string[] }).cleared.length)).toBeGreaterThan(0);
});

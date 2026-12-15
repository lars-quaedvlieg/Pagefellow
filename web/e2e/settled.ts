import type { Page } from "@playwright/test";

/**
 * Once the page has handled what was just done to it: two frames have been drawn since, so every event handler and
 * the React update they asked for have run. For "nothing happened" checks, in place of a wait of a fixed time.
 * Frames are on the page's clock: after `page.clock.pauseAt` none is drawn, so this never ends until the clock moves.
 */
export const settled = (page: Page) =>
  page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

import { expect, type Locator } from "@playwright/test";

/**
 * Clicks a button that shows only while the pointer is on `target` (a row's, a tree item's or a figure's buttons).
 * What's around may still move under the pointer (rows coming in above, a figure drawn late), which hides the
 * button again: so `target` is hovered again until the click gets through.
 */
export const clickOnHover = (target: Locator, button: Locator) =>
  expect(async () => {
    await target.hover({ timeout: 2_000 });
    await button.click({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });

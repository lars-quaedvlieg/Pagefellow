/**
 * Drags with the mouse in small steps, as a person would (the tree waits for a few pixels of
 * movement). `at` is how far down the target to let go: its middle goes into a folder, its edges
 * put the item before or after. `meanwhile` happens once the drag has begun, before it reaches the target.
 */
export async function drag(
  page: import("@playwright/test").Page,
  from: import("@playwright/test").Locator,
  to: import("@playwright/test").Locator,
  at = 0.5,
  meanwhile?: () => Promise<void>,
) {
  await from.scrollIntoViewIfNeeded();
  const a = (await from.boundingBox())!;
  await page.mouse.move(a.x + 20, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 30, a.y + a.height / 2, { steps: 3 });
  await meanwhile?.();
  // To where the target is, until it's still there once the pointer is: other tests' pages and visits move the rows.
  let y = NaN;
  for (let steps = 10; ; steps = 2) {
    const b = (await to.boundingBox())!;
    await page.mouse.move(b.x + 40, b.y + b.height * at, { steps });
    if (b.y === y) break;
    y = b.y;
  }
  await page.mouse.up();
}

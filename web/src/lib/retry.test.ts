import { expect, test } from "vitest";
import { retryDelay } from "./retry";

test("retrying waits 1 s, then twice as long each time, up to the most given", () => {
  expect([0, 1, 2, 3, 4, 5, 10].map((failed) => retryDelay(failed, 30_000))).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
});

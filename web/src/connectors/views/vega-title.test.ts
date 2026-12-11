import { expect, test } from "vitest";
import { vegaTitle } from "./vega-title";

test("a chart is named by its title, however Vega-Lite gives it, else its description", () => {
  expect(vegaTitle({ title: "Load" })).toBe("Load");
  expect(vegaTitle({ title: ["Load", "last hour"] })).toBe("Load last hour");
  expect(vegaTitle({ title: { text: "Load", fontSize: 14 } })).toBe("Load"); // was "[object Object]"
  expect(vegaTitle({ title: { text: ["Load", "today"] } })).toBe("Load today");
  expect(vegaTitle({ description: "CPU load" })).toBe("CPU load");
  expect(vegaTitle({ mark: "bar" })).toBe("Chart");
});

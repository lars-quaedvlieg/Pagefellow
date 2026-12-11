import { describe, expect, test } from "vitest";
import { latestOf, rowsOf, timeFormat, yAxis, type ChartData } from "./chart-data";

const chart = (x: ChartData["x"], ...values: (number | null)[][]): ChartData => ({
  kind: "chart",
  type: "line",
  title: null,
  x,
  x_label: null,
  series: values.map((v, i) => ({ name: `series ${i}`, values: v })),
  unit: null,
  y_min: null,
  y_max: null,
});

describe("chart data", () => {
  test("a row per point, series by position", () => {
    expect(rowsOf(chart([1, 2], [0.9, 0.7], [null, 0.5]))).toEqual([
      { x: 1, s0: 0.9, s1: null },
      { x: 2, s0: 0.7, s1: 0.5 },
    ]);
  });

  test("times become milliseconds", () => {
    expect(rowsOf(chart(["2026-10-03T10:00:00Z"], [1]))[0].x).toBe(Date.UTC(2026, 9, 3, 10));
  });

  test("the latest value skips gaps at the end", () => {
    expect(latestOf({ name: "a", values: [1, 2, null] })).toBe(2);
    expect(latestOf({ name: "a", values: [null] })).toBeNull();
  });

  test("time labels get finer as the chart spans less", () => {
    expect(timeFormat(60_000)).toHaveProperty("second");
    expect(timeFormat(3_600_000)).not.toHaveProperty("second");
    expect(timeFormat(10 * 86_400_000)).toHaveProperty("day");
  });

  test("the y axis ends and ticks on round numbers", () => {
    expect(yAxis(chart([1, 2, 3], [50.1, 51.4, 52.7]))).toEqual({ domain: [50, 53], ticks: [50, 50.5, 51, 51.5, 52, 52.5, 53] });
  });

  test("fixed ends stay; bars start at zero; a flat line gets room", () => {
    expect(yAxis({ ...chart([1, 2], [12, 40]), y_min: 0, y_max: 100 })).toEqual({ domain: [0, 100], ticks: [0, 20, 40, 60, 80, 100] });
    expect(yAxis({ ...chart([1, 2], [5, 7]), type: "bar" })?.domain).toEqual([0, 7]);
    expect(yAxis(chart([1, 2], [3, 3]))?.domain).toEqual([2, 4]);
    expect(yAxis(chart([1], [null]))).toBeNull();
  });
});

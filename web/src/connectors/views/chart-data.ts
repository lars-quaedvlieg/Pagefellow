import { scaleLinear } from "d3-scale";
import type { Schemas } from "@/api";

export type ChartData = Schemas["Chart"];

/** At most this many series get a colour of their own; the rest are in the table only. */
export const MAX_SERIES = 8;

/** A row per point: `x` (a number, or a time in ms), then each series' value by key (`s0`, `s1`, …). */
export type Row = { x: number } & Record<string, number | null>;

/** Series keys are positions: names come from files and programs, and aren't safe as CSS names. */
export const seriesKey = (index: number) => `s${index}`;

export const isTimeAxis = (chart: ChartData) => typeof chart.x[0] === "string";

export function rowsOf(chart: ChartData): Row[] {
  const time = isTimeAxis(chart);
  return chart.x.map((x, i) => {
    const row: Row = { x: time ? Date.parse(x as string) : (x as number) };
    chart.series.forEach((series, s) => (row[seriesKey(s)] = series.values[i] ?? null));
    return row;
  });
}

/** Each series' newest value (the last one that isn't a gap), or null. */
export function latestOf(series: ChartData["series"][number]): number | null {
  for (let i = series.values.length - 1; i >= 0; i--) if (series.values[i] !== null) return series.values[i];
  return null;
}

/** How to show a time on the axis: finer as the chart spans less. */
export function timeFormat(spanMs: number): Intl.DateTimeFormatOptions {
  if (spanMs < 5 * 60_000) return { hour: "2-digit", minute: "2-digit", second: "2-digit" };
  if (spanMs < 2 * 86_400_000) return { hour: "2-digit", minute: "2-digit" };
  return { month: "short", day: "numeric" };
}

/**
 * The y axis: the data's range (or the chart's fixed ends), widened to round numbers, with round
 * ticks between. Bars start at zero. Null when there's nothing to scale yet.
 */
export function yAxis(chart: ChartData, count = 5): { domain: [number, number]; ticks: number[] } | null {
  let low = chart.y_min ?? Infinity;
  let high = chart.y_max ?? -Infinity;
  for (const series of chart.series.slice(0, MAX_SERIES))
    for (const value of series.values) {
      if (value === null) continue;
      if (chart.y_min === null) low = Math.min(low, value);
      if (chart.y_max === null) high = Math.max(high, value);
    }
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
  if (chart.type === "bar") low = Math.min(low, 0);
  if (low === high) [low, high] = [low - 1, high + 1]; // a flat line, with room around it
  const scale = scaleLinear().domain([low, high]).nice(count);
  const [niceLow, niceHigh] = scale.domain();
  const domain: [number, number] = [chart.y_min ?? niceLow, chart.y_max ?? niceHigh];
  return { domain, ticks: scale.domain(domain).ticks(count) };
}

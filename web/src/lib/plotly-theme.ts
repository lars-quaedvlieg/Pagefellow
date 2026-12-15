import type { Layout, Template } from "plotly.js-dist-min";
import type { ChartTokens } from "./chart-tokens";
import { figureTitle } from "@/files/figures";

/**
 * Plotly figures in Pagefellow's look (`PlotlyFigure` draws them). A figure as plotly.py saves it
 * brings Plotly's own template, and Plotly Express writes the template's colours into every trace,
 * so the figure's template is replaced by Pagefellow's, and Plotly's default palettes are swapped for
 * Pagefellow's wherever they appear. Colours anyone picked on purpose stay.
 */

/** A figure as `fig.write_json` saves it (or a connector's `Plotly` view holds it). */
export interface FigureJson {
  data: unknown[];
  layout?: Record<string, unknown>;
  frames?: unknown[];
}

// Plotly's default series colours: plotly.py's template ("plotly"), and plotly.js's own (D3's), each in order.
const DEFAULT_PALETTES = [
  ["#636efa", "#ef553b", "#00cc96", "#ab63fa", "#ffa15a", "#19d3f3", "#ff6692", "#b6e880", "#ff97ff", "#fecb52"],
  ["#1f77b4", "#ff7f0e", "#2ca02c", "#d62728", "#9467bd", "#8c564b", "#e377c2", "#7f7f7f", "#bcbd22", "#17becf"],
];

// plotly.py's default continuous scales (Plasma; its diverging one, PiYG), as their colours.
const DEFAULT_SEQUENTIAL = ["#0d0887", "#46039f", "#7201a8", "#9c179e", "#bd3786", "#d8576b", "#ed7953", "#fb9f3a", "#fdca26", "#f0f921"];
const DEFAULT_DIVERGING = [
  "#8e0152",
  "#c51b7d",
  "#de77ae",
  "#f1b6da",
  "#fde0ef",
  "#f7f7f7",
  "#e6f5d0",
  "#b8e186",
  "#7fbc41",
  "#4d9221",
  "#276419",
];

// The dataviz guide's blue ramp (steps 100 → 700), for magnitude: light where it's near nothing.
const BLUE_RAMP = [
  "#cde2fb",
  "#b7d3f6",
  "#9ec5f4",
  "#86b6ef",
  "#6da7ec",
  "#5598e7",
  "#3987e5",
  "#2a78d6",
  "#256abf",
  "#1c5cab",
  "#184f95",
  "#104281",
  "#0d366b",
];

type ColorScale = [number, string][];
const evenly = (colors: string[]): ColorScale => colors.map((color, i) => [i / (colors.length - 1), color]);

/** Magnitude: one hue, from the surface's side (near nothing) to strong. On dark, dark is "nothing". */
export const sequentialScale = (dark: boolean): ColorScale => evenly(dark ? [...BLUE_RAMP].reverse() : BLUE_RAMP);

/** Polarity: blue and red arms at equal lightness steps, through the guide's neutral grey. */
export const divergingScale = (dark: boolean): ColorScale =>
  evenly(dark ? ["#9ec5f4", "#3987e5", "#383835", "#d75853", "#f1aea8"] : ["#104281", "#3987e5", "#f0efec", "#d75853", "#762221"]);

const TRANSPARENT = "rgba(0,0,0,0)";

/** Pagefellow's Plotly template: its tokens on every kind of chart, light or dark. */
function hubTemplate(t: ChartTokens): Template {
  const axis = {
    gridcolor: t.rule,
    linecolor: t.rule,
    zerolinecolor: t.rule,
    tickcolor: t.rule,
    ticks: "",
    automargin: true,
    title: { standoff: 12 },
  };
  const sceneAxis = { gridcolor: t.rule, linecolor: t.rule, zerolinecolor: t.rule, ticks: "", showbackground: false };
  const polarAxis = { gridcolor: t.rule, linecolor: t.rule, ticks: "" };
  const colorbar = { outlinewidth: 0, ticks: "" };
  const sequential = sequentialScale(t.dark);
  const gaps = { line: { color: t.surface } }; // slices and segments keep a gap in the colour they sit on
  const layout = {
    font: { family: t.font, color: t.muted },
    title: { font: { color: t.ink, size: 14, weight: 500 }, x: 0.02, xanchor: "left" },
    colorway: t.series,
    paper_bgcolor: TRANSPARENT,
    plot_bgcolor: TRANSPARENT,
    hovermode: "closest",
    hoverlabel: { bgcolor: t.popover, bordercolor: t.rule, font: { family: t.font, color: t.popoverInk }, align: "left" },
    legend: { bgcolor: TRANSPARENT },
    modebar: { bgcolor: TRANSPARENT, color: t.muted, activecolor: t.ink },
    xaxis: axis,
    yaxis: axis,
    scene: { xaxis: sceneAxis, yaxis: sceneAxis, zaxis: sceneAxis },
    polar: { bgcolor: TRANSPARENT, angularaxis: polarAxis, radialaxis: polarAxis },
    ternary: { bgcolor: TRANSPARENT, aaxis: polarAxis, baxis: polarAxis, caxis: polarAxis },
    geo: {
      bgcolor: TRANSPARENT,
      showland: true,
      landcolor: t.wash,
      showlakes: true,
      lakecolor: TRANSPARENT,
      countrycolor: t.rule,
      subunitcolor: t.rule,
      coastlinecolor: t.rule,
      framecolor: t.rule,
    },
    map: { style: t.dark ? "carto-darkmatter" : "carto-positron" },
    colorscale: { sequential, sequentialminus: sequential, diverging: divergingScale(t.dark) },
    coloraxis: { colorbar },
    annotationdefaults: { arrowcolor: t.muted, arrowhead: 0, arrowwidth: 1 },
    shapedefaults: { line: { color: t.muted } },
    updatemenudefaults: { bgcolor: t.wash, bordercolor: t.rule, font: { color: t.ink } },
    sliderdefaults: { bgcolor: t.wash, bordercolor: t.rule, activebgcolor: t.muted, tickcolor: t.rule, font: { color: t.muted } },
  };
  const scaled = { colorscale: sequential, colorbar };
  const carpetAxis = { gridcolor: t.rule, linecolor: t.rule, minorgridcolor: t.rule, startlinecolor: t.muted, endlinecolor: t.muted };
  const data = {
    bar: [{ marker: { line: { color: t.surface, width: 0.5 } }, error_x: { color: t.muted }, error_y: { color: t.muted } }],
    barpolar: [{ marker: { line: { color: t.surface, width: 0.5 } } }],
    pie: [{ marker: gaps, automargin: true }],
    sunburst: [{ marker: gaps }],
    treemap: [{ marker: gaps }],
    icicle: [{ marker: gaps }],
    funnelarea: [{ marker: gaps }],
    sankey: [{ node: { line: { color: t.surface, width: 0.5 } }, link: { color: t.rule } }],
    table: [
      {
        header: { fill: { color: t.wash }, line: { color: t.rule }, font: { color: t.ink } },
        cells: { fill: { color: TRANSPARENT }, line: { color: t.rule }, font: { color: t.ink } },
      },
    ],
    choropleth: [{ marker: { line: { color: t.surface, width: 0.5 } }, colorbar }],
    heatmap: [scaled],
    contour: [scaled],
    histogram2d: [scaled],
    histogram2dcontour: [scaled],
    surface: [scaled],
    carpet: [{ aaxis: carpetAxis, baxis: carpetAxis }],
  };
  return { layout, data } as unknown as Template;
}

/** `value` with Plotly's default colours (anywhere in it) as Pagefellow's: series by position, scales by kind. */
function recolor(value: unknown, swaps: Map<string, string>, t: ChartTokens): unknown {
  if (typeof value === "string") return swaps.get(value.toLowerCase()) ?? value;
  if (Array.isArray(value)) {
    const scale = scaleOf(value);
    if (scale && same(scale, DEFAULT_SEQUENTIAL)) return sequentialScale(t.dark);
    if (scale && same(scale, DEFAULT_DIVERGING)) return divergingScale(t.dark);
    return value.some((item) => typeof item === "string" || (item !== null && typeof item === "object"))
      ? value.map((item) => recolor(item, swaps, t))
      : value; // numbers: nothing to swap
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, recolor(item, swaps, t)]));
  }
  return value;
}

/** A colour scale's colours (`[[0, "#…"], …, [1, "#…"]]`), or null if `value` isn't one. */
function scaleOf(value: unknown[]): string[] | null {
  const pairs = value.every(
    (stop) => Array.isArray(stop) && stop.length === 2 && typeof stop[0] === "number" && typeof stop[1] === "string",
  );
  return pairs && value.length > 1 ? (value as [number, string][]).map(([, color]) => color.toLowerCase()) : null;
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((color, i) => color === b[i]);

/**
 * The figure ready to draw in Pagefellow: its template replaced by Pagefellow's, Plotly's default
 * colours by Pagefellow's (a 9th or 10th default colour stays: Pagefellow has eight), and its size left
 * to the box it's drawn in (`PlotlyFigure` sizes that from the page, or `layout.height`).
 */
export function hubFigure(figure: FigureJson, t: ChartTokens): { data: unknown[]; layout: Partial<Layout>; frames?: unknown[] } {
  const swaps = new Map<string, string>();
  for (const palette of DEFAULT_PALETTES) palette.slice(0, t.series.length).forEach((color, i) => swaps.set(color, t.series[i]));
  const { template, width, height, ...layout } = figure.layout ?? {};
  const own = recolor(layout, swaps, t) as Partial<Layout>;
  // Plotly leaves 80–100 px around the plot; axes, legends and colour bars make room for themselves (automargin).
  const margin = { t: figureTitle({ data: [], layout }) ? 56 : 32, r: 16, b: 16, l: 16, ...own.margin };
  return {
    data: recolor(figure.data, swaps, t) as unknown[],
    layout: { ...own, margin, template: hubTemplate(t), autosize: true },
    ...(figure.frames ? { frames: recolor(figure.frames, swaps, t) as unknown[] } : {}),
  };
}

/** How tall a figure is drawn when the page doesn't say: its own `layout.height`, else Plotly's default. */
export function figureHeight(figure: FigureJson): number {
  const height = figure.layout?.height;
  return typeof height === "number" && height > 0 ? height : 450;
}

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { ChartTokens } from "./chart-tokens";
import { figureKind, figureTitle, isFigureSrc, isFileSrc } from "@/files/figures";
import { divergingScale, figureHeight, hubFigure, sequentialScale, type FigureJson } from "./plotly-theme";

// Figures as plotly.py 7 writes them (testdata/figures: Plotly Express and graph_objects).
const fixture = (name: string): FigureJson =>
  JSON.parse(readFileSync(new URL(`../../../testdata/figures/${name}.plotly.json`, import.meta.url), "utf8"));

const SERIES = ["#s1", "#s2", "#s3", "#s4", "#s5", "#s6", "#s7", "#s8"];
const tokens = (dark = false): ChartTokens => ({
  ink: "ink",
  muted: "muted",
  rule: "rule",
  wash: "wash",
  surface: "surface",
  popover: "popover",
  popoverInk: "popover-ink",
  font: "Geist",
  series: SERIES,
  dark,
});

type Trace = { marker?: { color?: unknown }; y?: unknown };

describe("a figure in Pagefellow's look", () => {
  test("Plotly's template gives way to Pagefellow's: its colours, fonts, a transparent background", () => {
    const { layout } = hubFigure(fixture("bar"), tokens());
    const template = layout.template as { layout: Record<string, unknown> };
    expect(template.layout.colorway).toEqual(SERIES);
    expect(template.layout.paper_bgcolor).toBe("rgba(0,0,0,0)");
    expect(template.layout.font).toEqual({ family: "Geist", color: "muted" });
    expect(JSON.stringify(template)).not.toContain("#636efa"); // nothing of Plotly's own template is left
    expect(layout.title).toEqual({ text: "Firms by sector" }); // the figure's own settings stay
  });

  test("Plotly Express's default colours, written into each trace, become Pagefellow's series in order", () => {
    const traces = hubFigure(fixture("bar"), tokens()).data as Trace[];
    expect(traces.map((trace) => trace.marker?.color)).toEqual(["#s1", "#s2"]);
  });

  test("colours picked on purpose stay; a 9th default stays Plotly's (Pagefellow has eight)", () => {
    const figure: FigureJson = {
      data: [
        { type: "bar", marker: { color: "#123456" } },
        { type: "scatter", line: { color: "#FECB52" } }, // Plotly's 10th
        { type: "scatter", line: { color: "#D62728" } }, // D3's 4th (plotly.js's own default)
      ],
    };
    const traces = hubFigure(figure, tokens()).data as { marker?: { color: string }; line?: { color: string } }[];
    expect(traces[0].marker?.color).toBe("#123456");
    expect(traces[1].line?.color).toBe("#FECB52");
    expect(traces[2].line?.color).toBe("#s4");
  });

  test("Plotly's default colour scales become Pagefellow's: sequential blue, diverging through grey", () => {
    const { layout } = hubFigure(fixture("heatmap"), tokens());
    expect((layout.coloraxis as { colorscale: unknown }).colorscale).toEqual(sequentialScale(false));
    const diverging = hubFigure(
      {
        data: [
          {
            type: "heatmap",
            colorscale: [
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
            ].map((c, i) => [i / 10, c]),
          },
        ],
      },
      tokens(true),
    );
    expect((diverging.data[0] as { colorscale: unknown }).colorscale).toEqual(divergingScale(true));
    const viridis = [
      [0, "#440154"],
      [1, "#fde725"],
    ]; // chosen: stays
    expect(
      (hubFigure({ data: [{ type: "heatmap", colorscale: viridis }] }, tokens()).data[0] as { colorscale: unknown }).colorscale,
    ).toEqual(viridis);
  });

  test("dark has its own steps: magnitude starts dark (where the surface is), the diverging middle is dark grey", () => {
    expect(sequentialScale(false)[0][1]).toBe("#cde2fb");
    expect(sequentialScale(true)[0][1]).toBe("#0d366b");
    expect(divergingScale(false)[2]).toEqual([0.5, "#f0efec"]);
    expect(divergingScale(true)[2]).toEqual([0.5, "#383835"]);
    const template = hubFigure({ data: [] }, tokens(true)).layout.template as { layout: { map: { style: string } } };
    expect(template.layout.map.style).toBe("carto-darkmatter");
  });

  test("its size is the page's: no width of its own; the height it asked for sizes its box instead", () => {
    const figure: FigureJson = { data: [], layout: { width: 1200, height: 300 } };
    const { layout } = hubFigure(figure, tokens());
    expect(layout.width).toBeUndefined();
    expect(layout.height).toBeUndefined();
    expect(layout.autosize).toBe(true);
    expect(figureHeight(figure)).toBe(300);
    expect(figureHeight(fixture("bar"))).toBe(450);
  });

  test("tight margins (room for a title only when it has one); its own margins win", () => {
    expect(hubFigure({ data: [] }, tokens()).layout.margin).toEqual({ t: 32, r: 16, b: 16, l: 16 });
    expect(hubFigure(fixture("bar"), tokens()).layout.margin?.t).toBe(56);
    expect(hubFigure({ data: [], layout: { margin: { l: 90 } } }, tokens()).layout.margin).toEqual({ t: 32, r: 16, b: 16, l: 90 });
  });

  test("packed arrays (plotly.py's numpy data) and animation frames come through", () => {
    const [trace] = hubFigure(fixture("scatter"), tokens()).data as Trace[];
    expect(trace.y).toEqual((fixture("scatter").data[0] as Trace).y); // {dtype, bdata}: plotly.js unpacks it
    const animated: FigureJson = {
      data: [{ type: "bar", marker: { color: "#636efa" } }],
      frames: [{ name: "2023", data: [{ marker: { color: "#636efa" } }] }],
    };
    expect(hubFigure(animated, tokens()).frames).toEqual([{ name: "2023", data: [{ marker: { color: "#s1" } }] }]);
  });

  test("the figure it came from is left as it was (pages share one copy)", () => {
    const figure = fixture("bar");
    const before = JSON.stringify(figure);
    hubFigure(figure, tokens());
    expect(JSON.stringify(figure)).toBe(before);
  });
});

describe("figures in pages", () => {
  test("a link to a .plotly.json file is a figure", () => {
    expect(isFigureSrc("/.files/firms-0c1d2e3f.plotly.json")).toBe(true);
    expect(isFigureSrc("/.files/firms-0c1d2e3f.PLOTLY.JSON?x=1")).toBe(true);
    expect(isFigureSrc("/.files/chart-0c1d2e3f.png")).toBe(false);
    expect(isFigureSrc("https://example.com/data.json")).toBe(false);
  });

  test("a link to one of Pagefellow's .html files is an explainer; another site's page isn't", () => {
    expect(figureKind("/.files/fourier-0c1d2e3f.html")).toBe("explainer");
    expect(figureKind("/.files/fourier-0c1d2e3f.HTML#light")).toBe("explainer");
    expect(figureKind("/.files/firms-0c1d2e3f.plotly.json")).toBe("plotly");
    // Another site's is a picture link, as Markdown means it (and draws nothing): the app fetches figures only from Pagefellow.
    expect(figureKind("https://example.com/firms.plotly.json")).toBeNull();
    expect(figureKind("//example.com/firms.plotly.json")).toBeNull();
    expect(figureKind("https://example.com/fourier.html")).toBeNull();
    expect(figureKind("/notes/fourier.html")).toBeNull();
    expect(figureKind("/.files/chart-0c1d2e3f.png")).toBeNull();
  });

  test("any other file in Pagefellow shows as what it is: a PDF, a video, a sound, or a file (text, or to download)", () => {
    const kinds = ["report.pdf", "talk.MP4", "clip.mov", "talk.webm", "memo.m4a", "song.mp3", "a.wav", "a.ogg", "a.flac"];
    const shown = ["pdf", "video", "video", "video", "audio", "audio", "audio", "audio", "audio"];
    expect(kinds.map((name) => figureKind(`/.files/${name.replace(".", "-0c1d2e3f.")}`))).toEqual(shown);
    for (const name of ["data-0c1d2e3f.json", "main-0c1d2e3f.py", "budget-0c1d2e3f.xlsx", "photo-0c1d2e3f.heic", "x-0c1d2e3f.bin"])
      expect(figureKind(`/.files/${name}`)).toBe("file");
    expect(figureKind("/.recordings/0c1d2e3f0c1d2e3f.ogg")).toBe("audio"); // one made in Pagefellow
    expect(figureKind("https://example.com/.recordings/0c1d2e3f0c1d2e3f.ogg")).toBeNull();
    expect(figureKind("https://example.com/paper.pdf")).toBeNull(); // another site's: as Markdown means, a picture
    expect([isFileSrc("/.files/r-0c1d2e3f.pdf"), isFileSrc("/.files/f-0c1d2e3f.plotly.json"), isFileSrc("/.files/c-0c1d2e3f.png")]).toEqual(
      [true, false, false],
    );
  });

  test("a figure's title, as text", () => {
    expect(figureTitle(fixture("bar"))).toBe("Firms by sector");
    expect(figureTitle({ data: [], layout: { title: "<b>Bold</b> claim" } })).toBe("Bold claim");
    expect(figureTitle({ data: [] })).toBeNull();
  });
});

/**
 * Pagefellow's look for charts that a library draws (Vega, Plotly), from the theme's CSS tokens. Read
 * them again when the theme changes: light and dark have their own.
 */
export interface ChartTokens {
  ink: string; // titles
  muted: string; // axis labels, legends, ticks
  rule: string; // grid and axis lines
  wash: string; // a quiet fill (land on a map, a table's header)
  surface: string; // what the chart sits on: the gap between slices and stacked bars
  popover: string; // hover labels
  popoverInk: string;
  font: string;
  series: string[]; // the eight series colours, in their fixed order
  dark: boolean;
}

/** A CSS colour (the tokens are oklch, which chart libraries can't read) as rgba, by painting it. */
export function rgba(color: string): string {
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
  return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}

const SEE_THROUGH = /^(transparent|rgba\(.*,\s*0\))$/;

/** The background `element` shows: its own or the nearest one behind it. */
function surfaceOf(element: HTMLElement): string {
  for (let at: HTMLElement | null = element; at; at = at.parentElement) {
    const color = getComputedStyle(at).backgroundColor;
    if (color && !SEE_THROUGH.test(color)) return rgba(color);
  }
  return rgba(getComputedStyle(document.body).getPropertyValue("--background").trim() || "white");
}

export function chartTokens(element: HTMLElement): ChartTokens {
  const css = getComputedStyle(element);
  const token = (name: string) => rgba(css.getPropertyValue(name).trim());
  return {
    ink: token("--foreground"),
    muted: token("--muted-foreground"),
    rule: token("--border"),
    wash: token("--muted"),
    surface: surfaceOf(element),
    popover: token("--popover"),
    popoverInk: token("--popover-foreground"),
    font: css.getPropertyValue("--font-sans").trim() || "sans-serif",
    series: Array.from({ length: 8 }, (_, i) => css.getPropertyValue(`--series-${i + 1}`).trim()),
    dark: document.documentElement.classList.contains("dark"),
  };
}

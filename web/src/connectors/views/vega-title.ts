/**
 * A Vega-Lite chart's name, to label it: its title (a string, lines, or `{ text }` with the title's
 * look), else its description, else "Chart".
 */
export function vegaTitle(spec: Record<string, unknown>): string {
  const title =
    spec.title && typeof spec.title === "object" && !Array.isArray(spec.title) ? (spec.title as { text?: unknown }).text : spec.title;
  const text = Array.isArray(title) ? title.filter((line) => typeof line === "string").join(" ") : typeof title === "string" ? title : "";
  return text || (typeof spec.description === "string" ? spec.description : "") || "Chart";
}

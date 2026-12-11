import type { Macros } from "@/editor/math";

/** A fenced block (```lang … ```) that the page shows as a view: code, a diagram, a connector. */
export interface Block {
  lang: string; // first word of the info string; "" for a plain fence
  info: string; // the whole info string, e.g. `python title=main.py`
  source: string; // the text inside the fence
  number?: number; // an ```algorithm with a \caption: its number on the page, counted as LaTeX does
  macros?: Macros; // the page's \gdef macros, for a view that draws math (an algorithm)
}

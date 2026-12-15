import type { Schemas } from "@/api";

/**
 * Where a comment sits in a page's text: the text, some context around it, and where it was (a
 * hint). The same as Pagefellow's `comments/anchors.py` — both run the cases in `testdata/anchors.json`.
 */
export type Anchor = Schemas["Anchor"];

const CONTEXT = 32; // characters of context kept on each side

export function anchorAt(text: string, from: number, to: number): Anchor {
  return {
    quote: text.slice(from, to),
    prefix: text.slice(Math.max(0, from - CONTEXT), from),
    suffix: text.slice(to, to + CONTEXT),
    start: from,
  };
}

/** Where the anchor's text is in `text`: the occurrence whose context fits best (nearest the hint on a tie). */
export function resolve(anchor: Anchor, text: string): [number, number] | null {
  if (!anchor.quote) return null;
  let best: [number, number] | null = null;
  let bestFit = -1;
  let bestDistance = 0;
  for (let at = text.indexOf(anchor.quote); at !== -1; at = text.indexOf(anchor.quote, at + 1)) {
    const fit = fitAt(anchor, text, at);
    const distance = Math.abs(at - anchor.start);
    if (fit > bestFit || (fit === bestFit && distance < bestDistance)) {
      best = [at, at + anchor.quote.length];
      bestFit = fit;
      bestDistance = distance;
    }
  }
  return best;
}

/** How many characters of context around `at` match the anchor's. */
function fitAt(anchor: Anchor, text: string, at: number): number {
  let fit = 0;
  for (let i = 1; i <= anchor.prefix.length && text[at - i] === anchor.prefix[anchor.prefix.length - i]; i++) fit++;
  const after = at + anchor.quote.length;
  for (let i = 0; i < anchor.suffix.length && text[after + i] === anchor.suffix[i]; i++) fit++;
  return fit;
}

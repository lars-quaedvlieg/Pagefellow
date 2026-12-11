import type { Tree } from "@lezer/common";
import katex from "katex";
import { fenceContent, fenceLanguage, mathTex, type Source } from "./markdown";

export type Macros = Readonly<Record<string, string>>;

/** TeX into `element`, with the page's macros. A mistake shows as red TeX instead of throwing. */
export function renderMath(element: HTMLElement, tex: string, display: boolean, macros: Macros) {
  // A copy: one formula's `\gdef` mustn't leak into the next through the shared object.
  katex.render(tex, element, { displayMode: display, throwOnError: false, macros: { ...macros } });
}

/** A macro: its name (`\Var`), how many arguments it takes, and what it stands for. */
export interface Macro {
  name: string;
  args: number;
  definition: string;
}

/** The macros as a list. KaTeX keeps a `\gdef`'s definition as tokens, last first: they're put back into TeX. */
export function macroList(macros: Macros): Macro[] {
  return Object.entries(macros as Record<string, unknown>).flatMap(([name, value]) => {
    if (!/^\\[a-zA-Z]+$/.test(name)) return [];
    if (typeof value === "string")
      return [{ name, args: Math.max(0, ...[...value.matchAll(/#(\d)/g)].map((m) => Number(m[1]))), definition: value }];
    const { tokens, numArgs } = (value ?? {}) as { tokens?: { text: string }[]; numArgs?: number };
    if (!tokens) return [];
    const texts = tokens.map((token) => token.text).reverse();
    // A control word runs into a letter after it: `\alpha x`, not `\alphax`.
    const definition = texts
      .map((text, i) => (/^\\[a-zA-Z]+$/.test(text) && /^[a-zA-Z]/.test(texts[i + 1] ?? "") ? `${text} ` : text))
      .join("");
    return [{ name, args: numArgs ?? 0, definition }];
  });
}

const DEFINES = /\\(gdef|xdef|global)\b/;

export interface PageMacros {
  macros: Macros;
  key: string; // the defining formulas: while they're unchanged, `macros` stays the same object
}

/**
 * Macros the page defines with `\gdef` in any formula, for every formula on it — as in LaTeX,
 * where the page is one document. Only recomputed when a defining formula changes.
 */
export function pageMacros(text: Source, tree: Tree, previous: PageMacros | null): PageMacros {
  const definitions: string[] = [];
  tree.iterate({
    enter(node) {
      let tex: string | null = null;
      if (node.name === "InlineMath" || node.name === "DisplayMath") tex = mathTex(text, node.node);
      else if (node.name === "FencedCode" && fenceLanguage(text, node.node) === "math") tex = fenceContent(text, node.node);
      if (tex && DEFINES.test(tex)) definitions.push(tex);
    },
  });
  const key = definitions.join("\n");
  if (previous?.key === key) return previous;
  const macros: Record<string, string> = {};
  for (const tex of definitions) katex.renderToString(tex, { macros, throwOnError: false }); // fills `macros`
  return { macros, key };
}

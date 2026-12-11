import { useShikiHighlighter } from "react-shiki";

// Both themes at once; `light-dark()` picks one from the page's color-scheme.
const THEMES = { light: "github-light", dark: "github-dark" };

/** `code` highlighted by Shiki (via react-shiki) as `lang`; plain until its language has loaded. Load it through `HighlightedCode`. */
export default function Highlighted({ code, lang }: { code: string; lang: string }) {
  const highlighted = useShikiHighlighter(code, lang, THEMES, {
    defaultColor: "light-dark()",
    engine: "javascript", // no WebAssembly needed
  });
  return highlighted ?? <pre>{code}</pre>;
}

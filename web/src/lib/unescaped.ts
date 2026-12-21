/** Markdown as it reads: without the backslash before a character that would mean something (`\[` is a bracket). */
export const unescaped = (markdown: string) => markdown.replace(/\\([!-/:-@[-`{-~])/g, "$1");

/** How Markdown text looks (Tailwind Typography, tuned): a page's, and anything shown like one (its references). */
export const PROSE =
  "prose prose-neutral max-w-none dark:prose-invert prose-a:underline-offset-4 prose-code:before:content-none prose-code:after:content-none prose-code:rounded prose-code:bg-muted prose-code:px-1.5 prose-code:py-0.5 prose-code:font-normal";

/** The page itself, and Markdown shown elsewhere like a page (the editor's own styles too). */
export const PAGE_TEXT = `page-editor ${PROSE}`;

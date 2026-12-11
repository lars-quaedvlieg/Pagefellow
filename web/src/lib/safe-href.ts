// Where a page's own address leads relative links, for telling what they are: only the scheme is read.
const RELATIVE_TO = "https://pagefellow.invalid/";
const ALLOWED = new Set(["http:", "https:", "mailto:"]);

/**
 * A link target that's safe to follow: web, mail, or a path in Pagefellow (relative links stay as they
 * are). Never `javascript:` and friends. Decided as the browser reads it — its URL parser drops tabs
 * and newlines anywhere and control characters before the scheme, so `java\tscript:` is `javascript:` —
 * by parsing it the same way. Anything that doesn't parse is no link.
 */
export function safeHref(url: string): string | null {
  const trimmed = url.trim();
  const href = trimmed.startsWith("www.") ? `https://${trimmed}` : trimmed;
  try {
    return ALLOWED.has(new URL(href, RELATIVE_TO).protocol) ? href : null;
  } catch {
    return null;
  }
}

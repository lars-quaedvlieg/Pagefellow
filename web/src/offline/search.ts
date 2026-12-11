import type { Page, SearchHit } from "@/api";

/**
 * Searching the pages this device keeps, as Pagefellow does (`Index.search`): pages whose text has the
 * query (ignoring case), with their matching lines; title matches first, then more matches.
 */
export function searchIn(pages: Page[], query: string, { perPage = 5, limit = 50 } = {}): SearchHit[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const hits: { hit: SearchHit; titled: boolean; count: number }[] = [];
  for (const page of pages) {
    const lines = page.content.split("\n");
    const matching = lines.flatMap((text, i) => (text.toLocaleLowerCase().includes(needle) ? [{ line: i + 1, text }] : []));
    const titled = page.title.toLocaleLowerCase().includes(needle);
    if (matching.length === 0 && !titled) continue;
    hits.push({
      hit: { path: page.path, title: page.title, icon: page.icon ?? null, matches: matching.slice(0, perPage) },
      titled,
      count: matching.length,
    });
  }
  hits.sort((a, b) => Number(b.titled) - Number(a.titled) || b.count - a.count || a.hit.path.localeCompare(b.hit.path));
  return hits.slice(0, limit).map(({ hit }) => hit);
}

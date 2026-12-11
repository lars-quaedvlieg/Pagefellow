import type { Source } from "@/api";
import { safeHref } from "@/lib/safe-href";

/**
 * How sources read: author–year, as in Pagefellow's pages and most ML papers. In the text,
 * "(Sokota et al., 2026)" or "Sokota et al. (2026)"; in a page's references, "Sokota, Vinitsky and
 * Farina (2026). Title. *Venue*". Written here rather than with a CSL processor (citeproc-js):
 * one style, Pagefellow's own, in a few lines, where citeproc would be ~1 MB for styles we don't use.
 */

/** How a source is named in the text: "Sokota et al." and "2026a" (a letter where two would read the same). */
export interface Label {
  names: string;
  year: string;
}

const family = (name: NonNullable<Source["author"]>[number]) => name.family ?? name.literal ?? "";

/** The names a citation gives: one, two, or the first "et al."; without authors, the venue or the title. */
function namesOf(source: Source): string {
  const names = (source.author ?? []).map(family).filter(Boolean);
  if (names.length === 0) return source["container-title"] ?? source.publisher ?? source.title;
  if (names.length === 1) return names[0];
  return names.length === 2 ? `${names[0]} and ${names[1]}` : `${names[0]} et al.`;
}

export const yearOf = (source: Source): number | null => source.issued?.["date-parts"]?.[0]?.[0] ?? null;

/** Each source's label, a letter after the year where two would read the same ("2023a", "2023b", by
 * title): over the whole library, so a source reads the same on every page. */
export function labelsOf(sources: Source[]): Map<string, Label> {
  const groups = new Map<string, Source[]>();
  for (const source of sources) {
    const same = `${namesOf(source)}\u0000${yearOf(source) ?? ""}`;
    groups.set(same, [...(groups.get(same) ?? []), source]);
  }
  const labels = new Map<string, Label>();
  for (const group of groups.values()) {
    group.sort((a, b) => a.title.localeCompare(b.title));
    group.forEach((source, i) => {
      const year = String(yearOf(source) ?? "n.d.");
      labels.set(source.id ?? "", {
        names: namesOf(source),
        year: group.length > 1 ? `${year}${String.fromCharCode(97 + (i % 26))}` : year,
      });
    });
  }
  return labels;
}

/** Where a source is: its DOI's address, else its own. */
function linkOf(source: Source): string | null {
  if (source.DOI) return `https://doi.org/${source.DOI}`;
  return source.URL ? safeHref(source.URL) : null; // anyone who adds a source writes it
}

/** One source of a citation in the text, ready to draw. */
export interface CitedPart {
  key: string;
  text: string; // "see Sokota et al., 2026, p. 3"
  href: string | null; // where a click takes you (none for a source that isn't there)
  title: string; // the whole reference, on hover
  known: boolean; // false: no source has this key
}

interface Item {
  key: string;
  prefix: string;
  suffix: string;
  suppressAuthor: boolean;
}

/** A bracketed citation's sources: "(see Sokota et al., 2026, p. 3; Perolat et al., 2022)" without the brackets. */
export function bracketedParts(items: Item[], library: { sources: Map<string, Source>; labels: Map<string, Label> }): CitedPart[] {
  return items.map((item) => {
    const source = library.sources.get(item.key);
    const label = library.labels.get(item.key);
    if (!source || !label) return { key: item.key, text: `@${item.key}`, href: null, title: missingTitle(item.key), known: false };
    const named = item.suppressAuthor ? label.year : `${label.names}, ${label.year}`;
    const text = [item.prefix, named].filter(Boolean).join(" ") + (item.suffix ? `, ${item.suffix}` : "");
    return { key: item.key, text, href: linkOf(source), title: referenceText(source, label), known: true };
  });
}

/** A citation in a sentence: "Sokota et al. (2026)". */
export const narrativeText = (label: Label) => `${label.names} (${label.year})`;

export const missingTitle = (key: string) => `No source has the key “${key}”: add it in Sources`;

/** A reference's parts, as a page's references list them. */
export interface Reference {
  authors: string; // "Sokota, Vinitsky and Farina"; "" without authors
  year: string;
  title: string;
  venue: string | null; // the journal, conference or site
  details: string | null; // "658(8134): 55–59"
  link: string | null;
  note: string | null; // shown after it: an evidence grade, what it's known for
}

const MOST_AUTHORS = 6; // more: the first three, "and others"

export function referenceOf(source: Source, label: Label): Reference {
  const names = (source.author ?? []).map(family).filter(Boolean);
  const listed = names.length > MOST_AUTHORS ? [...names.slice(0, 3), "others"] : names;
  const authors = listed.length > 1 ? `${listed.slice(0, -1).join(", ")} and ${listed.at(-1)}` : (listed[0] ?? "");
  const volume = source.volume ? `${source.volume}${source.issue ? `(${source.issue})` : ""}` : null;
  const details = [volume, source.page].filter(Boolean).join(": ") || null;
  return {
    authors,
    year: label.year,
    title: source.title,
    venue: source["container-title"] ?? source.publisher ?? null,
    details,
    link: linkOf(source),
    note: source.note ?? null,
  };
}

/** A reference as one line of text (a citation's hover, a copy). */
export function referenceText(source: Source, label: Label): string {
  const reference = referenceOf(source, label);
  const venue = [reference.venue, reference.details].filter(Boolean).join(", ");
  const title = reference.title.replace(/[.]$/, "");
  return [
    reference.authors ? `${reference.authors} (${reference.year}).` : `${title} (${reference.year}).`,
    reference.authors ? `${title}.` : "",
    venue ? `${venue}.` : "",
    reference.note ?? "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** References in the order author–year lists have: by names, then year, then title. */
export function byAuthor(a: { source: Source; label: Label }, b: { source: Source; label: Label }): number {
  const first = (s: Source) => referenceOf(s, { names: "", year: "" }).authors || s.title;
  return (
    first(a.source).localeCompare(first(b.source)) ||
    a.label.year.localeCompare(b.label.year) ||
    a.source.title.localeCompare(b.source.title)
  );
}

// ---- Names in a form: one a line, as people write them -----------------------------------------

const PARTICLES = new Set(["van", "von", "de", "der", "den", "da", "di", "du", "la", "le", "del", "della", "dos", "das", "ten", "ter"]);

/** A name as written — "Samuel Sokota", "Sokota, Samuel", "Bart de Vylder" — as CSL's parts (as `pagefellow.sources.name_of`). */
export function nameOf(written: string): { family: string; given?: string } {
  const name = written.trim().replace(/\s+/g, " ");
  if (name.includes(",")) {
    const [familyName, given] = name.split(/,(.*)/s).map((part) => part.trim());
    return given ? { family: familyName, given } : { family: familyName };
  }
  const words = name.split(" ");
  if (words.length === 1) return { family: words[0] };
  let at = words.length - 1;
  while (at > 1 && PARTICLES.has(words[at - 1].toLowerCase())) at--;
  return { family: words.slice(at).join(" "), given: words.slice(0, at).join(" ") };
}

/** A name as a form shows it: "Samuel Sokota" (an organisation's as it is). */
export const writtenName = (name: NonNullable<Source["author"]>[number]) =>
  name.literal ?? [name.given, name.family].filter(Boolean).join(" ");

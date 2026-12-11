import type { Source } from "@/api";
import { referenceOf, type Label } from "@/lib/citations";

/** A source as a page's references list it: "Sokota, Vinitsky and Farina (2026). [Title](link). *Nature*, 658: 55–59." */
export function Reference({ source, label }: { source: Source; label: Label }) {
  const reference = referenceOf(source, label);
  const title = reference.title.replace(/[.]$/, "");
  const venue = [reference.venue, reference.details].filter(Boolean);
  return (
    <>
      {reference.authors ? `${reference.authors} (${reference.year}). ` : ""}
      {reference.link ? (
        <a href={reference.link} target="_blank" rel="noreferrer">
          {title}
        </a>
      ) : (
        title
      )}
      {reference.authors ? ". " : ` (${reference.year}). `}
      {venue.length > 0 && (
        <>
          <em>{reference.venue ?? ""}</em>
          {reference.venue && reference.details ? ", " : ""}
          {reference.details}.
        </>
      )}
      {reference.note && <span className="text-muted-foreground"> {reference.note}</span>}
    </>
  );
}

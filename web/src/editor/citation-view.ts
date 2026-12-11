import { bracketedParts, missingTitle, narrativeText, type CitedPart, type Label } from "@/lib/citations";
import type { Source as CslSource } from "@/api";
import { citationItems } from "./citation-syntax";
import { setJump, type Jump } from "@/sources/jumps";
import type { Source } from "./markdown";
import { safeHref } from "@/lib/safe-href";

/** What drawing a citation needs of the library. */
export interface Cites {
  sources: Map<string, CslSource>;
  labels: Map<string, Label>;
}

/**
 * How a citation node reads: `[@a; see @b, p. 3]` as its sources' parts (the brackets drawn around
 * them), `@key` in a sentence as "Sokota et al. (2026)" — or null for a `@word` no source has
 * (it's text: `@agent`) and anything that isn't a citation after all.
 */
export function citedParts(
  node: { name: string; from: number; to: number },
  text: Source,
  library: Cites,
): { parts: CitedPart[]; narrative: boolean } | null {
  if (node.name === "Citation") {
    const items = citationItems(text(node.from + 1, node.to - 1));
    return items && { parts: bracketedParts(items, library), narrative: false };
  }
  if (node.name !== "NarrativeCitation") return null;
  const key = text(node.from + 1, node.to);
  const label = library.labels.get(key);
  if (!label) return null;
  const [part] = bracketedParts([{ key, prefix: "", suffix: "", suppressAuthor: false }], library);
  return { parts: [{ ...part, text: narrativeText(label), title: part.known ? part.title : missingTitle(key) }], narrative: true };
}

/** A citation's element: each source in it shows its whole reference on hover (what a click does: `onCitationClicks`). */
export function citationElement(parts: CitedPart[], narrative: boolean): HTMLElement {
  const element = document.createElement("span");
  element.className = "cm-citation";
  if (!narrative) element.append("(");
  parts.forEach((part, i) => {
    if (i > 0) element.append("; ");
    const span = element.appendChild(document.createElement("span"));
    span.textContent = part.text;
    span.title = part.title;
    span.className = part.known ? "cm-citation-source" : "cm-citation-missing";
    span.dataset.cite = part.key;
    if (part.href) span.dataset.source = part.href;
    span.setAttribute("role", "link");
  });
  if (!narrative) element.append(")");
  return element;
}

const DOUBLE_CLICK = 300; // ms a click waits to be the first of a double-click (as a table's does)

/**
 * What clicks on a citation do, as a paper's footnotes: a click jumps to the source in the page's
 * references (which offer the way back); the middle button or Ctrl/⌘ + click opens the source itself
 * in a new tab; a double-click edits the citation (`edit` shows its Markdown, where `editable` says it
 * can be, asked at the time: a phone's page turns editable without redrawing). A source the page's
 * references don't list (a comment's, say) opens instead.
 */
export function onCitationClicks(
  element: HTMLElement,
  editable: () => boolean,
  edit: () => void,
  // Where the citation is (from the window's top, px), found again later: the editor draws only what's on
  // screen, so the element clicked is gone once the page has scrolled away from it.
  locate: (() => () => number | null) | null = null,
) {
  const partOf = (event: MouseEvent) => (event.target instanceof Element ? event.target.closest<HTMLElement>("[data-cite]") : null);
  let pending: ReturnType<typeof setTimeout> | null = null;
  element.addEventListener("mousedown", (event) => {
    // No cursor put in the page, no middle-button paste or scrolling: the click is the citation's.
    if (event.button === 0 || event.button === 1) event.preventDefault();
  });
  element.addEventListener("click", (event) => {
    const part = partOf(event);
    if (!part || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation(); // not a table's click (which would show its Markdown)
    if (pending) clearTimeout(pending);
    pending = null;
    if (event.ctrlKey || event.metaKey) return void openSource(part);
    if (event.detail > 1) return void (editable() && edit());
    const key = part.dataset.cite!;
    pending = setTimeout(
      () => {
        pending = null;
        if (!jumpToReference(key, locate?.() ?? null, part.getBoundingClientRect().top)) openSource(part);
      },
      editable() ? DOUBLE_CLICK : 0, // reading, nothing to wait for
    );
  });
  element.addEventListener("auxclick", (event) => {
    const part = partOf(event);
    if (!part || event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    openSource(part);
  });
}

/** Opens where a source is (its DOI's or its own address) in a new tab. */
function openSource(part: HTMLElement) {
  const href = part.dataset.source && safeHref(part.dataset.source);
  if (href) window.open(href, "_blank", "noopener,noreferrer");
}

/** Scrolls to a source in the page's references and lights it up; false if they don't list it. */
function jumpToReference(key: string, citation: (() => number | null) | null = null, top = 0): boolean {
  const reference = document.getElementById(`ref-${key}`);
  if (!reference) return false;
  setJump({ key, y: window.scrollY, citation, top });
  scrollUntilThere(() => {
    if (!reference.isConnected) return null;
    const box = reference.getBoundingClientRect();
    return box.top + box.height / 2 - window.innerHeight / 2; // its middle in the window's
  });
  reference.classList.remove("line-target");
  void reference.offsetWidth; // restart the animation
  reference.classList.add("line-target");
  return true;
}

/** Back where the reader was before a citation's jump: the citation where it was in the window. */
export function backFromReference(jump: Jump) {
  scrollUntilThere(() => {
    const now = jump.citation?.();
    return now == null ? jump.y - window.scrollY : now - jump.top;
  });
}

const CLOSE_ENOUGH = 8; // px

/**
 * Scrolls until `off()` — how far the target is from where it should be (px; null: it's gone) — is
 * about 0. One scroll isn't enough on a long page: the editor measures code, formulas and pictures as
 * they come into view, and puts the scroll right each time, cutting a smooth scroll short and moving
 * the target. So it looks again after each scroll: the first smooth, the corrections at once.
 */
function scrollUntilThere(off: () => number | null, tries = 10) {
  const step = (smooth: boolean) => {
    const distance = off();
    if (distance === null || Math.abs(distance) < CLOSE_ENOUGH || tries-- <= 0) return;
    const before = window.scrollY;
    window.scrollBy({ top: distance, behavior: smooth ? "smooth" : "instant" });
    const next = () => window.scrollY !== before && step(false); // not moved: as far as the page goes
    // Two frames: the editor measures what came into view, and puts the scroll right.
    const settled = () => requestAnimationFrame(() => requestAnimationFrame(next));
    if (!smooth) return settled();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.removeEventListener("scrollend", finish);
      settled();
    };
    window.addEventListener("scrollend", finish);
    setTimeout(finish, 1200); // a browser without scrollend
  };
  step(true);
}

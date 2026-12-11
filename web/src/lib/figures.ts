import type { FigureJson } from "./plotly-theme";

/**
 * Figures in pages: Plotly figures and explainers (an agent's HTML page, run sandboxed in a frame),
 * kept in Pagefellow's files like pictures (`/.files/<name>.plotly.json`, `….html`; see `pagefellow/files.py`)
 * and linked like them, `![Firms by sector](/.files/firms-0c1d2e3f.plotly.json)`. And any other
 * file in Pagefellow (`/file`), linked the same way: a PDF, a video, a sound, or another file — text,
 * or one to download.
 */

export type FileKind = "pdf" | "video" | "audio" | "file";
export type FigureKind = "plotly" | "explainer" | FileKind;

// The extensions Pagefellow gives what it can show (`pagefellow/files.py`: MEDIA_TYPES, FILE_TYPES), from their bytes.
const PICTURE = new Set(["png", "jpg", "gif", "webp", "avif", "svg"]);
const VIDEO = new Set(["mp4", "mov", "webm"]);
const AUDIO = new Set(["m4a", "mp3", "wav", "ogg", "flac"]);

/** A recording made in Pagefellow (`src/recordings/`): its sound is kept apart from the files, so deleting it really does. */
export const isRecording = (src: string) => /^\/\.recordings\/[a-z0-9]+\.ogg$/.test(src);

/** What an image link shows, if it isn't a picture. */
export function figureKind(src: string): FigureKind | null {
  const path = src.split(/[?#]/)[0];
  if (isRecording(path)) return "audio";
  // Only Pagefellow's own files: a figure is fetched and drawn by the app, never from another site.
  if (/^\/\.files\/[^/]+\.plotly\.json$/i.test(path)) return "plotly";
  const extension = /^\/\.files\/[^/]+\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase();
  if (!extension || PICTURE.has(extension)) return null; // another site's (a picture, as Markdown means), or a picture
  if (extension === "html") return "explainer"; // Pagefellow's own, served sandboxed: never another site's page
  if (extension === "pdf") return "pdf";
  if (VIDEO.has(extension)) return "video";
  if (AUDIO.has(extension)) return "audio";
  return "file"; // text, or a file to download: Pagefellow says which as it serves it
}

/** Whether an image link shows a figure (drawn by Pagefellow) rather than a picture. */
export const isFigureSrc = (src: string) => figureKind(src) !== null;

/** Whether it's a file (`/file`) rather than a picture or a figure: named by its file's name, with its extension. */
export const isFileSrc = (src: string) => ["pdf", "video", "audio", "file"].includes(figureKind(src) ?? "");

const KEPT = 24; // figures can be megabytes: keep the latest few (a page redraws them as it scrolls)
const loaded = new Map<string, Promise<FigureJson>>();

/** A figure file's figure. A file's name never changes what it holds, so each is fetched once. */
export function loadFigure(src: string): Promise<FigureJson> {
  const known = loaded.get(src);
  if (known) {
    loaded.delete(src); // the newest at the end
    loaded.set(src, known);
    return known;
  }
  const figure = fetch(src).then(async (response) => {
    if (!response.ok) throw new Error(response.status === 404 ? "not found" : `Pagefellow answered ${response.status}`);
    const figure = (await response.json()) as FigureJson;
    if (!Array.isArray(figure?.data)) throw new Error("not a Plotly figure");
    return figure;
  });
  figure.catch(() => loaded.delete(src)); // try again next time
  loaded.set(src, figure);
  if (loaded.size > KEPT) loaded.delete(loaded.keys().next().value!);
  return figure;
}

/** A figure's title (`layout.title`, as text or `{text}`), if it has one. */
export function figureTitle(figure: FigureJson): string | null {
  const title = figure.layout?.title;
  const text = typeof title === "string" ? title : (title as { text?: unknown } | undefined)?.text;
  return typeof text === "string" && text.trim() ? text.replace(/<[^>]*>/g, "").trim() : null;
}

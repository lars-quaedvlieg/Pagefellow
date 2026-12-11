import {
  Code,
  Download,
  File,
  FileArchive,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  Presentation,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { HighlightedCode } from "@/blocks/CodeBlock";
import { formatNumber, formatSize } from "@/lib/format";
import { downloadName, FileBar } from "./FileBar";
import { FileProblem } from "./FileProblem";
import type { FigureActions } from "./PlotlyFigure";

interface Props {
  src: string;
  alt: string;
  height?: string | null;
  actions?: FigureActions;
}

const SHOWN = 256_000; // bytes of a text file shown in the page: the rest is in the download
const HEIGHT = "min(60dvh, 32rem)";

type About = { src: string; size: number | null; text: string | null } | { src: string; problem: string };

/**
 * Any other file in a page (`/file`): text (code, CSV, a log…) shows what it says, highlighted;
 * anything else (a Word or Excel file, a zip) is a card to download it. Pagefellow says which, from
 * its bytes, as it serves it (`pagefellow/files.py`): plain text, or a file to download.
 */
export function OtherFile({ src, alt, height, actions }: Props) {
  const [about, setAbout] = useState<About | null>(null);

  useEffect(() => {
    let gone = false;
    read(src).then(
      (read) => !gone && setAbout(read),
      (error: Error) => !gone && setAbout({ src, problem: error.message }),
    );
    return () => {
      gone = true;
    };
  }, [src]);

  const name = alt || "File";
  const current = about?.src === src ? about : null;
  if (!current) return <Skeleton className="not-prose h-16 w-full rounded-lg" />;
  if ("problem" in current)
    return (
      <div className="not-prose overflow-hidden rounded-lg border bg-card">
        <FileBar icon={File} name={name} src={src} actions={actions} />
        <FileProblem>{current.problem}</FileProblem>
      </div>
    );
  if (current.text === null) return <FileCard name={name} src={src} size={current.size} actions={actions} />;
  return <TextFile name={name} src={src} size={current.size} text={current.text} height={height ?? HEIGHT} actions={actions} />;
}

/** What Pagefellow serves: its size, and if it's text, the start of it (at most SHOWN bytes, in whole lines).
 *  One request for its start: the answer says what it is and how big (`Content-Range: bytes 0-…/size`). */
async function read(src: string): Promise<About> {
  const response = await fetch(src, { headers: { range: `bytes=0-${SHOWN - 1}` } });
  if (!response.ok) throw new Error(response.status === 404 ? "File not found." : `Pagefellow answered ${response.status}.`);
  const total = /\/(\d+)$/.exec(response.headers.get("content-range") ?? "")?.[1]; // none: the whole file came (from the history)
  const size = Number(total ?? response.headers.get("content-length")) || null;
  if (!response.headers.get("content-type")?.startsWith("text/plain")) {
    void response.body?.cancel(); // a file to download: its bytes aren't needed here
    return { src, size, text: null };
  }
  const text = (await response.text()).slice(0, SHOWN);
  const cut = size !== null && size > SHOWN;
  return { src, size, text: cut ? text.slice(0, text.lastIndexOf("\n") + 1) : text }; // not half a line, or half a character
}

// Shiki's names for what its own extension doesn't name (else the extension is the language; unknown ones are plain text).
const LANGUAGES: Record<string, string> = {
  h: "c",
  cc: "cpp",
  hpp: "cpp",
  cxx: "cpp",
  m: "objective-c",
  ipynb: "json",
  ndjson: "jsonl",
  env: "dotenv",
  cfg: "ini",
  conf: "ini",
  bib: "bibtex",
  patch: "diff",
  txt: "text",
};

const extensionOf = (src: string) => /\.([a-z0-9]+)(?:[?#]|$)/i.exec(src)?.[1].toLowerCase() ?? "";

function TextFile({
  name,
  src,
  size,
  text,
  height,
  actions,
}: {
  name: string;
  src: string;
  size: number | null;
  text: string;
  height: string;
  actions?: FigureActions;
}) {
  const extension = extensionOf(src);
  const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  const cut = size !== null && size > SHOWN;
  const detail = cut ? `first ${formatSize(SHOWN)} of ${formatSize(size)}` : `${formatNumber(lines)} ${lines === 1 ? "line" : "lines"}`;
  return (
    <div className="not-prose overflow-hidden rounded-lg border bg-muted/40 text-sm">
      <FileBar icon={FileCode} name={name} detail={detail} src={src} actions={actions} />
      <div
        className="overflow-auto font-mono text-[0.8125rem]/relaxed [&_pre]:!bg-transparent [&_pre]:px-4 [&_pre]:py-3"
        style={{ maxHeight: height }}
        tabIndex={0} // the arrow keys scroll it
        role="region"
        aria-label={name}
      >
        <HighlightedCode code={text} lang={LANGUAGES[extension] ?? extension} />
      </div>
    </div>
  );
}

// What a file the browser can't show is, by the extension it came with.
const KINDS: [RegExp, LucideIcon, string][] = [
  [/^docx?$|^odt$|^rtf$|^pages$/, FileText, "Document"],
  [/^xlsx?$|^ods$|^numbers$/, FileSpreadsheet, "Spreadsheet"],
  [/^pptx?$|^odp$|^key$/, Presentation, "Presentation"],
  [/^zip$|^tar$|^gz$|^tgz$|^bz2$|^xz$|^7z$|^rar$|^zst$/, FileArchive, "Archive"],
  [/^heic$|^heif$|^tiff?$|^psd$|^raw$|^cr2$|^nef$|^dng$|^bmp$|^ico$/, FileImage, "Image"],
];

function FileCard({ name, src, size, actions = {} }: { name: string; src: string; size: number | null; actions?: FigureActions }) {
  const extension = extensionOf(src);
  const [, Icon, kind] = KINDS.find(([pattern]) => pattern.test(extension)) ?? [null, File, "File"];
  const type = extension && extension !== "bin" ? `${kind} (${extension.toUpperCase()})` : kind;
  return (
    <div className="not-prose flex items-center gap-3 rounded-lg border bg-card p-3">
      <Icon className="size-8 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{name}</div>
        <div className="text-sm text-muted-foreground">{size === null ? type : `${type} · ${formatSize(size)}`}</div>
      </div>
      {actions.edit && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground"
          onClick={actions.edit}
          title="Edit its Markdown"
          aria-label="Edit its Markdown"
        >
          <Code />
        </Button>
      )}
      <Button variant="outline" size="sm" asChild>
        <a href={src} download={downloadName(name, src)}>
          <Download /> Download
        </a>
      </Button>
    </div>
  );
}

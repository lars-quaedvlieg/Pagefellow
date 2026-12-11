import { FileText } from "lucide-react";
import {
  getDocument,
  GlobalWorkerOptions,
  InvalidPDFException,
  PasswordException,
  RenderingCancelledException,
  ResponseException,
  TextLayer,
  type PDFDocumentProxy,
  type RenderTask,
} from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useEffect, useRef, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { FileBar } from "./FileBar";
import { FileProblem } from "./FileProblem";
import type { FigureActions } from "./PlotlyFigure";

GlobalWorkerOptions.workerSrc = worker;

const ASSETS = "/assets/pdfjs/"; // what pdf.js fetches as it draws (vite.config.ts)
const GAP = 12; // px between the pages, and around them
const MAX_PIXELS = 16_000_000; // a page's canvas at most: phones refuse bigger ones
const HEIGHT = "min(75dvh, 56rem)"; // the box the pages scroll in, unless the page gives one (`|600x400`)

interface Props {
  src: string;
  alt: string;
  height?: string | null;
  actions?: FigureActions;
}

type Loaded = { src: string; doc: PDFDocumentProxy; ratio: number } | { src: string; problem: string };

/**
 * A PDF in a page (`/file`), drawn by pdf.js: the browser's own viewer can't be put in a page on
 * Android. Its pages are one under another at the box's width, in a box that scrolls; each is drawn
 * only while it's near the view, so a long PDF doesn't fill a phone's memory, with its text over it
 * to select and copy. Links and forms in it aren't drawn: the download button opens it whole.
 */
export default function PdfFile({ src, alt, height, actions }: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  useEffect(() => {
    let gone = false;
    const task = getDocument({
      url: src,
      standardFontDataUrl: `${ASSETS}standard_fonts/`,
      cMapUrl: `${ASSETS}cmaps/`,
      iccUrl: `${ASSETS}iccs/`,
      wasmUrl: `${ASSETS}wasm/`,
      enableXfa: false,
    });
    task.promise
      .then(async (doc) => {
        const first = (await doc.getPage(1)).getViewport({ scale: 1 });
        return { src, doc, ratio: first.height / first.width };
      })
      .then(
        (done) => !gone && setLoaded(done),
        (error: unknown) => !gone && setLoaded({ src, problem: problemOf(error) }),
      );
    return () => {
      gone = true;
      void task.destroy();
    };
  }, [src]);

  const name = alt || "PDF";
  const current = loaded?.src === src ? loaded : null;
  const pages = current && "doc" in current ? current.doc.numPages : null;
  return (
    <div className="not-prose overflow-hidden rounded-lg border bg-card">
      <FileBar icon={FileText} name={name} detail={pages && `${pages} ${pages === 1 ? "page" : "pages"}`} src={src} actions={actions} />
      {!current ? (
        <div className="bg-muted/50 p-3">
          <Skeleton className="mx-auto aspect-[1/1.294] max-h-80 max-w-full bg-background" />
        </div>
      ) : "problem" in current ? (
        <FileProblem>{current.problem}</FileProblem>
      ) : (
        <Pages doc={current.doc} ratio={current.ratio} name={name} height={height ?? HEIGHT} />
      )}
    </div>
  );
}

function problemOf(error: unknown): string {
  if (error instanceof PasswordException) return "This PDF is protected by a password: download it to open it.";
  if (error instanceof ResponseException && error.status === 404) return "File not found.";
  if (error instanceof InvalidPDFException) return "This file isn't a PDF that can be read here: download it to open it.";
  return `This PDF didn't load (${error instanceof Error ? error.message : String(error)}).`;
}

/** The pages, in a box that scrolls, as wide as it is (redrawn when it changes width). */
function Pages({ doc, ratio, name, height }: { doc: PDFDocumentProxy; ratio: number; name: string; height: string }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    if (!box) return;
    let timer = 0;
    const measure = () => setWidth(Math.max(0, Math.floor((box.clientWidth - 2 * GAP) / 8) * 8)); // in steps: not redrawn for a pixel
    measure();
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = window.setTimeout(measure, 150);
    });
    observer.observe(box);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [box]);

  return (
    <div
      ref={setBox}
      className="overflow-y-auto bg-muted/50"
      style={{ maxHeight: height, padding: GAP }}
      tabIndex={0} // the arrow keys scroll it
      role="document"
      aria-label={`${name}, ${doc.numPages} ${doc.numPages === 1 ? "page" : "pages"}`}
    >
      <div className="flex flex-col items-center" style={{ gap: GAP }}>
        {box &&
          width > 0 &&
          Array.from({ length: doc.numPages }, (_, i) => (
            <PdfPage key={i} doc={doc} number={i + 1} width={width} ratio={ratio} root={box} />
          ))}
      </div>
    </div>
  );
}

/** A page: its place (the first page's shape until it's known), drawn while it's near the box's view. */
function PdfPage({
  doc,
  number,
  width,
  ratio,
  root,
}: {
  doc: PDFDocumentProxy;
  number: number;
  width: number;
  ratio: number;
  root: HTMLElement;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [own, setOwn] = useState<number | null>(null); // its own height / width

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { root, rootMargin: "100% 0px" });
    observer.observe(holder.current!);
    return () => observer.disconnect();
  }, [root]);

  // Away from the view, its drawing goes (a phone's memory)…
  useEffect(() => {
    if (!near) return;
    const element = holder.current!;
    return () => {
      for (const old of element.querySelectorAll("canvas")) old.width = old.height = 0; // its memory goes now, not when it's collected
      element.replaceChildren();
    };
  }, [near]);

  // … and near it, it's drawn: at a new width, over the old drawing (stretched until then), so it never blinks.
  useEffect(() => {
    if (!near) return;
    const element = holder.current!;
    const canvas = document.createElement("canvas");
    let gone = false;
    let task: RenderTask | undefined;
    let text: TextLayer | undefined;
    doc
      .getPage(number)
      .then((page) => {
        if (gone) return;
        const base = page.getViewport({ scale: 1 });
        setOwn(base.height / base.width);
        const viewport = page.getViewport({ scale: width / base.width });
        const pixels = Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / (viewport.width * viewport.height)));
        canvas.width = Math.floor(viewport.width * pixels);
        canvas.height = Math.floor(viewport.height * pixels);
        element.style.setProperty("--total-scale-factor", String(viewport.scale)); // the text layer's size and font sizes
        task = page.render({ canvas, viewport, transform: pixels === 1 ? undefined : [pixels, 0, 0, pixels, 0, 0] });
        const layer = document.createElement("div");
        layer.className = "textLayer";
        text = new TextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport });
        return Promise.all([task.promise, text.render()]).then(() => {
          if (gone) return;
          for (const old of element.querySelectorAll("canvas")) old.width = old.height = 0;
          element.replaceChildren(canvas, layer);
        });
      })
      .catch((error: unknown) => {
        if (gone || error instanceof RenderingCancelledException) return;
        element.textContent = `Page ${number} couldn't be drawn.`;
      });
    return () => {
      gone = true;
      task?.cancel();
      text?.cancel();
      if (!canvas.isConnected) canvas.width = canvas.height = 0; // a drawing never shown
    };
  }, [near, doc, number, width]);

  return (
    <div
      ref={holder}
      data-page={number}
      className="pdf-page relative shrink-0 bg-white text-sm text-neutral-500 shadow-sm"
      style={{ width, height: Math.round(width * (own ?? ratio)) }}
    />
  );
}

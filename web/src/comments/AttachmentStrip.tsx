import { ImageOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isFigureSrc } from "@/files/figures";
import { viewImage, viewImages } from "@/files/image-viewer";
import { useWidth } from "@/hooks/use-width";
import { connection } from "@/offline/connection";
import { AttachmentCard } from "./AttachmentCard";
import type { AttachedFile } from "./attachments";
import { GAP, pictureRows, shapeOf, type Size } from "./picture-rows";

/** What came with a comment, under its words: its pictures side by side, then its other files as cards. A click opens one full size. */
export function AttachmentStrip({ files }: { files: AttachedFile[] }) {
  const pictures = files.filter(({ src }) => !isFigureSrc(src));
  const others = files.filter(({ src }) => isFigureSrc(src));
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      {pictures.length > 0 && <Pictures pictures={pictures} />}
      {others.length > 0 && (
        <ul aria-label="Files" className="flex flex-wrap gap-2">
          {others.map((file, i) => (
            <li key={i} className="flex max-w-full min-w-0">
              <StoredFile file={file} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const UNKNOWN: Size = { width: 400, height: 300 }; // until it has loaded
const known = new Map<string, Size>(); // a file's name never changes what it holds: shown again, nothing jumps

function Pictures({ pictures }: { pictures: AttachedFile[] }) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const [sizes, setSizes] = useState<Record<string, Size>>(() =>
    Object.fromEntries(pictures.flatMap(({ src }) => (known.has(src) ? [[src, known.get(src)!]] : []))),
  );
  const [missing, setMissing] = useState<string[]>([]);
  useEffect(() => connection.onBack(() => setMissing([])), []); // offline, one not kept on the device couldn't show
  const there = pictures.filter(({ src }) => !missing.includes(src));
  const rows = pictureRows(
    there.map((picture, at) => ({ ...picture, at, ...(sizes[picture.src] ?? UNKNOWN) })),
    width || 480, // not measured yet
  );
  const open = (at: number) =>
    viewImages(
      there.map(({ src, name }) => ({ src, alt: name, caption: null })),
      at,
    );
  return (
    <div ref={box} className="grid grid-cols-[minmax(0,1fr)] gap-2">
      {rows.map((row) => (
        <div key={row.pictures[0].at} className="flex items-start" style={{ gap: GAP }}>
          {row.pictures.map(({ src, name, at, ...size }) => (
            <button
              key={at}
              type="button"
              title="View full size"
              onClick={() => open(at)}
              className="min-w-0 cursor-zoom-in overflow-hidden rounded-md bg-muted"
              // As wide as its shape asks for: so all in the row are equally tall.
              style={{ flex: `${100 * shapeOf(size)} 1 0`, aspectRatio: shapeOf(size), maxWidth: row.tallest * shapeOf(size) }}
            >
              <img
                src={src}
                alt={name}
                decoding="async"
                className="size-full rounded-md object-scale-down outline -outline-offset-1 outline-border" // (a border would count in its shape)
                onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
                  const loaded = { width: naturalWidth, height: naturalHeight };
                  known.set(src, loaded);
                  setSizes((now) => ({ ...now, [src]: loaded }));
                }}
                onError={() => setMissing((now) => [...now, src])}
              />
            </button>
          ))}
        </div>
      ))}
      {pictures
        .filter(({ src }) => missing.includes(src))
        .map(({ name }, i) => (
          <p key={i} className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
            <ImageOff aria-hidden className="size-4 shrink-0" />
            <span className="truncate">Image not found: {name}</span>
          </p>
        ))}
    </div>
  );
}

/** A file in Pagefellow: its size is asked for (offline it's left out). */
function StoredFile({ file: { name, src } }: { file: AttachedFile }) {
  const [about, setAbout] = useState<{ size: number | null; missing: boolean }>({ size: null, missing: false });
  useEffect(() => {
    let gone = false;
    fetch(src, { method: "HEAD" }).then(
      (response) =>
        !gone &&
        setAbout({ size: response.ok ? Number(response.headers.get("content-length")) || null : null, missing: response.status === 404 }),
      () => {}, // no connection: it may still open, from what's kept on the device
    );
    return () => {
      gone = true;
    };
  }, [src]);
  return (
    <AttachmentCard
      name={name}
      src={src}
      size={about.size}
      problem={about.missing ? "File not found" : undefined}
      onOpen={() => viewImage({ src, alt: name, caption: null })}
    />
  );
}

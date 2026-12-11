import katex from "katex";
import { Fragment, useMemo, type ReactNode } from "react";
import type { Block } from "@/blocks/block";
import { AlgorithmError, parseAlgorithm, type Inline, type Line } from "./algorithm";
import { BlockMessage } from "./BlockMessage";

/**
 * ```algorithm → pseudocode set as a paper's algorithm (LaTeX's algpseudocode, `algorithm.ts`):
 * a ruled box, "Algorithm n" and its caption, numbered lines, nested blocks indented. Text is in
 * the same Computer Modern as the math. A long line wraps under itself, and its comment moves
 * below it when they don't fit side by side, so it reads at phone width.
 */
export default function Algorithm({ block }: { block: Block }) {
  const parsed = useMemo(() => {
    try {
      return { algorithm: parseAlgorithm(block.source, { noEnd: /(^|\s)noend(\s|$)/.test(block.info) }) };
    } catch (error) {
      if (error instanceof AlgorithmError) return { error: error.message };
      throw error;
    }
  }, [block.source, block.info]);

  if ("error" in parsed)
    return <BlockMessage kind="error" title="This algorithm has an error" detail={parsed.error} source={block.source} />;
  const { caption, lines } = parsed.algorithm;
  const show = (pieces: Inline[]) => <Pieces pieces={pieces} macros={block.macros} />;
  return (
    <figure className="algorithm not-prose my-1 border-t-[1.5px] border-b border-foreground/70 font-['KaTeX_Main',_'Times_New_Roman',_serif] text-[1.08em]/[1.55]">
      {(caption || block.number) && (
        <figcaption className="border-b border-foreground/40 px-1 py-1">
          <span className="font-bold">Algorithm{block.number ? ` ${block.number}` : ""}</span>
          {caption && <> {show(caption)}</>}
        </figcaption>
      )}
      <div className="overflow-x-auto py-1">
        {lines.map((line, i) => (
          <AlgorithmLine key={i} line={line} show={show} />
        ))}
      </div>
    </figure>
  );
}

function AlgorithmLine({ line, show }: { line: Line; show: (pieces: Inline[]) => ReactNode }) {
  return (
    <div className="flex items-baseline" data-line={line.number ?? undefined}>
      <span className="w-8 shrink-0 pr-2 text-right text-[0.8em] text-muted-foreground tabular-nums select-none">
        {line.number !== null && `${line.number}:`}
      </span>
      <div
        className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-4 pr-1"
        style={{ paddingLeft: `${line.depth * 1.5}em` }}
      >
        <span className="min-w-0">{show(line.content)}</span>
        {line.comment && (
          <span className="ml-auto text-muted-foreground">
            <span aria-hidden>▷ </span>
            {show(line.comment)}
          </span>
        )}
      </div>
    </div>
  );
}

const STYLE_CLASS = { bold: "font-bold", italic: "italic", mono: "font-mono text-[0.9em]", smallcaps: "[font-variant:small-caps]" };

function Pieces({ pieces, macros }: { pieces: Inline[]; macros: Block["macros"] }) {
  return pieces.map((piece, i) => <Fragment key={i}>{draw(piece, macros)}</Fragment>);
}

function draw(piece: Inline, macros: Block["macros"]): ReactNode {
  switch (piece.kind) {
    case "text":
      return piece.text;
    case "keyword":
      return <strong className="font-bold">{piece.text}</strong>;
    case "math":
      // KaTeX writes the HTML (and escapes what it's given); a copy of the macros so one formula's \gdef stays its own.
      return <span dangerouslySetInnerHTML={{ __html: katex.renderToString(piece.tex, { throwOnError: false, macros: { ...macros } }) }} />;
    case "style":
      return (
        <span className={STYLE_CLASS[piece.style]}>
          <Pieces pieces={piece.content} macros={macros} />
        </span>
      );
    case "call":
      return (
        <>
          <span className="[font-variant:small-caps]">
            <Pieces pieces={piece.name} macros={macros} />
          </span>
          (<Pieces pieces={piece.args} macros={macros} />)
        </>
      );
  }
}

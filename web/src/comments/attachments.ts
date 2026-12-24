import { sizeOf } from "@/editor/figure";
import { embed, embedName } from "@/editor/uploads";
import { unescaped } from "@/lib/unescaped";
import { askingNobody } from "./asking-nobody";

/** The files a paste puts with a comment. Text copied from a word processor or a spreadsheet brings a picture of
 *  itself along: that's a paste of text. (A copied picture has HTML too, but no plain text.) */
export function pastedFiles(data: Pick<DataTransfer, "files" | "getData">): File[] {
  const formatted = data.getData("text/html") && data.getData("text/plain").trim();
  return formatted ? [] : Array.from(data.files);
}

/** What a comment says with files attached: its words, then the files, each on a line of its own, linked as in a page.
 *  A file's name is whoever made it's: it stays on its line, and asks no agent. */
export function withAttachments(text: string, attached: { file: File; url: string }[]): string {
  const links = attached.map(({ file, url }) => embed(askingNobody(embedName(file, url).replace(/\s+/g, " ")), url)).join("\n");
  return [text, links].filter(Boolean).join("\n\n");
}

/** A file that came with a comment: what it's called, and where it is. */
export interface AttachedFile {
  name: string;
  src: string;
}

const ATTACHED = /^!\[((?:\\.|[^[\]\\])*)\]\((\/\.files\/[^\s()]+)\)$/;

/** A comment's words, and the files it ends with (`withAttachments`, read back): one on each line, with nothing after
 *  them. One given a size or a caption was put there as in a page, and stays with the words. */
export function splitAttachments(body: string): { words: string; files: AttachedFile[] } {
  const lines = body.trimEnd().split("\n");
  const files: AttachedFile[] = [];
  while (lines.length) {
    const [, alt, src] = ATTACHED.exec(lines.at(-1)!.trimEnd()) ?? [];
    if (src === undefined || sizeOf(alt).width) break;
    files.unshift({ name: unescaped(alt), src });
    lines.pop();
  }
  return { words: files.length ? lines.join("\n").trimEnd() : body, files };
}

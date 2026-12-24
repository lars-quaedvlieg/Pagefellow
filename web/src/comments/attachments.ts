import { embed, embedName } from "@/editor/uploads";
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

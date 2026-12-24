import { address, askingNobody } from "@/comments/asking-nobody";

/** What another app shared, as it gives it. A link comes in any of the three: Android has no place of its own for it,
 *  so it's mostly in the text, alone or after some words, and now and then in the title. */
export interface Shared {
  title: string;
  text: string;
  url: string;
  files: File[];
}

const LINK = /^https?:\/\/\S+$/i;
const ENDS_IN_LINK = /^([\s\S]*?)\s*(https?:\/\/\S+)$/i;
const NAME_LENGTH = 200; // of a link: longer words are a text of their own

/**
 * What a comment says of what was shared: all of it a quote, a link by its name, so it reads as someone else's words
 * and not as the person's own above it. It never asks an agent, whatever it says.
 */
export function sharedMarkdown({ title, text, url, files }: Shared): string {
  let [name, words, link] = [title.trim(), text.trim(), url.trim()];
  if (!link && LINK.test(name)) [name, link] = ["", name];
  const ending = ENDS_IN_LINK.exec(words);
  if (ending && (!link || link === ending[2])) [words, link] = [ending[1], ending[2]];
  if (link && !name && words.length <= NAME_LENGTH && !words.includes("\n")) [name, words] = [words, ""];
  if (link && words === name) words = "";
  if (!link && words.startsWith(name)) name = ""; // they say it already
  if (files.some((file) => file.name === name || file.name.replace(/\.[^.]+$/, "") === name)) name = "";

  const heading = link ? linked(name, link) : name && `**${askingNobody(name)}**`;
  return quoted([heading, askingNobody(words)].filter(Boolean).join("\n\n"));
}

function linked(name: string, link: string): string {
  if (!name) return address(link);
  const to = address(link).replace(/[()]/g, (bracket) => (bracket === "(" ? "%28" : "%29")); // they'd end the link
  return `[${askingNobody(name.replace(/\s+/g, " ").replace(/[[\]\\]/g, "\\$&"))}](${to})`;
}

const quoted = (words: string) =>
  words &&
  words
    .split(/\r\n?|\n/) // all that ends a line in Markdown: none of it gets out of the quote
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");

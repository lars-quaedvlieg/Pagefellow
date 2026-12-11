import type { InlineContext, MarkdownConfig } from "@lezer/markdown";
import { styleTags, tags } from "@lezer/highlight";
import type { Tree } from "@lezer/common";
import type { Source } from "./markdown";

/**
 * Citations in the Markdown parser, Pandoc's syntax: `[@key]`, `[@a; @b]`, `[see @a, p. 3]`, `[-@a]`
 * (the year only), and `@key` in a sentence ("Sokota et al. (2026) show…"). The backend reads them
 * the same way (`pagefellow/citations.py`); `testdata/citations.json` holds both to the same cases.
 *
 * Trees: `Citation` (bracketed) with a `CitationMark` for each bracket and a `CitationKey` (`@key`)
 * for each source; `NarrativeCitation` (in a sentence) holding one `CitationKey`. A `@key` in a
 * sentence is a citation only if the library has that key: the editor draws the rest as text.
 */

// A key: starts with a letter, digit or `_`; punctuation only inside (`a:b`, not `a.` at a sentence's end).
const KEY = "[A-Za-z0-9_](?:[A-Za-z0-9_]|[:.#$%&+?<>~/-](?=[A-Za-z0-9_]))*";
const AT_KEY = new RegExp(`(?<![\\p{L}\\p{N}_@\\\\])@(${KEY})`, "u"); // not in an email, not `\@`
const KEY_HERE = new RegExp(`^${KEY}`);
const WORD = /[\p{L}\p{N}_]/u;

/** One source in a bracketed citation, with what's written around it: `[see -@key, p. 3]`. */
export interface CitationItem {
  key: string;
  at: number; // where its `@` is, in the citation's inside
  prefix: string; // "see"
  suffix: string; // "p. 3" (the comma after the key left out)
  suppressAuthor: boolean; // `-@key`: the year only
}

/** The items of a `[…]` citation's inside, each its first key; null if it isn't a citation (every item needs a key). */
export function citationItems(inside: string): CitationItem[] | null {
  const items: CitationItem[] = [];
  let offset = 0;
  for (const raw of inside.split(";")) {
    const found = AT_KEY.exec(raw);
    if (!found) return null;
    const before = raw.slice(0, found.index);
    const suppressAuthor = before.endsWith("-");
    items.push({
      key: found[1],
      at: offset + found.index,
      prefix: (suppressAuthor ? before.slice(0, -1) : before).trim(),
      suffix: raw
        .slice(found.index + found[0].length)
        .trim()
        .replace(/^,\s*/, ""),
      suppressAuthor,
    });
    offset += raw.length + 1;
  }
  return items;
}

const isWord = (code: number) => code >= 0 && WORD.test(String.fromCharCode(code));

function bracketed(cx: InlineContext, next: number, pos: number): number {
  if (next !== 91 /* [ */) return -1;
  let close = -1;
  for (let at = pos + 1; at < cx.end; at++) {
    const c = cx.char(at);
    if (c === 92 /* \ */) {
      at++;
      continue;
    }
    if (c === 91 || c === 10) return -1; // another `[`, or the line ends
    if (c === 93 /* ] */) {
      close = at;
      break;
    }
  }
  if (close < 0) return -1;
  const after = cx.char(close + 1);
  if (after === 40 /* ( */ || after === 91 /* [ */) return -1; // a link
  const items = citationItems(cx.slice(pos + 1, close));
  if (!items) return -1;
  const keys = items.map((item) => cx.elt("CitationKey", pos + 1 + item.at, pos + 2 + item.at + item.key.length));
  return cx.addElement(
    cx.elt("Citation", pos, close + 1, [cx.elt("CitationMark", pos, pos + 1), ...keys, cx.elt("CitationMark", close, close + 1)]),
  );
}

function narrative(cx: InlineContext, next: number, pos: number): number {
  if (next !== 64 /* @ */) return -1;
  const before = cx.char(pos - 1);
  if (before === 64 || before === 92 || isWord(before)) return -1; // `@@`, `\@`, an email
  const key = KEY_HERE.exec(cx.slice(pos + 1, cx.end))?.[0];
  if (!key) return -1;
  const end = pos + 1 + key.length;
  return cx.addElement(cx.elt("NarrativeCitation", pos, end, [cx.elt("CitationKey", pos, end)]));
}

export const citationSyntax: MarkdownConfig = {
  defineNodes: [{ name: "Citation" }, { name: "NarrativeCitation" }, { name: "CitationMark" }, { name: "CitationKey" }],
  props: [styleTags({ CitationMark: tags.processingInstruction })],
  parseInline: [
    { name: "Citation", parse: bracketed, before: "Link" }, // `[@key]` is a citation, `[@key](url)` a link
    { name: "NarrativeCitation", parse: narrative, after: "Escape" }, // after: `\@` is an at sign
  ],
};

/** A `CitationKey`'s key: its text without the `@`. */
export const keyOf = (text: Source, node: { from: number; to: number }) => text(node.from + 1, node.to);

/** A key a page cites; `bracketed`: in a `[…]` citation somewhere (meant as one, whatever the library has). */
export interface Cited {
  key: string;
  bracketed: boolean;
}

/** The keys a page cites, in the order it first cites them. */
export function citedIn(tree: Tree, text: Source): Cited[] {
  const found = new Map<string, boolean>();
  tree.iterate({
    enter(node) {
      if (node.name !== "CitationKey") return;
      const key = keyOf(text, node);
      found.set(key, (found.get(key) ?? false) || node.node.parent?.name === "Citation");
    },
  });
  return [...found].map(([key, bracketed]) => ({ key, bracketed }));
}

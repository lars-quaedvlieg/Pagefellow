/** Page addresses and titles: names from titles, folders of paths, a page's `# Title` line. */

import { splitFrontMatter } from "./front-matter";

/** A name for an address, from a title: "Fourier séries!" → "fourier-series". */
export function slugify(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // accents
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");
  if (slug === "index") return "index-page"; // a page's own file, never an address
  return slug || "untitled";
}

/**
 * The title a page made at an address starts with, read back from it: `notes/fourier-series` →
 * "Fourier series" (whose address it is: it stays there); the top's own page, `index`, is "Home".
 */
export function titleOfPath(path: string): string {
  const name = path
    .replace(/(^|\/)index$/, "")
    .split("/")
    .pop()!
    .replace(/[-_]+/g, " ")
    .trim();
  return name ? name[0].toUpperCase() + name.slice(1) : "Home";
}

/** The folder a path is in: `a/b/page` → `a/b`; "" at the top. */
export const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");

/** `name` inside `folder` ("" is the top). */
export const inFolder = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

/** Whether `path` is `folder` or inside it. */
export const isWithin = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

const TITLE = /^\s*#[ \t]+[^\n]*/;

/** Whether the Markdown starts with its `# Title` line (after its front matter, if it has one). */
export const startsWithTitle = (markdown: string) => TITLE.test(splitFrontMatter(markdown).body);

/** A page with nothing in it yet but (maybe) its title. */
export const isBlank = (markdown: string) => splitFrontMatter(markdown).body.replace(TITLE, "").trim() === "";

/** The Markdown with `title` as its `# Title` line (replaced, or added at the top). */
export function withTitle(markdown: string, title: string): string {
  const { head, body } = splitFrontMatter(markdown);
  return head + (TITLE.test(body) ? body.replace(TITLE, `# ${title}`) : `# ${title}\n\n${body}`);
}

/** A link from page `from` to page `to`, relative, as pages write them: `../notes/pi`; a folder's own page is its folder, `notes/`. */
export function relativeLink(from: string, to: string): string {
  const base = from.split("/").slice(0, -1); // the folder `from` is in (a folder's own page is in its folder)
  const target = to.split("/");
  const own = target.at(-1) === "index";
  const folders = own ? target.slice(0, -1) : target;
  let common = 0;
  while (common < base.length && common < folders.length - (own ? 0 : 1) && base[common] === folders[common]) common++;
  const up = "../".repeat(base.length - common);
  const rest = folders.slice(common).join("/");
  return own ? `${up}${rest}${rest ? "/" : ""}` || "./" : `${up}${rest}`;
}

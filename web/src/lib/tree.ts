import type { Folder, PageLink, ShareTarget } from "@/api";
import { folderOf, inFolder, isWithin } from "@/lib/pages";

/** `a/b/page` → `["a", "a/b"]`: the folders a page is in, outermost first. */
export function foldersAround(path: string): string[] {
  const segments = path.split("/");
  return segments.slice(1).map((_, i) => segments.slice(0, i + 1).join("/"));
}

const isIndexOf = (folder: Folder, page: PageLink) => page.path === (folder.path ? `${folder.path}/index` : "index");

export type Entry = { kind: "page"; page: PageLink } | { kind: "folder"; folder: Folder };

/** An entry's name in its folder's `order`: `name` for a page, `name/` for a folder. */
export const orderNameOf = (entry: Entry) => (entry.kind === "page" ? entry.page.path.split("/").pop()! : `${entry.folder.name}/`);

/** What's in a folder, in the order it shows (its `order`): its folders and pages, but not its own page (that's the folder). */
export function entriesOf(folder: Folder): Entry[] {
  const byName = new Map<string, Entry>();
  for (const sub of folder.folders) byName.set(`${sub.name}/`, { kind: "folder", folder: sub });
  for (const page of folder.pages) if (!isIndexOf(folder, page)) byName.set(page.path.split("/").pop()!, { kind: "page", page });
  const listed = folder.order.filter((name) => byName.has(name));
  // Pagefellow's order names everything; anything it misses still shows, after.
  return [...listed, ...[...byName.keys()].filter((name) => !listed.includes(name))].map((name) => byName.get(name)!);
}

/** Every page in the tree, in reading order, with the titles of the folders it's in (a folder's own page first). */
export function allPages(folder: Folder, trail: string[] = []): { page: PageLink; folders: string[] }[] {
  const own = indexPageOf(folder);
  return [
    ...(own ? [{ page: own, folders: trail }] : []),
    ...entriesOf(folder).flatMap((entry) =>
      entry.kind === "page" ? [{ page: entry.page, folders: trail }] : allPages(entry.folder, [...trail, entry.folder.title]),
    ),
  ];
}

/** Every page as a place another can go inside, in reading order: its path, which theirs goes on from. */
export function allPlaces(folder: Folder): { path: string; title: string; folder: boolean }[] {
  return entriesOf(folder).flatMap((entry) =>
    entry.kind === "page"
      ? [{ path: entry.page.path, title: entry.page.title, folder: false }]
      : [{ path: entry.folder.path, title: entry.folder.title, folder: hasPagesInside(entry.folder) }, ...allPlaces(entry.folder)],
  );
}

export function findFolder(root: Folder, path: string): Folder | undefined {
  if (root.path === path) return root;
  for (const sub of root.folders) {
    if (path === sub.path || path.startsWith(`${sub.path}/`)) return findFolder(sub, path);
  }
  return undefined;
}

/** The folder's own page (its `index`), if it's written. */
export const indexPageOf = (folder: Folder) => folder.pages.find((p) => isIndexOf(folder, p));

/**
 * A folder is a page with pages inside: its own page's path (`notes/index`; the top's is Home). A
 * folder always has one — Pagefellow gives a blank one until it's written.
 */
export const ownPageOf = (folder: Folder) => indexPageOf(folder)?.path ?? (folder.path ? `${folder.path}/index` : "index");

/** Whether a folder has pages inside (besides its own): it shows as a folder then, else as a page. */
export const hasPagesInside = (folder: Folder) => entriesOf(folder).length > 0;

/** The pages that have pages inside, by path (each shows with a folder's icon). Not Home: everything is inside it. */
export const pagesWithPagesInside = (tree: Folder) => new Set(allFolders(tree).filter(hasPagesInside).map(ownPageOf));

/** The page Home opens: the top-level page (`index`); without one (every page is in a folder), the first in the sidebar. */
export const homeOf = (tree: Folder) => allPages(tree)[0]?.page.path ?? "index";

/** Every folder below `root`, in reading order (a folder, then the folders in it). */
export function allFolders(root: Folder): Folder[] {
  return entriesOf(root).flatMap((entry) => (entry.kind === "folder" ? [entry.folder, ...allFolders(entry.folder)] : []));
}

export const pathOf = (entry: Entry) => (entry.kind === "page" ? entry.page.path : entry.folder.path);

/** A folder's own page (`index`, `notes/index`): it moves with its folder, never on its own. */
export const isFolderPage = (path: string) => path === "index" || path.endsWith("/index");

/** What sharing a page shares: a folder's own page stands for its folder (everything in it, as in the
 * tree); the top's own page stays a page (its folder would be everything). */
export function shareTargetOf(page: { path: string; title: string }): ShareTarget {
  const folder = folderOf(page.path);
  return isFolderPage(page.path) && folder
    ? { kind: "folder", path: folder, title: page.title }
    : { kind: "page", path: page.path, title: page.title };
}

/**
 * Whether `entry` can move inside the page at `folder` ("" is the top; any page can take pages, its
 * path as theirs goes on from it): somewhere else, never inside itself.
 */
export function canMoveInto(entry: Entry, folder: string): boolean {
  const path = pathOf(entry);
  if (folderOf(path) === folder) return false; // already there
  return !isWithin(folder, path) && !isFolderPage(path);
}

/** Where `entry` ends up when moved into `folder`: same name, new folder. */
export const movedInto = (entry: Entry, folder: string) => inFolder(folder, pathOf(entry).split("/").pop()!);

// ---- Order --------------------------------------------------------------------------------------

export type Place = "before" | "after";

/** `order` with `name` put just before or after `target` (names as in a folder's `order`). */
export function reordered(order: string[], name: string, target: string, place: Place): string[] {
  const rest = order.filter((n) => n !== name);
  const at = rest.indexOf(target);
  if (at === -1) return [...rest, name];
  rest.splice(place === "before" ? at : at + 1, 0, name);
  return rest;
}

/** `order` with `name` one step earlier (-1) or later (+1); unchanged at either end. */
export function stepped(order: string[], name: string, step: -1 | 1): string[] {
  const at = order.indexOf(name);
  const to = at + step;
  if (at === -1 || to < 0 || to >= order.length) return order;
  const next = [...order];
  [next[at], next[to]] = [next[to], next[at]];
  return next;
}

// ---- Spaces -------------------------------------------------------------------------------------

/** The spaces in the tree: folders that are projects with a page tree of their own. */
export const spacesOf = (tree: Folder) => allFolders(tree).filter((folder) => folder.space);

// ---- Filtering ----------------------------------------------------------------------------------

/**
 * The tree with only the pages whose title contains `query` (ignoring case) and the folders they're
 * in; a folder whose title matches keeps everything in it. Null when nothing matches.
 */
export function filterTree(root: Folder, query: string): Folder | null {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return root;
  const matches = (title: string) => title.toLocaleLowerCase().includes(needle);
  const keep = (folder: Folder, top: boolean): Folder | null => {
    if (!top && matches(folder.title)) return folder;
    const folders = folder.folders.map((sub) => keep(sub, false)).filter((sub): sub is Folder => sub !== null);
    const others = folder.pages.filter((page) => !isIndexOf(folder, page) && matches(page.title));
    const own = indexPageOf(folder);
    if (folders.length === 0 && others.length === 0 && !(top && own && matches(own.title))) return null;
    // A folder kept for what's in it keeps its own page (the folder is a link to it); the top's shows only if it matches.
    const keepOwn = own && (!top || matches(own.title));
    return { ...folder, folders, pages: [...(keepOwn ? [own] : []), ...others] };
  };
  return keep(root, true);
}

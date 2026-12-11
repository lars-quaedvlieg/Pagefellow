import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, Facet, Prec, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { inLiteral } from "./slash";

/**
 * A URL pasted into the page goes in as a link with a short name, as in Jira or Slack:
 * `[Attention Is All You Need](https://arxiv.org/abs/1706.03762)`. The name is a hub page's title for
 * a link to one of its pages (linked as pages link to each other), a short form for GitHub
 * (`owner/repo#12`), and otherwise the web page's own title, which Pagefellow looks up (while it does,
 * the URL shows as pasted, quieter); without one, its address, shortened (`arxiv.org/…/1706.03762`).
 *
 * Ctrl+Shift+V pastes the URL as it is, and Ctrl+Z after a paste gives it back: making it a link is an
 * undo step of its own (that works on a phone too, where both pastes hand over the same text). Pasted over selected text, the text becomes the
 * link's (lang-markdown's `pasteURLAsLink`); in code, math, front matter or a link, a URL stays as it is.
 */
export function pasteLinks(): Extension {
  return [lookingUp, Prec.high(handlers)];
}

/** What pasting links asks of the page around the editor. */
export interface LinkLookups {
  page(url: URL): { href: string; title: string } | null; // a page of this hub, and the link to it from this one
  title(url: string): Promise<string | null>; // a web page's title (Pagefellow loads it)
}

export const linkLookups = Facet.define<LinkLookups, LinkLookups | null>({ combine: (values) => values[0] ?? null });

const URL_ONLY = /^https?:\/\/\S+$/i;

let plainUntil = 0; // after Ctrl+Shift+V: the paste it makes is plain

const handlers = EditorView.domEventHandlers({
  keydown(event) {
    const v = event.key.toLowerCase() === "v" || event.code === "KeyV";
    plainUntil = v && event.shiftKey && (event.ctrlKey || event.metaKey) ? Date.now() + 1000 : 0;
    return false;
  },
  paste(event, view) {
    const data = event.clipboardData;
    const text = data?.getData("text/plain").trim() ?? "";
    if (!URL_ONLY.test(text) || data?.files.length || !view.state.facet(EditorView.editable)) return false;
    const plain = Date.now() < plainUntil;
    plainUntil = 0;
    const { state } = view;
    if (plain) {
      event.preventDefault();
      view.dispatch(state.replaceSelection(text), { userEvent: "input.paste", scrollIntoView: true });
      return true;
    }
    const { main } = state.selection;
    if (!main.empty || state.selection.ranges.length > 1 || staysAsIs(state, main.head)) return false;
    const url = URL.parse(text);
    if (!url) return false;
    event.preventDefault();
    pasteLink(view, url, text);
    return true;
  },
});

function staysAsIs(state: EditorState, pos: number): boolean {
  if (inLiteral(state, pos)) return true;
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent)
    if (node.name === "FrontMatter") return true;
  return false;
}

let pastes = 0;

function pasteLink(view: EditorView, url: URL, text: string) {
  const { from, to } = view.state.selection.main;
  const lookups = view.state.facet(linkLookups);
  const page = lookups?.page(url) ?? null;
  const known = page?.title ?? shortName(url);
  const id = ++pastes;
  // The URL first, as it was pasted; marked, so it's found again when its name is known.
  view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + text.length },
    effects: startLookup.of({ id, from, to: from + text.length }),
    userEvent: "input.paste",
    scrollIntoView: true,
  });
  if (known !== null || !lookups) return linked(view, id, text, known ?? addressName(url), page?.href ?? text);
  const done = (title: string | null) => linked(view, id, text, title ?? addressName(url), text);
  lookups.title(text).then(done, () => done(null));
}

/** The pasted URL becomes a link called `name` (an undo step of its own) — if it's still there as it was. */
function linked(view: EditorView, id: number, text: string, name: string, href: string) {
  const at = placeOf(view.state, id);
  const { doc, selection } = view.state;
  const intact = at && doc.sliceString(at.from, at.to) === text && !/\S/.test(doc.sliceString(at.to, at.to + 1)); // not typed onto
  if (!intact) return view.dispatch({ effects: endLookup.of(id) });
  const link = `[${linkText(name)}](${destination(href)})`;
  const after = selection.main.empty && selection.main.head === at.to; // the cursor after the URL: after the link
  view.dispatch({
    changes: { from: at.from, to: at.to, insert: link },
    selection: after ? { anchor: at.from + link.length } : undefined,
    effects: endLookup.of(id),
    annotations: isolateHistory.of("full"),
    userEvent: "input.paste",
  });
}

// ---- Pasted URLs while their title is looked up: marked, and followed as the text around them changes ----

const startLookup = StateEffect.define<{ id: number; from: number; to: number }>();
const endLookup = StateEffect.define<number>();

const lookingUp = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(names, tr) {
    names = names.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(startLookup)) {
        const { id, from, to } = effect.value;
        names = names.update({ add: [Decoration.mark({ class: "cm-link-looking-up", id }).range(from, to)] });
      }
      if (effect.is(endLookup)) names = names.update({ filter: (_, __, name) => name.spec.id !== effect.value });
    }
    return names;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function placeOf(state: EditorState, id: number): { from: number; to: number } | null {
  let at: { from: number; to: number } | null = null;
  state.field(lookingUp).between(0, state.doc.length, (from, to, name) => {
    if (name.spec.id === id) at = { from, to };
  });
  return at;
}

// ---- Names and addresses -------------------------------------------------------------------------

/** A short name for a URL from its shape alone, where there's a usual one (GitHub's); else null. */
export function shortName(url: URL): string | null {
  if (url.hostname !== "github.com" && url.hostname !== "www.github.com") return null;
  const [owner, repo, kind, ...rest] = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (!owner || !repo) return null; // a person's or organisation's page: its title
  const name = `${owner}/${repo}`;
  if (!kind) return name;
  if ((kind === "issues" || kind === "pull") && /^\d+$/.test(rest[0] ?? "")) return `${name}#${rest[0]}`;
  if (kind === "commit" && rest[0]) return `${name}@${rest[0].slice(0, 7)}`;
  if ((kind === "blob" || kind === "tree") && rest.length > 1) return `${name}/${rest.slice(1).join("/")}`; // past the branch
  return null;
}

/** A URL by its address, shortened: the site, and the last part of the path. */
export function addressName(url: URL): string {
  const site = url.hostname.replace(/^www\./, "");
  const parts = url.pathname.split("/").filter(Boolean);
  if (!parts.length) return site;
  let last = decodeURIComponent(parts.at(-1)!);
  if (last.length > 40) last = `${last.slice(0, 39)}…`;
  return parts.length === 1 ? `${site}/${last}` : `${site}/…/${last}`;
}

/** Text as a link's name: what Markdown (and math) would read as markup is escaped. */
export const linkText = (text: string) => text.replace(/[\\`*_[\]<>$~|]/g, "\\$&");

/** A URL as a link's destination: brackets that don't pair, spaces and `<>` encoded, so it ends where it should. */
export function destination(href: string): string {
  let depth = 0;
  for (const char of href) {
    depth += char === "(" ? 1 : char === ")" ? -1 : 0;
    if (depth < 0) break;
  }
  const encoded = href.replace(/[ <>]/g, percent);
  return depth === 0 ? encoded : encoded.replace(/[()]/g, percent);
}

const percent = (char: string) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`; // (encodeURIComponent leaves brackets)

/**
 * A page's front matter: YAML between `---` lines at its very top, as Obsidian, Jekyll and Hugo
 * write it — the backend's rule too (`pagefellow/properties.py`): `---` on the first line, then lines that
 * look like YAML (`key: value`, `- item`, indented lines, comments; no blank lines), closed by `---`
 * or `...`. Anything else at the top is Markdown (a rule, a heading).
 */
export const OPEN = /^---[ \t]*$/;
export const CLOSE = /^(---|\.\.\.)[ \t]*$/;
export const YAML_LINE = /^([ \t]*#.*|[ \t]*-([ \t].*)?|[^\s#:-][^:]*:([ \t].*)?|[ \t]+\S.*)$/;

/** The front matter's YAML (null without one), the text it takes up (dashes and all), and the Markdown after. */
export function splitFrontMatter(markdown: string): { yaml: string | null; head: string; body: string } {
  const lines = markdown.split("\n");
  if (lines.length >= 3 && OPEN.test(lines[0]) && YAML_LINE.test(lines[1])) {
    for (let n = 1; n < lines.length; n++) {
      if (CLOSE.test(lines[n])) {
        const head = lines.slice(0, n + 1).join("\n") + "\n";
        return { yaml: lines.slice(1, n).join("\n"), head, body: markdown.slice(head.length) };
      }
      if (!YAML_LINE.test(lines[n])) break;
    }
  }
  return { yaml: null, head: "", body: markdown };
}

/** The top-level properties, read simply, for showing: `key: value`, and lists (`- item` lines or `[a, b]`) as "a, b". */
export function readProperties(yaml: string): [string, string][] {
  const found: [string, string][] = [];
  for (const line of yaml.split("\n")) {
    const property = /^([^\s#:-][^:]*):[ \t]*(.*)$/.exec(line);
    const item = /^[ \t]*-[ \t]+(.*)$/.exec(line);
    if (property) found.push([property[1].trim(), property[2].replace(/^\[(.*)\]$/, "$1").trim()]);
    else if (item && found.length) {
      const last = found[found.length - 1];
      last[1] = last[1] ? `${last[1]}, ${item[1].trim()}` : item[1].trim();
    }
  }
  return found;
}

// ---- The page's icon: `icon:` (`pagefellow/properties.py` reads it the same way) ----------------------

const ICON_FILE = /^\/\.files\/[a-z0-9-]+\.(?:png|jpg|gif|webp|avif|svg)$/; // a picture Pagefellow keeps: never one from elsewhere, nor a PDF
const ICON_TEXT = 16; // characters at most: an emoji is a few (👩🏽‍💻 is 4); words aren't icons
const ICON_LINE = /^icon[ \t]*:[ \t]*(.*)$/;

/** A page's icon: an emoji (or a few characters), or an image Pagefellow keeps (`/.files/…`); null without one. */
export function iconOf(markdown: string): string | null {
  const { yaml } = splitFrontMatter(markdown);
  const line = yaml?.split("\n").find((l) => ICON_LINE.test(l));
  const icon = line
    ? unquoted(
        ICON_LINE.exec(line)![1]
          .replace(/[ \t]+#.*$/, "")
          .trim(),
      )
    : "";
  if (!icon) return null;
  if (icon.startsWith("/")) return ICON_FILE.test(icon) ? icon : null;
  return [...icon].length <= ICON_TEXT ? icon : null;
}

/** The change to the text that sets a page's icon, or takes it out (null): its `icon:` line, in a front
 * matter made (or taken out, left empty) as needed. Only those lines change, so it merges with edits. */
export function iconChange(markdown: string, icon: string | null): { from: number; to: number; insert: string } | null {
  const { yaml, head } = splitFrontMatter(markdown);
  const line = icon === null ? null : `icon: ${yamlText(icon)}`;
  if (yaml === null) return line ? { from: 0, to: 0, insert: `---\n${line}\n---\n` } : null;
  const lines = yaml.split("\n");
  let at = markdown.indexOf("\n") + 1; // where the YAML starts, after the opening `---`
  const n = lines.findIndex((l) => ICON_LINE.test(l));
  for (let i = 0; i < n; i++) at += lines[i].length + 1;
  if (n < 0) return line ? { from: at, to: at, insert: `${line}\n` } : null;
  if (line) return { from: at, to: at + lines[n].length, insert: line };
  if (lines.length === 1) return { from: 0, to: head.length, insert: "" }; // nothing else in it: the front matter goes too
  return { from: at, to: at + lines[n].length + 1, insert: "" };
}

/** As a YAML value: quoted where YAML would read it as something else (`#️⃣` would be a comment). */
const yamlText = (text: string) => (/^[-?:,[\]{}#&*!|>'"%@`\s]|: | #|\s$/.test(text) ? JSON.stringify(text) : text);

function unquoted(value: string): string {
  if (/^".*"$/.test(value)) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }
  return /^'.*'$/.test(value) ? value.slice(1, -1).replace(/''/g, "'") : value;
}

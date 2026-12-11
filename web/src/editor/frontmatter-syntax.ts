import type { MarkdownConfig } from "@lezer/markdown";
import { styleTags, tags } from "@lezer/highlight";
import { CLOSE, OPEN, YAML_LINE } from "@/lib/front-matter";

/**
 * Front matter in the Markdown parser: a `FrontMatter` block at the very top, its `---` lines as
 * `FrontMatterMark`s (`lib/front-matter.ts` has the rule). The parser can only look one line
 * ahead, so it takes YAML-looking lines one at a time: a page that only starts with a rule stays
 * Markdown, and front matter still being typed (not closed yet) has one mark, and shows as source.
 */
export const frontMatterSyntax: MarkdownConfig = {
  defineNodes: [{ name: "FrontMatter", block: true }, { name: "FrontMatterMark" }],
  props: [styleTags({ FrontMatterMark: tags.processingInstruction })],
  parseBlock: [
    {
      name: "FrontMatter",
      before: "HorizontalRule",
      parse(cx, line) {
        if (cx.lineStart !== 0 || !OPEN.test(line.text) || !YAML_LINE.test(cx.peekLine())) return false;
        const marks = [cx.elt("FrontMatterMark", 0, line.text.trimEnd().length)];
        let end = line.text.length;
        while (cx.nextLine()) {
          if (CLOSE.test(line.text)) {
            marks.push(cx.elt("FrontMatterMark", cx.lineStart, cx.lineStart + line.text.trimEnd().length));
            end = cx.lineStart + line.text.length;
            cx.nextLine();
            break;
          }
          end = cx.lineStart + line.text.length;
          const next = cx.peekLine();
          if (!YAML_LINE.test(next) && !CLOSE.test(next)) {
            cx.nextLine(); // not closed: it ends here
            break;
          }
        }
        cx.addElement(cx.elt("FrontMatter", 0, end, marks));
        return true;
      },
    },
  ],
};

import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, Facet, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { iconOf } from "@/lib/front-matter";

/**
 * A page's icon (`icon:` in its front matter) before the text of its `# Title`, as big as the title:
 * an emoji, or an image Pagefellow keeps. Editing, a click on it opens the picker (the page around the
 * editor shows it: `IconHandlers`). The front matter's properties row leaves the icon out.
 */
export function titleIcon(): Extension {
  return shown;
}

/** What the icon asks of the page around the editor. */
export interface IconHandlers {
  pick(at: DOMRect): void; // the picker, beside `at`
}

export const iconHandlers = Facet.define<IconHandlers, IconHandlers | null>({ combine: (values) => values[0] ?? null });

/** Where the title's text starts (after `# `): the first `# Heading` at the top level, as Pagefellow reads titles. */
export function titleTextAt(state: EditorState): number | null {
  for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
    if (node.name !== "ATXHeading1") continue;
    const mark = node.getChild("HeaderMark");
    if (!mark) return null;
    return mark.to + /^[ \t]*/.exec(state.sliceDoc(mark.to, node.to))![0].length;
  }
  return null;
}

function decorations(state: EditorState): DecorationSet {
  const icon = iconOf(state.doc.sliceString(0, 8000)); // front matter is at the top, and short
  const at = icon ? titleTextAt(state) : null;
  if (!icon || at === null) return Decoration.none;
  const widget = new TitleIconWidget(icon, state.facet(EditorView.editable));
  return Decoration.set([Decoration.widget({ widget, side: -1 }).range(at)]);
}

const shown = StateField.define<DecorationSet>({
  create: decorations,
  // Also as the page is parsed (it is after it opens): that's when its title is found.
  update: (icons, tr) =>
    tr.docChanged || tr.reconfigured || syntaxTree(tr.state) !== syntaxTree(tr.startState) ? decorations(tr.state) : icons,
  provide: (field) => EditorView.decorations.from(field),
});

class TitleIconWidget extends WidgetType {
  constructor(
    readonly icon: string,
    readonly editable: boolean,
  ) {
    super();
  }
  eq(other: TitleIconWidget) {
    return other.icon === this.icon && other.editable === this.editable;
  }
  toDOM(view: EditorView) {
    const box = document.createElement(this.editable ? "button" : "span");
    box.className = "cm-title-icon";
    if (this.icon.startsWith("/.files/")) box.append(Object.assign(document.createElement("img"), { src: this.icon, alt: "" }));
    else box.textContent = this.icon;
    if (!this.editable) {
      box.setAttribute("aria-hidden", "true"); // the title says what the page is
      return box;
    }
    Object.assign(box, { type: "button", title: "Change icon" });
    box.setAttribute("aria-label", "Change the page's icon");
    box.addEventListener("mousedown", (event) => event.preventDefault()); // the cursor stays where it is
    box.addEventListener("click", () => view.state.facet(iconHandlers)?.pick(box.getBoundingClientRect()));
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

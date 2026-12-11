import { type EditorState, type Extension, StateEffect, StateField } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";

/**
 * What the person is doing with the page: whether they're in it (focused), and whether the
 * mouse is down. Markdown only shows for someone editing, and never changes under the pointer
 * while the mouse is down — a click mustn't shift text (from Atomic Editor, MIT).
 */

const setFocused = StateEffect.define<boolean>();
const setPointerDown = StateEffect.define<boolean>();

export const interaction = StateField.define({
  create: () => ({ focused: false, pointerDown: false }),
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setFocused)) value = { ...value, focused: effect.value };
      if (effect.is(setPointerDown)) value = { ...value, pointerDown: effect.value };
    }
    return value;
  },
});

/**
 * Stop holding still: for a click on a rendered block, which is replaced by its source anyway.
 * Held, the cursor would sit inside a widget, where the browser's selection can't follow it —
 * and the editor would take the browser's nearest position instead, so typing lands elsewhere.
 */
export const showNow = () => setPointerDown.of(false);

/**
 * Whether the editor has focus, as of this transaction: for focus given back with a new selection
 * (`view.focus()` first). The editor itself notices a moment later — meanwhile the selection would
 * sit inside a rendered block (its Markdown shows only while editing), and the browser's nearest
 * position would win, so typing lands elsewhere.
 */
export const focusedNow = (view: EditorView) => setFocused.of(view.hasFocus);

/** Someone is editing: the page is editable and they're in it. */
export const isEditing = (state: EditorState) => state.field(interaction).focused && state.facet(EditorView.editable);

const trackFocus = EditorView.focusChangeEffect.of((_, focusing) => setFocused.of(focusing));

const trackPointer = ViewPlugin.define((view) => {
  const down = (event: PointerEvent) => {
    if (event.button === 0) view.dispatch({ effects: setPointerDown.of(true) });
  };
  // After the editor has handled the release (and placed the cursor), so text moves only then.
  const up = () => {
    if (view.state.field(interaction).pointerDown) setTimeout(() => view.dispatch({ effects: setPointerDown.of(false) }));
  };
  view.contentDOM.addEventListener("pointerdown", down, true); // before the editor moves the cursor
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up); // a touch that became a scroll
  return {
    destroy() {
      view.contentDOM.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    },
  };
});

export const trackInteraction: Extension = [interaction, trackFocus, trackPointer];

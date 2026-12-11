import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { useLatest } from "@/hooks/use-latest";

const NEAR = 8; // px: this close to the end is at the end (zoomed in, positions have fractions)
const ROOM = 16; // px left free above a comment that's shown from its start
const BAR = 48; // px: the phone's bar, over the top of the thread
const PRESS_MS = 500; // what changes size this soon after a press in the thread, the person opened or closed

/**
 * Shows a thread from its end, as a chat: it opens there, and stays there as things are drawn and come
 * in (math, an agent's steps, its answer). `unseen` are the comments new to the person, oldest first:
 * the first one's start stays in view, so a long answer is read from its first line.
 *
 * Where the person scrolls to, or opens something (an agent's steps, another branch), it stays, until
 * they're at the end again or reply (`toEnd`). `newBelow`: something new is further down; `toNew` goes there.
 *
 * `pane` holds the thread and scrolls, with the reply box after it; on a phone the whole page scrolls.
 */
export function useAtEnd(pane: RefObject<HTMLElement | null>, phone: boolean, unseen: string[]) {
  const [newBelow, setNewBelow] = useState(false);
  const latest = useLatest(unseen); // before the effects below, which read it
  const view = useRef({ update: () => {}, toEnd: () => {}, toNew: () => {} });

  useLayoutEffect(() => {
    const thread = pane.current!;
    const box = phone ? document.scrollingElement! : thread;
    let following = true;
    let placed = -1; // where this left it
    let height = 0; // the thread's, as last seen
    let pressed = -PRESS_MS; // when the person last pressed something in the thread
    let passed = ""; // the last comment they came to the end of

    const atEnd = () => box.scrollHeight - box.scrollTop - box.clientHeight < NEAR;
    // How far down the window a comment starts, where one shown from its start does, and where the thread ends.
    const start = () => (phone ? BAR : box.getBoundingClientRect().top) + ROOM;
    const topOf = (comment: string) =>
      thread.querySelector(`[data-comment="${CSS.escape(comment)}"]`)?.getBoundingClientRect().top ?? start();
    const bottom = () => thread.nextElementSibling?.getBoundingClientRect().top ?? window.innerHeight;

    const news = () => latest.current.slice(latest.current.indexOf(passed) + 1);
    const nextBelow = () => news().find((comment) => topOf(comment) > bottom() - 2 * ROOM);
    const look = () => setNewBelow(!!nextBelow());
    const place = () => {
      box.scrollTop = box.scrollHeight;
      const [first] = news();
      if (first) box.scrollTop += Math.min(0, topOf(first) - start());
      placed = box.scrollTop;
    };
    const update = () => {
      height = box.scrollHeight;
      if (following && performance.now() - pressed > PRESS_MS) place();
      else following = atEnd();
      look();
    };
    view.current = {
      update,
      toEnd: () => {
        passed = latest.current.at(-1) ?? "";
        following = true;
        place();
        look();
      },
      toNew: () => {
        const next = nextBelow();
        if (next) box.scrollTop += topOf(next) - start();
      },
    };

    const onScroll = () => {
      // Moved as the thread changed size, it wasn't the person: the browser keeps the text in view where
      // it is while what's above it is drawn.
      if (Math.abs(box.scrollTop - placed) > 1 && box.scrollHeight === height) {
        following = atEnd();
        if (following) passed = latest.current.at(-1) ?? "";
      }
      look();
    };
    const onPress = () => (pressed = performance.now());
    const scrolls = phone ? document : box; // where the whole page's scrolling is told
    scrolls.addEventListener("scroll", onScroll, { passive: true });
    thread.addEventListener("click", onPress);
    const sizes = new ResizeObserver(update);
    sizes.observe(box);
    sizes.observe(thread.firstElementChild!);
    return () => {
      scrolls.removeEventListener("scroll", onScroll);
      thread.removeEventListener("click", onPress);
      sizes.disconnect();
    };
  }, [pane, phone, latest]);

  // What's new is known only once the inbox has loaded: by then the thread may show already.
  const firstUnseen = unseen[0];
  useLayoutEffect(() => view.current.update(), [firstUnseen]);

  return { newBelow, toEnd: () => view.current.toEnd(), toNew: () => view.current.toNew() };
}

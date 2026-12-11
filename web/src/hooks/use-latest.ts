import { useLayoutEffect, useRef } from "react";

/**
 * A ref to `value` as of the last render on screen: for functions made once (an editor's handlers,
 * an Undo that runs later) that need what's current when they run. Set once the render is committed,
 * not while rendering: a render React throws away would otherwise leave its values in it.
 */
export function useLatest<T>(value: T) {
  const latest = useRef(value);
  useLayoutEffect(() => {
    latest.current = value;
  });
  return latest;
}

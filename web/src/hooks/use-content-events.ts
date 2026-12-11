import { useEffect, useEffectEvent } from "react";
import { type Changes, hubChanges } from "@/changes";

/** Calls `onChange` with what changed at Pagefellow (null: anything may have), for as long as it's shown. */
export function useContentEvents(onChange: (changes: Changes) => void) {
  const changed = useEffectEvent(onChange); // the latest `onChange`, with one subscription for as long as it's shown
  useEffect(() => hubChanges.subscribe((changes) => changed(changes)), []);
}

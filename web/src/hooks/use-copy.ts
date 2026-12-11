import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

const SAID_MS = 1500; // how long a copy button says it copied

/**
 * Copies text to the clipboard; `copied` is true for a moment after, for the button to say so.
 * A browser that refuses (no clipboard on a page without HTTPS, permission denied) is told in a notice.
 */
export function useCopy(): [copied: boolean, copy: (text: string) => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = (text: string) => {
    const refused = () => void toast.error("Couldn't copy it");
    if (!navigator.clipboard) return refused();
    navigator.clipboard.writeText(text).then(() => {
      clearTimeout(timer.current);
      setCopied(true);
      timer.current = setTimeout(() => setCopied(false), SAID_MS);
    }, refused);
  };
  return [copied, copy];
}

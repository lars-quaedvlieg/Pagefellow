import { useRef, useState } from "react";
import type { AgentChoice } from "@/api";
import { AskAgent } from "@/agents/AskAgent";
import { asksAgent } from "@/agents/asking";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { styleOf, toggleIn } from "@/editor/bold-italic";
import { cn } from "@/lib/utils";
import { DictateButton, DictationStatus, useDictate } from "@/recordings/DictateButton";
import { AttachButton, AttachedFiles, useAttachments } from "./Attachments";

interface Props {
  label: string; // what the box is for, for screen readers: "Comment", "Reply"
  submitLabel: string;
  // false: not sent, keep the text. agent: what an @agent in it runs with (null: it doesn't ask, or Pagefellow decides)
  onSubmit: (body: string, agent: AgentChoice | null) => Promise<boolean>;
  onCancel?: () => void;
  autoFocus?: boolean;
  canAsk?: boolean; // offers @agent: a comment with it asks the agent, who answers in the thread
  thread?: AgentChoice | null; // what the answer it follows ran with: a follow-up starts from it
  steers?: boolean; // an @agent in it reaches the agent at work above, which runs as it does: nothing to choose
  above?: (asks: boolean, sending: boolean) => React.ReactNode; // over the box, by whether it asks @agent: where it goes
  given?: { markdown: string; files: File[] }; // what it's about, shared from another app: goes after the words, or without any
  cancelLabel?: string;
}

/** Writing a comment or a reply: Ctrl+Enter sends, Escape cancels; Ctrl+B and Ctrl+I as in a page. Asking @agent, the box says what it runs with.
 * Pictures and files go with it, by the paperclip, a paste or a drop: linked in its text, after the words.
 * Where Pagefellow records, it can be dictated too: what's said is typed where the cursor is. */
export function CommentBox({
  label,
  submitLabel,
  onSubmit,
  onCancel,
  autoFocus,
  canAsk,
  thread = null,
  steers = false,
  above,
  given,
  cancelLabel = "Cancel",
}: Props) {
  const [body, setBody] = useState("");
  const asks = !!canAsk && asksAgent(body);
  const [picked, setPicked] = useState<AgentChoice | null>(null); // for this ask; null: where it starts
  const box = useRef<HTMLTextAreaElement>(null);
  const dictate = useDictate(box, body, setBody);
  const dictating = dictate.now !== null; // the box is the dictation's until it's all written down
  // "@agent " where the cursor is (at the start of an empty box), then on typing.
  const mention = () => {
    if (dictating) return;
    const field = box.current;
    const at = field?.selectionStart ?? body.length;
    const before = body.slice(0, at);
    const insert = `${before && !/\s$/.test(before) ? " " : ""}@agent `;
    const next = before + insert + body.slice(field?.selectionEnd ?? at);
    setBody(next);
    requestAnimationFrame(() => {
      field?.focus();
      field?.setSelectionRange(at + insert.length, at + insert.length);
    });
  };
  const [sending, setSending] = useState(false);
  const attachments = useAttachments(sending, given?.files);
  const empty = !body.trim() && !given?.markdown && !attachments.files.length;
  const submit = async () => {
    if (empty || sending || dictating) return;
    setSending(true);
    const text = await attachments.send([body.trim(), given?.markdown].filter(Boolean).join("\n\n"));
    if (text !== null && (await onSubmit(text, asks ? (picked ?? null) : null))) {
      setBody("");
      setPicked(null);
      attachments.clear();
    }
    setSending(false);
  };
  const cancel =
    onCancel &&
    (() => {
      attachments.stop(); // a comment whose files are still going up isn't sent
      onCancel();
    });
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2" onClick={(event) => event.stopPropagation()} {...attachments.dropTarget}>
      {above?.(asks, sending)}
      <div className="relative">
        <Textarea
          ref={box}
          aria-label={label}
          placeholder={canAsk ? `${label}… (@agent asks the agent)` : `${label}…`}
          value={body}
          readOnly={dictating || sending}
          autoFocus={autoFocus}
          onChange={(event) => setBody(event.target.value)}
          onPaste={attachments.onPaste}
          onKeyDown={(event) => {
            const style = styleOf(event);
            if (style) {
              event.preventDefault();
              event.stopPropagation(); // Ctrl+B elsewhere: the sidebar
              toggleIn(event.currentTarget, style);
            }
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              void submit();
            }
            if (event.key === "Escape" && cancel) {
              event.preventDefault();
              cancel();
            }
          }}
          className={cn("min-h-16 text-sm", dictate.offered && "pr-10", attachments.dropping && "border-ring ring-3 ring-ring/50")}
        />
        <DictateButton dictate={dictate} className="absolute right-1.5 bottom-1.5" />
      </div>
      <DictationStatus now={dictate.now} />
      <AttachedFiles attachments={attachments} sending={sending} />
      <div className="flex flex-wrap justify-end gap-2">
        <div className="mr-auto flex min-w-0 items-center gap-1">
          <AttachButton attachments={attachments} disabled={sending} />
          {canAsk && <AskAgent onMention={mention} asks={asks && !steers} thread={thread} picked={picked} onPick={setPicked} />}
        </div>
        {cancel && (
          <Button variant="ghost" size="sm" onClick={cancel}>
            {cancelLabel}
          </Button>
        )}
        <Button size="sm" onClick={submit} disabled={empty || sending || dictating}>
          {submitLabel}
        </Button>
      </div>
    </div>
  );
}

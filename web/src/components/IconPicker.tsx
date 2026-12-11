import { ImageUp, Trash2 } from "lucide-react";
import { useRef } from "react";
import { toast } from "sonner";
import { problemOf, uploadFile } from "@/api";
import { Button } from "@/components/ui/button";
import { EmojiPicker, EmojiPickerContent, EmojiPickerFooter, EmojiPickerSearch } from "@/components/ui/emoji-picker";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";

// The emoji data (Emojibase), from Pagefellow rather than a CDN: `vite.config.ts` puts it there.
const EMOJIBASE = "/assets/emojibase";

interface Props {
  at: DOMRect; // what it opened from: the icon, "Add icon", or where "/icon" was typed
  current: string | null;
  onPick: (icon: string | null) => void; // null: no icon
  onClose: () => void;
}

/** A page's icon to pick: an emoji (searched by name), or an image of one's own; or none. */
export function IconPicker({ at, current, onPick, onClose }: Props) {
  const anchor = useRef({ getBoundingClientRect: () => at });
  const content = useRef<HTMLDivElement>(null);

  const upload = () => {
    const input = Object.assign(document.createElement("input"), { type: "file", accept: "image/*" });
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return;
      uploadFile(file).then(
        (stored) => onPick(stored.url),
        (error) => toast.error(`Couldn't use ${file.name}: ${problemOf(error)}`),
      );
    });
    input.click(); // still inside the click that chose it, so the browser lets it open
  };

  return (
    <Popover open onOpenChange={(open) => !open && onClose()}>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        ref={content}
        align="start"
        className="w-auto p-0"
        // From "/icon", the editor takes focus back as the menu closes: the search takes it once that's
        // done, and the picker closes on Escape, a click elsewhere, or a pick — not on focus moving.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          requestAnimationFrame(() => content.current?.querySelector("input")?.focus());
        }}
        onFocusOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <EmojiPicker className="h-80" emojibaseUrl={EMOJIBASE} onEmojiSelect={({ emoji }) => onPick(emoji)}>
          <EmojiPickerSearch placeholder="Search emoji…" aria-label="Search emoji" />
          <EmojiPickerContent />
          <EmojiPickerFooter />
        </EmojiPicker>
        <div className="flex gap-1 border-t p-1">
          <Button variant="ghost" size="sm" onClick={upload}>
            <ImageUp /> Upload an image
          </Button>
          {current && (
            <Button variant="ghost" size="sm" className="ml-auto" onClick={() => onPick(null)}>
              <Trash2 /> Remove
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

import type { ShareChange } from "@/api";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

type Asks = NonNullable<ShareChange["agent"]>;

const CHOICES: { value: Asks; label: string }[] = [
  { value: "off", label: "No" },
  { value: "approve", label: "With my OK" },
  { value: "run", label: "Right away" },
];

/** In a share's settings: whether its guests may ask @agent in their comments. */
export function GuestsAsk({ value, onChange }: { value: Asks; onChange: (value: Asks) => void }) {
  return (
    <div className="-mt-1 grid gap-1.5">
      <div className="grid gap-0.5">
        <Label id="share-agent">They can ask @agent</Label>
        <p className="text-xs text-muted-foreground">
          In a comment; it answers in the thread. It runs as yours do: the shell, your files, every page, and the thread's earlier agent
          conversations. Only for people you trust with all of that. It runs on your Claude plan. With your OK, it waits for you to approve
          each ask.
        </p>
      </div>
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        value={value}
        onValueChange={(next: Asks | "") => next && onChange(next)}
        aria-labelledby="share-agent"
        className="w-full"
      >
        {CHOICES.map(({ value, label }) => (
          <ToggleGroupItem key={value} value={value} className="flex-1">
            {label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}

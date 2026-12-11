import { Monitor, Moon, RefreshCw, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { AgentDefaults } from "@/agents/AgentDefaults";
import { describe } from "@/components/ConnectionBadge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { words } from "@/editor/bionic";
import { useNow } from "@/hooks/use-now";
import { useMe } from "@/me";
import { useConnection } from "@/offline/connection";
import { refresh } from "@/offline/sync";
import { type Theme, updateSettings, useSettings } from "@/settings";

const THEME_CHOICES: { value: Theme; label: string; icon: typeof Sun }[] = [
  { value: "system", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

/** The settings (`settings.ts`), which apply as they change. */
export function SettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const settings = useSettings();
  const { guest, agents } = useMe();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Theme and reading are saved on this device.</DialogDescription>
        </DialogHeader>
        <section className="grid gap-2">
          <h3 className="text-sm font-medium">Theme</h3>
          <ToggleGroup
            type="single"
            variant="outline"
            value={settings.theme}
            // Clicking the chosen one again would choose nothing: keep it.
            onValueChange={(value: Theme | "") => value && updateSettings({ theme: value })}
            aria-label="Theme"
            className="w-full"
          >
            {THEME_CHOICES.map(({ value, label, icon: Icon }) => (
              <ToggleGroupItem key={value} value={value} className="flex-1">
                <Icon />
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </section>
        <section className="grid gap-2">
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="bionic-reading" className="text-sm font-medium">
              Bionic reading
            </Label>
            <Switch id="bionic-reading" checked={settings.bionicReading} onCheckedChange={(on) => updateSettings({ bionicReading: on })} />
          </div>
          <p className="text-sm text-muted-foreground">
            The start of each word in bold, so the eye can skim. Code, math, links and headings stay as they are; the page itself doesn't
            change.
          </p>
          <p aria-hidden className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
            <Bionic text="Your eyes follow the bold starts and fill in the rest of each word." />
          </p>
        </section>
        {!guest && agents && <AgentDefaults />}
        <OfflineSection />
      </DialogContent>
    </Dialog>
  );
}

/** `text` as bionic reading shows it, for the example. */
function Bionic({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let pos = 0;
  for (const word of words(text)) {
    parts.push(
      text.slice(pos, word.from),
      <b key={word.from} className="font-semibold">
        {text.slice(word.from, word.boldTo)}
      </b>,
    );
    pos = word.boldTo;
  }
  parts.push(text.slice(pos));
  return parts;
}

/** The person's: this device keeps Pagefellow for offline use; when it last caught up, and catching up now. */
function OfflineSection() {
  const { guest } = useMe();
  const state = useConnection();
  const now = useNow(60_000);
  if (guest) return null;
  return (
    <section className="grid gap-2">
      <div className="flex items-center justify-between gap-4">
        <h3 className="text-sm font-medium">Offline</h3>
        <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={state.syncing || state.reach !== "online"}>
          <RefreshCw className={state.syncing ? "animate-spin" : undefined} />
          {state.syncing ? "Syncing" : "Sync now"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        This device keeps every page, comment and file in them, so Pagefellow works without a connection: edits, new pages and comments made
        offline are sent when it's back, merged with what changed meanwhile. {describe(state, now)}
        {state.waiting > 0 && ` ${state.waiting} change${state.waiting === 1 ? "" : "s"} still to sync.`}
      </p>
    </section>
  );
}

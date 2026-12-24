import { ChevronDown, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { type AgentChoice, type AgentSettings, problemOf } from "@/api";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useIsMobile } from "@/hooks/use-mobile";
import { useMe } from "@/me";
import { cn } from "@/lib/utils";
import { describeChoice, modelLabel, onlyReads, saveAgentDefaults, sameChoice } from "./asking";
import { SERVERS_NOTE, ServerSwitches } from "./ServerSwitches";

interface Props {
  settings: AgentSettings;
  value: AgentChoice; // what this ask runs with
  start: AgentChoice; // what it runs with unless the person changes it: the thread's last ask's, or the default
  thread: AgentChoice | null; // what the answer it follows ran with (none: nothing to follow)
  onChange: (choice: AgentChoice) => void;
}

/**
 * The model and effort an @agent ask runs with, and the person's MCP servers it gets, in the comment box: a chip
 * that says it, quiet until the person changes it for this ask; it opens a menu (a sheet from the bottom on a phone).
 */
export function AgentPicker({ settings, value, start, thread, onChange }: Props) {
  const mobile = useIsMobile();
  const changed = !sameChoice(value, start);
  const servers = (value.servers ?? []).map((name) => settings.servers.find((s) => s.name === name)?.label ?? name).join(", ");
  const trigger = (
    <Button
      variant={changed ? "secondary" : "ghost"}
      size="sm"
      className={cn("min-w-0 shrink", !changed && "text-muted-foreground")}
      aria-label={`Model and effort for this ask: ${modelLabel(value.model)}, ${value.effort}${servers ? `, with ${servers}` : ""}${onlyReads(value) ? ", read only" : ""}`}
      title="What the agent runs with: choose for this ask"
    >
      <span className="truncate">{describeChoice(value, settings.servers)}</span>
      <ChevronDown />
    </Button>
  );
  const form = <ChoiceForm settings={settings} value={value} start={start} thread={thread} onChange={onChange} />;
  if (mobile) {
    return (
      <Sheet>
        <SheetTrigger asChild>{trigger}</SheetTrigger>
        <SheetContent side="bottom" onClick={(event) => event.stopPropagation()}>
          <SheetHeader>
            <SheetTitle>What the agent runs with</SheetTitle>
            <SheetDescription>For this ask only.</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-6">{form}</div>
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Popover>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align="start" className="w-80" onClick={(event) => event.stopPropagation()}>
        <p className="mb-3 text-xs text-muted-foreground">What the agent runs with, for this ask only.</p>
        {form}
      </PopoverContent>
    </Popover>
  );
}

function ChoiceForm({ settings, value, start, thread, onChange }: Props) {
  const { guest } = useMe(); // a guest chooses for their asks; the defaults are the person's to set
  const [saving, setSaving] = useState(false);
  const isDefault = sameChoice(value, settings.person);
  const makeDefault = async () => {
    setSaving(true);
    try {
      await saveAgentDefaults({ person: value, guest: settings.guest });
      toast.success(`Your asks now run with ${describeChoice(value, settings.servers)} unless you choose`);
    } catch (error) {
      toast.error(problemOf(error));
    }
    setSaving(false);
  };
  return (
    <div className="grid gap-4">
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-sm font-medium">Model</legend>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={value.model}
          onValueChange={(model) => model && onChange({ ...value, model })}
          aria-label="Model"
          className="grid w-full grid-cols-2"
        >
          {settings.models.map((model) => (
            <ToggleGroupItem
              key={model.id}
              value={model.id}
              className="w-full data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
            >
              {model.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </fieldset>
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-sm font-medium">Effort</legend>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={0}
          value={value.effort}
          onValueChange={(effort: AgentChoice["effort"] | "") => effort && onChange({ ...value, effort })}
          aria-label="Effort"
          className="w-full"
        >
          {settings.efforts.map((effort) => (
            <ToggleGroupItem
              key={effort}
              value={effort}
              className="flex-1 px-1 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
            >
              {effort}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </fieldset>
      {!guest && settings.servers.length > 0 && (
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">MCP servers</legend>
          <p className="text-xs text-muted-foreground">{SERVERS_NOTE}</p>
          <ServerSwitches servers={settings.servers} value={value} onChange={onChange} className="max-h-48" />
        </fieldset>
      )}
      {thread && thread.model !== value.model && (
        <p className="flex gap-1.5 text-xs text-status-warning">
          <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
          <span>
            The answer it follows came from {modelLabel(thread.model)}. Another model can't use its cache: it reads the whole branch again.
          </span>
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs text-muted-foreground">
        <span>
          {guest ? "Default" : "Your default"}: {describeChoice(guest ? settings.guest : settings.person, settings.servers)}
        </span>
        <div className="flex gap-1">
          {!sameChoice(value, start) && (
            <Button variant="ghost" size="xs" onClick={() => onChange(start)} title={`Back to ${describeChoice(start, settings.servers)}`}>
              Reset
            </Button>
          )}
          {!guest && (
            <Button variant="outline" size="xs" onClick={makeDefault} disabled={isDefault || saving}>
              {isDefault ? "Your default" : "Make default"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

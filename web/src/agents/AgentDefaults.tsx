import { toast } from "sonner";
import { type AgentChoice, type AgentDefaultsChange, type AgentSettings, problemOf } from "@/api";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useConnection } from "@/offline/connection";
import { saveAgentDefaults, useAgentSettings } from "./asking";
import { ServersButton } from "./ServerSwitches";

/** In the person's settings: what @agent asks run with unless the asker chooses in the comment box (kept by Pagefellow, for every device). */
export function AgentDefaults() {
  const settings = useAgentSettings();
  const online = useConnection().reach === "online";
  if (!settings) return null;
  const saving = (change: Partial<AgentDefaultsChange>) =>
    saveAgentDefaults({ person: settings.person, guest: settings.guest, ...change }).catch((error) => toast.error(problemOf(error)));
  const save = (who: "person" | "guest" | "helper") => (choice: AgentChoice) => saving({ [who]: choice });
  return (
    <section className="grid gap-2">
      <h3 className="text-sm font-medium">Agents</h3>
      <DefaultRow label="Your asks" value={settings.person} settings={settings} disabled={!online} onChange={save("person")} />
      <DefaultRow label="Guests' asks" value={settings.guest} settings={settings} disabled={!online} onChange={save("guest")} />
      <DefaultRow label="Helpers" value={settings.helper} settings={settings} disabled={!online} onChange={save("helper")} />
      <p className="text-xs text-muted-foreground">
        What @agent runs with unless the asker chooses in the comment box; a follow-up keeps what the answer it follows used. Guests choose
        too, starting from theirs (but not your MCP servers: they get what you set here); helpers are the agents an agent asks with @agent
        in its comments. Every ask uses your plan. Saved on Pagefellow, for all your devices
        {online ? "." : ": changing them needs a connection."}
      </p>
      <label className="flex items-center justify-between gap-3 text-sm">
        <span>
          Go on after the usage limit
          <span className="block text-xs text-muted-foreground">
            An agent the plan&apos;s usage limit stopped goes on by itself once the limit resets. Off: it waits for you to say go on.
          </span>
        </span>
        <Switch checked={settings.after_limit} disabled={!online} onCheckedChange={(on) => saving({ after_limit: on })} />
      </label>
    </section>
  );
}

function DefaultRow(props: {
  label: string;
  value: AgentChoice;
  settings: AgentSettings;
  disabled: boolean;
  onChange: (choice: AgentChoice) => void;
}) {
  const { label, value, settings, disabled, onChange } = props;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-24 flex-1 text-sm">{label}</span>
      <Select value={value.model} onValueChange={(model) => onChange({ ...value, model })} disabled={disabled}>
        <SelectTrigger size="sm" className="w-32" aria-label={`${label}: model`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {settings.models.map((model) => (
            <SelectItem key={model.id} value={model.id}>
              {model.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={value.effort} onValueChange={(effort: AgentChoice["effort"]) => onChange({ ...value, effort })} disabled={disabled}>
        <SelectTrigger size="sm" className="w-24" aria-label={`${label}: effort`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {settings.efforts.map((effort) => (
            <SelectItem key={effort} value={effort}>
              {effort}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {settings.servers.length > 0 && (
        <div className="flex basis-full items-center justify-end gap-2">
          <span className="text-xs text-muted-foreground">MCP servers</span>
          <ServersButton label={label} servers={settings.servers} value={value} disabled={disabled} onChange={onChange} />
        </div>
      )}
    </div>
  );
}

import { toast } from "sonner";
import { type AgentChoice, type AgentSettings, problemOf } from "@/api";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useConnection } from "@/offline/connection";
import { saveAgentDefaults, useAgentSettings } from "./asking";

/** In the person's settings: what @agent asks run with unless the asker chooses in the comment box (kept by Pagefellow, for every device). */
export function AgentDefaults() {
  const settings = useAgentSettings();
  const online = useConnection().reach === "online";
  if (!settings) return null;
  const save = (who: "person" | "guest") => (choice: AgentChoice) =>
    saveAgentDefaults({ person: settings.person, guest: settings.guest, [who]: choice }).catch((error) => toast.error(problemOf(error)));
  return (
    <section className="grid gap-2">
      <h3 className="text-sm font-medium">Agents</h3>
      <DefaultRow label="Your asks" value={settings.person} settings={settings} disabled={!online} onChange={save("person")} />
      <DefaultRow label="Guests' asks" value={settings.guest} settings={settings} disabled={!online} onChange={save("guest")} />
      <p className="text-xs text-muted-foreground">
        What @agent runs with unless the asker chooses in the comment box; a follow-up keeps what the answer it follows used. Guests choose
        too, starting from theirs; every ask uses your plan. Saved on Pagefellow, for all your devices
        {online ? "." : ": changing them needs a connection."}
      </p>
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
    </div>
  );
}

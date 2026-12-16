import { ChevronDown, TriangleAlert } from "lucide-react";
import type { AgentChoice } from "@/api";
import { NAME } from "@/brand";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { type AgentServer, describeServers, switchServer } from "./asking";

interface Props {
  servers: AgentServer[]; // the person's, as the agent program last listed them
  value: AgentChoice;
  disabled?: boolean;
  onChange: (choice: AgentChoice) => void;
  className?: string; // how tall the list may grow before it scrolls
}

/** What's said of the servers, above their switches: what they are, and what each costs. */
export const SERVERS_NOTE = `Besides ${NAME}'s own, which every ask has. Each one on costs tokens at every step.`;

/**
 * Which of the person's MCP servers an ask gets besides Pagefellow's: a switch each, with where it's set up and,
 * if it isn't connected, what the agent program said of it.
 */
export function ServerSwitches({ servers, value, disabled, onChange, className }: Props) {
  const on = new Set(value.servers ?? []);
  const listed = servers.map((server) => server.name);
  const toggle = (name: string, wanted: boolean) => onChange(switchServer(value, listed, name, wanted));
  // pr-3: a Switch's hit area reaches 12px past it (after:-inset-x-3); with less, the list scrolls sideways on a click.
  return (
    <div className={cn("grid gap-2 overflow-y-auto pr-3", className ?? "max-h-64")}>
      {servers.map((server) => (
        <label key={server.name} className="flex items-center justify-between gap-3 text-sm">
          <span className="min-w-0">
            <span className="block truncate">{server.label}</span>
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              {server.where}
              {server.status && server.status !== "connected" && (
                <>
                  {server.where && " ·"}
                  <TriangleAlert className="size-3 shrink-0 text-status-warning" aria-hidden />
                  {server.status}
                </>
              )}
            </span>
          </span>
          <Switch
            checked={on.has(server.name)}
            disabled={disabled}
            onCheckedChange={(wanted) => toggle(server.name, wanted)}
            aria-label={server.where ? `${server.label} (${server.where})` : server.label}
          />
        </label>
      ))}
    </div>
  );
}

/** In Settings: a default's servers, behind a button that says which ("None", "Gmail +1"). */
export function ServersButton({ label, ...props }: Props & { label: string }) {
  const said = describeServers(props.value, props.servers) || "None";
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="w-32 justify-between"
          disabled={props.disabled}
          aria-label={`${label}: MCP servers, ${said}`}
        >
          <span className="truncate">{said}</span>
          <ChevronDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <p className="mb-1 text-sm font-medium">MCP servers: {label.toLowerCase()}</p>
        <p className="mb-3 text-xs text-muted-foreground">{SERVERS_NOTE}</p>
        <ServerSwitches {...props} />
      </PopoverContent>
    </Popover>
  );
}

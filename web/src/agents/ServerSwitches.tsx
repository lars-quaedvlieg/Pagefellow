import { ChevronDown, LoaderCircle, TriangleAlert } from "lucide-react";
import type { AgentChoice } from "@/api";
import { NAME } from "@/brand";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { type AgentServer, describeServers, mayHaveChanged, onlyReads, switchServer, useServersCheck } from "./asking";

/** What the switches set of an ask's choice, or a scheduled task's. */
export type ServersChoice = Pick<AgentChoice, "servers" | "read_only">;

interface Props<Choice extends ServersChoice> {
  servers: AgentServer[]; // the person's, as the agent program last listed them
  value: Choice;
  disabled?: boolean;
  onChange: (choice: Choice) => void;
  className?: string; // how tall the list may grow before it scrolls
}

/** What's said of the servers, above their switches: what they are, and what each costs. */
export const SERVERS_NOTE = `Besides ${NAME}'s own, which every ask has. Each one on costs tokens at every step.`;

/**
 * Which of the person's MCP servers an ask gets besides Pagefellow's: a switch each, with where it's set up (or the
 * other machine it runs on) and, if it isn't connected, what the agent program said of it, asked again as this opens. Under them, with any on: whether it may only read with them.
 */
export function ServerSwitches<Choice extends ServersChoice>({ servers, value, disabled, onChange, className }: Props<Choice>) {
  const checking = useServersCheck(servers);
  const on = new Set(value.servers ?? []);
  const listed = servers.map((server) => server.name);
  const toggle = (name: string, wanted: boolean) => onChange(switchServer(value, listed, name, wanted));
  // pr-3: a Switch's hit area reaches 12px past it (after:-inset-x-3); with less, the list scrolls sideways on a click.
  return (
    <div className="grid gap-2">
      <div className={cn("grid gap-2 overflow-y-auto pr-3", className ?? "max-h-64")}>
        {servers.map((server) => (
          <label key={server.name} className="flex items-center justify-between gap-3 text-sm">
            <span className="min-w-0">
              <span className="block truncate">{server.label}</span>
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                {placeOf(server)}
                {checking && mayHaveChanged(server) ? (
                  <>
                    {placeOf(server) && " ·"}
                    <LoaderCircle className="size-3 shrink-0 animate-spin" aria-hidden />
                    checking
                  </>
                ) : (
                  server.status &&
                  server.status !== "connected" && (
                    <>
                      {placeOf(server) && " ·"}
                      <TriangleAlert className="size-3 shrink-0 text-status-warning" aria-hidden />
                      {server.status}
                    </>
                  )
                )}
              </span>
            </span>
            <Switch
              checked={on.has(server.name)}
              disabled={disabled}
              onCheckedChange={(wanted) => toggle(server.name, wanted)}
              aria-label={placeOf(server) ? `${server.label} (${placeOf(server)})` : server.label}
            />
          </label>
        ))}
      </div>
      {on.size > 0 && (
        <label className="flex items-center justify-between gap-3 border-t pt-2 pr-3 text-sm">
          <span>
            Read only
            <span className="block text-xs text-muted-foreground">
              It gets only their tools that read: none that send, change or delete.
            </span>
          </span>
          <Switch
            checked={!!value.read_only}
            disabled={disabled}
            onCheckedChange={(wanted) => onChange({ ...value, read_only: wanted })}
            aria-label="Read only"
          />
        </label>
      )}
    </div>
  );
}

/** Where a server is, for the person: the other machine it runs on, or else where it's set up. */
const placeOf = (server: AgentServer) => (server.machine ? `on ${server.machine}` : server.where);

interface ButtonProps<Choice extends ServersChoice> extends Props<Choice> {
  label: string;
  from?: string; // whose servers these are, where the choice doesn't say which: "Your default's"
  align?: "start" | "end"; // which side of the button its list lines up with
}

/** In Settings, and on a scheduled task: its servers, behind a button that says which ("None", "Gmail +1, read only"). */
export function ServersButton<Choice extends ServersChoice>({ label, from, align = "end", ...props }: ButtonProps<Choice>) {
  const named = describeServers(props.value, props.servers) || "None";
  const said = `${from ? `${from}: ` : ""}${named}${onlyReads(props.value) ? ", read only" : ""}`;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="max-w-full min-w-32 justify-between"
          disabled={props.disabled}
          aria-label={`${label}: MCP servers, ${said}`}
        >
          <span className="truncate">{said}</span>
          <ChevronDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align={align} collisionPadding={8} className="w-72">
        <p className="mb-1 truncate text-sm font-medium">{label}: MCP servers</p>
        <p className="mb-3 text-xs text-muted-foreground">{SERVERS_NOTE}</p>
        <ServerSwitches {...props} />
      </PopoverContent>
    </Popover>
  );
}

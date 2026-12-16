import { Bot } from "lucide-react";
import type { AgentChoice } from "@/api";
import { Button } from "@/components/ui/button";
import { useMe } from "@/me";
import { AgentPicker } from "./AgentPicker";
import { useAgentSettings, withServers } from "./asking";

interface Props {
  onMention: () => void; // writes "@agent " in the comment
  asks: boolean; // the comment asks @agent
  thread: AgentChoice | null; // what the answer it follows ran with: a follow-up starts from it
  picked: AgentChoice | null; // what this ask runs with, if the asker chose
  onPick: (choice: AgentChoice) => void;
}

/** In the comment box: a button that asks the agent, and what the ask runs with. */
export function AskAgent({ onMention, asks, thread, picked, onPick }: Props) {
  return (
    <div className="mr-auto flex min-w-0 items-center gap-1">
      <Button variant="ghost" size="sm" onClick={onMention} className="text-muted-foreground" title="Ask the agent: it answers here">
        <Bot /> @agent
      </Button>
      {asks && <Choice thread={thread} picked={picked} onPick={onPick} />}
    </div>
  );
}

/** The chip saying what this ask runs with, once the defaults have loaded. */
function Choice({ thread, picked, onPick }: Pick<Props, "thread" | "picked" | "onPick">) {
  const settings = useAgentSettings();
  const { guest } = useMe();
  if (!settings) return null;
  const fallback = guest ? settings.guest : settings.person; // a first ask: the asker's default
  const start = thread ? withServers(thread, fallback) : fallback;
  return <AgentPicker settings={settings} value={picked ?? start} start={start} thread={thread} onChange={onPick} />;
}

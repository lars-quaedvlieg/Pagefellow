import { Bot } from "lucide-react";
import type { Schemas } from "@/api";
import { Badge } from "@/components/ui/badge";

/** Who wrote or changed something: an initial (a robot for agents), the name, and "AI" for agents. */
export function Byline({ author }: { author: Schemas["Author"] }) {
  return (
    <>
      <span
        aria-hidden
        className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-muted-foreground [&_svg]:size-3.5"
      >
        {author.agent ? <Bot /> : author.name.slice(0, 1).toUpperCase()}
      </span>
      <span className="font-medium">{author.name}</span>
      {author.agent && (
        <Badge variant="outline" className="h-4 px-1 text-[0.625rem]">
          AI
        </Badge>
      )}
    </>
  );
}

import { CircleAlert, Info } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/** What a block shows instead of its view when something's wrong. */
export function BlockMessage({ kind, title, detail, source }: { kind: "error" | "info"; title: string; detail?: string; source?: string }) {
  return (
    <Alert variant={kind === "error" ? "destructive" : "default"} className="not-prose">
      {kind === "error" ? <CircleAlert /> : <Info />}
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        {detail && <pre className="font-mono text-xs/relaxed whitespace-pre-wrap">{detail}</pre>}
        {source && (
          <details className="mt-1 text-muted-foreground">
            <summary className="cursor-pointer text-xs">Block source</summary>
            <pre className="mt-1 overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs">{source}</pre>
          </details>
        )}
      </AlertDescription>
    </Alert>
  );
}

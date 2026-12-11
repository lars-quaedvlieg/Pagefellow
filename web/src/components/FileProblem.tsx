import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

/** Why a file in a page can't be shown ("File not found."), in its place. */
export function FileProblem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="m-0 flex items-start gap-2 p-4 text-sm text-muted-foreground">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

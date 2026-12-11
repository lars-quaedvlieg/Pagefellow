import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { Folder, Source } from "@/api";
import { SourceForm } from "./SourceForm";
import { SourcesDialog } from "./SourcesDialog";

/** Adding a source: from the `[@` menu (what was typed, and putting the new key in), or for a key a page cites already. */
export interface AddSource {
  typed?: string;
  key?: string; // the key it's to have: a page cites it so already
  onAdded?: (key: string) => void;
}

/** The Sources list and the form to add or change one: the person's (guests read references, nothing more). */
export interface SourcesUi {
  open(): void;
  addSource(options?: AddSource): void;
  edit(source: Source): void;
}

const Context = createContext<SourcesUi | null>(null);

/** The person's sources tools; null for a guest. */
export const useSourcesUi = () => useContext(Context);

type Form = { mode: "add"; options: AddSource } | { mode: "edit"; source: Source };

export function SourcesUiProvider({ tree, children }: { tree: Folder | null; children: ReactNode }) {
  const [listOpen, setListOpen] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const ui = useMemo<SourcesUi>(
    () => ({
      open: () => setListOpen(true),
      addSource: (options = {}) => setForm({ mode: "add", options }),
      edit: (source) => setForm({ mode: "edit", source }),
    }),
    [],
  );
  return (
    <Context.Provider value={ui}>
      {children}
      <SourcesDialog open={listOpen} onOpenChange={setListOpen} tree={tree} />
      {form && (
        <SourceForm
          editing={form.mode === "edit" ? form.source : null}
          adding={form.mode === "add" ? form.options : null}
          onClose={() => setForm(null)}
        />
      )}
    </Context.Provider>
  );
}

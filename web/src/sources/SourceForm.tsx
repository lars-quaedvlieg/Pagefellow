import { CircleAlert, Loader2, Search } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { addSource, changeSource, lookUpSource, problemOf, type Source } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { nameOf, writtenName, yearOf } from "@/lib/citations";
import { reloadLibrary } from "./store";
import type { AddSource } from "./SourcesUi";

const TYPES: { value: Source["type"]; label: string }[] = [
  { value: "article-journal", label: "Journal article" },
  { value: "paper-conference", label: "Conference paper" },
  { value: "article", label: "Preprint or article" },
  { value: "book", label: "Book" },
  { value: "chapter", label: "Book chapter" },
  { value: "report", label: "Report" },
  { value: "thesis", label: "Thesis" },
  { value: "webpage", label: "Web page" },
  { value: "post-weblog", label: "Blog post" },
  { value: "software", label: "Software" },
  { value: "dataset", label: "Dataset" },
  { value: "motion_picture", label: "Video or talk" },
];

/** What the form shows: a source's fields as text. */
interface Fields {
  type: NonNullable<Source["type"]>;
  title: string;
  authors: string; // one a line
  year: string;
  venue: string;
  volume: string;
  issue: string;
  page: string;
  doi: string;
  url: string;
  note: string;
  key: string;
}

const fieldsOf = (source: Source | null, key = ""): Fields => ({
  type: source?.type ?? "article",
  title: source?.title ?? "",
  authors: (source?.author ?? []).map(writtenName).join("\n"),
  year: String((source && yearOf(source)) ?? ""),
  venue: source?.["container-title"] ?? "",
  volume: source?.volume ?? "",
  issue: source?.issue ?? "",
  page: source?.page ?? "",
  doi: source?.DOI ?? "",
  url: source?.URL ?? "",
  note: source?.note ?? "",
  key: source?.id || key,
});

/** The source the fields make, keeping what the form doesn't show (an abstract, a full date). */
function sourceOf(fields: Fields, base: Source | null): Source {
  const year = Number.parseInt(fields.year, 10);
  const sameYear = base && yearOf(base) === year;
  const text = (value: string) => value.trim() || null;
  return {
    ...base,
    id: fields.key.trim(),
    type: fields.type,
    title: fields.title.trim(),
    author: fields.authors
      .split("\n")
      .filter((line) => line.trim())
      .map(nameOf),
    issued: sameYear ? base.issued : Number.isFinite(year) ? { "date-parts": [[year]] } : null,
    "container-title": text(fields.venue),
    volume: text(fields.volume),
    issue: text(fields.issue),
    page: text(fields.page),
    DOI: text(fields.doi),
    URL: text(fields.url),
    note: text(fields.note),
  };
}

// What looks like something to look up (a DOI, an address, an arXiv id), rather than a word typed after `[@`.
const LOOKS_UP = /[/.]|^\d{4}\.\d{4,5}/;

/** Adding a source (looked up from a DOI, an arXiv link or a web address, or written in), or changing one. */
export function SourceForm({ editing, adding, onClose }: { editing: Source | null; adding: AddSource | null; onClose: () => void }) {
  const typed = adding?.typed?.trim() ?? "";
  const [identifier, setIdentifier] = useState(LOOKS_UP.test(typed) ? typed : "");
  const [fields, setFields] = useState<Fields>(() => fieldsOf(editing, adding?.key));
  const [found, setFound] = useState<Source | null>(editing);
  const [already, setAlready] = useState<string | null>(null); // the key it's in the sources as
  const [looking, setLooking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (part: Partial<Fields>) => setFields((now) => ({ ...now, ...part }));

  const lookUp = async () => {
    if (!identifier.trim()) return;
    setLooking(true);
    setProblem(null);
    try {
      const result = await lookUpSource(identifier.trim());
      setFound(result.source);
      setFields((now) => ({ ...fieldsOf(result.source), key: now.key }));
      setAlready(result.existing ?? null);
    } catch (error) {
      setProblem(problemOf(error));
    } finally {
      setLooking(false);
    }
  };

  // Its key goes into the page once the form has closed: the page has the focus back by then.
  const citing = useRef<string | null>(null);
  const cite = (key: string) => {
    citing.current = key;
    onClose();
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setProblem(null);
    try {
      if (editing) {
        await changeSource(editing.id ?? "", sourceOf(fields, editing));
        toast.success(`Changed @${editing.id}`);
        void reloadLibrary();
        onClose();
      } else {
        const added = await addSource(sourceOf(fields, found));
        toast.success(`Added: cite it as [@${added.id}]`);
        await reloadLibrary();
        cite(added.id ?? "");
      }
    } catch (error) {
      setProblem(problemOf(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[90svh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          if (citing.current === null || !adding?.onAdded) return;
          event.preventDefault(); // not back to whatever had the focus: the page, at its new key
          adding.onAdded(citing.current);
        }}
      >
        <DialogHeader>
          <DialogTitle>{editing ? `Change @${editing.id}` : "Add a source"}</DialogTitle>
          <DialogDescription>
            {editing
              ? "Its key stays: pages cite it by its key."
              : "Paste a DOI, an arXiv link or a web address, and Pagefellow fills in the rest. Or write it in."}
          </DialogDescription>
        </DialogHeader>
        {!editing && (
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void lookUp();
            }}
          >
            <Input
              value={identifier}
              onChange={(event) => setIdentifier(event.target.value)}
              placeholder="10.1038/… or arxiv.org/abs/… or https://…"
              aria-label="DOI, arXiv link or web address"
              autoFocus
            />
            <Button type="submit" variant="outline" disabled={looking || !identifier.trim()}>
              {looking ? <Loader2 className="animate-spin" /> : <Search />}
              Look up
            </Button>
          </form>
        )}
        {already && (
          <div className="flex items-center gap-2 rounded-md border p-2 text-sm">
            <CircleAlert className="size-4 shrink-0 text-muted-foreground" />
            <span className="flex-1">
              It's in the sources already, as <code>@{already}</code>.
            </span>
            {adding?.onAdded && (
              <Button size="sm" onClick={() => cite(already)}>
                Cite it
              </Button>
            )}
          </div>
        )}
        <form id="source-form" className="grid gap-3" onSubmit={save}>
          <Row label="Title" id="source-title">
            <Input id="source-title" value={fields.title} onChange={(e) => set({ title: e.target.value })} required />
          </Row>
          <Row label="Authors" id="source-authors" hint="One a line: Samuel Sokota, or Sokota, Samuel">
            <Textarea id="source-authors" rows={3} value={fields.authors} onChange={(e) => set({ authors: e.target.value })} />
          </Row>
          <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-3">
            <Row label="Year" id="source-year">
              <Input id="source-year" inputMode="numeric" value={fields.year} onChange={(e) => set({ year: e.target.value })} />
            </Row>
            <Row label="Kind" id="source-type">
              <Select value={fields.type} onValueChange={(type: Fields["type"]) => set({ type })}>
                <SelectTrigger id="source-type" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TYPES.map((type) => (
                    <SelectItem key={type.value} value={type.value!}>
                      {type.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Row>
          </div>
          <Row label="Journal, conference or site" id="source-venue">
            <Input id="source-venue" value={fields.venue} onChange={(e) => set({ venue: e.target.value })} />
          </Row>
          <div className="grid grid-cols-3 gap-3">
            <Row label="Volume" id="source-volume">
              <Input id="source-volume" value={fields.volume} onChange={(e) => set({ volume: e.target.value })} />
            </Row>
            <Row label="Issue" id="source-issue">
              <Input id="source-issue" value={fields.issue} onChange={(e) => set({ issue: e.target.value })} />
            </Row>
            <Row label="Pages" id="source-page">
              <Input id="source-page" value={fields.page} onChange={(e) => set({ page: e.target.value })} />
            </Row>
          </div>
          <Row label="DOI" id="source-doi">
            <Input id="source-doi" value={fields.doi} onChange={(e) => set({ doi: e.target.value })} />
          </Row>
          <Row label="Web address" id="source-url">
            <Input id="source-url" type="url" value={fields.url} onChange={(e) => set({ url: e.target.value })} />
          </Row>
          <Row label="Note" id="source-note" hint="Shown after its reference: an evidence grade, what it's known for.">
            <Input id="source-note" value={fields.note} onChange={(e) => set({ note: e.target.value })} />
          </Row>
          {!editing && (
            <Row label="Key" id="source-key" hint="What pages cite it as, [@key]. Left empty: its first author's name and year.">
              <Input
                id="source-key"
                value={fields.key}
                onChange={(e) => set({ key: e.target.value })}
                placeholder="sokota2026"
                className="font-mono"
              />
            </Row>
          )}
        </form>
        {problem && (
          <p role="alert" className="flex items-center gap-2 text-sm text-destructive">
            <CircleAlert className="size-4 shrink-0" /> {problem}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="source-form" disabled={saving || !fields.title.trim()}>
            {editing ? "Save" : adding?.onAdded ? "Add and cite" : "Add"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Row({ label, id, hint, children }: { label: string; id: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

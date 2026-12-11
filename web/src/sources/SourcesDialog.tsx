import { BookMarked, Check, Copy, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { problemOf, removeSource, type Folder, type Source } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCopy } from "@/hooks/use-copy";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { byAuthor, type Label } from "@/lib/citations";
import { isWithin } from "@/lib/pages";
import { allPages, spacesOf } from "@/lib/tree";
import { PageLink } from "@/router";
import { Reference } from "./Reference";
import { reloadLibrary, useLibrary } from "./store";
import { useSourcesUi } from "./SourcesUi";

const EVERYWHERE = "*";

const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

const about = (source: Source, label: Label) =>
  fold(
    [
      source.id,
      ...(source.author ?? []).map((n) => `${n.given ?? ""} ${n.family ?? n.literal ?? ""}`),
      label.year,
      source.title,
      source["container-title"],
    ].join(" "),
  );

/** Every source in Pagefellow: found by what's typed (title, authors, year, venue, key), in one space or all, each
 * with the pages citing it. Add, change or remove one here; cite one in a page by typing `[@`. */
export function SourcesDialog({ open, onOpenChange, tree }: { open: boolean; onOpenChange: (open: boolean) => void; tree: Folder | null }) {
  const library = useLibrary();
  const ui = useSourcesUi();
  const [query, setQuery] = useState("");
  const [space, setSpace] = useState(EVERYWHERE);
  useEffect(() => {
    if (open) void reloadLibrary(); // which pages cite what may have changed since
  }, [open]);
  const spaces = useMemo(() => (tree ? spacesOf(tree) : []), [tree]);
  const titles = useMemo(() => new Map(tree ? allPages(tree).map(({ page }) => [page.path, page.title]) : []), [tree]);

  const words = fold(query).split(/\s+/).filter(Boolean);
  const inSpace = (pages: string[]) => space === EVERYWHERE || pages.some((page) => isWithin(page, space));
  const shown = [...library.sources.values()]
    .map((source) => ({ source, label: library.labels.get(source.id ?? "")!, cited: library.cited[source.id ?? ""] ?? [] }))
    .filter(({ source, label, cited }) => inSpace(cited) && words.every((word) => about(source, label).includes(word)))
    .sort(byAuthor);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90svh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Sources</DialogTitle>
          <DialogDescription>
            Cite one in a page by typing <code>[@</code>; the page lists its references at its bottom.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Title, author, year…"
            aria-label="Search the sources"
            className="min-w-40 flex-1"
          />
          {spaces.length > 0 && (
            <Select value={space} onValueChange={setSpace}>
              <SelectTrigger aria-label="Cited in" className="w-auto min-w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={EVERYWHERE}>All pages</SelectItem>
                {spaces.map((folder) => (
                  <SelectItem key={folder.path} value={folder.path}>
                    Cited in {folder.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {ui && (
            <Button onClick={() => ui.addSource()}>
              <Plus /> Add source
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {shown.length === library.sources.size
            ? `${library.sources.size} ${library.sources.size === 1 ? "source" : "sources"}`
            : `${shown.length} of ${library.sources.size} sources`}
        </p>
        {library.sources.size === 0 ? (
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <BookMarked className="size-4" /> No sources yet. Add one, or type <code>[@</code> in a page.
          </p>
        ) : (
          <ul className="-mx-1 grid min-h-0 gap-2 overflow-y-auto px-1" aria-label="Sources">
            {shown.map(({ source, label, cited }) => (
              <SourceItem key={source.id} source={source} label={label} cited={cited} titles={titles} onClose={() => onOpenChange(false)} />
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

function SourceItem({
  source,
  label,
  cited,
  titles,
  onClose,
}: {
  source: Source;
  label: Label;
  cited: string[];
  titles: Map<string, string>;
  onClose: () => void;
}) {
  const ui = useSourcesUi();
  const [copied, copy] = useCopy();
  const [removing, setRemoving] = useState(false);
  const key = source.id ?? "";
  const remove = async () => {
    try {
      await removeSource(key);
      toast.success(`Removed @${key}`);
      void reloadLibrary();
    } catch (error) {
      toast.error(problemOf(error));
    }
  };
  return (
    <li aria-label={source.title} className="grid gap-2 rounded-lg border p-3 text-sm">
      <p className="leading-relaxed [&_a]:underline [&_a]:underline-offset-4">
        <Reference source={source} label={label} />
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <Button variant="ghost" size="xs" className="-ml-2 font-mono" onClick={() => copy(`[@${key}]`)} aria-label={`Copy [@${key}]`}>
          {copied ? <Check /> : <Copy />}@{key}
        </Button>
        {cited.length > 0 ? (
          <span>
            Cited on{" "}
            {cited.map((page, i) => (
              <span key={page}>
                {i > 0 && ", "}
                <PageLink to={page} onClick={onClose} className="text-foreground underline underline-offset-4">
                  {titles.get(page) ?? page}
                </PageLink>
              </span>
            ))}
          </span>
        ) : (
          <span>Not cited yet</span>
        )}
        {ui && (
          <span className="ml-auto flex gap-1">
            <Button variant="ghost" size="xs" onClick={() => ui.edit(source)}>
              <Pencil /> Change
            </Button>
            {removing ? (
              <>
                <Button variant="destructive" size="xs" onClick={remove}>
                  Remove{cited.length > 0 ? ` (cited on ${cited.length})` : ""}
                </Button>
                <Button variant="ghost" size="xs" onClick={() => setRemoving(false)}>
                  Keep
                </Button>
              </>
            ) : (
              <Button variant="ghost" size="xs" onClick={() => setRemoving(true)} aria-label={`Remove @${key}`}>
                <Trash2 />
              </Button>
            )}
          </span>
        )}
      </div>
    </li>
  );
}

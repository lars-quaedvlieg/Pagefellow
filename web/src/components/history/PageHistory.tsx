import { ArrowLeft, History as HistoryIcon, LoaderCircle, RotateCcw, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { getHistory, getVersionText, problemOf, restoreVersion, type Page, type PageHistory as Versions, type Version } from "@/api";
import { Byline } from "@/components/Byline";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useResource } from "@/hooks/use-resource";
import { cn } from "@/lib/utils";
import { changeLabel, dayOf, formatTime, formatWhen, NOW } from "./labels";
import { VersionDiff } from "./VersionDiff";

interface Props {
  page: Page; // as it is now (its version changes as edits land: the list follows)
  onClose: () => void;
}

/**
 * A page's versions (from the content folder's git history): the list, newest first, and the one
 * chosen, showing what its change did. Restoring one is a new change on top, so it can be undone.
 * Wide screens: the version beside the list; phones: the list, then the version.
 */
export function PageHistory({ page, onClose }: Props) {
  const wide = useMediaQuery("(min-width: 1024px)");
  const { path, version: pageVersion } = page;
  // oxlint-disable-next-line react/exhaustive-deps -- `pageVersion` isn't used, it's when: loaded again as the page changes (a new version)
  const load = useCallback(() => getHistory(path), [path, pageVersion]);
  const { value: history, failed } = useResource(load);
  const [chosen, setChosen] = useState<string | null>(null); // null: the newest
  const [restoring, setRestoring] = useState(false);
  const newest = history && (history.pending ? NOW : history.versions[0]?.id);
  const selected = chosen ?? newest ?? null;
  const version = history?.versions.find((v) => v.id === selected) ?? null;
  const [showList, setShowList] = useState(true); // phones: the list until one is chosen
  const [against, setAgainst] = useState<string | null>(null); // compared with: null is the version before
  // What it can be compared with: the versions before it (any two: choose the newer one first).
  const older = history ? history.versions.slice(selected === NOW ? 0 : history.versions.findIndex((v) => v.id === selected) + 1) : [];

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && !event.defaultPrevented && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const restore = async (version: Version) => {
    setRestoring(true);
    try {
      await restoreVersion(page.path, version.id);
      toast.success(`Restored the version of ${formatWhen(version.at)}`);
      onClose();
    } catch (error) {
      toast.error(problemOf(error));
      setRestoring(false);
    }
  };

  const choose = (id: string) => {
    setChosen(id);
    setAgainst(null);
    setShowList(false);
  };

  const list = history && <VersionList history={history} selected={selected} onChoose={choose} />;
  const detail = selected && (
    <section aria-label="Version" className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {!wide && (
          <div className="w-full">
            <Button variant="ghost" size="sm" onClick={() => setShowList(true)} className="-ml-2">
              <ArrowLeft />
              All versions
            </Button>
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="text-lg font-semibold tracking-tight">{version ? formatWhen(version.at) : "Now"}</h1>
          {version ? (
            <div className="flex items-center gap-2 text-xs">
              <Byline author={version.author} />
              <span className="text-muted-foreground">{changeLabel(version)}</span>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">Saved; goes into the history after a minute without changes</p>
          )}
        </div>
        {version && !(version.id === history?.versions[0]?.id && !history?.pending) && (
          <Button size="sm" variant="outline" onClick={() => restore(version)} disabled={restoring}>
            {restoring ? <LoaderCircle className="animate-spin" /> : <RotateCcw />}
            Restore this version
          </Button>
        )}
        {wide && (
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close version history">
            <X />
          </Button>
        )}
      </header>
      {older.length > 1 && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span id="compared-with">Compared with</span>
          <Select value={against ?? BEFORE} onValueChange={(value) => setAgainst(value === BEFORE ? null : value)}>
            <SelectTrigger size="sm" aria-labelledby="compared-with" className="h-7 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={BEFORE}>The version before</SelectItem>
              {older.slice(1).map((v) => (
                <SelectItem key={v.id} value={v.id}>
                  {formatWhen(v.at)} · {v.author.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <VersionText key={`${selected}:${against}:${page.version}`} page={page.path} version={selected} against={against} />
    </section>
  );

  if (!history) return <p className="p-8 text-sm text-muted-foreground">{failed ? problemOf(failed) : "Loading the history…"}</p>;
  if (!newest)
    return (
      <div className="flex flex-col items-center gap-3 p-16 text-center">
        <HistoryIcon className="size-8 text-muted-foreground" />
        <p className="text-sm text-muted-foreground">This page has no history yet.</p>
        <Button variant="outline" size="sm" onClick={onClose}>
          Back to the page
        </Button>
      </div>
    );
  if (!wide) return <div className="mx-auto w-full max-w-3xl px-4 pt-6 pb-24">{showList ? list : detail}</div>;
  return (
    <div className="flex">
      <div className="mx-auto w-full min-w-0 max-w-3xl px-8 pt-10 pb-24">{detail}</div>
      <aside aria-label="Versions" className="sticky top-12 h-[calc(100svh-3rem)] w-80 shrink-0 overflow-y-auto border-l p-4">
        {list}
      </aside>
    </div>
  );
}

const BEFORE = "before"; // in the "Compared with" list: the version before (what this change did)

/** The text of the version, with what its change did (or what changed since `against`). */
function VersionText({ page, version, against }: { page: string; version: string; against: string | null }) {
  const load = useCallback(() => getVersionText(page, version, against ?? undefined), [page, version, against]);
  const { value, failed } = useResource(load);
  if (!value) return <p className="text-sm text-muted-foreground">{failed ? problemOf(failed) : "Loading…"}</p>;
  return <VersionDiff content={value.content} previous={value.previous} />;
}

/** The versions, newest first, by day. */
function VersionList({ history, selected, onChoose }: { history: Versions; selected: string | null; onChoose: (id: string) => void }) {
  const days = new Map<string, Version[]>();
  for (const version of history.versions) days.set(dayOf(version.at), [...(days.get(dayOf(version.at)) ?? []), version]);
  return (
    <nav aria-label="Versions" className="flex flex-col gap-4">
      <h2 className="text-sm font-medium">Version history</h2>
      {history.pending && (
        <Row selected={selected === NOW} onClick={() => onChoose(NOW)}>
          <span className="font-medium">Now</span>
          <span className="text-xs text-muted-foreground">Saved, not in the history yet</span>
        </Row>
      )}
      {[...days].map(([day, versions]) => (
        <section key={day} className="flex flex-col gap-1">
          <h3 className="px-2 text-xs font-medium text-muted-foreground">{day}</h3>
          {versions.map((version) => (
            <Row key={version.id} selected={selected === version.id} onClick={() => onChoose(version.id)}>
              <span className="text-sm font-medium tabular-nums">{formatTime(version.at)}</span>
              <span className="flex items-center gap-2 text-xs">
                <Byline author={version.author} />
              </span>
              <span className="text-xs text-muted-foreground">{changeLabel(version)}</span>
            </Row>
          ))}
        </section>
      ))}
    </nav>
  );
}

function Row({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={selected || undefined}
      className={cn("flex flex-col items-start gap-1 rounded-md px-2 py-2 text-left hover:bg-accent", selected && "bg-accent")}
    >
      {children}
    </button>
  );
}

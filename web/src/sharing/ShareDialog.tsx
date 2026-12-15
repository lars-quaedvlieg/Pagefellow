import { Check, CircleAlert, Copy, Plus, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { getShareBlocks, problemOf, setShare, stopSharing, type ShareChange, type Shared, type ShareTarget } from "@/api";
import { GuestsAsk } from "@/agents/GuestsAsk";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useCopy } from "@/hooks/use-copy";
import { useResource } from "@/hooks/use-resource";
import { isFolderPage } from "@/lib/tree";
import { signInName, useMe } from "@/me";
import { urlOf } from "@/router";

interface Props {
  target: ShareTarget | null; // what's being shared (null: the dialog is closed)
  existing: Shared | undefined; // how it's shared now, if it is
  onClose: () => void;
  onChanged: () => void; // saved or stopped: the shares list is out of date
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

const OFF: ShareChange = {
  people: [],
  comments: false,
  live: null,
  see_comments: false,
  see_editors: false,
  edit: false,
  agent: "off",
  add_pages: false,
  resolve: false,
};

/** The link a guest opens: the page (one with pages inside: its folder's address). */
export function linkTo(target: ShareTarget): string {
  const page = target.kind === "page" ? target.path : target.path ? `${target.path}/index` : "index";
  return window.location.origin + urlOf(page);
}

/**
 * Sharing a page (one with pages inside: with them, as its folder): with whom (by email), and what they may do there. Everything but
 * reading is off by default; live blocks name the connectors the pages use, to pick from.
 */
export function ShareDialog({ target, existing, onClose, onChanged }: Props) {
  const me = useMe();
  const { agents } = me; // whether Pagefellow has any
  const [change, setChange] = useState<ShareChange>(OFF);
  const [email, setEmail] = useState("");
  const [saving, setSaving] = useState(false);
  const [copied, copy] = useCopy();
  const loadBlocks = useCallback(() => (target ? getShareBlocks(target) : Promise.resolve([])), [target]);
  const { value: blocks } = useResource(loadBlocks);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- the form starts again from what's shared each time another page opens in it or its share is saved
    if (target) setChange(existing ? { ...OFF, ...existing } : OFF);
    setEmail("");
  }, [target, existing]);

  if (!target) return null;
  const set = (part: Partial<ShareChange>) => setChange((now) => ({ ...now, ...part }));
  const typed = email.trim().toLowerCase();
  const add = () => {
    if (!EMAIL.test(typed)) return;
    if (!change.people.includes(typed)) set({ people: [...change.people, typed] });
    setEmail("");
  };
  const live = change.live ?? null;
  const every = live?.includes("*") ?? false;
  const runs = (name: string) => every || (live?.includes(name) ?? false);
  const toggleConnector = (name: string, on: boolean) => {
    const chosen = every ? (blocks ?? []) : (live ?? []);
    const next = on ? [...new Set([...chosen, name])] : chosen.filter((n) => n !== name);
    set({ live: next.length === (blocks ?? []).length ? ["*"] : next });
  };

  const save = async (stop = false) => {
    setSaving(true);
    // An email typed but not added yet counts too (Share is on for it).
    const people = EMAIL.test(typed) && !change.people.includes(typed) ? [...change.people, typed] : change.people;
    try {
      if (stop || people.length === 0) {
        if (existing) await stopSharing(target);
        toast.success(`${target.title} isn't shared anymore`);
      } else {
        const saved = await setShare(target, { ...change, people });
        const waiting = saved.waiting ?? [];
        if (waiting.length > 0) {
          const who = waiting.length === 1 ? waiting[0] : `${waiting.length} people`;
          toast.warning(`Shared ${target.title}, but ${signInName(me)} won't let ${who} sign in yet`, {
            description: "Pagefellow tries again every minute.",
          });
        } else {
          toast.success(`Shared ${target.title} with ${people.length === 1 ? people[0] : `${people.length} people`}`);
        }
      }
      onChanged();
      onClose();
    } catch (error) {
      toast.error(problemOf(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* One column that never grows past the box (the link truncates instead of widening it). */}
      <DialogContent className="grid-cols-[minmax(0,1fr)] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Share {target.title}</DialogTitle>
          <DialogDescription>
            {target.kind === "folder" ? "With the pages inside it, also ones added later. " : ""}
            {me.signin === null
              ? "People see only what's shared with them."
              : `People sign in through ${signInName(me)}, with the email you add here; they see only what's shared with them.`}
          </DialogDescription>
          {me.signin === null && (
            <p role="note" className="flex items-start gap-1.5 text-left text-xs text-status-warning">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              This hub has no sign-in set up, so it can't let them in.
            </p>
          )}
        </DialogHeader>

        <section aria-label="People" className="grid gap-2">
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              add();
            }}
          >
            <Input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@example.com"
              aria-label="Email to share with"
            />
            <Button type="submit" variant="outline" disabled={!EMAIL.test(typed)}>
              <Plus />
              Add
            </Button>
          </form>
          {change.people.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5">
              {change.people.map((person) => (
                <li key={person} className="flex items-center gap-1 rounded-full border py-0.5 pr-1 pl-2.5 text-sm">
                  {person}
                  {existing?.visits[person] && <span className="text-xs text-muted-foreground">· has looked</span>}
                  {existing?.waiting?.includes(person) && <CantSignIn />}
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Remove ${person}`}
                    onClick={() => set({ people: change.people.filter((p) => p !== person) })}
                  >
                    <X />
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">Nobody yet.</p>
          )}
        </section>

        <section aria-label="What they may do" className="grid gap-3 border-t pt-4">
          <Setting
            id="share-comments"
            label="They can comment"
            checked={change.comments ?? false}
            onChange={(on) => set({ comments: on, ...(on ? {} : { agent: "off", resolve: false }) })}
          />
          {change.comments && (
            <SubSetting
              label="They can resolve their own threads"
              hint="And reopen them. Everyone else's stay yours to resolve."
              checked={change.resolve ?? false}
              onChange={(on) => set({ resolve: on })}
            />
          )}
          {change.comments && agents && <GuestsAsk value={change.agent ?? "off"} onChange={(agent) => set({ agent })} />}
          <Setting
            id="share-edit"
            label="They can edit"
            hint="The text, saved as theirs in the version history. Not live blocks, pages locked for agents, or files."
            checked={change.edit ?? false}
            onChange={(on) => set({ edit: on, ...(on ? {} : { add_pages: false }) })}
          />
          {change.edit && !(target.kind === "page" && isFolderPage(target.path)) && (
            <SubSetting
              label="They can add pages"
              hint={`${target.kind === "folder" ? "In this folder" : "Inside this page"}, saved as theirs. They can't move or delete pages.`}
              checked={change.add_pages ?? false}
              onChange={(on) => set({ add_pages: on })}
            />
          )}
          <Setting
            id="share-live"
            label="Live blocks run for them"
            hint={
              blocks && blocks.length > 0
                ? `They'd see your live data. Off, a block says "Live data isn't shared".`
                : "No page here has live blocks now."
            }
            checked={live !== null}
            onChange={(on) => set({ live: on ? ["*"] : null })}
          />
          {live !== null && blocks && blocks.length > 0 && (
            <div className="-mt-1 grid gap-1.5 pl-1">
              {blocks.map((name) => (
                <Label key={name} className="flex items-center gap-2 font-normal">
                  <Checkbox checked={runs(name)} onCheckedChange={(on) => toggleConnector(name, on === true)} />
                  <code className="text-xs">{name}</code>
                </Label>
              ))}
            </div>
          )}
          <Setting
            id="share-see-comments"
            label="They see the comments already there"
            hint="Off, they see only their own threads."
            checked={change.see_comments ?? false}
            onChange={(on) => set({ see_comments: on })}
          />
          <Setting
            id="share-see-editors"
            label="They see who edited"
            hint="The line above the title and the version history."
            checked={change.see_editors ?? false}
            onChange={(on) => set({ see_editors: on })}
          />
        </section>

        <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs">
          <span className="min-w-0 flex-1 truncate font-mono">{linkTo(target)}</span>
          <Button variant="ghost" size="sm" onClick={() => copy(linkTo(target))} aria-label="Copy link">
            {copied ? <Check /> : <Copy />}
            {copied ? "Copied" : "Copy link"}
          </Button>
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          {existing ? (
            <Button variant="ghost" className="text-destructive" onClick={() => save(true)} disabled={saving}>
              Stop sharing
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => save()} disabled={saving || (change.people.length === 0 && !EMAIL.test(typed) && !existing)}>
              {existing ? "Save" : "Share"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Shared with them in Pagefellow, but Pagefellow's sign-in doesn't let them in (yet): its sign-in page turns them away. */
export function CantSignIn() {
  const name = signInName(useMe());
  return (
    <span
      className="inline-flex items-center gap-1 text-xs text-muted-foreground"
      title={`${name.replace(/^t/, "T")} doesn't let them in yet; Pagefellow tries again every minute`}
    >
      <CircleAlert className="size-3" />
      can't sign in yet
    </span>
  );
}

/** A setting under another, only while that one is on. */
function SubSetting({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <Label className="-mt-1 flex items-start gap-2 font-normal">
      <Checkbox className="mt-0.5" checked={checked} onCheckedChange={(on) => onChange(on === true)} />
      <span className="grid gap-0.5">
        {label}
        <span className="text-xs text-muted-foreground">{hint}</span>
      </span>
    </Label>
  );
}

function Setting({
  id,
  label,
  hint,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="grid gap-0.5">
        <Label htmlFor={id}>{label}</Label>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

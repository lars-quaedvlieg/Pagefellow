import { FileText, Folder as FolderIcon, House } from "lucide-react";
import { useState, type ComponentProps, type FormEvent, type ReactNode } from "react";
import { createPage, deleteFolder, deletePage, EditConflict, followTitle, getPage, problemOf, savePage, type Folder } from "@/api";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { folderOf, inFolder, isWithin, slugify, withTitle } from "@/lib/pages";
import { allPages, allPlaces, canMoveInto, findFolder, ownPageOf, pathOf, type Entry } from "@/lib/tree";
import { HOME, urlOf, useNavigate } from "@/router";
import { nameOf, useMoveInto } from "./moving";
import type { DialogAction } from "./TreeMenus";

/** The dialog for something done to the page tree (from a menu in the sidebar). */
interface DialogProps {
  action: DialogAction | null;
  tree: Folder | null;
  current: string; // the page open now: it may move or go away
  onClose: () => void;
}

/** The dialog for `action`, if any. */
export function TreeActionDialog({ action, tree, current, onClose }: DialogProps) {
  if (!action) return null;
  switch (action.kind) {
    case "create":
      return <CreateDialog folder={action.folder} inside={action.inside} onClose={onClose} />;
    case "rename":
      return <RenameDialog entry={action.entry} current={current} onClose={onClose} />;
    case "move":
      return <MoveDialog entry={action.entry} tree={tree} current={current} onClose={onClose} />;
    case "delete":
      return <DeleteDialog entry={action.entry} tree={tree} current={current} onClose={onClose} />;
  }
}

/** "Move to…": the pages it can go inside (any page), searchable like Ctrl+P. */
function MoveDialog({ entry, tree, current, onClose }: { entry: Entry; tree: Folder | null; current: string; onClose: () => void }) {
  const moveInto = useMoveInto(current);
  const [problem, setProblem] = useState<string | null>(null);
  const destinations = [{ path: "", title: "Top level", folder: true }, ...(tree ? allPlaces(tree) : [])].filter((place) =>
    canMoveInto(entry, place.path),
  );
  const choose = async (folder: string) => {
    try {
      await moveInto(entry, folder);
      onClose();
    } catch (error) {
      setProblem(problemOf(error));
    }
  };

  return (
    <CommandDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Move “${nameOf(entry)}”`}
      description="Choose the page to put it inside"
    >
      <Command>
        <CommandInput placeholder="Move inside…" />
        <CommandList>
          <CommandEmpty>No page by that name.</CommandEmpty>
          <CommandGroup heading={`Move “${nameOf(entry)}” inside`}>
            {destinations.map(({ path, title, folder }) => (
              <CommandItem key={path || "/"} value={`${title} ${path}`} onSelect={() => choose(path)}>
                {!path ? <House /> : folder ? <FolderIcon /> : <FileText />}
                <span className="truncate">{title}</span>
                {path && <span className="ml-auto truncate text-xs text-muted-foreground">{path}</span>}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
        {problem && (
          <p role="alert" className="border-t px-3 py-2 text-sm text-status-critical">
            {problem}
          </p>
        )}
      </Command>
    </CommandDialog>
  );
}

/** A dialog with a form: runs `submit`, shows why Pagefellow refused, closes once done. */
function FormDialog(props: {
  title: string;
  description: string;
  submitLabel: string;
  submit: () => Promise<void>;
  onClose: () => void;
  children: ReactNode;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await props.submit();
      props.onClose();
    } catch (error) {
      setProblem(problemOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent>
        <form onSubmit={onSubmit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{props.title}</DialogTitle>
            <DialogDescription>{props.description}</DialogDescription>
          </DialogHeader>
          {props.children}
          {problem && (
            <p role="alert" className="text-sm text-status-critical">
              {problem}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {props.submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Field({ id, label, hint, ...input }: { id: string; label: string; hint?: ReactNode } & ComponentProps<"input">) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} {...input} />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

const Address = ({ path }: { path: string }) => <code className="rounded bg-muted px-1 py-0.5">{urlOf(path)}</code>;

/** A new page in `folder` ("" is the top): inside the page titled `inside`, if it's for one. */
function CreateDialog({ folder, inside, onClose }: { folder: string; inside?: string; onClose: () => void }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  const path = inFolder(folder, slugify(title));
  return (
    <FormDialog
      title="New page"
      description={inside ? `Inside “${inside}”.` : folder ? `In ${folder}.` : "At the top of Pagefellow."}
      submitLabel="Create"
      onClose={onClose}
      submit={async () => {
        const page = await createPage(path, `# ${title.trim()}\n\n`);
        navigate(page.path);
      }}
    >
      <Field
        id="title"
        label="Title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        required
        autoFocus
        hint={<Address path={path} />}
      />
    </FormDialog>
  );
}

/**
 * A page's name is its `# Title` line, and its address follows: changed here, the page moves to the
 * address its new title makes (its old one leads on). Pages inside go along.
 */
function RenameDialog({ entry, current, onClose }: { entry: Entry; current: string; onClose: () => void }) {
  const navigate = useNavigate();
  const at = pathOf(entry); // a page with pages inside: its folder's path
  const before = nameOf(entry);
  const home = at === HOME; // the top's own page: its address is Pagefellow's
  const page = entry.kind === "page" ? at : ownPageOf(entry.folder);
  const [title, setTitle] = useState(before);
  return (
    <FormDialog
      title="Rename page"
      description={entry.kind === "folder" ? "The pages inside go with it; links to them still work." : "Links to it still work."}
      submitLabel="Rename"
      onClose={onClose}
      submit={async () => {
        if (title.trim() !== before) await retitle(page, title.trim());
        if (home) return;
        const now = (await followTitle(page)).path.replace(/\/index$/, ""); // numbered if its title's address is taken
        if (now !== at && isWithin(current, at)) navigate(now + current.slice(at.length));
      }}
    >
      <Field
        id="title"
        label="Title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        required
        autoFocus
        hint={home ? undefined : <Address path={inFolder(folderOf(at), slugify(title))} />}
      />
    </FormDialog>
  );
}

/** Sets a page's `# Title` line — merged by an open editor like any other change to the file. */
async function retitle(path: string, title: string) {
  for (let attempt = 1; ; attempt++) {
    const page = await getPage(path);
    try {
      await savePage(page.path, withTitle(page.content, title), page.version);
      return;
    } catch (error) {
      if (!(error instanceof EditConflict) || attempt === 3) throw error; // it changed meanwhile: read it again
    }
  }
}

function DeleteDialog({ entry, tree, current, onClose }: { entry: Entry; tree: Folder | null; current: string; onClose: () => void }) {
  const navigate = useNavigate();
  const [problem, setProblem] = useState<string | null>(null);
  const path = pathOf(entry);
  const inside = entry.kind === "folder" ? allPages(entry.folder).filter(({ page }) => page.path !== ownPageOf(entry.folder)).length : 0;

  const remove = async () => {
    try {
      await (entry.kind === "folder" ? deleteFolder(path) : deletePage(path));
      // Off the page that's gone: to the page it was inside (the top's, home).
      if (isWithin(current, path)) {
        const around = tree && findFolder(tree, folderOf(path));
        navigate(around ? ownPageOf(around) : HOME);
      }
      onClose();
    } catch (error) {
      setProblem(problemOf(error));
    }
  };

  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete “{nameOf(entry)}”?</AlertDialogTitle>
          <AlertDialogDescription>
            {inside > 0 && `The ${inside === 1 ? "page" : `${inside} pages`} inside it go${inside === 1 ? "es" : ""} too. `}
            The page history keeps a copy, so it can be brought back.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {problem && (
          <p role="alert" className="text-sm text-status-critical">
            {problem}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button variant="destructive" onClick={remove}>
            Delete
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

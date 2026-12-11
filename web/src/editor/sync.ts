import { diff } from "@codemirror/merge";
import { ChangeSet, Text } from "@codemirror/state";
import { EditConflict, NotFound, Refused, type Page } from "@/api";

// gone: moved or deleted elsewhere; refused: Pagefellow said no (`problem` says why), tried again after the next edit
export type SaveStatus = "saved" | "unsaved" | "saving" | "offline" | "gone" | "refused";

/** How syncing reaches the page's file. */
export interface Server {
  /** Saves `content` over version `base`; throws `EditConflict` if the page has moved on. */
  save(content: string, base: string, options: { keepalive: boolean }): Promise<Page>;
  load(): Promise<Page>;
}

/** Applies changes made elsewhere to the editor (not undoable, not reported back as edits). */
export type ApplyRemote = (changes: ChangeSet) => void;

export const SAVE_AFTER_MS = 800; // of quiet typing
export const RETRY_AFTER_MS = 5000;

/** The editor works with "\n" only; a file saved elsewhere may have "\r\n". */
const normalize = (text: string) => text.replace(/\r\n?/g, "\n");

/** The changes that turn `a` into `b`. */
function changesBetween(a: string, b: string): ChangeSet {
  return ChangeSet.of(
    diff(a, b).map((c) => ({ from: c.fromA, to: c.toA, insert: b.slice(c.fromB, c.toB) })),
    a.length,
  );
}

const textOf = (content: string) => Text.of(content.split("\n"));

/**
 * `mine` and `theirs` both started from `base`: theirs with mine on top — the merge `PageSync` makes
 * when the page changes while it has unsaved edits (an edit made offline, sent later, merges so).
 */
export function rebaseText(base: string, mine: string, theirs: string): string {
  [base, mine, theirs] = [normalize(base), normalize(mine), normalize(theirs)];
  if (mine === base || mine === theirs) return theirs; // nothing of mine, or Pagefellow has it already
  if (theirs === base) return mine;
  return changesBetween(base, mine).map(changesBetween(base, theirs)).apply(textOf(theirs)).toString();
}

/** What's not saved yet, to keep on the device: the version it started from and the text now. */
export interface Unsaved {
  base: { content: string; version: string };
  content: string;
}

/**
 * Keeps a page's editor and its file in step: saves a moment after typing stops, and merges in
 * changes made elsewhere (an agent, VS Code) while you type, so neither side's edits are lost.
 *
 * The editor's text is `base` (the file as last seen) + `unsaved` (edits since). When the file
 * changes, the difference goes into the editor on top of the unsaved edits, and those edits
 * move onto the new version — how collaborative editors merge (CodeMirror's change sets do the
 * mapping). Saves and loads run one at a time, so no answer is ever older than the last save.
 */
export class PageSync {
  private base: { content: string; version: string };
  private unsaved: ChangeSet;
  private sending: ChangeSet | null = null; // a save on its way: not saved until it's answered
  private stale = false; // the file changed since it was last read
  private saveDue = false; // typing paused (or the page is closing): save what's unsaved
  private keepalive = false;
  private busy = false; // a save or a load is on its way
  private timer: ReturnType<typeof setTimeout> | undefined;
  private applyRemote: ApplyRemote | null;
  private status: SaveStatus = "saved";
  private refusal: string | null = null; // why Pagefellow refused the last save
  private readonly listeners = new Set<() => void>();

  /** `draft`: edits kept on this device that Pagefellow doesn't have yet, on top of `page` (their base). */
  constructor(
    page: Page,
    private readonly server: Server,
    applyRemote: ApplyRemote,
    draft?: string,
  ) {
    this.base = { content: normalize(page.content), version: page.version };
    this.unsaved = draft === undefined ? ChangeSet.empty(this.base.content.length) : changesBetween(this.base.content, normalize(draft));
    this.applyRemote = applyRemote;
    if (!this.unsaved.empty) {
      this.status = "unsaved";
      this.later(SAVE_AFTER_MS);
    }
  }

  /** The text the editor starts with (with the draft's edits). */
  get text() {
    return this.unsaved.apply(textOf(this.base.content)).toString();
  }

  /** What isn't saved yet (null: nothing), to keep on the device until it is. */
  unsavedNow(): Unsaved | null {
    const edits = this.sending ? this.sending.compose(this.unsaved) : this.unsaved;
    return edits.empty ? null : { base: { ...this.base }, content: edits.apply(textOf(this.base.content)).toString() };
  }

  /** The person edited the text. */
  edited(changes: ChangeSet) {
    this.unsaved = this.unsaved.compose(changes);
    this.setStatus("unsaved", true);
    this.later(SAVE_AFTER_MS);
  }

  /** The page's file changed on disk (`version`, if known, is what it was said to be). */
  fileChanged(version?: string) {
    if (version === this.base.version && !this.busy) return; // that's what we have
    this.stale = true;
    void this.run();
  }

  /** Saves now, in a request that may outlive the browser tab. */
  flush() {
    this.keepalive = true;
    this.saveDue = true;
    void this.run();
  }

  /** The editor is closing: stop touching it, and save what's left (merging if needed). */
  close() {
    this.applyRemote = null;
    this.flush();
  }

  // For useSyncExternalStore.
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getStatus = () => this.status;

  /** Saves what's left now; true once everything is saved, false if it can't be (offline, refused, gone). */
  settled(): Promise<boolean> {
    if (!this.unsaved.empty) {
      this.saveDue = true;
      void this.run();
    }
    return new Promise((resolve) => {
      const check = () => {
        if (this.status === "saved" && this.unsaved.empty) return finish(true);
        if (this.status === "offline" || this.status === "refused" || this.status === "gone") return finish(false);
      };
      const finish = (saved: boolean) => {
        stop();
        resolve(saved);
      };
      const stop = this.subscribe(check);
      check();
    });
  }

  /** Why the last save was refused (a guest changing a live block, say), while the status is "refused". */
  get problem() {
    return this.status === "refused" ? this.refusal : null;
  }

  /** Does what's due — reload a changed file, save edits — one request at a time. */
  private async run() {
    if (this.busy) return; // the run in progress picks up whatever was asked meanwhile
    this.busy = true;
    try {
      while (this.stale || (this.saveDue && !this.unsaved.empty)) {
        if (this.stale) await this.reload();
        else await this.send();
      }
      this.setStatus(this.unsaved.empty ? "saved" : "unsaved");
    } catch (error) {
      if (error instanceof NotFound) return this.setStatus("gone"); // nothing to save to: the edits stay in the editor
      if (error instanceof Refused) {
        this.refusal = error.message; // not again until the next edit, which may undo what was refused
        return this.setStatus("refused");
      }
      this.setStatus("offline"); // try again in a while
      this.saveDue = !this.unsaved.empty;
      this.later(RETRY_AFTER_MS);
    } finally {
      this.busy = false;
    }
  }

  private async reload() {
    this.stale = false;
    try {
      this.rebase(await this.server.load());
    } catch (error) {
      this.stale = true; // still to do
      throw error;
    }
  }

  private async send() {
    this.saveDue = false;
    const sending = (this.sending = this.unsaved);
    this.unsaved = ChangeSet.empty(sending.newLength);
    const content = sending.apply(textOf(this.base.content)).toString();
    this.setStatus("saving");
    try {
      const saved = await this.server.save(content, this.base.version, { keepalive: this.keepalive });
      this.base = { content, version: saved.version };
      this.sending = null;
    } catch (error) {
      this.sending = null;
      this.unsaved = sending.compose(this.unsaved); // not saved after all
      if (!(error instanceof EditConflict)) throw error;
      this.rebase(error.current); // someone else saved first: merge, then save the merge
      this.saveDue = true;
    }
  }

  /** Moves onto `page` as the new base: its changes go into the editor, our unsaved edits on top. */
  private rebase(page: Page) {
    if (page.version === this.base.version) return;
    const content = normalize(page.content);
    const theirs = changesBetween(this.base.content, content);
    this.applyRemote?.(theirs.map(this.unsaved, true));
    this.unsaved = this.unsaved.map(theirs);
    this.base = { content, version: page.version };
    this.setStatus(this.status, true); // what's kept on the device now starts from this version
  }

  private later(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.saveDue = true;
      void this.run();
    }, ms);
  }

  /** `always`: tell listeners even if the status stays (the text changed: what's kept on the device follows). */
  private setStatus(status: SaveStatus, always = false) {
    if (status === this.status && !always) return;
    this.status = status;
    for (const listener of this.listeners) listener();
  }
}

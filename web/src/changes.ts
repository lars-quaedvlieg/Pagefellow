import type { Schemas } from "@/api";
import { retryDelay } from "@/lib/retry";

/**
 * What changed at Pagefellow: the paths of the pages whose text or comments did, and of what isn't a
 * page (`.pagefellow`, `.sources`, `.connectors`: `pagefellow.events`); and the asks of @agent that moved on, as
 * they are now. Null: anything may have, as changes went unheard (the device slept, the connection
 * dropped, Pagefellow restarted).
 */
export type Changes = Schemas["ContentChange"] | null;

/** Whether one of `paths` changed, or may have. */
export const changed = (changes: Changes, ...paths: string[]) => changes === null || paths.some((path) => changes.paths.includes(path));

/** Whether any page or folder did: its text, its comments, where it is. */
export const pagesChanged = (changes: Changes) => changes === null || changes.paths.some((path) => !path.startsWith("."));

const AWAY_MS = 30_000; // out of sight this long, the device may have slept and lost the connection unnoticed
const MAX_RETRY_MS = 30_000;

/**
 * The tab's one connection to /api/events, where Pagefellow says what changed, shared by everything
 * that shows something of Pagefellow's. Pagefellow says it once: what it says while there's no connection
 * is lost. So each time it opens, everything shown is loaded again, as that was loaded before. The first
 * time too: the app opens it before it loads anything (`main.tsx`), so mostly there's nothing shown yet.
 */
class HubChanges {
  private source: EventSource | null = null;
  private listeners = new Set<(changes: Changes) => void>();
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private hiddenAt = 0;

  /** Opens the connection, if there's none: what's loaded once it's open misses no change. */
  open() {
    if (this.source) return;
    document.addEventListener("visibilitychange", this.onVisibility);
    this.connect();
  }

  /** Calls `listener` at every change, until the function this returns is called. */
  subscribe(listener: (changes: Changes) => void) {
    this.listeners.add(listener);
    this.open();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;
      document.removeEventListener("visibilitychange", this.onVisibility);
      clearTimeout(this.retryTimer);
      this.source?.close();
      this.source = null;
    };
  }

  /** Says that this changed; without an argument, that anything may have: everything shown is loaded again. */
  tell(changes: Changes = null) {
    this.listeners.forEach((listener) => listener(changes));
  }

  private connect() {
    clearTimeout(this.retryTimer);
    this.source?.close();
    const source = (this.source = new EventSource("/api/events"));
    source.onopen = () => {
      this.retries = 0;
      this.tell();
    };
    source.onmessage = (event) => this.tell(JSON.parse(event.data as string) as Changes);
    source.onerror = () => {
      // The browser tries again by itself, unless something else than Pagefellow answered (a proxy's
      // error page while Pagefellow restarts): then it gives up for good, so it's tried again here.
      if (source.readyState !== EventSource.CLOSED) return;
      this.retryTimer = setTimeout(() => this.connect(), retryDelay(this.retries++, MAX_RETRY_MS));
    };
  }

  private onVisibility = () => {
    if (document.visibilityState !== "visible") {
      this.hiddenAt = Date.now();
    } else if (Date.now() - this.hiddenAt > AWAY_MS || this.source?.readyState === EventSource.CLOSED) {
      this.connect();
    }
  };
}

export const hubChanges = new HubChanges();

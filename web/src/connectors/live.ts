import type { Schemas } from "@/api";
import { kept, offline } from "@/offline/store";
import { retryDelay } from "@/lib/retry";

export type LiveUpdate = Schemas["LiveUpdate"];

/** open: updates flow; connecting: the first time; lost: down, trying again. */
export type Connection = "connecting" | "open" | "lost";

interface Watched {
  connector: string;
  source: string;
  page: string | null;
  onUpdate: (update: LiveUpdate) => void;
  live?: boolean; // Pagefellow has sent its data (else it shows what the device kept)
}

const IDLE_CLOSE_MS = 10_000; // no blocks on screen this long: close the connection
const MAX_RETRY_MS = 30_000;
const KEEP_EVERY_MS = 30_000; // a block's latest data is kept on the device (offline) at most this often

/** What a block shows, whichever block it is: the same connector and config show the same data. */
const keyOf = ({ connector, source }: { connector: string; source: string }) => `${connector}\n${source}`;

/**
 * The tab's one live connection (a WebSocket to /api/live) for every connector block on the
 * page: a block says what it shows and gets its updates (see `pagefellow.live`). The connection comes
 * back by itself — sooner when the tab is looked at again — and then asks for every block again.
 */
class LiveConnection {
  private socket: WebSocket | null = null;
  private blocks = new Map<string, Watched>();
  private next = 0;
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private listeners = new Set<() => void>();
  private keptAt = new Map<string, number>(); // when each block's data was last kept on the device
  connection: Connection = "connecting";

  constructor() {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && this.connection === "lost") this.reconnectNow();
    });
  }

  /**
   * Starts getting a block's updates; `stop` when it's no longer shown. `page` is the page it's on (a guest
   * may only start blocks of pages shared with them).
   */
  watch(connector: string, source: string, page: string | null, onUpdate: (update: LiveUpdate) => void) {
    const block = `b${++this.next}`;
    const watched = { connector, source, page, onUpdate, live: false };
    this.blocks.set(block, watched);
    // Until Pagefellow sends its data (offline: never), the data it showed last on this device.
    if (offline.enabled)
      void kept.panel(keyOf(watched)).then((last) => {
        if (last && !watched.live && this.blocks.get(block) === watched) onUpdate({ ...last, block });
      });
    clearTimeout(this.idleTimer);
    if (this.socket) this.send({ type: "watch", block, connector, source, page });
    else this.reconnectNow();
    return {
      stop: () => {
        this.blocks.delete(block);
        this.send({ type: "unwatch", block });
        if (this.blocks.size === 0) this.idleTimer = setTimeout(() => this.socket?.close(), IDLE_CLOSE_MS);
      },
      rerun: () => this.send({ type: "rerun", block }),
    };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private setConnection(connection: Connection) {
    this.connection = connection;
    this.listeners.forEach((listener) => listener());
  }

  private send(request: Schemas["Watch"] | Schemas["Unwatch"] | Schemas["Rerun"]) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(request));
    // Not open yet: on opening, every block is asked for anyway.
  }

  private connect() {
    const url = new URL("/api/live", window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = (this.socket = new WebSocket(url));
    socket.onopen = () => {
      this.retries = 0;
      this.setConnection("open");
      for (const [block, { connector, source, page }] of this.blocks) this.send({ type: "watch", block, connector, source, page });
    };
    socket.onmessage = (event) => {
      const update = JSON.parse(event.data as string) as LiveUpdate;
      const watched = this.blocks.get(update.block);
      if (!watched) return;
      watched.live = true;
      watched.onUpdate(update);
      this.keep(watched, update);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (this.blocks.size === 0) return this.setConnection("connecting"); // closed on purpose: idle
      this.setConnection("lost");
      const delay = retryDelay(this.retries++, MAX_RETRY_MS);
      this.retryTimer = setTimeout(() => this.connect(), delay);
    };
  }

  private keep(watched: Watched, update: LiveUpdate) {
    if (!offline.enabled || !update.panel) return;
    const key = keyOf(watched);
    if (Date.now() - (this.keptAt.get(key) ?? 0) < KEEP_EVERY_MS) return;
    this.keptAt.set(key, Date.now());
    void kept.putPanel(key, update);
  }

  private reconnectNow() {
    clearTimeout(this.retryTimer);
    if (!this.socket) this.connect();
  }
}

export const live = new LiveConnection();

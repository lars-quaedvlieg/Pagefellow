import { openDB, type DBSchema, type IDBPDatabase, type OpenDBCallbacks } from "idb";

/**
 * An IndexedDB database the app can do without: where there is none (a private window, storage
 * cleared, the device full) or the work fails, `run` gives `otherwise`, so the app goes on as it
 * would online. Opened with the first `run`; `forget` lets it be opened again (for tests, after
 * fake-indexeddb is reset). Pagefellow's things (`store.ts`) and recordings' sound (`recordings/sound-store.ts`)
 * each have one.
 */
export function forgivingDatabase<S extends DBSchema>(name: string, version: number, upgrade: OpenDBCallbacks<S>["upgrade"]) {
  let opened: Promise<IDBPDatabase<S> | null> | null = null;
  return {
    run: async <T>(work: (db: IDBPDatabase<S>) => Promise<T>, otherwise: T): Promise<T> => {
      try {
        // Inside the `try`: opening throws at once where IndexedDB is refused.
        opened ??= openDB<S>(name, version, { upgrade }).catch(() => null);
        const db = await opened;
        return db ? await work(db) : otherwise;
      } catch {
        return otherwise;
      }
    },
    forget: () => {
      opened = null;
    },
  };
}

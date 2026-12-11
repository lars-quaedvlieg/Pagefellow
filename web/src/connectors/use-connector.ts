import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ConnectorInfo, ConnectorProblem, Panel } from "@/api";
import { type Connection, live, type LiveUpdate } from "./live";

export interface ConnectorState {
  panel: Panel | null; // the latest data (kept while an update fails)
  problem: ConnectorProblem | null;
  updatedAt: number | null; // when the data came
  rerunning: boolean; // asked to run again, and waiting for it
  connection: Connection;
  rerun: () => void;
}

/** A block's live data: Pagefellow runs the connector and sends what's new (`live.ts`, `pagefellow.live`). */
export function useConnector(connector: ConnectorInfo, source: string, page: string | null): ConnectorState {
  // The data and what it's of: a block changed to show something else shows nothing until its own data comes.
  const shows = `${connector.name}\n${source}\n${page}`;
  const [got, setGot] = useState<{ shows: string; update: LiveUpdate } | null>(null);
  const update = got?.shows === shows ? got.update : null;
  const [rerunning, setRerunning] = useState(false);
  const watched = useRef<ReturnType<typeof live.watch> | null>(null);
  const connection = useSyncExternalStore(live.subscribe, () => live.connection);

  useEffect(() => {
    const watch = (watched.current = live.watch(connector.name, source, page, (next) => {
      setGot({ shows, update: next });
      setRerunning(false);
    }));
    return () => watch.stop();
  }, [connector.name, source, page, shows]);

  return {
    panel: update?.panel ?? null,
    problem: update?.problem ?? null,
    updatedAt: update ? Date.parse(update.at) : null,
    rerunning,
    connection,
    rerun: () => {
      setRerunning(true);
      watched.current?.rerun();
    },
  };
}

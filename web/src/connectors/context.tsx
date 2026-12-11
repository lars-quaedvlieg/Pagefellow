import { createContext, useContext } from "react";
import type { ConnectorInfo, GuestAccess } from "@/api";

const ConnectorsContext = createContext<Map<string, ConnectorInfo>>(new Map());

/** The connectors Pagefellow has, by fence name. */
export const ConnectorsProvider = ConnectorsContext.Provider;
export const useConnectors = () => useContext(ConnectorsContext);

/** The page a block is on, and what a guest may do there (null for the person: everything). */
export interface BlockPage {
  path: string | null;
  access: GuestAccess | null;
}

const BlockPageContext = createContext<BlockPage>({ path: null, access: null });

export const BlockPageProvider = BlockPageContext.Provider;
export const useBlockPage = () => useContext(BlockPageContext);

/** Whether a connector's blocks run here: always for the person; for a guest, if the page's shares allow it. */
export const runsHere = (page: BlockPage, connector: string) =>
  page.access === null || (page.access.live !== null && (page.access.live.includes("*") || page.access.live.includes(connector)));

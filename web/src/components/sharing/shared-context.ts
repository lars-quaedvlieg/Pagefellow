import { createContext, useContext } from "react";

const SharedContext = createContext<ReadonlySet<string>>(new Set());

/** What's shared with others, as `folder:<path>` / `page:<path>` (the page tree marks those). */
export const SharedProvider = SharedContext.Provider;
export const useShared = () => useContext(SharedContext);
export const sharedKey = (kind: "folder" | "page", path: string) => `${kind}:${path}`;

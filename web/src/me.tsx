import { createContext, useContext } from "react";
import type { Me } from "@/api";
import { isWithin } from "@/lib/pages";

const MeContext = createContext<Me>({ guest: false, email: null, signin: null, agents: false, recordings: false, adding_in: [] });

/** Who's using Pagefellow: the person (everything), or a guest (only what's shared with them: `pagefellow.sharing.guests`). */
export const MeProvider = MeContext.Provider;
export const useMe = () => useContext(MeContext);

/** What people sign in through, as Pagefellow's sign-in is called (`pagefellow.signin`), for a sentence. */
export const signInName = (me: Me) => me.signin ?? "Pagefellow's sign-in";

/** Whether they may add a page in `folder` (a page's path: inside that page): the person anywhere, a guest where a share lets them. */
export const mayAddIn = (me: Me, folder: string) =>
  !me.guest || (me.adding_in ?? []).some((place) => place === "" || isWithin(folder, place));

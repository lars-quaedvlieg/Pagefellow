import { createContext, useCallback, useContext, useEffect, useState, type ComponentProps, type MouseEvent } from "react";

/** The page at the root URL. */
export const HOME = "index";

/** `/` → `index`, `/notes/fourier` → `notes/fourier`. */
export function pathOfUrl(pathname: string): string {
  return (
    decodeURIComponent(pathname)
      .replace(/^\/+|\/+$/g, "")
      .replace(/\.md$/, "") || HOME
  );
}

/** A page's address. A folder's index page gets the folder's address with a trailing slash, so relative links in it work like files. */
export function urlOf(path: string): string {
  if (path === HOME) return "/";
  const url = `/${path.split("/").map(encodeURIComponent).join("/")}`;
  return url.endsWith("/index") ? url.slice(0, -"index".length) : url;
}

/** Addresses on this hub that aren't pages: the API, the app's own files, and the files and sound pages show. */
const NOT_A_PAGE = /^\/(api|assets|\.files|\.recordings)\//;

/** The page a full address of this hub shows, or of its twin (a live hub and the dev hub beside it, whose name
 *  is the live one's with -dev: pages.example.com and pages-dev.example.com show the same pages); else null. */
export function pageOfAddress(url: URL): string | null {
  const here = window.location.host;
  const [name, ...domain] = here.split(".");
  const twin = domain.length ? [name.endsWith("-dev") ? name.slice(0, -4) : `${name}-dev`, ...domain].join(".") : here;
  if (url.host !== here && url.host !== twin) return null;
  if (NOT_A_PAGE.test(url.pathname)) return null;
  return pathOfUrl(url.pathname);
}

/** The line a `#L12` address points to, if any. */
export const lineOfHash = (hash: string): number | null => {
  const match = /^#L(\d+)$/.exec(hash);
  return match ? Number(match[1]) : null;
};

/** The thread a `#thread-<id>` address opens on its page, if any. */
export const threadOfHash = (hash: string): string | null => /^#thread-([A-Za-z0-9_-]+)$/.exec(hash)?.[1] ?? null;

/** Where in a page to open it: a line (`#L12`), or a comment thread (`#thread-<id>`). */
export type Spot = number | { thread: string };

const hashOf = (at?: Spot) => (at === undefined ? "" : typeof at === "number" ? `#L${at}` : `#thread-${at.thread}`);

/** The current page path, kept in the address bar (back/forward work as usual). */
export type Navigate = (path: string, at?: Spot) => void;

/** The page shown and `navigate`; and `replace`, which shows another page in this one's place (no step back to it). */
export function useLocationPath(): [string, Navigate, (path: string) => void] {
  const [path, setPath] = useState(() => pathOfUrl(window.location.pathname));
  useEffect(() => {
    const onPop = () => setPath(pathOfUrl(window.location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  // The same functions for as long as the app runs: effects that use them don't run again for it.
  const navigate = useCallback((next: string, at?: Spot) => {
    const url = urlOf(next) + hashOf(at);
    if (url !== window.location.pathname + window.location.hash) window.history.pushState(null, "", url);
    setPath(next);
    if (at)
      window.dispatchEvent(new HashChangeEvent("hashchange")); // pushState doesn't fire it
    else window.scrollTo(0, 0);
  }, []);
  const replace = useCallback((next: string) => {
    window.history.replaceState(null, "", urlOf(next));
    setPath(next);
  }, []);
  return [path, navigate, replace];
}

const NavigateContext = createContext<Navigate>(() => {});
export const NavigateProvider = NavigateContext.Provider;

/** Opens a hub page in place (at a line, if given). */
export const useNavigate = () => useContext(NavigateContext);

/** A link to a hub page: opens it in place; Ctrl/⌘-click and middle-click still open a new tab. */
export function PageLink({ to, onClick, ...rest }: { to: string } & ComponentProps<"a">) {
  const navigate = useNavigate();
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(to);
  };
  return <a href={urlOf(to)} onClick={open} {...rest} />;
}

/** Pagefellow page an href points to, or null for anything else (other sites, the API, files). */
export function pageOfHref(href: string, base: string = window.location.href): string | null {
  const url = new URL(href, base);
  if (url.hash && url.pathname === new URL(base).pathname) return null; // a jump within this page
  if (url.origin !== window.location.origin || NOT_A_PAGE.test(url.pathname)) return null;
  return pathOfUrl(url.pathname);
}

import { describe, expect, it } from "vitest";
import { pageOfAddress, pageOfHref, pathOfUrl, urlOf } from "./router";

// window.location for these tests: the vitest default is about:blank, so set an origin.
Object.defineProperty(globalThis, "window", {
  value: { location: { host: "hub.example", origin: "https://hub.example", href: "https://hub.example/notes/a" } },
});

describe("page paths and URLs", () => {
  it("maps the root to the home page and back", () => {
    expect(pathOfUrl("/")).toBe("index");
    expect(urlOf("index")).toBe("/");
  });

  it("keeps folders and ignores slashes and .md", () => {
    expect(pathOfUrl("/notes/math/")).toBe("notes/math");
    expect(pathOfUrl("/notes/math.md")).toBe("notes/math");
    expect(urlOf("notes/v1 draft")).toBe("/notes/v1%20draft");
    expect(pathOfUrl(urlOf("notes/v1 draft"))).toBe("notes/v1 draft");
  });
});

describe("pageOfAddress", () => {
  const of = (address: string) => pageOfAddress(new URL(address));

  it("knows this hub's pages, and those of the dev hub beside it", () => {
    expect(of("https://hub.example/notes/b")).toBe("notes/b");
    expect(of("https://hub-dev.example/notes/b")).toBe("notes/b");
    expect(of("https://pages.example/notes/b")).toBeNull();
    expect(of("https://hub.example/api/tree")).toBeNull();
  });

  it("works from the dev hub too, whatever the two are called", () => {
    const { location } = window;
    Object.assign(window, { location: { ...location, host: "pages-dev.example.com" } });
    expect(of("https://pages.example.com/notes/b")).toBe("notes/b");
    expect(of("https://pages-dev.example.com/notes/b")).toBe("notes/b");
    expect(of("https://hub.example.com/notes/b")).toBeNull();
    Object.assign(window, { location });
  });
});

describe("pageOfHref", () => {
  const base = "https://hub.example/notes/a";

  it("resolves relative links in a folder's index page into that folder", () => {
    expect(pageOfHref("ideas", "https://hub.example/projects/hub/")).toBe("projects/hub/ideas");
  });

  it("resolves relative links like files", () => {
    expect(pageOfHref("b", base)).toBe("notes/b");
    expect(pageOfHref("../index", base)).toBe("index");
    expect(pageOfHref("/hub/ideas", base)).toBe("hub/ideas");
  });

  it("leaves other sites, the API, assets, files and in-page jumps alone", () => {
    expect(pageOfHref("https://example.com/x", base)).toBeNull();
    expect(pageOfHref("/api/tree", base)).toBeNull();
    expect(pageOfHref("/assets/a.js", base)).toBeNull();
    expect(pageOfHref("/.files/card-0c1d2e3f.pdf", base)).toBeNull();
    expect(pageOfHref("/.recordings/a.opus", base)).toBeNull();
    expect(pageOfHref("#section", base)).toBeNull();
  });
});

import { describe, expect, test } from "vitest";
import { addressName, destination, linkText, shortName } from "./paste-links";

const short = (url: string) => shortName(new URL(url));

describe("a pasted link's name", () => {
  test("GitHub's usual short forms: repo, issue or pull request, commit, file", () => {
    expect(short("https://github.com/astral-sh/uv")).toBe("astral-sh/uv");
    expect(short("https://github.com/example-org/notes/pull/12")).toBe("example-org/notes#12");
    expect(short("https://github.com/example-org/notes/issues/7#issuecomment-1")).toBe("example-org/notes#7");
    expect(short("https://github.com/example-org/notes/commit/9cf096d1234abcd")).toBe("example-org/notes@9cf096d");
    expect(short("https://github.com/example-org/notes/blob/main/src/app.py")).toBe("example-org/notes/src/app.py");
  });

  test("elsewhere (and GitHub's other pages) the page's own title, looked up", () => {
    expect(short("https://github.com/example-org")).toBeNull();
    expect(short("https://github.com/example-org/notes/actions")).toBeNull();
    expect(short("https://arxiv.org/abs/1706.03762")).toBeNull();
  });

  test("until then (or without one) its address, shortened", () => {
    expect(addressName(new URL("https://www.example.com/"))).toBe("example.com");
    expect(addressName(new URL("https://arxiv.org/abs/1706.03762"))).toBe("arxiv.org/…/1706.03762");
    expect(addressName(new URL("https://example.com/caf%C3%A9?x=1"))).toBe("example.com/café");
    expect(addressName(new URL(`https://example.com/${"a".repeat(60)}`))).toBe(`example.com/${"a".repeat(39)}…`);
  });

  test("Markdown and math in a title stay plain text", () => {
    expect(linkText("[WIP] *fast* $5 fix_me")).toBe("\\[WIP\\] \\*fast\\* \\$5 fix\\_me");
  });
});

test("a link's destination ends where the URL does", () => {
  expect(destination("https://en.wikipedia.org/wiki/Set_(mathematics)")).toBe("https://en.wikipedia.org/wiki/Set_(mathematics)");
  expect(destination("https://example.com/a)b")).toBe("https://example.com/a%29b");
  expect(destination("../notes/a page")).toBe("../notes/a%20page");
});

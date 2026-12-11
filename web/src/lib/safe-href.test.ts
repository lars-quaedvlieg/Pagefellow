import { describe, expect, test } from "vitest";
import { safeHref } from "./safe-href";

describe("links that would run code are no links, however they're written", () => {
  test.each([
    ["javascript:alert(1)"],
    ["JaVaScRiPt:alert(1)"],
    ["java\tscript:alert(1)"], // the browser drops tabs and newlines anywhere
    ["java\nscript:alert(1)"],
    ["javas\r\ncript:alert(1)"],
    ["\x01javascript:alert(1)"], // and control characters before the scheme
    ["\x00\x1fjavascript:alert(1)"],
    ["  javascript:alert(1)"],
    ["data:text/html,<script>alert(1)</script>"],
    ["vbscript:msgbox(1)"],
    ["file:///etc/passwd"],
    ["blob:https://example.com/0c1d"],
    ["http://[not a host"], // doesn't parse: nothing to follow
  ])("%j", (href) => expect(safeHref(href)).toBeNull());
});

describe("web, mail and Pagefellow's own paths are links, as written", () => {
  test.each([
    ["https://example.com/a?b#c", "https://example.com/a?b#c"],
    ["HTTP://EXAMPLE.COM", "HTTP://EXAMPLE.COM"],
    ["mailto:ada@example.com", "mailto:ada@example.com"],
    ["//example.com/x", "//example.com/x"], // another site, as this page is reached (https)
    ["notes/math", "notes/math"],
    ["../notes/a%20page", "../notes/a%20page"],
    ["/.files/chart-0c1d2e3f.png", "/.files/chart-0c1d2e3f.png"],
    ["#a-heading", "#a-heading"],
    ["  notes/math  ", "notes/math"],
    ["www.example.com", "https://www.example.com"],
  ])("%j", (href, followed) => expect(safeHref(href)).toBe(followed));
});

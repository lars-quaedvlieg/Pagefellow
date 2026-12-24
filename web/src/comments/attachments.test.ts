import { describe, expect, it } from "vitest";
import { pastedFiles, splitAttachments, withAttachments } from "./attachments";

const photo = { file: new File([], "hers_front.png"), url: "/.files/hers-front-0a1b2c3d.png" };
const paper = { file: new File([], "Sizes [EU].pdf"), url: "/.files/sizes-eu-4e5f6a7b.pdf" };

describe("a comment with files attached", () => {
  it("says its words first, then links each file on a line of its own", () => {
    expect(withAttachments("Like this one?", [photo, paper])).toBe(
      "Like this one?\n\n![hers front](/.files/hers-front-0a1b2c3d.png)\n![Sizes \\[EU\\].pdf](/.files/sizes-eu-4e5f6a7b.pdf)",
    );
  });

  it("is only the files when nothing was written, and only the words without files", () => {
    expect(withAttachments("", [photo])).toBe("![hers front](/.files/hers-front-0a1b2c3d.png)");
    expect(withAttachments("Fine.", [])).toBe("Fine.");
  });
});

describe("a comment's words and what's attached", () => {
  const front = "![hers front](/.files/hers-front-0a1b2c3d.png)";
  const words = (body: string) => splitAttachments(body).words;

  it("come apart as they were put together, the files by the names they had", () => {
    const odd = { file: new File([], "@agent [v2].pdf"), url: "/.files/agent-v2-4e5f6a7b.pdf" };
    expect(splitAttachments(withAttachments("Like this one?\n\nOr not.", [photo, odd]))).toEqual({
      words: "Like this one?\n\nOr not.",
      files: [
        { name: "hers front", src: photo.url },
        { name: "@agent [v2].pdf", src: odd.url },
      ],
    });
    expect(splitAttachments(withAttachments("", [photo]))).toEqual({ words: "", files: [{ name: "hers front", src: photo.url }] });
  });

  it("leaves words without files as they are", () => {
    expect(splitAttachments("Fine.\n")).toEqual({ words: "Fine.\n", files: [] });
  });

  it("leaves a picture where it was put: between words, in a line of them, or with a size or caption", () => {
    for (const body of [
      `${front}\n\nThis one.`,
      `This one: ${front}`,
      "Smaller:\n\n![hers|50%](/.files/hers-front-0a1b2c3d.png)",
      'Named:\n\n![hers](/.files/hers-front-0a1b2c3d.png "Hers")',
      `In a list:\n\n- hers\n\n  ${front}`,
      `As code:\n\n    ${front}`,
      "Another site's:\n\n![hers](https://example.com/hers.png)",
    ])
      expect(splitAttachments(body)).toEqual({ words: body, files: [] });
    expect(words(`${front}\n\nThis, or:\n\n${front}`)).toBe(`${front}\n\nThis, or:`);
  });
});

describe("a paste in the comment box", () => {
  const paste = (texts: Record<string, string>) =>
    pastedFiles({ files: [photo.file] as unknown as FileList, getData: (type) => texts[type] ?? "" });

  it("attaches a screenshot, a picture copied from a web page, and a file with its name as text", () => {
    expect(paste({})).toEqual([photo.file]);
    expect(paste({ "text/html": '<img src="https://example.com/a.png">' })).toEqual([photo.file]);
    expect(paste({ "text/plain": "hers_front.png" })).toEqual([photo.file]);
  });

  it("is text when it's text from a spreadsheet, which brings a picture of its cells", () => {
    expect(paste({ "text/html": "<table><tr><td>M</td></tr></table>", "text/plain": "M\n" })).toEqual([]);
  });
});

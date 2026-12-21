import { describe, expect, it } from "vitest";
import { pastedFiles, withAttachments } from "./attachments";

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

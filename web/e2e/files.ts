import { expect, type Locator, type Page } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** Pictures, figures and files in pages: a page to put them in, a file handed to it as the browser would, and a PDF to give it. */

const content = process.env.E2E_CONTENT!;

/** Writes a page and opens it; gives its file. */
export async function openNew(page: Page, name: string, markdown: string): Promise<string> {
  const file = join(content, `${name}.md`);
  writeFileSync(file, markdown);
  await page.goto(`/${name}`);
  await expect(page.locator(".cm-content").first()).toBeVisible(); // the page's own (columns have theirs)
  return file;
}

/** Pastes a file into the page (or `into` another field), or drops it at (x, y), as the browser would hand it over. */
export async function handOver(
  page: Page,
  how: "paste" | { x: number; y: number },
  name: string,
  base64: string,
  type: string,
  into: Locator = page.locator(".cm-content"),
) {
  await into.evaluate(
    (target, { how, name, base64, type }) => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], name, { type }));
      const event =
        how === "paste"
          ? new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })
          : new DragEvent("drop", { dataTransfer: data, clientX: how.x, clientY: how.y, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
    },
    { how, name, base64, type },
  );
}

/** A PDF with a page for each text, in Helvetica (not embedded: pdf.js fetches it from Pagefellow). */
export function pdfOf(pages: string[]): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...pages.flatMap((text, i) => {
      const stream = `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`;
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`,
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      ];
    }),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

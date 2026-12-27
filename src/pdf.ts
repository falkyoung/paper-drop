import type { PdfContent } from "./paper.ts";

/** The parts of pdf.js used here. Obsidian ships it without types. */
export interface PdfJs {
  getDocument(source: { data: Uint8Array }): {
    promise: Promise<{
      numPages: number;
      getPage(n: number): Promise<{ getTextContent(): Promise<{ items: { str?: string; hasEOL?: boolean }[] }> }>;
      getMetadata(): Promise<{ info?: { Title?: unknown } }>;
    }>;
    destroy(): Promise<void>;
  };
}

export async function readPdf(pdfjs: PdfJs, data: ArrayBuffer, maxPages = 2): Promise<PdfContent> {
  const task = pdfjs.getDocument({ data: new Uint8Array(data) });
  try {
    const doc = await task.promise;
    let text = "";
    for (let n = 1; n <= Math.min(maxPages, doc.numPages); n++) {
      const content = await (await doc.getPage(n)).getTextContent();
      for (const item of content.items) {
        if (item.str !== undefined) text += item.str + (item.hasEOL ? "\n" : "");
      }
      text += "\n\n";
    }
    const { info } = await doc.getMetadata();
    return { text, title: typeof info?.Title === "string" ? info.Title : "" };
  } finally {
    await task.destroy();
  }
}

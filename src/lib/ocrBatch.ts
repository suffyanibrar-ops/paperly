import { PDFDocument, dataUrlToBytes, embedFonts, hasUnencodableChars, openPdfJs, renderPdfPage, safePdfText } from "@/lib/pdf";
import { createOcrWorker } from "@/lib/ocrEngine";
import { resolveUnicodeFont } from "@/lib/fontPacks";

/**
 * Batch OCR helper.
 *
 * A deliberately small, deterministic version of the interactive OCR tool:
 * every page is rendered locally, recognised by Tesseract in a Web Worker and
 * rebuilt as a searchable PDF (page image + invisible text layer). No page is
 * ever uploaded. The engine and English language data are self-hosted from
 * this origin (see src/lib/ocrEngine.ts); other languages use the pinned CDN.
 */
const MAX_BATCH_OCR_PAGES = 50;

interface OcrWord {
  text: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

interface TesseractData {
  text?: string;
  words?: OcrWord[];
  blocks?: { paragraphs: { lines: { words: OcrWord[] }[] }[] }[] | null;
}

function collectWords(data: TesseractData): OcrWord[] {
  if (Array.isArray(data.words) && data.words.length) return data.words;
  const words: OcrWord[] = [];
  for (const block of data.blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        for (const word of line.words ?? []) if (word?.text?.trim()) words.push(word);
      }
    }
  }
  return words;
}

export async function ocrPdfToSearchable(
  bytes: ArrayBuffer | Uint8Array,
  onProgress: (percent: number, detail: string) => void,
  language = "eng",
): Promise<Uint8Array> {
  const doc = await openPdfJs(bytes);
  if (doc.numPages > MAX_BATCH_OCR_PAGES) {
    await doc.destroy().catch(() => undefined);
    throw new Error(`Batch OCR handles up to ${MAX_BATCH_OCR_PAGES} pages per file. Split longer documents first.`);
  }
  const total = doc.numPages;
  onProgress(2, "Starting the local OCR engine…");
  const { createWorker } = await import("tesseract.js");
  const worker = await createOcrWorker(createWorker, language);
  try {
    const output = await PDFDocument.create();
    const fonts = await embedFonts(output);
    // Non-Latin recognition results cannot be encoded by the standard fonts —
    // without the Unicode fallback the "searchable" layer would be empty.
    const unicodeFont = await resolveUnicodeFont(output);
    for (let pageNumber = 1; pageNumber <= total; pageNumber++) {
      onProgress(4 + ((pageNumber - 1) / total) * 94, `OCR page ${pageNumber} of ${total}…`);
      const sourcePage = await doc.getPage(pageNumber);
      const viewport = sourcePage.getViewport({ scale: 1 });
      const scale = 200 / 72;
      const rendered = await renderPdfPage(doc, pageNumber, { scale, type: "image/jpeg", quality: 0.9 });
      const recognized = await worker.recognize(rendered.dataUrl, {}, { text: true, blocks: true });
      const data = recognized.data as TesseractData;
      const width = viewport.width;
      const height = viewport.height;
      const page = output.addPage([width, height]);
      const image = await output.embedJpg(dataUrlToBytes(rendered.dataUrl));
      page.drawImage(image, { x: 0, y: 0, width, height });
      for (const word of collectWords(data)) {
        const raw = word.text.trim();
        if (!raw) continue;
        const keepUnicode = Boolean(unicodeFont) && hasUnencodableChars(raw);
        const clean = keepUnicode ? raw : safePdfText(raw);
        if (!clean) continue;
        const wordW = (word.bbox.x1 - word.bbox.x0) / scale;
        const wordH = (word.bbox.y1 - word.bbox.y0) / scale;
        if (wordH < 2 || wordW < 2) continue;
        const size = Math.max(4, Math.min(28, wordH * 0.92));
        const layerFont = keepUnicode ? unicodeFont! : fonts.regular;
        let fitted = clean;
        let measured = layerFont.widthOfTextAtSize(fitted, size);
        if (measured > wordW && wordW > 0) {
          while (fitted.length > 1 && measured > wordW * 1.12) {
            fitted = fitted.slice(0, -1);
            measured = layerFont.widthOfTextAtSize(fitted, size);
          }
        }
        page.drawText(fitted, {
          x: word.bbox.x0 / scale,
          y: height - word.bbox.y1 / scale,
          size,
          font: layerFont,
          opacity: 0,
        });
      }
    }
    onProgress(98, "Saving the searchable PDF…");
    return await output.save();
  } finally {
    await doc.destroy().catch(() => undefined);
    await worker.terminate().catch(() => undefined);
  }
}

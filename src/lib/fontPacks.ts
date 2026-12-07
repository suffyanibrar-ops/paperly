import { StandardFonts, type PDFDocument, type PDFFont } from "@cantoo/pdf-lib";

export type CustomFontId = "inter" | "roboto" | "open-sans" | "lato" | "noto-serif" | "jetbrains-mono";
export type PdfFontFamily = "Helvetica" | "Times" | "Courier" | CustomFontId;

export interface FontOption {
  value: PdfFontFamily;
  label: string;
  group: "Standard" | "Modern sans" | "Serif" | "Mono";
  css?: string;
  regular?: string;
  bold?: string;
}

export const PDF_FONT_OPTIONS: FontOption[] = [
  { value: "Helvetica", label: "Helvetica", group: "Standard" },
  { value: "Times", label: "Times", group: "Standard" },
  { value: "Courier", label: "Courier", group: "Standard" },
  { value: "inter", label: "Inter", group: "Modern sans", css: '"Paperly Inter"', regular: "/fonts/pdf-inter-400.ttf", bold: "/fonts/pdf-inter-700.ttf" },
  { value: "roboto", label: "Roboto", group: "Modern sans", css: '"Paperly Roboto"', regular: "/fonts/pdf-roboto-400.ttf", bold: "/fonts/pdf-roboto-700.ttf" },
  { value: "open-sans", label: "Open Sans", group: "Modern sans", css: '"Paperly Open Sans"', regular: "/fonts/pdf-open-sans-400.ttf", bold: "/fonts/pdf-open-sans-700.ttf" },
  { value: "lato", label: "Lato", group: "Modern sans", css: '"Paperly Lato"', regular: "/fonts/pdf-lato-400.ttf", bold: "/fonts/pdf-lato-700.ttf" },
  { value: "noto-serif", label: "Noto Serif", group: "Serif", css: '"Paperly Noto Serif"', regular: "/fonts/pdf-noto-serif-400.ttf" },
  { value: "jetbrains-mono", label: "JetBrains Mono", group: "Mono", css: '"Paperly JetBrains Mono"', regular: "/fonts/pdf-jetbrains-mono-400.ttf" },
];

const byValue = new Map(PDF_FONT_OPTIONS.map((option) => [option.value, option]));
const bytesCache = new Map<string, Uint8Array>();
const registered = new WeakSet<PDFDocument>();

export function customFontOption(family: string): FontOption | undefined {
  const option = byValue.get(family as PdfFontFamily);
  return option && option.css ? option : undefined;
}

export function fontCss(family: PdfFontFamily, fallback = "Helvetica, Arial, sans-serif"): string {
  return customFontOption(family)?.css ?? fallback;
}

export function isCustomFont(family: string): family is CustomFontId {
  return Boolean(customFontOption(family));
}

async function loadBytes(path: string): Promise<Uint8Array> {
  const cached = bytesCache.get(path);
  if (cached) return cached;
  const base = import.meta.env.BASE_URL || "/";
  const response = await fetch(`${base.replace(/\/+$/, "")}${path}`);
  if (!response.ok) throw new Error(`Could not load the ${path.split("/").pop()} font asset.`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  bytesCache.set(path, bytes);
  return bytes;
}

/**
 * Embeds a standard or self-hosted font. Fontkit is imported only when a
 * custom family is actually used, so the default tools never pay its cost.
 */
export async function resolveEmbeddedFont(doc: PDFDocument, family: PdfFontFamily, bold = false): Promise<PDFFont> {
  const option = byValue.get(family);
  if (!option?.regular) {
    const map: Record<string, StandardFonts> = {
      Helvetica: bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica,
      Times: bold ? StandardFonts.TimesRomanBold : StandardFonts.TimesRoman,
      Courier: bold ? StandardFonts.CourierBold : StandardFonts.Courier,
    };
    return doc.embedFont(map[family] ?? StandardFonts.Helvetica);
  }
  await registerFontkit(doc);
  const path = bold && option.bold ? option.bold : option.regular;
  const bytes = await loadBytes(path);
  try {
    return await doc.embedFont(bytes, { subset: true });
  } catch {
    // A malformed/unsupported font must not abort the whole document.
    return doc.embedFont(StandardFonts.Helvetica);
  }
}

/* ================================================================== *
 * Unicode fallback font (CJK, Cyrillic, Arabic, Devanagari …)
 * ================================================================== */

/** Noto Sans SC subset OTF (8 MB, Simplified Chinese + Latin + Cyrillic +
 * Greek). Fetched once from a pinned jsDelivr URL and cached in memory;
 * pdf-lib subsets it, so the output PDF only carries the glyphs actually
 * drawn. Standard PDF fonts cannot encode these scripts at all. */
const UNICODE_FONT_URLS = [
  "https://cdn.jsdelivr.net/gh/notofonts/noto-cjk@main/Sans/SubsetOTF/SC/NotoSansSC-Regular.otf",
  "https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/SubsetOTF/SC/NotoSansSC-Regular.otf",
];

let unicodeBytes: Uint8Array | null | undefined;
const unicodeFontCache = new WeakMap<PDFDocument, PDFFont>();

async function registerFontkit(doc: PDFDocument): Promise<void> {
  if (registered.has(doc)) return;
  const fontkit = (await import("@cantoo/fontkit")).default;
  doc.registerFontkit(fontkit);
  registered.add(doc);
}

/** Lazily load the Unicode fallback font bytes; null when unavailable. */
export async function loadUnicodeFontBytes(): Promise<Uint8Array | null> {
  if (unicodeBytes !== undefined) return unicodeBytes;
  for (const url of UNICODE_FONT_URLS) {
    try {
      const response = await fetch(url, { mode: "cors" });
      if (!response.ok) continue;
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > 100_000) {
        unicodeBytes = bytes;
        return bytes;
      }
    } catch {
      // try the next mirror
    }
  }
  unicodeBytes = null;
  return null;
}

/**
 * Embed the Unicode fallback font into a document (subsetting keeps the
 * output small). Returns null when the font could not be fetched — callers
 * must then fall back to sanitised standard fonts.
 */
export async function resolveUnicodeFont(doc: PDFDocument): Promise<PDFFont | null> {
  const cached = unicodeFontCache.get(doc);
  if (cached) return cached;
  const bytes = await loadUnicodeFontBytes();
  if (!bytes) return null;
  try {
    await registerFontkit(doc);
    const font = await doc.embedFont(bytes, { subset: true });
    unicodeFontCache.set(doc, font);
    return font;
  } catch {
    return null;
  }
}

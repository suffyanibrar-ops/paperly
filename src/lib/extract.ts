import type { PDFDocumentProxy } from "pdfjs-dist";

interface TextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontName?: string;
}
import { openPdfJs, parseRanges, uniqueInOrder } from "@/lib/pdf";

export interface LineItem {
  str: string;
  x: number;
  width: number;
  fontSize: number;
  fontName: string;
}

/** A visually contiguous run of text on a line, separated from other runs by a
 * wide gap (a column gutter or a table cell boundary). */
export interface TextSegment {
  text: string;
  x: number;
  width: number;
  items: LineItem[];
}

export interface ExtractedLine {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  fontName: string;
  items: LineItem[];
  /** Split at wide gaps; a single-column line has exactly one segment. */
  segments: TextSegment[];
}

export interface ExtractedPage {
  page: number;
  width: number;
  height: number;
  lines: ExtractedLine[];
  text: string;
}

function isTextItem(item: unknown): item is TextItem {
  return Boolean(item && typeof (item as { str?: unknown }).str === "string");
}

export async function extractPage(doc: PDFDocumentProxy, pageNumber: number): Promise<ExtractedPage> {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const items = (content.items as unknown[]).filter(isTextItem).filter((i) => i.str.replace(/\s/g, "").length > 0);

  const rows: { y: number; height: number; items: TextItem[] }[] = [];
  for (const item of items) {
    const x = item.transform[4] as number;
    const y = item.transform[5] as number;
    const height = Math.abs(item.height || item.transform[3] || 10);
    void x;
    const row = rows.find((r) => Math.abs(r.y - y) <= Math.max(2.5, height * 0.42));
    if (row) row.items.push(item);
    else rows.push({ y, height, items: [item] });
  }
  rows.sort((a, b) => b.y - a.y);

  const lines: ExtractedLine[] = rows.map((row) => {
    const sorted = row.items.sort((a, b) => (a.transform[4] as number) - (b.transform[4] as number));
    let text = "";
    let prev: TextItem | null = null;
    const lineItems: LineItem[] = [];
    // Split a row into visual segments wherever the gap between two items is
    // far wider than a word space — a column gutter or a cell boundary. On a
    // two-column page this stops left-column and right-column prose from being
    // concatenated into one nonsensical "sentence".
    const gapSplit = Math.max(12, (row.height || 10) * 1.15);
    const segments: TextSegment[] = [];
    let segment: TextSegment | null = null;

    const closeSegment = () => {
      if (segment) segments.push(segment);
      segment = null;
    };

    for (const item of sorted) {
      const x = item.transform[4] as number;
      const itemWidth = item.width;
      const fontSize = Math.abs((item.transform[3] as number) || item.height || 10);
      lineItems.push({ str: item.str, x, width: itemWidth, fontSize, fontName: item.fontName ?? "" });
      if (prev) {
        const gap = x - ((prev.transform[4] as number) + prev.width);
        if (gap > gapSplit) closeSegment();
        const needsSpace = gap > Math.max(0.8, (prev.height || 10) * 0.12) && !/\s$/.test(text) && !/^\s/.test(item.str);
        if (needsSpace && segment) segment.text += " ";
        if (needsSpace) text += " ";
      }
      if (!segment) segment = { text: "", x, width: 0, items: [] };
      segment.text += item.str;
      segment.items.push(lineItems[lineItems.length - 1]);
      segment.width = x + itemWidth - segment.x;
      text += item.str;
      prev = item;
    }
    closeSegment();

    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const x = first.transform[4] as number;
    const width = last.transform[4] + last.width - x;
    const fontSizes = lineItems.map((item) => item.fontSize).sort((a, b) => a - b);
    return {
      text: text.replace(/\s+/g, " ").trim(),
      x,
      y: row.y,
      width,
      height: row.height,
      fontSize: fontSizes[Math.floor(fontSizes.length / 2)] ?? row.height,
      fontName: lineItems[0]?.fontName ?? "",
      items: lineItems,
      segments,
    };
  });

  return {
    page: pageNumber,
    width: viewport.width,
    height: viewport.height,
    lines: lines.filter((l) => l.text.length > 0),
    text: lines.map((l) => l.text).join("\n"),
  };
}

export async function extractDocument(
  bytes: ArrayBuffer,
  opts: { pages?: number[]; startPage?: number; endPage?: number; onProgress?: (done: number, total: number) => void } = {},
): Promise<{ pages: ExtractedPage[]; text: string; totalPages: number }> {
  const doc = await openPdfJs(bytes);
  const total = doc.numPages;
  let selected: number[];
  if (opts.pages?.length) selected = opts.pages;
  else if (opts.startPage || opts.endPage) {
    selected = parseRanges(`${opts.startPage ?? 1}-${opts.endPage ?? total}`, total);
  } else selected = Array.from({ length: total }, (_, i) => i + 1);
  selected = uniqueInOrder(selected);
  const pages: ExtractedPage[] = [];
  for (let i = 0; i < selected.length; i++) {
    pages.push(await extractPage(doc, selected[i]));
    opts.onProgress?.(i + 1, selected.length);
  }
  const text = pages.map((p) => p.text).join("\n\n");
  await doc.destroy();
  return { pages, text, totalPages: total };
}

/** Group extracted lines into paragraphs based on vertical gaps and trailing punctuation. */
export function linesToParagraphs(lines: ExtractedLine[]): string[] {
  const paragraphs: string[] = [];
  let current = "";
  let prev: ExtractedLine | null = null;
  for (const line of lines) {
    if (!line.text) continue;
    const gap = prev ? prev.y - line.y : 0;
    const startsNewBlock = prev ? gap > (prev.height || 11) * 1.65 : false;
    // A clear indent starts a new block only when it is large, or when the
    // previous paragraph already ended — a small indent after a mid-sentence
    // line is usually a hanging-indent continuation and must keep flowing.
    const largeIndent = prev ? line.x - prev.x > 24 : false;
    const endsSentence = /[.!?:;”"']$/.test(current);
    const isShortHeading = line.text.length < 80 && /^([A-Z0-9][^.]*)$/.test(line.text) && !prev;
    if (!current) current = line.text;
    else if (startsNewBlock || (endsSentence && gap > (prev?.height ?? 11) * 0.6) || largeIndent || (isShortHeading && current)) {
      paragraphs.push(current);
      current = line.text;
    } else if (current.endsWith("-") && !current.endsWith(" -")) {
      current = current.slice(0, -1) + line.text;
    } else {
      current += ` ${line.text}`;
    }
    prev = line;
  }
  if (current) paragraphs.push(current);
  return paragraphs;
}

/* ================================================================== *
 * Column-aware reading order
 * ================================================================== */

/** Column-start edges (x positions) when a page is laid out in columns.
 * Evidence comes from lines that were split into several segments by wide
 * gaps; a column only counts when several rows start at the same edge. */
export function detectColumnBands(page: ExtractedPage, tolerance = 9): number[] {
  const evidence = page.lines.filter((line) => line.segments.length >= 2);
  // Require a meaningful share of the page to be multi-segment before we call
  // it a column layout; a single table on a prose page must not re-order it.
  if (evidence.length < Math.max(3, page.lines.length * 0.25)) return [];
  const starts = evidence.flatMap((line) => line.segments.map((segment) => segment.x)).sort((a, b) => a - b);
  const clusters: { edge: number; count: number }[] = [];
  for (const x of starts) {
    const last = clusters[clusters.length - 1];
    if (last && x - last.edge <= tolerance) {
      last.edge = (last.edge * last.count + x) / (last.count + 1);
      last.count++;
    } else {
      clusters.push({ edge: x, count: 1 });
    }
  }
  const minSupport = Math.max(2, Math.ceil(evidence.length * 0.3));
  const edges = clusters.filter((cluster) => cluster.count >= minSupport).map((cluster) => cluster.edge);
  const merged: number[] = [];
  for (const edge of edges.sort((a, b) => a - b)) {
    if (!merged.length || edge - merged[merged.length - 1] > 16) merged.push(edge);
  }
  return merged.length >= 2 ? merged : [];
}

/** Which band a segment belongs to: the last band edge at or before its start. */
function bandIndexOf(x: number, bands: number[]): number {
  let index = 0;
  bands.forEach((edge, candidate) => {
    if (x + 4 >= edge) index = candidate;
  });
  return index;
}

/**
 * Re-order a page's lines for reading prose that is laid out in columns.
 *
 * Multi-segment lines are split into per-column visual lines; full-width lines
 * above or below the column block (titles, footers) keep their place at the
 * top or bottom. Returns the original array untouched for single-column pages.
 */
export function columnAwareLines(page: ExtractedPage): ExtractedLine[] {
  const bands = detectColumnBands(page);
  if (bands.length < 2) return page.lines;
  const spanStart = bands[0];
  const spanEnd = bands[bands.length - 1];

  // Vertical span of the column block: lines above it are headings, lines
  // below it are footers, whatever their width (a left-aligned "Page 1 of 5"
  // does not reach the last band either).
  const multi = page.lines.filter((line) => line.text.trim() && line.segments.length >= 2);
  const bandTop = Math.max(...multi.map((line) => line.y));
  const bandBottom = Math.min(...multi.map((line) => line.y));

  const heading: ExtractedLine[] = []; // above the column block
  const footer: ExtractedLine[] = []; // below the column block
  const spanners: ExtractedLine[] = []; // full-width lines inside the block
  const columns: ExtractedLine[][] = Array.from({ length: bands.length }, () => []);

  for (const line of page.lines) {
    if (!line.text.trim()) continue;
    if (line.y > bandTop) {
      heading.push(line);
      continue;
    }
    if (line.y < bandBottom) {
      footer.push(line);
      continue;
    }
    const reachesFar = line.x + line.width >= spanEnd + 24;
    const startsAtFirstBand = line.x <= spanStart + 8;
    if (reachesFar && startsAtFirstBand && line.segments.length === 1) {
      // A full-width line inside the block (a section title spanning both
      // columns) reads before the columns it introduces.
      spanners.push(line);
      continue;
    }
    // Split into per-column visual lines.
    for (const segment of line.segments) {
      const text = segment.text.replace(/\s+/g, " ").trim();
      if (!text) continue;
      columns[bandIndexOf(segment.x, bands)].push({
        ...line,
        text,
        x: segment.x,
        width: segment.width,
        items: segment.items,
        segments: [segment],
      });
    }
  }

  const ordered: ExtractedLine[] = [];
  ordered.push(...heading.sort((a, b) => b.y - a.y));
  ordered.push(...spanners.sort((a, b) => b.y - a.y));
  for (const column of columns) ordered.push(...column.sort((a, b) => b.y - a.y));
  ordered.push(...footer.sort((a, b) => b.y - a.y));
  return ordered;
}

/** Detect table columns from item start positions, ignoring sparse/header noise. */
export function detectColumns(lines: ExtractedLine[], tolerance = 9): number[] {
  // Column evidence should come from rows that actually contain several cells.
  const candidates = lines.filter((l) => l.items.length >= 2);
  const source = candidates.length >= 2 ? candidates : lines;
  const starts = source.flatMap((l) => l.items.map((i) => i.x)).sort((a, b) => a - b);
  if (!starts.length) return [0];

  // Cluster item starts that are within a few points of each other.
  const clusters: { edge: number; count: number }[] = [];
  for (const x of starts) {
    const last = clusters[clusters.length - 1];
    if (last && x - last.edge <= tolerance) {
      last.edge = (last.edge * last.count + x) / (last.count + 1);
      last.count++;
    } else {
      clusters.push({ edge: x, count: 1 });
    }
  }

  // A column needs at least two rows of support, or 20% of the table rows.
  const minSupport = Math.max(2, Math.ceil(source.length * 0.18));
  let edges = clusters.filter((c) => c.count >= minSupport).map((c) => c.edge);
  if (edges.length < 2) edges = clusters.slice(0, 12).map((c) => c.edge);
  if (!edges.length) return [0];

  // Merge edges that are too close to be separate columns.
  const merged: number[] = [];
  for (const edge of edges.sort((a, b) => a - b)) {
    if (!merged.length || edge - merged[merged.length - 1] > 16) merged.push(edge);
  }
  return merged.slice(0, 16);
}

/* Page-tuning tools that rasterize pages through pdf.js and rebuild the PDF:
 * - TrimMarginsTool  — detect content and shrink the crop box (vector-safe)
 * - DeskewTool       — straighten tilted scans (rasterized output)
 * - GrayscaleTool    — convert pages to grayscale or pure black & white
 * Pure math lives in @/lib/pageRaster. */

import { Contrast, Frame, Wand2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { openPdfJs, openPdfLib, parseRanges, readablePdfError, MAX_CANVAS_PIXELS_PUBLIC, dataUrlToBytes } from "@/lib/pdf";
import { useInitialFiles, usePdfFile, usePdfThumbs } from "@/lib/usePdf";
import { useToolPreferences } from "@/lib/prefs";
import { describeJobTime, useJob } from "@/lib/job";
import { useDownloadShortcut, usePrimaryShortcut } from "@/lib/hotkeys";
import { downloadOutput } from "@/lib/output";
import { Alert, Button, Field, Progress, StepHeader, Switch, Select } from "@/components/ui";
import { AdvancedOptions, OptionsGrid, SliderField, OptionNote } from "@/components/AdvancedOptions";
import { DownloadPanel, RangeField, SinglePdfInput } from "@/components/toolParts";
import { visualMapper } from "@/lib/rotation";
import { contentBBox, estimateSkewAngle, expandBBox, inkPoints, toGrayscale, type BBox } from "@/lib/pageRaster";

const MM = 2.834645669;
type Pixels = { data: Uint8ClampedArray; width: number; height: number };

/** Render one page into a retained canvas (pdf.js visual space, white background). */
async function renderPageCanvas(
  doc: Awaited<ReturnType<typeof openPdfJs>>,
  pageNumber: number,
  opts: { targetWidth?: number; scale?: number } = {},
): Promise<{ canvas: HTMLCanvasElement; visualWidthPt: number; visualHeightPt: number; unrotatedWidthPt: number; unrotatedHeightPt: number; rotation: number }> {
  const page = await doc.getPage(pageNumber);
  const rotate = (page as unknown as { rotate: number }).rotate ?? 0;
  const base = page.getViewport({ scale: 1 });
  const unrotatedWidthPt = base.width;
  const unrotatedHeightPt = base.height;
  const mapper = visualMapper(unrotatedWidthPt, unrotatedHeightPt, rotate);
  let scale = opts.scale ?? Math.min(3, (opts.targetWidth ?? 900) / mapper.visualWidth);
  if (mapper.visualWidth * scale * mapper.visualHeight * scale > MAX_CANVAS_PIXELS_PUBLIC) {
    scale = Math.sqrt(MAX_CANVAS_PIXELS_PUBLIC / (mapper.visualWidth * mapper.visualHeight));
  }
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Your browser can’t render PDF pages (canvas unavailable).");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  try {
    await page.render({ canvasContext: ctx, viewport, canvas } as never).promise;
  } finally {
    page.cleanup();
  }
  return { canvas, visualWidthPt: mapper.visualWidth, visualHeightPt: mapper.visualHeight, unrotatedWidthPt, unrotatedHeightPt, rotation: rotate };
}

function canvasPixels(canvas: HTMLCanvasElement): Pixels {
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Canvas unavailable.");
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { data: image.data, width: image.width, height: image.height };
}

/** pt-per-pixel for a rendered canvas. */
const ptPerPx = (visualWidthPt: number, canvasWidthPx: number) => visualWidthPt / Math.max(1, canvasWidthPx);

/**
 * Visual-space pixel bbox (y-down) → PDF user-space crop box (y-up), honouring
 * /Rotate, the existing crop/media box origin and a safety margin in mm.
 */
function cropBoxFromVisual(
  bboxPx: BBox,
  rendered: { canvas: HTMLCanvasElement; visualWidthPt: number; visualHeightPt: number; unrotatedWidthPt: number; unrotatedHeightPt: number; rotation: number },
  view: [number, number, number, number],
  paddingMm: number,
): { x: number; y: number; width: number; height: number } | null {
  const scale = ptPerPx(rendered.visualWidthPt, rendered.canvas.width);
  const padPt = Math.max(0, paddingMm * MM);
  const v0x = bboxPx.x0 * scale - padPt;
  const v0y = bboxPx.y0 * scale - padPt;
  const v1x = (bboxPx.x1 + 1) * scale + padPt;
  const v1y = (bboxPx.y1 + 1) * scale + padPt;
  const originX = view[0];
  const originY = view[1];
  const corners = [
    { x: v0x, y: v0y },
    { x: v1x, y: v0y },
    { x: v0x, y: v1y },
    { x: v1x, y: v1y },
  ].map((corner) => {
    // Visual y-down → visual y-up for the mapper.
    const point = visualMapper(rendered.unrotatedWidthPt, rendered.unrotatedHeightPt, rendered.rotation).toPage(corner.x, rendered.visualHeightPt - corner.y);
    return { x: point.x + originX, y: point.y + originY };
  });
  const minX = Math.min(...corners.map((c) => c.x));
  const minY = Math.min(...corners.map((c) => c.y));
  const maxX = Math.max(...corners.map((c) => c.x));
  const maxY = Math.max(...corners.map((c) => c.y));
  const width = maxX - minX;
  const height = maxY - minY;
  if (width <= 1 || height <= 1) return null;
  return { x: minX, y: minY, width, height };
}

interface TrimResult {
  bytes: Uint8Array;
  name: string;
  pages: number;
  trimmed: number;
  uniform: boolean;
  minMargins?: { left: number; right: number; top: number; bottom: number };
  blankPages: number;
}

export function TrimMarginsTool() {
  const initial = useInitialFiles();
  const pdf = usePdfFile(initial);
  const prefs = useToolPreferences("trim-margins", { mode: "page" as "page" | "uniform", padding: 3, sensitivity: "normal" as "loose" | "normal" | "strict" });
  const [range, setRange] = useState("");
  const job = useJob<TrimResult>();
  const result = job.result;
  const value = prefs.value;
  const totalPages = pdf.pageCount || 0;

  const threshold = value.sensitivity === "loose" ? 252 : value.sensitivity === "strict" ? 225 : 240;

  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const [previewPage, setPreviewPage] = useState(1);
  const previewNumber = Math.min(previewPage, Math.max(1, totalPages)) || 1;
  const [previewMargins, setPreviewMargins] = useState<{ left: number; right: number; top: number; bottom: number } | null>(null);
  useEffect(() => {
    let alive = true;
    const canvas = previewRef.current;
    if (!canvas || !pdf.bytes) {
      setPreviewMargins(null);
      return;
    }
    (async () => {
      try {
        const doc = await openPdfJs(pdf.bytes!, undefined, { maxPages: 2000 });
        try {
          const rendered = await renderPageCanvas(doc, previewNumber, { targetWidth: 420 });
          const bbox = contentBBox(canvasPixels(rendered.canvas), threshold);
          if (!alive) return;
          const ctx = canvas.getContext("2d");
          const img = new Image();
          img.onload = () => {
            if (!alive || !ctx) return;
            canvas.width = img.width;
            canvas.height = img.height;
            ctx.drawImage(img, 0, 0);
            if (bbox) {
              ctx.strokeStyle = "#e8613c";
              ctx.lineWidth = Math.max(1.5, img.width / 160);
              ctx.setLineDash([6, 4]);
              ctx.strokeRect(bbox.x0, bbox.y0, bbox.x1 - bbox.x0, bbox.y1 - bbox.y0);
            }
          };
          img.src = rendered.canvas.toDataURL("image/png");
          const scale = ptPerPx(rendered.visualWidthPt, rendered.canvas.width);
          if (bbox) {
            const widthPt = rendered.visualWidthPt;
            const heightPt = rendered.visualHeightPt;
            setPreviewMargins({
              left: Math.max(0, bbox.x0 * scale / MM),
              right: Math.max(0, (widthPt - (bbox.x1 + 1) * scale) / MM),
              top: Math.max(0, bbox.y0 * scale / MM),
              bottom: Math.max(0, (heightPt - (bbox.y1 + 1) * scale) / MM),
            });
          } else setPreviewMargins(null);
        } finally {
          await doc.destroy().catch(() => undefined);
        }
      } catch {
        if (alive) setPreviewMargins(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [pdf.bytes, threshold, previewNumber]);

  const run = async () => {
    const source = pdf.bytes;
    const file = pdf.file;
    if (!source || !file) return;
    await job.run(async ({ report, step, throwIfCancelled }) => {
      report(3, "Opening the PDF…");
      const libDoc = await openPdfLib(source);
      const pages = libDoc.getPages();
      const jsDoc = await openPdfJs(source, undefined, { maxPages: 2000 });
      let indexes: number[];
      try {
        if (range.trim()) {
          indexes = parseRanges(range, totalPages).map((n) => n - 1).filter((n) => pages[n]);
        } else {
          indexes = pages.map((_, index) => index);
        }
        if (!indexes.length) throw new Error("The page range doesn’t match this document.");
        // Detect content boxes first (uniform mode needs them all).
        const detected = new Map<number, BBox | null>();
        const marginsList: { left: number; right: number; top: number; bottom: number }[] = [];
        for (let i = 0; i < indexes.length; i++) {
          throwIfCancelled();
          step(i + 1, indexes.length, "Measuring content…");
          const pageNumber = indexes[i] + 1;
          const rendered = await renderPageCanvas(jsDoc, pageNumber, { targetWidth: 900 });
          const bbox = contentBBox(canvasPixels(rendered.canvas), threshold);
          detected.set(indexes[i], bbox);
          if (bbox) {
            const scale = ptPerPx(rendered.visualWidthPt, rendered.canvas.width);
            marginsList.push({
              left: bbox.x0 * scale,
              right: rendered.visualWidthPt - (bbox.x1 + 1) * scale,
              top: bbox.y0 * scale,
              bottom: rendered.visualHeightPt - (bbox.y1 + 1) * scale,
            });
          }
        }
        // Uniform: use the smallest margin of any page on every page, so no
        // page loses content.
        let uniformMargins: { left: number; right: number; top: number; bottom: number } | undefined;
        if (value.mode === "uniform" && marginsList.length) {
          uniformMargins = {
            left: Math.min(...marginsList.map((m) => m.left)),
            right: Math.min(...marginsList.map((m) => m.right)),
            top: Math.min(...marginsList.map((m) => m.top)),
            bottom: Math.min(...marginsList.map((m) => m.bottom)),
          };
        }
        let trimmed = 0;
        let blankPages = 0;
        for (let i = 0; i < indexes.length; i++) {
          throwIfCancelled();
          const index = indexes[i];
          const page = pages[index];
          const bbox = detected.get(index);
          if (!bbox) {
            blankPages++;
            continue;
          }
          const pageNumber = index + 1;
          const rendered = await renderPageCanvas(jsDoc, pageNumber, { targetWidth: 900 });
          const view = (await jsDoc.getPage(pageNumber)).view as [number, number, number, number];
          let box: { x: number; y: number; width: number; height: number } | null = null;
          if (uniformMargins) {
            // Convert uniform margins to a visual pixel bbox for this page.
            const scale = rendered.canvas.width / rendered.visualWidthPt;
            const pxLeft = uniformMargins.left * scale;
            const pxRight = uniformMargins.right * scale;
            const pxTop = uniformMargins.top * (rendered.canvas.height / rendered.visualHeightPt);
            const pxBottom = uniformMargins.bottom * (rendered.canvas.height / rendered.visualHeightPt);
            box = cropBoxFromVisual(
              {
                x0: pxLeft,
                y0: pxTop,
                x1: rendered.canvas.width - 1 - pxRight,
                y1: rendered.canvas.height - 1 - pxBottom,
              },
              rendered,
              view,
              value.padding,
            );
          } else {
            const padPx = (value.padding * MM) / ptPerPx(rendered.visualWidthPt, rendered.canvas.width);
            const grown = expandBBox(bbox, padPx, rendered.canvas.width, rendered.canvas.height);
            box = grown ? cropBoxFromVisual(grown, rendered, view, 0) : null;
          }
          if (!box) continue;
          // Clamp into the media box.
          const media = page.getMediaBox();
          const clampedX = Math.max(media.x, box.x);
          const clampedY = Math.max(media.y, box.y);
          const clampedW = Math.min(media.x + media.width, box.x + box.width) - clampedX;
          const clampedH = Math.min(media.y + media.height, box.y + box.height) - clampedY;
          if (clampedW <= 2 || clampedH <= 2) continue;
          page.setCropBox(clampedX, clampedY, clampedW, clampedH);
          trimmed++;
        }
        report(94, "Saving…");
        const bytes = await libDoc.save({ useObjectStreams: true });
        const base = file.name.replace(/\.pdf$/i, "") || "document";
        return {
          bytes,
          name: `${base}-trimmed.pdf`,
          pages: totalPages,
          trimmed,
          uniform: value.mode === "uniform",
          minMargins: uniformMargins
            ? {
                left: uniformMargins.left / MM,
                right: uniformMargins.right / MM,
                top: uniformMargins.top / MM,
                bottom: uniformMargins.bottom / MM,
              }
            : undefined,
          blankPages,
        };
      } finally {
        await jsDoc.destroy().catch(() => undefined);
      }
    });
  };

  const download = () => {
    if (result) downloadOutput(result.bytes, result.name, "application/pdf");
  };
  usePrimaryShortcut(() => void run(), Boolean(pdf.bytes) && !job.busy);
  useDownloadShortcut(download, Boolean(result));

  return (
    <div className="space-y-5">
      <SinglePdfInput state={pdf} acceptLabel="A PDF to trim" />
      {pdf.bytes && (
        <>
          <StepHeader step={1} title="Preview what counts as content" hint="The orange box marks everything that will be kept. Very light scanner noise can be told apart with sensitivity." />
          <div className="grid gap-4 sm:grid-cols-[auto_1fr] sm:items-center">
            <div className="overflow-hidden rounded-xl border border-line bg-white">
              <canvas ref={previewRef} className="block max-h-[300px] w-auto max-w-full" aria-label="Content preview of the selected page" />
            </div>
            <div className="space-y-3 text-[12px] text-ink/75">
              <Field
                label="Preview page"
                hint={
                  totalPages > 1
                    ? "Cover pages often have different margins than the body — check the pages that matter here."
                    : undefined
                }
              >
                <Select value={String(previewNumber)} onChange={(e) => setPreviewPage(Number(e.target.value))} aria-label="Page to preview">
                  {Array.from({ length: Math.max(1, totalPages) }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n}>
                      Page {n}
                    </option>
                  ))}
                </Select>
              </Field>
              {previewMargins ? (
                <>
                  <p className="font-semibold text-forest">Detected margins on page {previewNumber}</p>
                  <p>Left {previewMargins.left.toFixed(1)} mm · Right {previewMargins.right.toFixed(1)} mm · Top {previewMargins.top.toFixed(1)} mm · Bottom {previewMargins.bottom.toFixed(1)} mm</p>
                  <p className="text-[11px] text-muted">
                    Trimming keeps every pixel inside the orange box plus a safety margin. The page content itself is never re-encoded — only the visible
                    window (crop box) changes, so quality is untouched.
                  </p>
                </>
              ) : (
                <p className="text-muted">Page {previewNumber} looks blank or couldn’t be measured — check the preview.</p>
              )}
            </div>
          </div>

          <StepHeader step={2} title="Choose the trim behaviour" />
          <div className="space-y-4">
            <SegmentedMode value={value.mode} onChange={(mode) => prefs.set("mode", mode)} />
            <SliderField
              label="Safety margin"
              value={value.padding}
              onChange={(padding) => prefs.set("padding", padding)}
              min={0}
              max={15}
              format={(mm) => `${mm} mm`}
              hint="Extra space kept around the content. 3 mm ≈ printer safety."
            />
            <Field label="Sensitivity" hint="Strict only keeps clearly dark content; Loose also keeps pale pencil and yellow highlights.">
              <Select value={value.sensitivity} onChange={(e) => prefs.set("sensitivity", e.target.value as typeof value.sensitivity)}>
                <option value="loose">Loose — keep pale content too</option>
                <option value="normal">Normal — recommended</option>
                <option value="strict">Strict — keep only dark content</option>
              </Select>
            </Field>
            <RangeField value={range} onChange={setRange} total={totalPages} />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void run()} loading={job.busy} disabled={!pdf.bytes}>
              <Frame className="h-4 w-4" /> Trim margins & download
            </Button>
            {job.busy && (
              <div className="min-w-[200px] flex-1">
                <Progress value={job.percent ?? undefined} label={job.label} detail={describeJobTime(job)} etaMs={job.etaMs} />
              </div>
            )}
          </div>
          {job.failed && <Alert tone="error">{job.error}</Alert>}
          {job.status === "cancelled" && <Alert tone="info">Cancelled — nothing was changed.</Alert>}
          {result && (
            <DownloadPanel
              bytes={result.bytes}
              title="Margins trimmed"
              filename={result.name}
              size={result.bytes.byteLength}
              pages={result.pages}
              originalSize={pdf.file?.size}
              onDownload={download}
              facts={[
                { label: "Trimmed", value: `${result.trimmed} page${result.trimmed === 1 ? "" : "s"}` },
                ...(result.uniform && result.minMargins
                  ? [{ label: "Uniform", value: `${result.minMargins.left.toFixed(0)}/${result.minMargins.right.toFixed(0)}/${result.minMargins.top.toFixed(0)}/${result.minMargins.bottom.toFixed(0)} mm` }]
                  : []),
                ...(result.blankPages ? [{ label: "Blank kept", value: String(result.blankPages) }] : []),
              ]}
            />
          )}
        </>
      )}
    </div>
  );
}

function SegmentedMode({ value, onChange }: { value: "page" | "uniform"; onChange: (value: "page" | "uniform") => void }) {
  return (
    <Field label="Trim mode" hint="Per page trims each page to its own content; Uniform applies one shared margin so all pages stay visually consistent.">
      <div className="grid gap-2 sm:grid-cols-2">
        <button
          type="button"
          aria-pressed={value === "page"}
          onClick={() => onChange("page")}
          className={
            value === "page"
              ? "rounded-xl border border-forest bg-forest px-3 py-2.5 text-left text-paper"
              : "rounded-xl border border-line bg-paper px-3 py-2.5 text-left text-ink/70 transition-colors hover:border-forest/30"
          }
        >
          <span className="block text-[12.5px] font-semibold">Per page (recommended)</span>
          <span className="block text-[11px] leading-snug opacity-80">Every page gets as close to its own content as possible.</span>
        </button>
        <button
          type="button"
          aria-pressed={value === "uniform"}
          onClick={() => onChange("uniform")}
          className={
            value === "uniform"
              ? "rounded-xl border border-forest bg-forest px-3 py-2.5 text-left text-paper"
              : "rounded-xl border border-line bg-paper px-3 py-2.5 text-left text-ink/70 transition-colors hover:border-forest/30"
          }
        >
          <span className="block text-[12.5px] font-semibold">Uniform margins</span>
          <span className="block text-[11px] leading-snug opacity-80">One shared margin from the widest content — good for slides.</span>
        </button>
      </div>
    </Field>
  );
}

/* ------------------------------------------------------------------ */
/* Shared raster rebuild: Deskew + Grayscale                           */
/* ------------------------------------------------------------------ */

const DPI_OPTIONS = [150, 200, 300] as const;
type Dpi = (typeof DPI_OPTIONS)[number];

function pxPerPtAtDpi(dpi: number) {
  return dpi / 72;
}

interface RasterCommon {
  bytes: Uint8Array;
  name: string;
  pages: number;
  processed: number;
  dpi: Dpi;
}

async function rebuildRaster(
  source: ArrayBuffer,
  pages: number[],
  opts: {
    dpi: Dpi;
    quality: number;
    /** PNG keeps hard-edged black & white text free of JPEG ringing; JPEG suits photographic pages. */
    imageType?: "jpeg" | "png";
    onProgress: (fraction: number, label?: string) => void;
    step: (current: number, total: number, label?: string) => void;
    throwIfCancelled: () => void;
    transform: (ctx: CanvasRenderingContext2D, rendered: Awaited<ReturnType<typeof renderPageCanvas>>) => void;
    /** New page size in pt (visual). */
    sizeFor: (rendered: Awaited<ReturnType<typeof renderPageCanvas>>) => [number, number];
    base: string;
    suffix: string;
  },
): Promise<RasterCommon> {
  const doc = await openPdfJs(source, undefined, { maxPages: 2000 });
  try {
    const out = await import("@cantoo/pdf-lib").then((m) => m.PDFDocument.create());
    for (let i = 0; i < pages.length; i++) {
      opts.throwIfCancelled();
      opts.step(i + 1, pages.length, "Rebuilding pages…");
      const rendered = await renderPageCanvas(doc, pages[i], {
        scale: Math.min(3, pxPerPtAtDpi(opts.dpi) / 1),
      });
      const ctx = rendered.canvas.getContext("2d", { alpha: false });
      if (!ctx) throw new Error("Canvas unavailable.");
      opts.transform(ctx, rendered);
      const imageType = opts.imageType ?? "jpeg";
      const dataUrl =
        imageType === "png" ? rendered.canvas.toDataURL("image/png") : rendered.canvas.toDataURL("image/jpeg", opts.quality);
      const image = imageType === "png" ? await out.embedPng(dataUrlToBytes(dataUrl)) : await out.embedJpg(dataUrlToBytes(dataUrl));
      const [w, h] = opts.sizeFor(rendered);
      const page = out.addPage([w, h]);
      page.drawImage(image, { x: 0, y: 0, width: w, height: h });
      opts.onProgress(5 + ((i + 1) / pages.length) * 88);
      rendered.canvas.width = 1;
      rendered.canvas.height = 1;
    }
    const bytes = await out.save();
    return {
      bytes,
      name: `${opts.base}-${opts.suffix}.pdf`,
      pages: pages.length,
      processed: pages.length,
      dpi: opts.dpi,
    };
  } finally {
    await doc.destroy().catch(() => undefined);
  }
}

/**
 * Rotate a rendered page to undo `angle` (degrees; positive = counter-clockwise
 * tilt) and optionally cut away the leftover white wedges. The canvas is
 * modified in place; returns the new visual size in pt.
 *
 * Fix history (three real bugs in the old inline version):
 * 1. The crop drew the trimmed content and *then* shrank the canvas — assigning
 *    canvas.width/height wipes the bitmap, so pages came out blank/black
 *    whenever "Trim the leftover wedges" (the default) kicked in. Resize first,
 *    draw afterwards.
 * 2. The safety pad computed `padding * pxPerPt` and skipped the mm→pt step,
 *    so the "keep around content" slider applied ~2.8× less than labelled.
 * 3. The cropped page size converted px→pt with the DPI-based scale even when
 *    the render scale was capped (300 DPI renders at 3 px/pt, not 4.17), so
 *    autocropped pages came out ~39% smaller than intended. `pxPerPt` is now
 *    passed in from the render itself.
 */
function straightenCanvas(
  canvas: HTMLCanvasElement,
  angle: number,
  autocrop: boolean,
  paddingMm: number,
  pxPerPt: number,
): [number, number] {
  const width = canvas.width;
  const height = canvas.height;
  const snapshot = document.createElement("canvas");
  snapshot.width = width;
  snapshot.height = height;
  snapshot.getContext("2d")!.drawImage(canvas, 0, 0);
  const ctx = canvas.getContext("2d", { alpha: false })!;
  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.translate(width / 2, height / 2);
  // The measured angle is a clockwise tilt (y-down screen space) — undo it.
  ctx.rotate((-angle * Math.PI) / 180);
  ctx.drawImage(snapshot, -width / 2, -height / 2);
  ctx.restore();
  if (autocrop && Math.abs(angle) >= 0.05) {
    const bbox = contentBBox(canvasPixels(canvas), 245);
    if (bbox) {
      // paddingMm → pt → px, using the render's true px-per-pt.
      const pad = paddingMm * MM * pxPerPt;
      const grown = expandBBox(bbox, pad, width, height);
      if (grown) {
        const cut = grown.x1 - grown.x0;
        const cutH = grown.y1 - grown.y0;
        const cropped = document.createElement("canvas");
        cropped.width = cut;
        cropped.height = cutH;
        cropped.getContext("2d")!.drawImage(canvas, grown.x0, grown.y0, cut, cutH, 0, 0, cut, cutH);
        canvas.width = cut;
        canvas.height = cutH;
        const cutCtx = canvas.getContext("2d", { alpha: false })!;
        cutCtx.fillStyle = "#ffffff";
        cutCtx.fillRect(0, 0, cut, cutH);
        cutCtx.drawImage(cropped, 0, 0);
      }
    }
  }
  return [canvas.width / pxPerPt, canvas.height / pxPerPt];
}

export function DeskewTool() {
  const initial = useInitialFiles();
  const pdf = usePdfFile(initial);
  const prefs = useToolPreferences("deskew", { mode: "auto" as "auto" | "manual", manualAngle: 2, autocrop: true, padding: 4, dpi: 200 as Dpi, quality: 85 });
  const [range, setRange] = useState("");
  const job = useJob<RasterCommon & { angle: number; tiltMin?: number; tiltMax?: number }>();
  const result = job.result;
  const value = prefs.value;
  const totalPages = pdf.pageCount || 0;

  const beforeRef = useRef<HTMLCanvasElement | null>(null);
  const afterRef = useRef<HTMLCanvasElement | null>(null);
  const [previewTilt, setPreviewTilt] = useState<number | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    if (!pdf.bytes) {
      setPreviewTilt(null);
      setPreviewBusy(false);
      return;
    }
    setPreviewBusy(true);
    (async () => {
      try {
        const doc = await openPdfJs(pdf.bytes!, undefined, { maxPages: 2000 });
        try {
          const rendered = await renderPageCanvas(doc, 1, { targetWidth: 400 });
          if (!alive) return;
          const before = beforeRef.current;
          if (before) {
            before.width = rendered.canvas.width;
            before.height = rendered.canvas.height;
            before.getContext("2d", { alpha: false })!.drawImage(rendered.canvas, 0, 0);
          }
          const tilt =
            value.mode === "manual"
              ? value.manualAngle
              : estimateSkewAngle(inkPoints(canvasPixels(rendered.canvas)), { range: 12, height: rendered.canvas.height });
          const pxPerPt = rendered.canvas.width / rendered.visualWidthPt;
          straightenCanvas(rendered.canvas, tilt, value.autocrop, value.padding, pxPerPt);
          if (!alive) return;
          setPreviewTilt(tilt);
          const after = afterRef.current;
          if (after) {
            after.width = rendered.canvas.width;
            after.height = rendered.canvas.height;
            after.getContext("2d", { alpha: false })!.drawImage(rendered.canvas, 0, 0);
          }
        } finally {
          await doc.destroy().catch(() => undefined);
        }
      } catch {
        if (alive) setPreviewTilt(null);
      } finally {
        if (alive) setPreviewBusy(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [pdf.bytes, value.mode, value.manualAngle, value.autocrop, value.padding]);

  const run = async () => {
    const source = pdf.bytes;
    const file = pdf.file;
    if (!source || !file) return;
    await job.run(async ({ report, step, throwIfCancelled }) => {
      report(3, "Opening the PDF…");
      const pages = range.trim() ? parseRanges(range, totalPages) : Array.from({ length: totalPages }, (_, i) => i + 1);
      if (!pages.length) throw new Error("The page range doesn’t match this document.");
      const base = file.name.replace(/\.pdf$/i, "") || "scan";
      const angles: number[] = [];
      const outcome = await rebuildRaster(source, pages, {
        dpi: value.dpi,
        quality: value.quality / 100,
        base,
        suffix: "deskewed",
        onProgress: (fraction, label) => report(fraction, label),
        step,
        throwIfCancelled,
        sizeFor: (rendered) => [rendered.visualWidthPt, rendered.visualHeightPt],
        transform: (_ctx, rendered) => {
          const angle =
            value.mode === "manual"
              ? value.manualAngle
              : estimateSkewAngle(inkPoints(canvasPixels(rendered.canvas)), { range: 12, height: rendered.canvas.height });
          if (value.mode === "auto") angles.push(angle);
          // True px-per-pt of this render (the DPI setting is a wish, the
          // canvas cap is reality) — used for the pad and the new page size.
          const pxPerPt = rendered.canvas.width / rendered.visualWidthPt;
          const [w, h] = straightenCanvas(rendered.canvas, angle, value.autocrop, value.padding, pxPerPt);
          rendered.visualWidthPt = w;
          rendered.visualHeightPt = h;
        },
      });
      report(96, "Saving…");
      const tiltMin = angles.length ? Math.min(...angles) : undefined;
      const tiltMax = angles.length ? Math.max(...angles) : undefined;
      const maxAbsTilt = angles.length ? Math.max(...angles.map((a) => Math.abs(a))) : 0;
      return { ...outcome, angle: value.mode === "auto" ? maxAbsTilt : Math.abs(value.manualAngle), tiltMin, tiltMax };
    });
  };

  const download = () => {
    if (result) downloadOutput(result.bytes, result.name, "application/pdf");
  };
  usePrimaryShortcut(() => void run(), Boolean(pdf.bytes) && !job.busy);
  useDownloadShortcut(download, Boolean(result));

  return (
    <div className="space-y-5">
      <SinglePdfInput state={pdf} acceptLabel="A scanned PDF to straighten" />
      {pdf.bytes && (
        <>
          <Alert tone="info" title="How deskew works">
            Every selected page is rendered at your chosen resolution, the text-line tilt is measured, and the page is re-built straight with clean white
            margins. Scans become image pages — run <a href="/ocr-pdf" className="font-semibold underline">OCR PDF</a> afterwards if you need selectable
            text.
          </Alert>
          <StepHeader step={1} title="Preview the straightening on page 1" hint="The right side shows exactly what the current settings produce — check before you commit. If the detected tilt looks wrong, switch to a manual angle." />
          <div className="grid gap-3 sm:grid-cols-2">
            <figure className="overflow-hidden rounded-xl border border-line bg-white">
              <canvas ref={beforeRef} className="block max-h-[240px] w-auto max-w-full" aria-label="Page 1 before straightening" />
              <figcaption className="bg-paper px-3 py-1.5 text-[11px] text-muted">Before</figcaption>
            </figure>
            <figure className="overflow-hidden rounded-xl border border-forest/40 bg-white">
              <canvas ref={afterRef} className="block max-h-[240px] w-auto max-w-full" aria-label="Page 1 after straightening" />
              <figcaption className="bg-paper px-3 py-1.5 text-[11px] text-muted">
                {previewBusy
                  ? "Rendering preview…"
                  : previewTilt !== null
                    ? Math.abs(previewTilt) >= 0.05
                      ? `After — ${Math.abs(previewTilt).toFixed(1)}° ${previewTilt > 0 ? "counter-clockwise" : "clockwise"} tilt detected`
                      : "After — page 1 is already straight"
                    : "Preview unavailable"}
              </figcaption>
            </figure>
          </div>
          <StepHeader step={2} title="Choose the straightening behaviour" />
          <div className="space-y-4">
            <Field label="Angle" hint="Auto measures the tilt of the text lines per page — the recommended choice for scans.">
              <SegmentedAngle value={value.mode} onChange={(mode) => prefs.set("mode", mode)} />
            </Field>
            {value.mode === "manual" && (
              <SliderField
                label="Rotate by"
                value={value.manualAngle}
                onChange={(manualAngle) => prefs.set("manualAngle", manualAngle)}
                min={-12}
                max={12}
                step={0.5}
                format={(deg) => (deg === 0 ? "0°" : `${Math.abs(deg)}° ${deg > 0 ? "counter-clockwise" : "clockwise"}`)}
                hint="Negative values rotate clockwise, so scans that lean either way can be fixed."
              />
            )}
            <Switch checked={value.autocrop} onChange={(autocrop) => prefs.set("autocrop", autocrop)} label="Trim the leftover wedges" description="After straightening, the white slanted edges are cut away so the page looks re-scanned cleanly." />
            {value.autocrop && <SliderField label="Keep around content" value={value.padding} onChange={(padding) => prefs.set("padding", padding)} min={0} max={20} format={(mm) => `${mm} mm`} />}
            <AdvancedOptions scope="deskew" badge="2 controls" description="Resolution and output quality" onReset={prefs.reset}>
              <OptionsGrid>
                <Field label="Resolution" hint="300 DPI is print quality; 150 DPI makes much smaller files.">
                  <Select value={String(value.dpi)} onChange={(e) => prefs.set("dpi", Number(e.target.value) as Dpi)}>
                    {DPI_OPTIONS.map((dpi) => (
                      <option key={dpi} value={dpi}>
                        {dpi} DPI{dpi === 150 ? " · small files" : dpi === 300 ? " · print quality" : " · balanced"}
                      </option>
                    ))}
                  </Select>
                </Field>
                <SliderField label="JPEG quality" value={value.quality} onChange={(quality) => prefs.set("quality", quality)} min={50} max={98} format={(q) => `${q}%`} hint="Higher keeps scanned photos crisp; lower shrinks the file." />
              </OptionsGrid>
              <div className="mt-3">
                <OptionNote>Deskew always re-encodes pages as images — that is what makes rotation pixel-perfect. Text becomes non-selectable.</OptionNote>
              </div>
            </AdvancedOptions>
            <RangeField value={range} onChange={setRange} total={totalPages} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void run()} loading={job.busy} disabled={!pdf.bytes}>
              <Wand2 className="h-4 w-4" /> Straighten & download
            </Button>
            {job.busy && (
              <div className="min-w-[200px] flex-1">
                <Progress value={job.percent ?? undefined} label={job.label} detail={describeJobTime(job)} etaMs={job.etaMs} />
              </div>
            )}
          </div>
          {job.failed && <Alert tone="error">{job.error}</Alert>}
          {result && (
            <DownloadPanel
              bytes={result.bytes}
              title="Pages straightened"
              filename={result.name}
              size={result.bytes.byteLength}
              pages={result.processed}
              originalSize={pdf.file?.size}
              onDownload={download}
              facts={[
                { label: "Resolution", value: `${result.dpi} DPI` },
                ...(result.angle
                  ? [{ label: "Tilt fixed", value: `${result.angle.toFixed(1)}°` }]
                  : [{ label: "Tilt", value: "already straight" }]),
                ...(result.tiltMin !== undefined && result.tiltMax !== undefined && Math.abs(result.tiltMax - result.tiltMin) > 0.05
                  ? [{ label: "Per-page tilt", value: `${result.tiltMin.toFixed(1)}° … ${result.tiltMax.toFixed(1)}°` }]
                  : []),
              ]}
            />
          )}
        </>
      )}
    </div>
  );
}

function SegmentedAngle({ value, onChange }: { value: "auto" | "manual"; onChange: (value: "auto" | "manual") => void }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <button
        type="button"
        aria-pressed={value === "auto"}
        onClick={() => onChange("auto")}
        className={
          value === "auto"
            ? "rounded-xl border border-forest bg-forest px-3 py-2.5 text-left text-paper"
            : "rounded-xl border border-line bg-paper px-3 py-2.5 text-left text-ink/70 transition-colors hover:border-forest/30"
        }
      >
        <span className="block text-[12.5px] font-semibold">Detect automatically (recommended)</span>
        <span className="block text-[11px] leading-snug opacity-80">Measures the tilt of the text lines on every page.</span>
      </button>
      <button
        type="button"
        aria-pressed={value === "manual"}
        onClick={() => onChange("manual")}
        className={
          value === "manual"
            ? "rounded-xl border border-forest bg-forest px-3 py-2.5 text-left text-paper"
            : "rounded-xl border border-line bg-paper px-3 py-2.5 text-left text-ink/70 transition-colors hover:border-forest/30"
        }
      >
        <span className="block text-[12.5px] font-semibold">Set the angle myself</span>
        <span className="block text-[11px] leading-snug opacity-80">Any angle from −12° (clockwise) to +12°, for scans the guess gets wrong.</span>
      </button>
    </div>
  );
}

export function GrayscaleTool() {
  const initial = useInitialFiles();
  const pdf = usePdfFile(initial);
  const { thumbs } = usePdfThumbs(pdf.bytes, { width: 360, quality: 0.8, max: 1 });
  const prefs = useToolPreferences("grayscale", { mode: "gray" as "gray" | "bw", threshold: 170, brightness: 0, contrast: 0, dpi: 150 as Dpi, quality: 85 });
  const [range, setRange] = useState("");
  const job = useJob<RasterCommon>();
  const result = job.result;
  const value = prefs.value;
  const totalPages = pdf.pageCount || 0;

  const run = async () => {
    const source = pdf.bytes;
    const file = pdf.file;
    if (!source || !file) return;
    await job.run(async ({ report, step, throwIfCancelled }) => {
      report(3, "Opening the PDF…");
      const pages = range.trim() ? parseRanges(range, totalPages) : Array.from({ length: totalPages }, (_, i) => i + 1);
      if (!pages.length) throw new Error("The page range doesn’t match this document.");
      const base = file.name.replace(/\.pdf$/i, "") || "document";
      const outcome = await rebuildRaster(source, pages, {
        dpi: value.dpi,
        quality: value.quality / 100,
        // Black & white text is hard-edged — JPEG ringing smears it. PNG is
        // lossless and, for text-only pages, usually no bigger.
        imageType: value.mode === "bw" ? "png" : "jpeg",
        base,
        suffix: value.mode === "bw" ? "black-white" : "grayscale",
        onProgress: (fraction, label) => report(fraction, label),
        step,
        throwIfCancelled,
        sizeFor: (rendered) => [rendered.visualWidthPt, rendered.visualHeightPt],
        transform: (ctx) => {
          const image = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
          toGrayscale(image.data, {
            mode: value.mode,
            threshold: value.threshold,
            brightness: value.brightness,
            contrast: value.contrast,
          });
          ctx.putImageData(image, 0, 0);
        },
      });
      report(96, "Saving…");
      return outcome;
    });
  };

  const download = () => {
    if (result) downloadOutput(result.bytes, result.name, "application/pdf");
  };
  usePrimaryShortcut(() => void run(), Boolean(pdf.bytes) && !job.busy);
  useDownloadShortcut(download, Boolean(result));

  const preview = useMemo(() => thumbs[0], [thumbs]);

  // Live converted preview: apply the exact same pixel pipeline as the real
  // conversion to the first-page thumbnail, so "After" is what the download
  // will look like — not, as before, a captioned original-colour image.
  const [convertedPreview, setConvertedPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!preview) {
      setConvertedPreview(null);
      return;
    }
    let alive = true;
    const img = new Image();
    img.onload = () => {
      if (!alive) return;
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) return;
      ctx.drawImage(img, 0, 0);
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      toGrayscale(image.data, {
        mode: value.mode,
        threshold: value.threshold,
        brightness: value.brightness,
        contrast: value.contrast,
      });
      ctx.putImageData(image, 0, 0);
      setConvertedPreview(canvas.toDataURL("image/png"));
    };
    img.src = preview.dataUrl;
    return () => {
      alive = false;
    };
  }, [preview, value.mode, value.threshold, value.brightness, value.contrast]);

  return (
    <div className="space-y-5">
      <SinglePdfInput state={pdf} acceptLabel="A PDF to convert" />
      {pdf.bytes && (
        <>
          <Alert tone="info" title="Why pages are re-rendered">
            Reliable black-and-white conversion needs to re-draw every page, so text stops being selectable on the converted pages. Run{" "}
            <a href="/ocr-pdf" className="font-semibold underline">OCR PDF</a> afterwards to make them searchable again.
          </Alert>
          <div className="space-y-4">
            <Field label="Output" hint="Grayscale keeps photos readable; Black & white is ideal for text-only scans and prints smallest.">
              <div className="grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  aria-pressed={value.mode === "gray"}
                  onClick={() => prefs.set("mode", "gray")}
                  className={
                    value.mode === "gray"
                      ? "rounded-xl border border-forest bg-forest px-3 py-2.5 text-left text-paper"
                      : "rounded-xl border border-line bg-paper px-3 py-2.5 text-left text-ink/70 transition-colors hover:border-forest/30"
                  }
                >
                  <span className="block text-[12.5px] font-semibold">Grayscale</span>
                  <span className="block text-[11px] leading-snug opacity-80">Shades of grey — best for documents with photos.</span>
                </button>
                <button
                  type="button"
                  aria-pressed={value.mode === "bw"}
                  onClick={() => prefs.set("mode", "bw")}
                  className={
                    value.mode === "bw"
                      ? "rounded-xl border border-forest bg-forest px-3 py-2.5 text-left text-paper"
                      : "rounded-xl border border-line bg-paper px-3 py-2.5 text-left text-ink/70 transition-colors hover:border-forest/30"
                  }
                >
                  <span className="block text-[12.5px] font-semibold">Black & white</span>
                  <span className="block text-[11px] leading-snug opacity-80">Only pure black and white — smallest files.</span>
                </button>
              </div>
            </Field>
            {value.mode === "bw" && (
              <SliderField label="Black threshold" value={value.threshold} onChange={(threshold) => prefs.set("threshold", threshold)} min={80} max={230} format={(t) => `${t} / 255`} hint="Higher marks more pixels black. 170 suits most scans." />
            )}
            <SliderField label="Brightness" value={value.brightness} onChange={(brightness) => prefs.set("brightness", brightness)} min={-100} max={100} step={5} format={(b) => (b > 0 ? `+${b}` : String(b))} hint="Lift a dark scan towards readable (+), or calm a harsh flash (−). Watch the preview." />
            <SliderField label="Contrast" value={value.contrast} onChange={(contrast) => prefs.set("contrast", contrast)} min={-100} max={100} step={5} format={(c) => (c > 0 ? `+${c}` : String(c))} hint="More contrast makes text punchier; less evens out uneven lighting." />
            <AdvancedOptions scope="grayscale" badge="2 controls" description="Resolution and output quality" onReset={prefs.reset}>
              <OptionsGrid>
                <Field label="Resolution" hint="150 DPI suits reading; 300 DPI suits printing.">
                  <Select value={String(value.dpi)} onChange={(e) => prefs.set("dpi", Number(e.target.value) as Dpi)}>
                    {DPI_OPTIONS.map((dpi) => (
                      <option key={dpi} value={dpi}>
                        {dpi} DPI
                      </option>
                    ))}
                  </Select>
                </Field>
                {value.mode === "gray" ? (
                  <SliderField label="JPEG quality" value={value.quality} onChange={(quality) => prefs.set("quality", quality)} min={50} max={98} format={(q) => `${q}%`} />
                ) : (
                  <Field label="Encoding" hint="Black & white pages are stored losslessly as PNG — sharper text, no compression smudge.">
                    <Select disabled value="png">
                      <option value="png">PNG · lossless (recommended)</option>
                    </Select>
                  </Field>
                )}
              </OptionsGrid>
            </AdvancedOptions>
            <RangeField value={range} onChange={setRange} total={totalPages} />
          </div>
          {preview && (
            <div className="grid gap-3 sm:grid-cols-2">
              <figure className="overflow-hidden rounded-xl border border-line bg-white">
                <img src={preview.dataUrl} alt="First page, original" className="max-h-[240px] w-auto" />
                <figcaption className="bg-paper px-3 py-1.5 text-[11px] text-muted">Before — original page</figcaption>
              </figure>
              <figure className="overflow-hidden rounded-xl border border-forest/40 bg-white">
                {convertedPreview ? (
                  <img src={convertedPreview} alt="First page, converted" className="max-h-[240px] w-auto" />
                ) : (
                  <div className="flex h-[160px] items-center justify-center text-[11px] text-muted">Rendering preview…</div>
                )}
                <figcaption className="bg-paper px-3 py-1.5 text-[11px] text-muted">After — exactly what the download will look like</figcaption>
              </figure>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void run()} loading={job.busy} disabled={!pdf.bytes}>
              <Contrast className="h-4 w-4" /> Convert & download
            </Button>
            {job.busy && (
              <div className="min-w-[200px] flex-1">
                <Progress value={job.percent ?? undefined} label={job.label} detail={describeJobTime(job)} etaMs={job.etaMs} />
              </div>
            )}
          </div>
          {job.failed && <Alert tone="error">{readablePdfError(job.error || new Error("failed"))}</Alert>}
          {result && (
            <DownloadPanel
              bytes={result.bytes}
              title="Conversion finished"
              filename={result.name}
              size={result.bytes.byteLength}
              pages={result.processed}
              originalSize={pdf.file?.size}
              onDownload={download}
              facts={[
                { label: "Mode", value: value.mode === "bw" ? "Black & white" : "Grayscale" },
                { label: "Encoding", value: value.mode === "bw" ? "PNG · lossless" : "JPEG" },
                { label: "Resolution", value: `${result.dpi} DPI` },
                ...(value.brightness !== 0 || value.contrast !== 0
                  ? [{ label: "Enhancements", value: [value.brightness !== 0 ? `brightness ${value.brightness > 0 ? "+" : ""}${value.brightness}` : null, value.contrast !== 0 ? `contrast ${value.contrast > 0 ? "+" : ""}${value.contrast}` : null].filter(Boolean).join(", ") }]
                  : []),
              ]}
            />
          )}
        </>
      )}
    </div>
  );
}


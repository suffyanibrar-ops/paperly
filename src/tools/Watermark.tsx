/* The Watermark PDF tool: text stamps with tiling, rotation and opacity.
 * Shared code lives in ./editShared. */

import { Plus, Stamp } from "lucide-react";
import { useState } from "react";
import { PDFArray, PDFName, type PDFObject, type PDFPage } from "@cantoo/pdf-lib";
import { baseName, dataUrlToBytes, degrees, hasUnencodableChars, hexToRgb, openPdfLib, parseRanges, safePdfText, sanitizeName, uniqueInOrder } from "@/lib/pdf";
import { useInitialFiles, usePdfFile, usePdfThumbs } from "@/lib/usePdf";
import { friendlyProcessingError, validateUpload } from "@/lib/security";
import { useToolPreferences } from "@/lib/prefs";
import { describeJobTime, useJob } from "@/lib/job";
import { useDownloadShortcut, usePrimaryShortcut } from "@/lib/hotkeys";
import { downloadOutput } from "@/lib/output";
import { Alert, Button, ColorInput, Field, Progress, StepHeader, Switch, inputClass } from "@/components/ui";
import { DownloadPanel, RangeField, SinglePdfInput } from "@/components/toolParts";
import { PdfFontSelect } from "@/components/FontPicker";
import { fontCss, resolveEmbeddedFont, resolveUnicodeFont, type CustomFontId, type PdfFontFamily } from "@/lib/fontPacks";
import { cn } from "@/utils/cn";
import { imageFileToPng } from "./editShared";
import { visualMapper } from "@/lib/rotation";

/* ------------------------------------------------------------------ *
 * WATERMARK PDF
 * ------------------------------------------------------------------ */
const MM = 2.834645669;
type WmRow = "top" | "middle" | "bottom";
type WmCol = "left" | "center" | "right";
type WmTiling = "single" | "grid" | "diagonal";
type WmFamily = "helvetica" | "times" | "courier" | CustomFontId;
const WM_FONT_MAP: Record<WmFamily, PdfFontFamily> = {
  helvetica: "Helvetica",
  times: "Times",
  courier: "Courier",
  inter: "inter",
  roboto: "roboto",
  "open-sans": "open-sans",
  lato: "lato",
  "noto-serif": "noto-serif",
  "jetbrains-mono": "jetbrains-mono",
};

/**
 * Move the content stream pdf-lib just appended for this page in front of the
 * page's original content, so the watermark sits *behind* the text. Every draw
 * call for one page shares a single content stream, so moving its last entry is
 * enough and the original text layer, links and annotations stay intact.
 */
function moveLastContentStreamToFront(page: PDFPage): boolean {
  const contents = page.node.Contents();
  if (!(contents instanceof PDFArray) || contents.size() < 2) return false;
  const last: PDFObject = contents.get(contents.size() - 1);
  contents.remove(contents.size() - 1);
  contents.insert(0, last);
  return true;
}

/**
 * A page whose /Contents is a single stream (most Word and InDesign exports)
 * has nothing to reorder — so normalise it into a one-entry array *before*
 * drawing. pdf-lib then appends the watermark stream as a second entry and
 * `moveLastContentStreamToFront` can always do its job. Without this, the
 * "behind text" option silently did nothing on exactly those pages.
 */
function ensureContentsArray(page: PDFPage): void {
  const contents = page.node.Contents();
  if (contents && !(contents instanceof PDFArray)) {
    page.node.set(PDFName.of("Contents"), page.doc.context.obj([contents]));
  }
}

/** Relative luminance (0 = black, 1 = white) of a hex colour. */
function luminanceOf(hex: string): number {
  const clean = hex.replace("#", "").padEnd(6, "0");
  const value = Number.parseInt(clean.slice(0, 6), 16);
  const channel = (raw: number) => {
    const srgb = raw / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel((value >> 16) & 255) + 0.7152 * channel((value >> 8) & 255) + 0.0722 * channel(value & 255);
}

interface WatermarkResult {
  bytes: Uint8Array;
  name: string;
  pages: number;
  behindPages: number;
  kind: "text" | "image";
  opacity: number;
  rotation: number;
  behind: boolean;
  layout: string;
}

const POSITION_LABELS: Record<WmRow, string> = { top: "Top", middle: "Middle", bottom: "Bottom" };
const COL_LABELS: Record<WmCol, string> = { left: "Left", center: "Centre", right: "Right" };

export function WatermarkTool() {
  const initial = useInitialFiles();
  const pdf = usePdfFile(initial);
  const { thumbs } = usePdfThumbs(pdf.bytes, { width: 360, quality: 0.8, max: 1 });
  const prefs = useToolPreferences("watermark", {
    kind: "text" as "text" | "image",
    text: "CONFIDENTIAL",
    size: 52,
    color: "#e8613c",
    opacity: 18,
    rotation: 35,
    row: "middle" as WmRow,
    col: "center" as WmCol,
    tiling: "single" as WmTiling,
    margin: 18,
    family: "helvetica" as WmFamily,
    bold: true,
    behind: false,
    imageScale: 42,
  });
  const [imageData, setImageData] = useState<string | null>(null);
  const [imageAspect, setImageAspect] = useState(1);
  const [range, setRange] = useState("");
  const [error, setError] = useState("");
  const job = useJob<WatermarkResult>();
  const result = job.result;

  const value = prefs.value;
  const totalPages = pdf.pageCount || 0;
  const contrastWarning = (() => {
    if (value.opacity < 5) return "At this opacity the watermark is effectively invisible on any page.";
    if (value.kind === "text" && luminanceOf(value.color) > 0.92) {
      return "This colour is nearly white — on a white page the watermark won’t be visible. Pick a darker colour or raise the opacity.";
    }
    return "";
  })();

  const pagesSelected = (() => {
    if (!totalPages) return 0;
    try {
      return uniqueInOrder(parseRanges(range, totalPages)).length;
    } catch {
      return 0;
    }
  })();

  const save = async () => {
    const source = pdf.bytes;
    const file = pdf.file;
    if (!source || !file) return;
    setError("");
    try {
      if (value.kind === "text" && !value.text.trim()) throw new Error("Enter the watermark text.");
      if (value.kind === "image" && !imageData) throw new Error("Upload a watermark image first.");
    } catch (err) {
      setError((err as Error).message);
      return;
    }
    let pages: number[];
    try {
      pages = uniqueInOrder(parseRanges(range, totalPages));
    } catch (err) {
      setError((err as Error).message);
      return;
    }
    await job.run(async ({ report, step, throwIfCancelled }) => {
      const doc = await openPdfLib(source);
      const allPages = doc.getPages();
      // Text watermarks in any script: the Unicode fallback font is embedded
      // (and subset) when the standard fonts cannot encode the text.
      const rawText = value.text;
      let font: Awaited<ReturnType<typeof doc.embedFont>>;
      let keepUnicode = false;
      if (hasUnencodableChars(rawText)) {
        const unicode = await resolveUnicodeFont(doc);
        if (unicode) {
          font = unicode;
          keepUnicode = true;
        } else {
          font = await resolveEmbeddedFont(doc, WM_FONT_MAP[value.family], value.bold);
        }
      } else {
        font = await resolveEmbeddedFont(doc, WM_FONT_MAP[value.family], value.bold);
      }
      const text = keepUnicode ? rawText : safePdfText(rawText);
      let embedded: Awaited<ReturnType<typeof doc.embedPng>> | null = null;
      if (value.kind === "image" && imageData) embedded = await doc.embedPng(dataUrlToBytes(imageData));
      let behindPages = 0;
      for (let index = 0; index < pages.length; index++) {
        throwIfCancelled();
        const page = allPages[pages[index] - 1];
        if (page) {
          const { width, height } = page.getSize();
          // Draw in the space the reader sees: pages with /Rotate 90/180/270
          // previously had "top middle" stamps land on the visual side.
          const map = visualMapper(width, height, page.getRotation().angle);
          const vw = map.visualWidth;
          const vh = map.visualHeight;
          const margin = value.margin * MM;
          const opacity = value.opacity / 100;
          let drew = false;
          if (value.kind === "text") {
            const textWidth = font.widthOfTextAtSize(text, value.size);
            const textHeight = value.size;
            const tileAngle = value.tiling === "diagonal" ? Math.max(30, value.rotation) : value.rotation;
            const drawAngle = map.drawAngle(tileAngle);
            const radians = (drawAngle * Math.PI) / 180;
            const halfWidth = (textWidth / 2) * Math.abs(Math.cos(radians)) + (textHeight / 2) * Math.abs(Math.sin(radians));
            const halfHeight = (textWidth / 2) * Math.abs(Math.sin(radians)) + (textHeight / 2) * Math.abs(Math.cos(radians));
            const centerX =
              value.col === "left" ? margin + halfWidth : value.col === "right" ? vw - margin - halfWidth : vw / 2;
            const centerY =
              value.row === "top" ? vh - margin - halfHeight : value.row === "bottom" ? margin + halfHeight : vh / 2;
            const drawAt = (vx: number, vy: number) => {
              const at = map.toPage(vx, vy);
              page.drawText(text, {
                x: at.x - (textWidth / 2) * Math.cos(radians) + (textHeight * 0.3) * Math.sin(radians),
                y: at.y - (textWidth / 2) * Math.sin(radians) - (textHeight * 0.3) * Math.cos(radians),
                size: value.size,
                font,
                color: hexToRgb(value.color),
                opacity,
                rotate: degrees(drawAngle),
              });
            };
            if (value.tiling === "single") {
              drawAt(centerX, centerY);
              drew = true;
            } else {
              const stepX = textWidth + Math.max(40, value.size * 1.6);
              const stepY = textHeight + Math.max(30, value.size * 1.2);
              for (let vy = stepY / 2; vy < vh + stepY; vy += stepY) {
                const stagger = value.tiling === "diagonal" ? ((Math.round(vy / stepY) % 2) * stepX) / 2 : 0;
                for (let vx = -stepX; vx < vw + stepX; vx += stepX) {
                  drawAt(vx + stagger, vy);
                }
              }
              drew = true;
            }
          } else if (embedded) {
            const w = vw * (value.imageScale / 100) * (value.tiling === "single" ? 1 : 0.55);
            const h = w / Math.max(0.1, imageAspect);
            const imageAngle = map.drawAngle(value.rotation);
            if (value.tiling === "single") {
              const vx = value.col === "left" ? margin : value.col === "right" ? vw - margin - w : (vw - w) / 2;
              const vy = value.row === "top" ? vh - margin - h : value.row === "bottom" ? margin : (vh - h) / 2;
              const at = map.toPage(vx, vy);
              page.drawImage(embedded, {
                x: at.x,
                y: at.y,
                width: w,
                height: h,
                opacity,
                rotate: degrees(imageAngle),
              });
              drew = true;
            } else {
              const cols = Math.max(2, Math.floor(vw / (w + margin)));
              const rows = Math.max(2, Math.floor(vh / (h + margin)));
              for (let row = 0; row < rows; row++) {
                for (let col = 0; col < cols; col++) {
                  const stagger = value.tiling === "diagonal" && row % 2 ? (vw / cols) / 2 : 0;
                  const at = map.toPage((vw / cols) * col + (vw / cols - w) / 2 + stagger, (vh / rows) * row + (vh / rows - h) / 2);
                  page.drawImage(embedded, {
                    x: at.x,
                    y: at.y,
                    width: w,
                    height: h,
                    opacity,
                    rotate: degrees(imageAngle),
                  });
                }
              }
              drew = true;
            }
          }
          if (value.behind && drew) {
            ensureContentsArray(page);
            if (moveLastContentStreamToFront(page)) behindPages += 1;
          }
        }
        step(index + 1, pages.length, "Stamping pages…");
      }
      throwIfCancelled();
      report(96, "Saving the watermarked copy…");
      const bytes = await doc.save();
      return {
        bytes,
        name: `${sanitizeName(baseName(file.name))}-watermarked.pdf`,
        pages: pages.length,
        behindPages,
        kind: value.kind,
        opacity: value.opacity,
        rotation: value.rotation,
        behind: value.behind,
        layout:
          value.tiling === "single"
            ? `${POSITION_LABELS[value.row]} ${COL_LABELS[value.col]}`
            : value.tiling === "grid"
              ? "Tiled"
              : "Diagonal repeat",
      };
    });
  };

  const download = () => {
    if (result) downloadOutput(result.bytes, result.name);
  };

  usePrimaryShortcut(() => void save(), Boolean(pdf.bytes) && !job.busy);
  useDownloadShortcut(download, Boolean(result));

  const previewTextStyle = {
    color: value.color,
    fontFamily: fontCss(
      WM_FONT_MAP[value.family],
      value.family === "times" ? "Georgia, serif" : value.family === "courier" ? '"Courier New", monospace' : "Helvetica, Arial, sans-serif",
    ),
    fontWeight: value.bold ? 700 : 400,
    fontSize: value.size * 0.34,
    whiteSpace: "nowrap" as const,
  };
  const previewImage = value.kind === "image" && imageData;
  const tileSlots = value.tiling === "diagonal" ? 9 : 6;

  return (
    <div className="space-y-5">
      <SinglePdfInput state={pdf} acceptLabel="A PDF to watermark" />
      {pdf.bytes && (
        <div className="grid gap-5 md:grid-cols-[1fr_280px]">
          <div className="space-y-4">
            <div>
              <StepHeader step={2} title="Watermark content" />
              <div className="mb-3 grid grid-cols-2 gap-2">
                {(["text", "image"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={value.kind === k}
                    onClick={() => prefs.set("kind", k)}
                    className={cn(
                      "rounded-xl border py-2 text-[12.5px] font-medium capitalize",
                      value.kind === k ? "border-forest bg-forest text-paper" : "border-line bg-paper text-ink/70",
                    )}
                  >
                    {k === "text" ? "Text watermark" : "Image / logo"}
                  </button>
                ))}
              </div>
              {value.kind === "text" ? (
                <Field label="Text">
                  <input value={value.text} onChange={(e) => prefs.set("text", e.target.value)} className={inputClass} maxLength={80} />
                </Field>
              ) : (
                <Field label="Image">
                  <div className="rounded-xl border border-dashed border-line bg-bone-deep/30 p-3">
                    {imageData ? (
                      <div className="flex items-center gap-3">
                        <img src={imageData} alt="Watermark" className="h-12 w-12 rounded border border-line bg-white object-contain" loading="lazy" decoding="async" />
                        <Button variant="ghost" size="sm" onClick={() => setImageData(null)}>
                          Remove
                        </Button>
                      </div>
                    ) : (
                      <label className="flex cursor-pointer items-center gap-2 text-[12px] font-medium text-forest">
                        <Plus className="h-4 w-4" /> Choose a PNG or JPG
                        <input
                          type="file"
                          accept="image/png,image/jpeg"
                          className="sr-only"
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            e.target.value = "";
                            if (!file) return;
                            try {
                              await validateUpload(file, "image/png,image/jpeg,.png,.jpg,.jpeg");
                              const image = await imageFileToPng(file, 1200);
                              setImageData(image.dataUrl);
                              setImageAspect(image.width / image.height);
                            } catch (err) {
                              setError(friendlyProcessingError(err, "That image couldn’t be used as a watermark."));
                            }
                          }}
                        />
                      </label>
                    )}
                  </div>
                </Field>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              {value.kind === "text" ? (
                <>
                  <Field label={`Font size · ${value.size}pt`}>
                    <input
                      type="range"
                      min={12}
                      max={140}
                      value={value.size}
                      onChange={(e) => prefs.set("size", Number(e.target.value))}
                      className="mt-3 w-full accent-[#1c4c3b]"
                    />
                  </Field>
                  <Field label="Colour">
                    <ColorInput value={value.color} onChange={(v) => prefs.set("color", v)} label="Watermark colour" />
                  </Field>
                  <Field label="Font">
                    <PdfFontSelect value={WM_FONT_MAP[value.family]} onChange={(family) => prefs.set("family", (Object.entries(WM_FONT_MAP).find(([, mapped]) => mapped === family)?.[0] ?? "helvetica") as WmFamily)} />
                  </Field>
                  <Field label="Weight">
                    <button
                      type="button"
                      aria-pressed={value.bold}
                      onClick={() => prefs.set("bold", !value.bold)}
                      className={cn(
                        "h-11 w-full rounded-xl border text-[12.5px] font-semibold",
                        value.bold ? "border-forest bg-forest text-paper" : "border-line bg-paper text-ink/70",
                      )}
                    >
                      Bold
                    </button>
                  </Field>
                </>
              ) : (
                <Field label={`Image size · ${value.imageScale}% of page width`}>
                  <input
                    type="range"
                    min={10}
                    max={100}
                    value={value.imageScale}
                    onChange={(e) => prefs.set("imageScale", Number(e.target.value))}
                    className="mt-3 w-full accent-[#1c4c3b]"
                  />
                </Field>
              )}
              <Field label={`Opacity · ${value.opacity}%`}>
                <input
                  type="range"
                  min={3}
                  max={90}
                  value={value.opacity}
                  onChange={(e) => prefs.set("opacity", Number(e.target.value))}
                  className="mt-3 w-full accent-[#1c4c3b]"
                />
              </Field>
              <Field label={`Rotation · ${value.rotation}°`}>
                <input
                  type="range"
                  min={-90}
                  max={90}
                  step={5}
                  value={value.rotation}
                  onChange={(e) => prefs.set("rotation", Number(e.target.value))}
                  className="mt-3 w-full accent-[#1c4c3b]"
                />
              </Field>
              <Field label={`Edge margin · ${value.margin} mm`}>
                <input
                  type="range"
                  min={5}
                  max={60}
                  value={value.margin}
                  onChange={(e) => prefs.set("margin", Number(e.target.value))}
                  className="mt-3 w-full accent-[#1c4c3b]"
                />
              </Field>
            </div>

            <div>
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink/55">Position</p>
              <div className="flex flex-wrap items-center gap-2">
                <div className="grid grid-cols-3 gap-1" role="group" aria-label="Watermark position">
                  {(["top", "middle", "bottom"] as WmRow[]).map((row) =>
                    (["left", "center", "right"] as WmCol[]).map((col) => {
                      const active = value.row === row && value.col === col;
                      return (
                        <button
                          key={`${row}-${col}`}
                          type="button"
                          aria-pressed={active}
                          aria-label={`${POSITION_LABELS[row]} ${COL_LABELS[col]}`}
                          title={`${POSITION_LABELS[row]} ${COL_LABELS[col]}`}
                          onClick={() => prefs.patch({ row, col })}
                          className={cn(
                            "h-7 w-7 rounded-md border text-[9px] font-semibold",
                            active ? "border-forest bg-forest text-paper" : "border-line bg-paper text-ink/50 hover:border-forest/40",
                          )}
                        >
                          {row === "top" ? "↑" : row === "middle" ? "·" : "↓"}
                          {col === "left" ? "←" : col === "center" ? "" : "→"}
                        </button>
                      );
                    }),
                  )}
                </div>
                <div className="flex flex-wrap gap-1">
                  {(
                    [
                      { id: "single", label: "Single" },
                      { id: "grid", label: "Tile" },
                      { id: "diagonal", label: "Diagonal repeat" },
                    ] as { id: WmTiling; label: string }[]
                  ).map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={value.tiling === option.id}
                      onClick={() => prefs.set("tiling", option.id)}
                      className={cn(
                        "h-7 rounded-md border px-2 text-[10.5px] font-medium",
                        value.tiling === option.id ? "border-forest bg-forest text-paper" : "border-line bg-paper text-ink/60",
                      )}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
              <p className="mt-1 text-[10.5px] text-muted">Tiling ignores the 9-point position and repeats the mark across the page.</p>
            </div>

            <Switch
              checked={value.behind}
              onChange={(v) => prefs.set("behind", v)}
              label="Place behind the page content"
              description="The text stays on top and selectable; links and annotations are preserved."
            />

            <RangeField value={range} onChange={setRange} total={pdf.pageCount} label="Pages" hint="Leave empty to watermark every page. Odd and even shortcuts work here." />

            {contrastWarning && (
              <Alert tone="warning" title="This watermark may be invisible">
                {contrastWarning}
              </Alert>
            )}
            {error && <Alert tone="error">{error}</Alert>}
            {job.failed && <Alert tone="error">{job.error}</Alert>}
            {job.status === "cancelled" && <Alert tone="info">Cancelled — nothing was downloaded.</Alert>}
            {job.busy && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <Progress value={job.percent ?? undefined} label={job.label} detail={describeJobTime(job)} etaMs={job.etaMs} />
                </div>
                <Button variant="ghost" size="sm" onClick={job.cancel}>
                  Cancel
                </Button>
              </div>
            )}

            <div className="border-t border-line pt-4">
              <Button onClick={() => void save()} loading={job.busy}>
                <Stamp className="h-4 w-4" /> Apply watermark
              </Button>
              <span className="ml-2 text-[11.5px] text-muted">
                {pagesSelected ? `${pagesSelected} page${pagesSelected === 1 ? "" : "s"}` : "Choose at least one page"}
              </span>
            </div>
          </div>

          <div>
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink/75">Preview</p>
            <div className="surface overflow-hidden p-2.5">
              {thumbs[0] ? (
                <div className="relative overflow-hidden">
                  <img src={thumbs[0].dataUrl} alt="Watermark preview" className="w-full" loading="lazy" decoding="async" />
                  <div className="pointer-events-none absolute inset-0 overflow-hidden" style={{ opacity: value.opacity / 100 }}>
                    {value.tiling === "single" ? (
                      <div
                        className="absolute"
                        style={{
                          width: previewImage ? `${value.imageScale}%` : undefined,
                          left: value.col === "left" ? "6%" : value.col === "right" ? "94%" : "50%",
                          top: value.row === "top" ? "6%" : value.row === "bottom" ? "94%" : "50%",
                          transform: `translate(-50%, -50%) rotate(${-value.rotation}deg)`,
                        }}
                      >
                        {previewImage ? (
                          <img src={imageData ?? ""} alt="" className="w-full object-contain" loading="lazy" decoding="async" />
                        ) : (
                          <span style={previewTextStyle}>{value.text || "Watermark"}</span>
                        )}
                      </div>
                    ) : (
                      <div
                        className="absolute inset-0 grid"
                        style={{
                          gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                          alignContent: "space-around",
                          justifyItems: "center",
                        }}
                      >
                        {Array.from({ length: tileSlots }).map((_, index) => (
                          <span
                            key={index}
                            style={{
                              ...(previewImage ? {} : previewTextStyle),
                              width: previewImage ? "70%" : undefined,
                              transform: `rotate(${-value.rotation}deg)`,
                              marginLeft: value.tiling === "diagonal" && index % 2 ? 18 : 0,
                            }}
                          >
                            {previewImage ? (
                              <img src={imageData ?? ""} alt="" className="w-full object-contain" loading="lazy" decoding="async" />
                            ) : (
                              value.text || "Watermark"
                            )}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex aspect-[3/4] animate-pulse items-center justify-center bg-bone-deep text-[11px] text-ink/70">Rendering…</div>
              )}
            </div>
            <p className="mt-2 text-[10.5px] leading-snug text-muted">
              Preview is illustrative; the exported watermark uses precise PDF coordinates. Drag the sliders to see the effect immediately.
            </p>
            <Button variant="ghost" size="sm" className="mt-2" onClick={prefs.reset}>
              Reset options
            </Button>
          </div>
        </div>
      )}
      {result && (
        <DownloadPanel
          bytes={result.bytes}
          title="Watermark applied"
          filename={result.name}
          size={result.bytes.byteLength}
          pages={result.pages}
          originalSize={pdf.file?.size}
          onDownload={download}
          description={`${result.pages} page${result.pages === 1 ? "" : "s"} stamped · ${result.kind === "text" ? "text" : "image"} watermark · ${result.opacity}% opacity${
            result.behind && result.behindPages ? ` · behind the content on ${result.behindPages} page${result.behindPages === 1 ? "" : "s"}` : ""
          }`}
          facts={[
            { label: "Layout", value: result.layout },
            { label: "Rotation", value: `${result.rotation}°` },
          ]}
        />
      )}
    </div>
  );
}

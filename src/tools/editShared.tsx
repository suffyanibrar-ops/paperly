/* Shared foundations for the Edit, Sign and Watermark PDF tools:
 * image helpers, the annotation element model, option lists and the
 * signature studio. Moved out of the old 4k-line Edit module. */

import { ArrowUpRight, Check, Circle, Eraser, Highlighter, Images, Minus, Move, Pencil, Signature, Square, StickyNote, TextAlignCenter, TextAlignEnd, TextAlignStart, Type, X } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Button, Field, FileDrop, Select, inputClass } from "@/components/ui";
import { PDF_FONT_OPTIONS, type CustomFontId } from "@/lib/fontPacks";
import { cn } from "@/utils/cn";
/* ------------------------------------------------------------------ *
 * Image helpers
 * ------------------------------------------------------------------ */
export interface ImageData {
  dataUrl: string;
  width: number;
  height: number;
}

export async function imageFileToPng(file: File, maxDimension = 1400): Promise<ImageData> {
  const bitmap = await createImageBitmap(file);
  const ratio = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
  canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return { dataUrl: canvas.toDataURL("image/png"), width: canvas.width, height: canvas.height };
}

export function trimTransparent(canvas: HTMLCanvasElement): ImageData {
  const ctx = canvas.getContext("2d")!;
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  let found = false;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      if (data[(y * width + x) * 4 + 3] > 12) {
        found = true;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (!found) return { dataUrl: canvas.toDataURL("image/png"), width: canvas.width, height: canvas.height };
  const pad = 14;
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  maxX = Math.min(width, maxX + pad);
  maxY = Math.min(height, maxY + pad);
  const out = document.createElement("canvas");
  out.width = Math.max(1, maxX - minX);
  out.height = Math.max(1, maxY - minY);
  out.getContext("2d")!.drawImage(canvas, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
  return { dataUrl: out.toDataURL("image/png"), width: out.width, height: out.height };
}

/** Paint a short line of text (a date stamp, initials …) into a PNG. */
export function textStamp(text: string, opts: { italic?: boolean; size?: number } = {}): ImageData {
  const canvas = document.createElement("canvas");
  canvas.width = 1100;
  canvas.height = 300;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#13251d";
  ctx.font = `${opts.italic === false ? "" : "italic "}${opts.size ?? 128}px Georgia, "Times New Roman", serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, canvas.width / 2, canvas.height / 2, canvas.width - 40);
  return trimTransparent(canvas);
}


/* ------------------------------------------------------------------ *
 * Signature studio
 * ------------------------------------------------------------------ */
export type SignTab = "draw" | "type" | "upload";

export type SignSource = "typed" | "drawn" | "uploaded";

export interface SavedSignature {
  id: string;
  label: string;
  dataUrl: string;
  aspect: number;
}

export function SignatureStudio({
  onUse,
  onClose,
  saved = [],
  onPick,
  onForget,
}: {
  onUse: (dataUrl: string, aspect: number, label?: string, kind?: SignSource) => void;
  onClose: () => void;
  /** Signatures the visitor chose to keep in this tab. */
  saved?: SavedSignature[];
  /** Use a stored signature without editing it. */
  onPick?: (signature: SavedSignature) => void;
  /** Forget a stored signature. */
  onForget?: (id: string) => void;
}) {
  const [tab, setTab] = useState<SignTab>("draw");
  const [name, setName] = useState("");
  const [style, setStyle] = useState("dancing");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [hasInk, setHasInk] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasInk(false);
  }, [tab]);

  const clear = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.getContext("2d")!.clearRect(0, 0, canvas.width, canvas.height);
    setHasInk(false);
  };

  const pos = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = e.currentTarget;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const startDraw = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    last.current = pos(e);
  };

  const draw = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const canvas = e.currentTarget;
    const ctx = canvas.getContext("2d")!;
    const p = pos(e);
    if (last.current) {
      ctx.strokeStyle = "#13251d";
      ctx.lineWidth = 3.4;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(last.current.x, last.current.y);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      setHasInk(true);
    }
    last.current = p;
  };

  const renderTyped = async (): Promise<ImageData | null> => {
    if (!name.trim()) return null;
    const family =
      style === "dancing"
        ? '"Dancing Script", cursive'
        : style === "caveat"
          ? '"Caveat", cursive'
          : style === "greatvibes"
            ? '"Great Vibes", cursive'
            : '"Instrument Serif", Georgia, serif';
    // The browser only fetches the selected face now; signatures stay local.
    await document.fonts.load(`116px ${family}`).catch(() => undefined);
    const canvas = document.createElement("canvas");
    canvas.width = 900;
    canvas.height = 260;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#13251d";
    ctx.font = `116px ${family}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(name.trim(), canvas.width / 2, canvas.height / 2, canvas.width - 60);
    return trimTransparent(canvas);
  };

  const applyTypedSignature = async () => {
    const image = await renderTyped();
    if (image) onUse(image.dataUrl, image.width / image.height, name.trim(), "typed");
  };

  const useCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas || !hasInk) return;
    const image = trimTransparent(canvas);
    onUse(image.dataUrl, image.width / image.height, "Drawn signature", "drawn");
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-ink/55 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Create a signature">
      <div className="max-h-[92vh] w-full max-w-xl animate-pop overflow-y-auto rounded-2xl border border-line bg-paper shadow-lift">
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div>
            <h2 className="text-[15px] font-semibold">Create your signature</h2>
            <p className="text-[11.5px] text-muted">Stored in this tab only. Never uploaded.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-2 text-ink/75 hover:bg-ink/5 hover:text-ink">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="grid grid-cols-3 gap-1 border-b border-line px-5 py-2">
          {(["draw", "type", "upload"] as SignTab[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={cn(
                "rounded-lg py-1.5 text-[12.5px] font-medium capitalize transition-colors",
                tab === t ? "bg-forest text-paper" : "text-ink/70 hover:bg-ink/5",
              )}
            >
              {t === "type" ? "Type" : t === "draw" ? "Draw" : "Upload"}
            </button>
          ))}
        </div>
        <div className="p-5">
          {tab === "draw" && (
            <>
              <div className="rounded-xl border border-dashed border-ink/20 bg-bone-deep/30 p-2">
                <canvas
                  ref={canvasRef}
                  width={1100}
                  height={330}
                  onPointerDown={startDraw}
                  onPointerMove={draw}
                  onPointerUp={() => {
                    drawing.current = false;
                    last.current = null;
                  }}
                  onPointerLeave={() => {
                    drawing.current = false;
                    last.current = null;
                  }}
                  className="h-[150px] w-full touch-none rounded-lg bg-white"
                  aria-label="Signature drawing area"
                />
              </div>
              <p className="mt-2 text-[11px] text-muted">Sign with your mouse, trackpad or finger.</p>
              <div className="mt-3 flex items-center justify-between">
                <Button variant="ghost" size="sm" onClick={clear}>
                  <Eraser className="h-3.5 w-3.5" /> Clear
                </Button>
                <Button onClick={useCanvas} disabled={!hasInk} size="sm">
                  <Check className="h-3.5 w-3.5" /> Use signature
                </Button>
              </div>
            </>
          )}
          {tab === "type" && (
            <>
              <Field label="Your name">
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Alex Morgan" className={inputClass} autoFocus />
              </Field>
              <div className="mt-3">
                <Field label="Signature style">
                  <Select value={style} onChange={(e) => setStyle(e.target.value)}>
                    <option value="dancing">Dancing Script</option>
                    <option value="caveat">Caveat</option>
                    <option value="greatvibes">Great Vibes</option>
                    <option value="serif">Editorial italic</option>
                  </Select>
                </Field>
              </div>
              <div className="mt-3 flex h-[120px] items-center justify-center rounded-xl border border-line bg-bone-deep/25 px-4">
                <span
                  className={cn("truncate text-ink", style === "serif" && "font-serif text-[46px] italic")}
                  style={{
                    fontFamily:
                      style === "dancing"
                        ? '"Dancing Script", cursive'
                        : style === "caveat"
                          ? '"Caveat", cursive'
                          : style === "greatvibes"
                            ? '"Great Vibes", cursive'
                            : '"Instrument Serif", Georgia, serif',
                    fontSize: style === "greatvibes" ? 44 : 46,
                  }}
                >
                  {name || "Your name"}
                </span>
              </div>
              <div className="mt-3 flex justify-end">
                <Button onClick={() => void applyTypedSignature()} disabled={!name.trim()} size="sm">
                  <Check className="h-3.5 w-3.5" /> Use signature
                </Button>
              </div>
            </>
          )}
          {tab === "upload" && (
            <>
              <FileDrop
                accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
                acceptLabel="A signature image (PNG or JPG)"
                compact
                onFiles={async (files) => {
                  const result = await imageFileToPng(files[0], 1600);
                  onUse(result.dataUrl, result.width / result.height, files[0].name, "uploaded");
                }}
              />
              <p className="mt-2 text-[11px] text-muted">A transparent PNG works best. We remove nothing from your image.</p>
            </>
          )}

          {saved.length > 0 && (
            <div className="mt-5 border-t border-line pt-4">
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink/60">Signatures kept in this tab</p>
              <ul className="flex flex-wrap gap-2">
                {saved.map((entry) => (
                  <li key={entry.id} className="flex items-center gap-1 rounded-lg border border-line bg-bone-deep/30 px-2 py-1">
                    <button
                      type="button"
                      onClick={() => (onPick ? onPick(entry) : onUse(entry.dataUrl, entry.aspect, entry.label))}
                      className="flex h-9 items-center"
                      title={`Use ${entry.label}`}
                    >
                      <img src={entry.dataUrl} alt={entry.label} className="h-7 max-w-[120px] object-contain" loading="lazy" decoding="async" />
                    </button>
                    {onForget && (
                      <button
                        type="button"
                        onClick={() => onForget(entry.id)}
                        aria-label={`Forget ${entry.label}`}
                        className="rounded p-0.5 text-ink/45 hover:bg-clay/10 hover:text-clay-ink"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}


export type ElType = "text" | "rect" | "ellipse" | "line" | "arrow" | "highlight" | "whiteout" | "image" | "signature" | "pen" | "marker" | "note";
export type ElFont = "helvetica" | "times" | "courier" | CustomFontId;
export type TextRun = { id: string; text: string; x: number; y: number; w: number; h: number; fontSize: number; fontFamily: ElFont };
export type ElAlign = "left" | "center" | "right";

export interface El {
  id: string;
  page: number;
  type: ElType;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  opacity: number;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  align: ElAlign;
  text: string;
  fontFamily: ElFont;
  lineHeight: number;
  rotation: number;
  background: string | null;
  underline: boolean;
  strikethrough: boolean;
  points?: { x: number; y: number }[];
  image?: string;
  /** Lines and arrows only: true when the start point sits in the opposite corner. */
  flipX?: boolean;
  flipY?: boolean;
  /** Shapes only: fill the shape, or draw its outline. */
  fill: boolean;
  /** Lines, arrows and outlines. */
  strokeWidth: number;
  /** Locked elements cannot be moved or resized. */
  locked?: boolean;
  /** Shrink text to fit its box height (off by default). */
  autoFit?: boolean;
}

export const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

/** Tools that draw by dragging on the page (click gives a default size). */
export const SHAPE_DRAG_TOOLS = new Set<ElType>(["rect", "ellipse", "line", "arrow", "highlight", "whiteout"]);
export const SNAP_ANGLE = Math.PI / 4;
export const AXIS_MAGNET = (6 * Math.PI) / 180;

export interface DraftShape {
  x: number;
  y: number;
  w: number;
  h: number;
  flipX: boolean;
  flipY: boolean;
}

/** Snap a dragged segment to 45° steps with Shift, or magnetically to the nearest axis. */
export function snapSegment(sx: number, sy: number, ex: number, ey: number, shift: boolean) {
  const length = Math.hypot(ex - sx, ey - sy);
  const raw = Math.atan2(ey - sy, ex - sx);
  const axis = Math.round(raw / (Math.PI / 2)) * (Math.PI / 2);
  const angle = shift ? Math.round(raw / SNAP_ANGLE) * SNAP_ANGLE : Math.abs(raw - axis) < AXIS_MAGNET ? axis : raw;
  return { x: sx + Math.cos(angle) * length, y: sy + Math.sin(angle) * length };
}

/** Height a text block needs so newly typed lines are not clipped. */
export function textBlockHeight(text: string, fontSize: number, lineHeight: number, w: number): number {
  const charsPerLine = Math.max(1, Math.floor(w / Math.max(1, fontSize * 0.52)));
  const lineCount = Math.max(1, Math.ceil((text || " ").length / charsPerLine));
  return Math.max(fontSize * lineHeight + 4, lineCount * fontSize * lineHeight + 4);
}

export { visualMapper, normalizeRotation, type VisualMapper } from "@/lib/rotation";

export function fittedFontSize(el: El): number {
  if (!el.autoFit || !el.text) return el.fontSize;
  const perLine = Math.max(1, Math.floor(el.w / Math.max(1, el.fontSize * 0.52)));
  const lines = Math.max(1, Math.ceil(el.text.length / perLine));
  return Math.max(5, Math.min(el.fontSize, (el.h - 4) / Math.max(0.8, lines * el.lineHeight)));
}

export const PALETTE: { id: ElType | "select"; label: string; icon: typeof Move }[] = [
  { id: "select", label: "Select", icon: Move },
  { id: "text", label: "Text", icon: Type },
  { id: "image", label: "Image", icon: Images },
  { id: "signature", label: "Signature", icon: Signature },
  { id: "rect", label: "Rectangle", icon: Square },
  { id: "ellipse", label: "Ellipse", icon: Circle },
  { id: "line", label: "Line", icon: Minus },
  { id: "arrow", label: "Arrow", icon: ArrowUpRight },
  { id: "highlight", label: "Highlight", icon: Highlighter },
  { id: "whiteout", label: "Whiteout", icon: Eraser },
  { id: "pen", label: "Draw", icon: Pencil },
  { id: "marker", label: "Marker", icon: Highlighter },
  { id: "note", label: "Note", icon: StickyNote },
];

export const FONT_OPTIONS: { value: ElFont; label: string; css: string }[] = [
  { value: "helvetica", label: "Helvetica (sans)", css: "Helvetica, Arial, sans-serif" },
  { value: "times", label: "Times (serif)", css: '"Times New Roman", Times, serif' },
  { value: "courier", label: "Courier (mono)", css: '"Courier New", Courier, monospace' },
  ...PDF_FONT_OPTIONS.filter((option) => option.css).map((option) => ({
    value: option.value as ElFont,
    label: option.label,
    css: option.css!,
  })),
];

export const ALIGN_OPTIONS: { id: ElAlign; label: string; icon: typeof Move }[] = [
  { id: "left", label: "Left", icon: TextAlignStart },
  { id: "center", label: "Center", icon: TextAlignCenter },
  { id: "right", label: "Right", icon: TextAlignEnd },
];

export interface EditResult {
  bytes: Uint8Array;
  name: string;
  pages: number;
  edits: number;
  pagesTouched: number;
  /** Characters the standard PDF fonts cannot encode and no Unicode font was
   * available for — shown to the user instead of vanishing silently. */
  droppedCharacters?: number;
}

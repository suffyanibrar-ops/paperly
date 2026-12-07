/* The Edit PDF tool: place, draw, annotate and rotate elements on top of
 * page previews, then write everything into a flattened copy. Shared
 * foundations live in ./editShared; the sign and watermark tools live in
 * ./SignPdf and ./Watermark. */

import { ArrowUp, ArrowDown, Bold as BoldIcon, BringToFront, ChevronLeft, ChevronRight, Copy, Download, Images, Italic, Maximize2, Redo2, RotateCcw, RotateCw, SendToBack, Slash, Strikethrough, TextSearch, Underline, Trash2, Undo2, X, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { popGraphicsState, pushGraphicsState, rotateRadians, translate } from "@cantoo/pdf-lib";
import { StandardFonts, baseName, countUnencodableChars, dataUrlToBytes, formatBytes, getPageDimensions, hasUnencodableChars, hexToRgb, openPdfJs, openPdfLib, renderPdfPage, rgb, sanitizeName, wrapText } from "@/lib/pdf";
import { type RenderedPage } from "@/lib/pdf";
import { useInitialFiles, usePdfFile } from "@/lib/usePdf";
import { SAMPLE } from "@/lib/sample";
import { friendlyProcessingError, validateUpload } from "@/lib/security";
import { useToolPreferences } from "@/lib/prefs";
import { describeJobTime, useJob } from "@/lib/job";
import { useDownloadShortcut, usePrimaryShortcut } from "@/lib/hotkeys";
import { downloadOutput } from "@/lib/output";
import { Alert, Button, ColorInput, Field, FileDrop, FileRow, Progress, Select, Switch, TextArea, inputClass } from "@/components/ui";
import { DownloadPanel } from "@/components/toolParts";
import { isCustomFont, resolveEmbeddedFont, resolveUnicodeFont } from "@/lib/fontPacks";
import { EditorFloatingToolbar } from "@/components/EditorFloatingToolbar";
import { AdvancedOptions, NumberField, OptionsGrid, SliderField, OptionNote } from "@/components/AdvancedOptions";
import { cn } from "@/utils/cn";
import {
  imageFileToPng,
  SignatureStudio,
  ElType,
  ElFont,
  TextRun,
  ElAlign,
  El,
  DraftShape,
  uid,
  clamp,
  SHAPE_DRAG_TOOLS,
  SNAP_ANGLE,
  snapSegment,
  textBlockHeight,
  fittedFontSize,
  PALETTE,
  FONT_OPTIONS,
  ALIGN_OPTIONS,
  EditResult,
} from "./editShared";

export function EditPdfTool() {
  const initial = useInitialFiles();
  const pdf = usePdfFile(initial);
  const prefs = useToolPreferences("edit", {
    fontSize: 14,
    color: "#12211a",
    bold: false,
    italic: false,
    align: "left" as ElAlign,
    textOpacity: 1,
    fontFamily: "helvetica" as ElFont,
    lineHeight: 1.28,
    rotation: 0,
    textBackground: false,
    textBackgroundColor: "#ffffff",
    shapeColor: "#1c4c3b",
    shapeOpacity: 0.15,
    shapeFill: true,
    strokeWidth: 1.8,
    lockAspect: true,
  });
  const [pageIndex, setPageIndex] = useState(0);
  const [dims, setDims] = useState<{ width: number; height: number }[]>([]);
  const [preview, setPreview] = useState<RenderedPage | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [elements, setElements] = useState<El[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [guides, setGuides] = useState<{ x?: number; y?: number }>({});
  const [activeTool, setActiveTool] = useState<ElType | "select">("select");
  const [imageSource, setImageSource] = useState<string | null>(null);
  const [signatureSource, setSignatureSource] = useState<{ dataUrl: string; aspect: number } | null>(null);
  const [signatureOpen, setSignatureOpen] = useState(false);
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [fitWidth, setFitWidth] = useState(() => (typeof window === "undefined" ? 320 : Math.max(160, Math.min(720, window.innerWidth - 48))));
  const [error, setError] = useState("");
  const [replaceMode, setReplaceMode] = useState(false);
  const [replaceLoading, setReplaceLoading] = useState(false);
  const [replaceNotice, setReplaceNotice] = useState("");
  const [textRuns, setTextRuns] = useState<TextRun[]>([]);
  const [inlineEdit, setInlineEdit] = useState<{ run: TextRun; value: string } | null>(null);
  const [draftPoints, setDraftPoints] = useState<{ x: number; y: number }[]>([]);
  const [history, setHistory] = useState<{ past: El[][]; future: El[][] }>({ past: [], future: [] });
  const job = useJob<EditResult>();
  const viewportRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<string | null>(null);
  const elementsRef = useRef<El[]>(elements);
  elementsRef.current = elements;
  const dragRef = useRef<{
    mode: "move" | "resize";
    id: string;
    startX: number;
    startY: number;
    orig: El;
    group: { id: string; x: number; y: number }[];
  } | null>(null);
  const drawingRef = useRef<{ points: { x: number; y: number }[] } | null>(null);
  const shapeStartRef = useRef<{ tool: ElType; x: number; y: number } | null>(null);
  const [draftShape, setDraftShape] = useState<DraftShape | null>(null);

  const currentDims = dims[pageIndex] ?? { width: 612, height: 792 };
  const pageW = currentDims.width;
  const pageH = currentDims.height;
  const displayWidth = zoom === "fit" ? fitWidth : Math.max(120, (pageW * zoom) / 100);
  const scale = displayWidth / pageW;
  const selected = elements.find((el) => el.id === selectedId) ?? null;
  const toolbarStyle = selected
    ? {
        left: clamp(selected.x * scale, 4, Math.max(4, pageW * scale - 192)),
        top:
          selected.y * scale > 80
            ? selected.y * scale - 64
            : Math.min(Math.max(4, pageH * scale - 64), (selected.y + selected.h) * scale + 8),
      }
    : undefined;
  const pageEls = elements.filter((el) => el.page === pageIndex);
  const result = job.result;
  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;

  useEffect(() => {
    setPageIndex(0);
    setElements([]);
    setSelectedId(null);
    setHistory({ past: [], future: [] });
    job.reset();
    if (!pdf.bytes) {
      setDims([]);
      return;
    }
    const bytes = pdf.bytes;
    getPageDimensions(bytes).then(setDims).catch(() => undefined);
    // The job controller is stable; a new file simply clears the previous run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdf.bytes]);

  useEffect(() => {
    if (!pdf.bytes) {
      setPreview(null);
      return;
    }
    let alive = true;
    setPreviewLoading(true);
    const bytes = pdf.bytes;
    (async () => {
      const doc = await openPdfJs(bytes);
      const rendered = await renderPdfPage(doc, pageIndex + 1, { targetWidth: 1000, type: "image/jpeg", quality: 0.9, rotation: 0 });
      await doc.destroy();
      if (alive) setPreview(rendered);
    })()
      .catch(() => undefined)
      .finally(() => alive && setPreviewLoading(false));
    return () => {
      alive = false;
    };
  }, [pdf.bytes, pageIndex]);

  useEffect(() => {
    setReplaceMode(false);
    setTextRuns([]);
    setInlineEdit(null);
  }, [pageIndex]);

  useEffect(() => {
    const node = viewportRef.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => setFitWidth(Math.max(160, entries[0].contentRect.width)));
    observer.observe(node);
    setFitWidth(Math.max(160, node.getBoundingClientRect().width));
    return () => observer.disconnect();
  }, [preview, pageIndex, pdf.bytes]);

  const snapshot = () => {
    const current = elementsRef.current;
    setHistory((prev) => ({ past: [...prev.past.slice(-49), current], future: [] }));
  };

  const undo = () => {
    if (!history.past.length) return;
    const previous = history.past[history.past.length - 1];
    setHistory({ past: history.past.slice(0, -1), future: [...history.future.slice(-49), elementsRef.current] });
    setElements(previous);
    setSelectedId(null);
    setSelectedIds([]);
  };

  const redo = () => {
    if (!history.future.length) return;
    const next = history.future[history.future.length - 1];
    setHistory({ past: [...history.past.slice(-49), elementsRef.current], future: history.future.slice(0, -1) });
    setElements(next);
    setSelectedId(null);
    setSelectedIds([]);
  };

  const addEl = (partial: Partial<El> & { type: ElType; x: number; y: number }) => {
    snapshot();
    const element: El = {
      id: uid(),
      page: pageIndex,
      w: 170,
      h: 70,
      color: prefs.value.shapeColor,
      opacity: prefs.value.shapeOpacity,
      fontSize: prefs.value.fontSize,
      bold: prefs.value.bold,
      italic: prefs.value.italic,
      align: prefs.value.align,
      text: "",
      fontFamily: prefs.value.fontFamily,
      lineHeight: prefs.value.lineHeight,
      rotation: prefs.value.rotation,
      background: prefs.value.textBackground ? prefs.value.textBackgroundColor : null,
      underline: false,
      strikethrough: false,
      fill: prefs.value.shapeFill,
      strokeWidth: prefs.value.strokeWidth,
      locked: false,
      autoFit: false,
      ...partial,
    };
    setElements((els) => [...els, element]);
    setSelectedId(element.id);
    setSelectedIds([element.id]);
    setActiveTool("select");
    job.reset();
  };

  const toggleReplaceMode = async () => {
    if (replaceMode) {
      setReplaceMode(false);
      setTextRuns([]);
      setInlineEdit(null);
      return;
    }
    if (!pdf.bytes) return;
    setReplaceLoading(true);
    setError("");
    try {
      const doc = await openPdfJs(pdf.bytes);
      const page = await doc.getPage(pageIndex + 1);
      const content = await page.getTextContent();
      const styles = (content.styles ?? {}) as Record<string, { fontFamily?: string }>;
      const items = content.items
        .filter((item): item is (typeof content.items)[number] & { str: string; transform: number[]; width: number; height: number; fontName?: string } => "str" in item && typeof item.str === "string" && item.str.trim().length > 0)
        .map((item) => {
          const transform = item.transform as number[];
          const fontFamily = styles[item.fontName ?? ""]?.fontFamily ?? "";
          const size = Math.abs(transform[3]) || item.height || 10;
          return {
            text: item.str.replace(/\s+/g, " ").trim(),
            x: transform[4],
            baseline: transform[5],
            right: transform[4] + (item.width || 0),
            size,
            family: /times|serif/i.test(fontFamily) ? "times" as ElFont : /courier|mono/i.test(fontFamily) ? "courier" as ElFont : "helvetica" as ElFont,
            rotated: Math.abs(transform[1]) > 0.5 || transform[0] <= 0,
          };
        })
        .filter((item) => !item.rotated && item.text);
      const groups = new Map<number, typeof items>();
      for (const item of items) {
        const key = Math.round(item.baseline / Math.max(2, item.size * 0.55));
        const list = groups.get(key) ?? [];
        list.push(item);
        groups.set(key, list);
      }
      const runs: TextRun[] = [];
      for (const group of groups.values()) {
        group.sort((a, b) => a.x - b.x);
        const largest = Math.max(...group.map((item) => item.size));
        const baseline = Math.max(...group.map((item) => item.baseline));
        const minX = Math.min(...group.map((item) => item.x));
        const maxRight = Math.max(...group.map((item) => item.right));
        runs.push({
          id: uid(),
          text: group.map((item) => item.text).join(" "),
          x: minX,
          y: Math.max(0, pageH - baseline - largest * 0.82),
          w: Math.max(8, maxRight - minX),
          h: Math.max(6, largest * 1.35),
          fontSize: Math.max(6, Math.round(largest * 10) / 10),
          fontFamily: group[0].family,
        });
      }
      await doc.destroy().catch(() => undefined);
      if (!runs.length) {
        setError("No selectable text layer was found on this page. Run OCR PDF first, or use text boxes instead.");
        return;
      }
      runs.sort((a, b) => a.y - b.y || a.x - b.x);
      setTextRuns(runs);
      setReplaceMode(true);
      setSelectedId(null);
      setActiveTool("select");
    } catch (err) {
      setError(friendlyProcessingError(err, "The text layer couldn’t be read on this page."));
    } finally {
      setReplaceLoading(false);
    }
  };

  const applyReplacement = (run: TextRun, nextText: string) => {
    snapshot();
    const whiteout: El = {
      id: uid(),
      page: pageIndex,
      type: "whiteout",
      x: Math.max(0, run.x - 1),
      y: Math.max(0, run.y - 1),
      w: run.w + 2,
      h: run.h + 2,
      color: prefs.value.textBackgroundColor,
      opacity: 1,
      fontSize: run.fontSize,
      bold: false,
      italic: false,
      align: "left",
      text: "",
      fontFamily: run.fontFamily,
      lineHeight: 1.15,
      rotation: 0,
      background: null,
      underline: false,
      strikethrough: false,
      fill: true,
      strokeWidth: 0.5,
    };
    const replacement: El = {
      ...whiteout,
      id: uid(),
      type: "text",
      text: nextText,
      x: run.x,
      y: run.y,
      w: run.w + 10,
      h: run.h,
      color: prefs.value.color,
      opacity: 1,
      fontSize: run.fontSize,
      fontFamily: run.fontFamily,
      lineHeight: 1.15,
      background: null,
    };
    setElements((els) => [...els, whiteout, replacement]);
    setSelectedId(replacement.id);
    setSelectedIds([replacement.id]);
    setReplaceMode(false);
    setTextRuns([]);
    setInlineEdit(null);
    setReplaceNotice(
      nextText.length > run.text.length * 1.20
        ? "The replacement is longer than the original line and may overlap neighbouring text. Use a wider box or shorten it."
        : "",
    );
    setActiveTool("select");
    job.reset();
  };

  const placeFromClick = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!surfaceRef.current) return;
    if (activeTool === "select") {
      setSelectedId(null);
      setSelectedIds([]);
      return;
    }
    const rect = surfaceRef.current.getBoundingClientRect();
    const x = clamp(((e.clientX - rect.left) / rect.width) * pageW, 0, pageW);
    const y = clamp(((e.clientY - rect.top) / rect.height) * pageH, 0, pageH);
    if (activeTool === "pen" || activeTool === "marker") {
      e.preventDefault();
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      drawingRef.current = { points: [{ x, y }] };
      setDraftPoints([{ x, y }]);
      setSelectedId(null);
      return;
    }
    if (activeTool === "text") {
      addEl({
        type: "text",
        x,
        y,
        w: 220,
        h: 30,
        text: "Your text",
        fontSize: prefs.value.fontSize,
        color: prefs.value.color,
        opacity: prefs.value.textOpacity,
        align: prefs.value.align,
        bold: prefs.value.bold,
        italic: prefs.value.italic,
      });
    } else if (SHAPE_DRAG_TOOLS.has(activeTool as ElType)) {
      e.preventDefault();
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      shapeStartRef.current = { tool: activeTool as ElType, x, y };
      setDraftShape({ x, y, w: 0, h: 0, flipX: false, flipY: false });
      setSelectedId(null);
      setSelectedIds([]);
    } else if (activeTool === "note") {
      addEl({
        type: "note",
        x,
        y,
        w: 170,
        h: 74,
        text: "Add a note",
        color: "#3d3512",
        opacity: 1,
        fontSize: 10,
        fill: true,
        strokeWidth: 0.8,
      });
    } else if (activeTool === "image") {
      if (!imageSource) {
        replaceTarget.current = null;
        imageInput.current?.click();
        return;
      }
      addEl({ type: "image", x: x - 70, y: y - 50, w: 150, h: 100, image: imageSource, opacity: 1 });
    } else if (activeTool === "signature") {
      if (!signatureSource) {
        setSignatureOpen(true);
        return;
      }
      const w = 190;
      const h = w / signatureSource.aspect;
      addEl({ type: "signature", x: x - w / 2, y: y - h / 2, w, h, image: signatureSource.dataUrl, opacity: 1 });
    }
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      const node = surfaceRef.current;
      if (!drag || !node) return;
      const rect = node.getBoundingClientRect();
      const dx = ((e.clientX - drag.startX) / rect.width) * pageW;
      const dy = ((e.clientY - drag.startY) / rect.height) * pageH;
      if (drag.mode === "move") {
        let nextX = clamp(drag.orig.x + dx, -drag.orig.w * 0.4, pageW - drag.orig.w * 0.6);
        let nextY = clamp(drag.orig.y + dy, -drag.orig.h * 0.4, pageH - drag.orig.h * 0.6);
        let guideX: number | undefined;
        let guideY: number | undefined;
        if (!e.altKey && drag.group.length === 1) {
          const threshold = 6 / Math.max(0.01, rect.width / pageW);
          const others = elementsRef.current.filter((item) => item.id !== drag.id && item.page === pageIndex);
          const xs = [0, pageW / 2 - drag.orig.w / 2, pageW - drag.orig.w, ...others.flatMap((item) => [item.x, item.x + item.w / 2 - drag.orig.w / 2, item.x + item.w - drag.orig.w])];
          const ys = [0, pageH / 2 - drag.orig.h / 2, pageH - drag.orig.h, ...others.flatMap((item) => [item.y, item.y + item.h / 2 - drag.orig.h / 2, item.y + item.h - drag.orig.h])];
          let bestX = threshold;
          for (const candidate of xs) {
            const distance = Math.abs(nextX - candidate);
            if (distance < bestX) {
              bestX = distance;
              nextX = candidate;
              guideX = candidate + drag.orig.w / 2;
            }
          }
          let bestY = threshold;
          for (const candidate of ys) {
            const distance = Math.abs(nextY - candidate);
            if (distance < bestY) {
              bestY = distance;
              nextY = candidate;
              guideY = candidate + drag.orig.h / 2;
            }
          }
        }
        setGuides({ x: guideX, y: guideY });
        const groupX = nextX - drag.orig.x;
        const groupY = nextY - drag.orig.y;
        setElements((els) =>
          els.map((el) => {
            const entry = drag.group.find((item) => item.id === el.id);
            if (!entry) return el;
            return { ...el, x: clamp(entry.x + groupX, -el.w * 0.4, pageW - el.w * 0.6), y: clamp(entry.y + groupY, -el.h * 0.4, pageH - el.h * 0.6) };
          }),
        );
        return;
      }
      setGuides({});
      setElements((els) =>
        els.map((el) => {
          if (el.id !== drag.id) return el;
          const isSegment = el.type === "line" || el.type === "arrow";
          const width = clamp(drag.orig.w + dx, isSegment ? 2 : 24, pageW - el.x);
          if (el.type === "text") {
            const charsPerLine = Math.max(1, Math.floor(width / Math.max(1, el.fontSize * 0.52)));
            const lineCount = Math.max(1, Math.ceil((el.text || "").length / charsPerLine));
            return { ...el, w: width, h: Math.max(el.fontSize * el.lineHeight + 4, lineCount * el.fontSize * el.lineHeight + 4) };
          }
          const lockRatio = prefs.value.lockAspect && (el.type === "image" || el.type === "signature");
          const minHeight = isSegment ? 0 : 16;
          const height = lockRatio
            ? clamp((width * drag.orig.h) / Math.max(1, drag.orig.w), minHeight, pageH - el.y)
            : clamp(drag.orig.h + dy, minHeight, pageH - el.y);
          return { ...el, w: width, h: height };
        }),
      );
    };
    const onUp = () => {
      dragRef.current = null;
      setGuides({});
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [pageW, pageH, pageIndex, prefs.value.lockAspect]);

  useEffect(() => {
    if (activeTool !== "pen" && activeTool !== "marker") return;
    const pointFrom = (event: PointerEvent) => {
      const node = surfaceRef.current;
      if (!node) return null;
      const rect = node.getBoundingClientRect();
      return {
        x: clamp(((event.clientX - rect.left) / rect.width) * pageW, 0, pageW),
        y: clamp(((event.clientY - rect.top) / rect.height) * pageH, 0, pageH),
      };
    };
    const move = (event: PointerEvent) => {
      const drawing = drawingRef.current;
      const point = pointFrom(event);
      if (!drawing || !point) return;
      const last = drawing.points[drawing.points.length - 1];
      if (Math.hypot(point.x - last.x, point.y - last.y) < Math.max(0.7, pageW / 900)) return;
      drawing.points.push(point);
      setDraftPoints([...drawing.points]);
    };
    const finish = () => {
      const drawing = drawingRef.current;
      drawingRef.current = null;
      setDraftPoints([]);
      if (!drawing || !drawing.points.length) return;
      const points = drawing.points.length === 1 ? [drawing.points[0], { x: drawing.points[0].x + 0.5, y: drawing.points[0].y + 0.5 }] : drawing.points;
      const minX = Math.min(...points.map((point) => point.x));
      const minY = Math.min(...points.map((point) => point.y));
      const maxX = Math.max(...points.map((point) => point.x));
      const maxY = Math.max(...points.map((point) => point.y));
      addEl({
        type: activeTool,
        x: minX,
        y: minY,
        w: Math.max(2, maxX - minX),
        h: Math.max(2, maxY - minY),
        points,
        color: prefs.value.shapeColor,
        opacity: activeTool === "marker" ? Math.min(0.55, Math.max(0.18, prefs.value.shapeOpacity)) : 1,
        strokeWidth: activeTool === "marker" ? Math.max(6, prefs.value.strokeWidth * 3) : Math.max(0.8, prefs.value.strokeWidth),
        fill: false,
      });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTool, pageW, pageH, prefs.value.shapeColor, prefs.value.shapeOpacity, prefs.value.strokeWidth]);

  const placeDefault = (tool: ElType, x: number, y: number) => {
    if (tool === "rect") {
      addEl({ type: "rect", x, y, w: 160, h: 80, color: prefs.value.shapeColor, opacity: prefs.value.shapeOpacity });
    } else if (tool === "ellipse") {
      addEl({ type: "ellipse", x, y, w: 150, h: 90, color: prefs.value.shapeColor, opacity: prefs.value.shapeOpacity });
    } else if (tool === "line") {
      addEl({ type: "line", x, y, w: 180, h: 0, color: prefs.value.shapeColor, opacity: 1, fill: false });
    } else if (tool === "arrow") {
      addEl({ type: "arrow", x, y, w: 180, h: 0, color: prefs.value.shapeColor, opacity: 1, fill: false });
    } else if (tool === "highlight") {
      addEl({ type: "highlight", x: x - 80, y: y - 12, w: 180, h: 26, color: "#f6e05e", opacity: 0.42 });
    } else if (tool === "whiteout") {
      addEl({ type: "whiteout", x: x - 70, y: y - 16, w: 150, h: 34, color: "#ffffff", opacity: 1 });
    }
  };

  // Drag-to-draw for rectangles, ellipses, lines, arrows, highlights and
  // whiteout: press, drag the outline, release. A plain click still places a
  // default-sized element.
  useEffect(() => {
    if (!SHAPE_DRAG_TOOLS.has(activeTool as ElType)) return;
    const pointFrom = (event: PointerEvent) => {
      const node = surfaceRef.current;
      if (!node) return null;
      const rect = node.getBoundingClientRect();
      return {
        x: clamp(((event.clientX - rect.left) / rect.width) * pageW, 0, pageW),
        y: clamp(((event.clientY - rect.top) / rect.height) * pageH, 0, pageH),
      };
    };
    const move = (event: PointerEvent) => {
      const start = shapeStartRef.current;
      const point = pointFrom(event);
      if (!start || !point) return;
      const end = start.tool === "line" || start.tool === "arrow" ? snapSegment(start.x, start.y, point.x, point.y, event.shiftKey) : point;
      setDraftShape({
        x: Math.min(start.x, end.x),
        y: Math.min(start.y, end.y),
        w: Math.abs(end.x - start.x),
        h: Math.abs(end.y - start.y),
        flipX: end.x < start.x,
        flipY: end.y < start.y,
      });
    };
    const finish = (event: PointerEvent) => {
      const start = shapeStartRef.current;
      shapeStartRef.current = null;
      setDraftShape(null);
      if (!start) return;
      const point = pointFrom(event);
      const end = point && (start.tool === "line" || start.tool === "arrow") ? snapSegment(start.x, start.y, point.x, point.y, event.shiftKey) : point;
      if (!end || Math.hypot(end.x - start.x, end.y - start.y) < 4) {
        placeDefault(start.tool, start.x, start.y);
        return;
      }
      const x = Math.min(start.x, end.x);
      const y = Math.min(start.y, end.y);
      const w = Math.abs(end.x - start.x);
      const h = Math.abs(end.y - start.y);
      if (start.tool === "highlight") {
        addEl({ type: "highlight", x, y, w, h: Math.max(12, h), color: "#f6e05e", opacity: 0.42 });
      } else if (start.tool === "whiteout") {
        addEl({ type: "whiteout", x, y, w, h: Math.max(8, h), color: "#ffffff", opacity: 1 });
      } else if (start.tool === "line" || start.tool === "arrow") {
        addEl({ type: start.tool, x, y, w: Math.max(2, w), h, flipX: end.x < start.x, flipY: end.y < start.y, color: prefs.value.shapeColor, opacity: 1, fill: false });
      } else {
        addEl({ type: start.tool, x, y, w, h: Math.max(6, h), color: prefs.value.shapeColor, opacity: prefs.value.shapeOpacity });
      }
    };
    const cancel = () => {
      shapeStartRef.current = null;
      setDraftShape(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTool, pageW, pageH, prefs.value.shapeColor, prefs.value.shapeOpacity]);

  const straightenSelected = () => {
    const el = elementsRef.current.find((item) => item.id === selectedId);
    if (!el || (el.type !== "line" && el.type !== "arrow")) return;
    snapshot();
    const dx = el.flipX ? -el.w : el.w;
    const dy = el.flipY ? -el.h : el.h;
    const length = Math.hypot(dx, dy) || 1;
    const angle = Math.round(Math.atan2(dy, dx) / SNAP_ANGLE) * SNAP_ANGLE;
    const startX = el.x + (el.flipX ? el.w : 0);
    const startY = el.y + (el.flipY ? el.h : 0);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const w = Math.abs(cos * length) < 1 ? 0 : Math.abs(cos * length);
    const h = Math.abs(sin * length) < 1 ? 0 : Math.abs(sin * length);
    const endX = startX + cos * length;
    const endY = startY + sin * length;
    setElements((els) =>
      els.map((item) =>
        item.id === el.id
          ? {
              ...item,
              x: clamp(Math.min(startX, endX), 0, Math.max(0, pageW - w)),
              y: clamp(Math.min(startY, endY), 0, Math.max(0, pageH - h)),
              w,
              h,
              flipX: cos < 0,
              flipY: sin < 0,
            }
          : item,
      ),
    );
    job.reset();
  };

  const duplicate = (id: string) => {
    const source = elementsRef.current.find((el) => el.id === id);
    if (!source) return;
    snapshot();
    const copy: El = { ...source, id: uid(), x: source.x + 12, y: source.y + 12 };
    setElements((els) => [...els, copy]);
    setSelectedId(copy.id);
    setSelectedIds([copy.id]);
    job.reset();
  };

  const duplicateSelection = () => {
    const ids = selectedIds.length ? selectedIds : selectedId ? [selectedId] : [];
    const sources = elementsRef.current.filter((el) => ids.includes(el.id));
    if (!sources.length) return;
    snapshot();
    const copies = sources.map((source) => ({ ...source, id: uid(), x: source.x + 12, y: source.y + 12 }));
    setElements((els) => [...els, ...copies]);
    setSelectedId(copies[copies.length - 1].id);
    setSelectedIds(copies.map((copy) => copy.id));
    job.reset();
  };

  const alignSelection = (mode: "left" | "center" | "right") => {
    const ids = selectedIds.length ? selectedIds : selectedId ? [selectedId] : [];
    const sources = elements.filter((el) => ids.includes(el.id));
    if (sources.length < 2) return;
    snapshot();
    const minX = Math.min(...sources.map((el) => el.x));
    const maxX = Math.max(...sources.map((el) => el.x + el.w));
    setElements((els) =>
      els.map((el) => {
        if (!ids.includes(el.id)) return el;
        const x = mode === "left" ? minX : mode === "center" ? (minX + maxX) / 2 - el.w / 2 : maxX - el.w;
        return { ...el, x };
      }),
    );
    job.reset();
  };

  const distributeSelection = () => {
    const ids = selectedIds.length ? selectedIds : selectedId ? [selectedId] : [];
    const sources = elements.filter((el) => ids.includes(el.id)).sort((a, b) => a.x - b.x);
    if (sources.length < 3) return;
    snapshot();
    const minX = sources[0].x;
    const maxX = sources[sources.length - 1].x + sources[sources.length - 1].w;
    const totalWidth = sources.reduce((sum, el) => sum + el.w, 0);
    const gap = (maxX - minX - totalWidth) / (sources.length - 1);
    const positions = new Map<string, number>();
    let cursor = minX;
    for (const el of sources) {
      positions.set(el.id, cursor);
      cursor += el.w + gap;
    }
    setElements((els) => els.map((el) => (positions.has(el.id) ? { ...el, x: positions.get(el.id)! } : el)));
    job.reset();
  };

  const removeSelection = () => {
    const ids = selectedIds.length ? selectedIds : selectedId ? [selectedId] : [];
    if (!ids.length) return;
    snapshot();
    setElements((els) => els.filter((el) => !ids.includes(el.id)));
    setSelectedId(null);
    setSelectedIds([]);
    job.reset();
  };

  const removeEl = (id: string) => {
    snapshot();
    setElements((els) => els.filter((el) => el.id !== id));
    setSelectedId(null);
    setSelectedIds([]);
    job.reset();
  };

  const reorder = (id: string, direction: "front" | "back" | "forward" | "backward") => {
    snapshot();
    setElements((els) => {
      const index = els.findIndex((el) => el.id === id);
      if (index < 0) return els;
      const next = [...els];
      const [element] = next.splice(index, 1);
      const target =
        direction === "front"
          ? next.length
          : direction === "back"
            ? 0
            : direction === "forward"
              ? Math.min(next.length, index + 1)
              : Math.max(0, index - 1);
      next.splice(target, 0, element);
      return next;
    });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable === true;
      if (typing) {
        if (e.key === "Escape") (target as HTMLInputElement).blur();
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if ((e.key === "Delete" || e.key === "Backspace") && selectedId) {
        e.preventDefault();
        removeEl(selectedId);
        return;
      }
      if (e.key === "Escape") {
        setSelectedId(null);
        setActiveTool("select");
        return;
      }
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
        return;
      }
      if (mod && e.key.toLowerCase() === "d" && selectedId) {
        e.preventDefault();
        duplicate(selectedId);
        return;
      }
      if (selectedId && e.key.startsWith("Arrow")) {
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        if (dx || dy) {
          e.preventDefault();
          setElements((els) =>
            els.map((el) =>
              el.id === selectedId
                ? { ...el, x: clamp(el.x + dx, -el.w * 0.4, pageW), y: clamp(el.y + dy, -el.h * 0.4, pageH) }
                : el,
            ),
          );
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Property edits are coalesced into one history entry while the user keeps
  // typing or dragging a slider, so ⌘Z steps back to the previous state.
  const lastEdit = useRef<{ id: string; at: number }>({ id: "", at: 0 });
  const updateSelected = (patch: Partial<El>) => {
    if (!selectedId) return;
    const now = Date.now();
    if (lastEdit.current.id !== selectedId || now - lastEdit.current.at > 700) snapshot();
    lastEdit.current = { id: selectedId, at: now };
    setElements((els) => els.map((el) => (el.id === selectedId ? { ...el, ...patch } : el)));
    job.reset();
  };

  const exportPdf = async () => {
    const source = pdf.bytes;
    const file = pdf.file;
    if (!source || !file) return;
    if (!elements.length) {
      setError("Add at least one edit before exporting.");
      return;
    }
    setError("");
    await job.run(async ({ report, step, throwIfCancelled }) => {
      const doc = await openPdfLib(source);
      const allPages = doc.getPages();
      const imageCache = new Map<string, Awaited<ReturnType<typeof doc.embedPng>>>();
      const fontCache = new Map<string, Awaited<ReturnType<typeof doc.embedFont>>>();
      const standardFor = (family: ElFont, bold: boolean, italic: boolean) => {
        if (family === "times") return bold ? (italic ? StandardFonts.TimesRomanBoldItalic : StandardFonts.TimesRomanBold) : italic ? StandardFonts.TimesRomanItalic : StandardFonts.TimesRoman;
        if (family === "courier") return bold ? (italic ? StandardFonts.CourierBoldOblique : StandardFonts.CourierBold) : italic ? StandardFonts.CourierOblique : StandardFonts.Courier;
        return bold ? (italic ? StandardFonts.HelveticaBoldOblique : StandardFonts.HelveticaBold) : italic ? StandardFonts.HelveticaOblique : StandardFonts.Helvetica;
      };
      const fontFor = async (el: El) => {
        const key = `${el.fontFamily}:${el.bold}:${el.italic}`;
        const cached = fontCache.get(key);
        if (cached) return cached;
        const embedded = isCustomFont(el.fontFamily)
          ? await resolveEmbeddedFont(doc, el.fontFamily, el.bold)
          : await doc.embedFont(standardFor(el.fontFamily, el.bold, el.italic));
        fontCache.set(key, embedded);
        return embedded;
      };
      // Standard PDF fonts cannot encode CJK, Cyrillic, Arabic, Devanagari…
      // When a text element needs them, embed the Unicode fallback font (a
      // one-time download, subset into the output). If it cannot be fetched,
      // fall back to sanitised text and report what was dropped.
      let dropped = 0;
      let unicodeTried = false;
      let unicodeFont: Awaited<ReturnType<typeof doc.embedFont>> | null = null;
      const fontForText = async (el: El, text: string) => {
        if (!hasUnencodableChars(text)) return { font: await fontFor(el), keepUnicode: false };
        if (!unicodeTried) {
          unicodeFont = await resolveUnicodeFont(doc);
          unicodeTried = true;
        }
        if (unicodeFont) return { font: unicodeFont, keepUnicode: true };
        dropped += countUnencodableChars(text);
        return { font: await fontFor(el), keepUnicode: false };
      };
      const total = elements.length;
      for (let index = 0; index < total; index++) {
        throwIfCancelled();
        const el = elements[index];
        const page = allPages[el.page];
        if (page) {
          const pageHeight = page.getHeight();
          const y = pageHeight - el.y - el.h;
          // Rotate every element type around its centre to match the on-screen
          // editor (screen rotates by -rotation, PDF space by +rotation).
          const radians = ((el.rotation || 0) * Math.PI) / 180;
          if (radians) {
            const cx = el.x + el.w / 2;
            const cy = pageHeight - el.y - el.h / 2;
            page.pushOperators(pushGraphicsState(), translate(cx, cy), rotateRadians(radians), translate(-cx, -cy));
          }
          if (el.type === "image" || el.type === "signature") {
            if (el.image) {
              let embedded = imageCache.get(el.image);
              if (!embedded) {
                embedded = await doc.embedPng(dataUrlToBytes(el.image));
                imageCache.set(el.image, embedded);
              }
              page.drawImage(embedded, { x: el.x, y: pageHeight - el.y - el.h, width: el.w, height: el.h, opacity: el.opacity });
            }
          } else if (el.type === "text") {
            const { font, keepUnicode } = await fontForText(el, el.text || "");
            if (el.background) {
              page.drawRectangle({ x: el.x, y, width: el.w, height: el.h, color: hexToRgb(el.background), opacity: 1 });
            }
            const fontSize = fittedFontSize(el);
            const lines = wrapText(
              el.text || " ",
              {
                font,
                size: fontSize,
                color: el.color,
                maxWidth: Math.max(30, el.w),
              },
              { keepUnicode },
            );
            const lineHeight = Math.max(0.8, el.lineHeight) * fontSize;
            lines.forEach((line, lineIndex) => {
              const lineWidth = font.widthOfTextAtSize(line, fontSize);
              const offset = el.align === "center" ? (el.w - lineWidth) / 2 : el.align === "right" ? el.w - lineWidth : 0;
              const x = el.x + Math.max(0, offset);
              const baseline = pageHeight - el.y - fontSize - lineIndex * lineHeight;
              page.drawText(line, {
                x,
                y: baseline,
                size: fontSize,
                font,
                color: hexToRgb(el.color),
                opacity: el.opacity,
              });
              if (el.underline || el.strikethrough) {
                const thickness = Math.max(0.5, fontSize * 0.055);
                if (el.underline) {
                  page.drawLine({ start: { x, y: baseline - fontSize * 0.12 }, end: { x: x + lineWidth, y: baseline - fontSize * 0.12 }, thickness, color: hexToRgb(el.color), opacity: el.opacity });
                }
                if (el.strikethrough) {
                  page.drawLine({ start: { x, y: baseline + fontSize * 0.3 }, end: { x: x + lineWidth, y: baseline + fontSize * 0.3 }, thickness, color: hexToRgb(el.color), opacity: el.opacity });
                }
              }
            });
          } else if (el.type === "note") {
            page.drawRectangle({ x: el.x, y, width: el.w, height: el.h, color: rgb(1, 0.94, 0.55), borderColor: rgb(0.72, 0.58, 0.12), borderWidth: 0.8, opacity: 1 });
            const { font, keepUnicode } = await fontForText(el, el.text || "Note");
            const lines = wrapText(
              el.text || "Note",
              { font, size: Math.min(10, el.fontSize), color: el.color, maxWidth: Math.max(30, el.w - 12) },
              { keepUnicode },
            );
            lines.slice(0, Math.max(1, Math.floor((el.h - 8) / 12))).forEach((line, lineIndex) => {
              page.drawText(line, { x: el.x + 6, y: pageHeight - el.y - 14 - lineIndex * 12, size: Math.min(10, el.fontSize), font, color: rgb(0.18, 0.16, 0.08), opacity: 1 });
            });
          } else if (el.type === "pen" || el.type === "marker") {
            const points = el.points ?? [];
            for (let p = 1; p < points.length; p++) {
              page.drawLine({
                start: { x: points[p - 1].x, y: pageHeight - points[p - 1].y },
                end: { x: points[p].x, y: pageHeight - points[p].y },
                thickness: Math.max(0.6, el.strokeWidth),
                color: hexToRgb(el.color),
                opacity: el.opacity,
                lineCap: 1,
              });
            }
          } else if (el.type === "rect" || el.type === "highlight" || el.type === "whiteout") {
            const outlined = !el.fill && el.type === "rect";
            page.drawRectangle({
              x: el.x,
              y,
              width: el.w,
              height: el.h,
              ...(outlined
                ? { borderColor: hexToRgb(el.color), borderWidth: Math.max(0.3, el.strokeWidth), opacity: el.opacity }
                : { color: hexToRgb(el.color), opacity: el.opacity }),
              ...(el.type === "highlight" ? { borderColor: rgb(0.95, 0.82, 0.25), borderWidth: 0.8 } : {}),
            });
          } else if (el.type === "ellipse") {
            page.drawEllipse({
              x: el.x + el.w / 2,
              y: y + el.h / 2,
              xScale: el.w / 2,
              yScale: el.h / 2,
              ...(el.fill
                ? { color: hexToRgb(el.color), opacity: el.opacity }
                : { borderColor: hexToRgb(el.color), borderWidth: Math.max(0.3, el.strokeWidth), opacity: el.opacity }),
            });
          } else if (el.type === "line" || el.type === "arrow") {
            const start = { x: el.x + (el.flipX ? el.w : 0), y: pageHeight - el.y - (el.flipY ? el.h : 0) };
            const end = { x: el.x + (el.flipX ? 0 : el.w), y: pageHeight - el.y - (el.flipY ? 0 : el.h) };
            page.drawLine({
              start,
              end,
              thickness: Math.max(0.4, el.strokeWidth),
              color: hexToRgb(el.color),
              opacity: el.opacity,
            });
            if (el.type === "arrow") {
              const angle = Math.atan2(end.y - start.y, end.x - start.x);
              const head = clamp(el.strokeWidth * 6, 8, 26);
              for (const offset of [Math.PI - 0.42, Math.PI + 0.42]) {
                page.drawLine({
                  start: end,
                  end: { x: end.x + Math.cos(angle + offset) * head, y: end.y + Math.sin(angle + offset) * head },
                  thickness: Math.max(0.4, el.strokeWidth),
                  color: hexToRgb(el.color),
                  opacity: el.opacity,
                });
              }
            }
          }
          if (radians) page.pushOperators(popGraphicsState());
        }
        step(index + 1, total, "Writing your edits into the PDF…");
      }
      throwIfCancelled();
      report(97, "Saving the flattened copy…");
      const bytes = await doc.save();
      return {
        bytes,
        name: `${sanitizeName(baseName(file.name))}-edited.pdf`,
        pages: doc.getPageCount(),
        edits: elements.length,
        pagesTouched: new Set(elements.map((el) => el.page)).size,
        droppedCharacters: dropped,
      };
    });
  };

  const download = () => {
    if (result) downloadOutput(result.bytes, result.name);
  };

  usePrimaryShortcut(() => void exportPdf(), Boolean(pdf.bytes) && elements.length > 0 && !job.busy);
  useDownloadShortcut(download, Boolean(result));

  const startDrag = (e: ReactPointerEvent, el: El, mode: "move" | "resize") => {
    if (activeTool !== "select" && mode === "move") return;
    if (mode === "move" && e.shiftKey) {
      e.stopPropagation();
      e.preventDefault();
      setSelectedIds((current) => (current.includes(el.id) ? current.filter((id) => id !== el.id) : [...current, el.id]));
      setSelectedId(el.id);
      return;
    }
    if (el.locked) return;
    e.stopPropagation();
    e.preventDefault();
    const groupIds = mode === "move" && selectedIds.includes(el.id) && selectedIds.length > 1 ? selectedIds : [el.id];
    setSelectedId(el.id);
    setSelectedIds(groupIds);
    if (!dragRef.current) snapshot();
    dragRef.current = {
      mode,
      id: el.id,
      startX: e.clientX,
      startY: e.clientY,
      orig: { ...el },
      group: groupIds
        .map((id) => elementsRef.current.find((item) => item.id === id))
        .filter((item): item is El => Boolean(item))
        .map((item) => ({ id: item.id, x: item.x, y: item.y })),
    };
  };

  const zoomBy = (delta: number) => {
    const current = zoom === "fit" ? Math.round((fitWidth / pageW) * 100) : zoom;
    setZoom(clamp(Math.round((current + delta) / 5) * 5, 25, 300));
  };

  const hint =
    activeTool === "select"
      ? "Drag elements to move them, use the corner handle to resize, and ⌘Z steps back."
      : activeTool === "image" && !imageSource
        ? "Choose an image first."
        : activeTool === "signature" && !signatureSource
          ? "Create a signature first."
          : activeTool === "line" || activeTool === "arrow"
            ? "Drag on the page to draw — Shift locks to 45° steps and flat angles snap automatically."
            : SHAPE_DRAG_TOOLS.has(activeTool as ElType)
              ? "Drag on the page to draw it, or click once for a default size."
              : `Click the page to place your ${activeTool}.`;

  if (!pdf.file) {
    return (
      <div className="space-y-4">
        <FileDrop accept="application/pdf,.pdf" acceptLabel="A PDF to edit" onFiles={(f) => pdf.setFile(f[0])} sample={SAMPLE.pdf} />
        <div className="grid gap-3 sm:grid-cols-3">
          {[
            { title: "Text & shapes", body: "Add headings, notes, rectangles, ellipses, arrows, highlights and whiteout." },
            { title: "Images & signatures", body: "Drop in a logo or draw a signature without leaving the tab." },
            { title: "Flattened export", body: "Edits are baked into a new PDF; the original is untouched." },
          ].map((f) => (
            <div key={f.title} className="rounded-xl border border-line bg-bone-deep/25 p-3.5">
              <p className="text-[12.5px] font-semibold">{f.title}</p>
              <p className="mt-1 text-[11.5px] leading-relaxed text-muted">{f.body}</p>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {signatureOpen && (
        <SignatureStudio
          onClose={() => setSignatureOpen(false)}
          onUse={(dataUrl, aspect) => {
            setSignatureSource({ dataUrl, aspect });
            setSignatureOpen(false);
            setActiveTool("signature");
          }}
        />
      )}
      <input
        ref={imageInput}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="sr-only"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          const target = replaceTarget.current;
          replaceTarget.current = null;
          e.target.value = "";
          if (!file) return;
          try {
            await validateUpload(file, "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp");
            const image = await imageFileToPng(file, 1500);
            if (target) {
              updateSelected({ image: image.dataUrl });
            } else {
              setImageSource(image.dataUrl);
              setActiveTool("image");
            }
          } catch (err) {
            setError(friendlyProcessingError(err, "That image couldn’t be added."));
          }
        }}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <FileRow file={pdf.file} size={`${pdf.pageCount} pages · ${formatBytes(pdf.file.size)}`} onRemove={pdf.clear} />
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
          <span className="inline-flex items-center gap-1">
            <Maximize2 className="h-3 w-3" /> {Math.round((displayWidth / pageW) * 100)}% zoom
          </span>
          <span>·</span>
          <span>⌘Z undo · ⌘D duplicate · ⌘/Ctrl+Enter export</span>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-bone-deep/40 p-2">
        <div className="flex flex-wrap gap-1">
          {PALETTE.map((tool) => (
            <button
              key={tool.id}
              type="button"
              onClick={() => {
                if (tool.id === "image") {
                  if (imageSource) {
                    setActiveTool("image");
                  } else {
                    replaceTarget.current = null;
                    imageInput.current?.click();
                  }
                  return;
                }
                if (tool.id === "signature" && !signatureSource) {
                  setSignatureOpen(true);
                  return;
                }
                setActiveTool(tool.id);
                setSelectedId(null);
              }}
              aria-pressed={activeTool === tool.id}
              className={cn(
                "flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[11.5px] font-medium transition-colors",
                activeTool === tool.id ? "bg-forest text-paper shadow-sm" : "text-ink/70 hover:bg-paper hover:text-ink",
              )}
              title={tool.label}
            >
              <tool.icon className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{tool.label}</span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => void toggleReplaceMode()}
            disabled={replaceLoading || !pdf.bytes}
            aria-pressed={replaceMode}
            aria-label="Replace existing text"
            className={cn(
              "flex min-h-10 items-center gap-1.5 rounded-lg px-2.5 text-[11.5px] font-medium transition-colors",
              replaceMode ? "bg-clay text-white" : "text-ink/70 hover:bg-paper hover:text-ink",
            )}
            title="Cover and replace a line of existing text"
          >
            <TextSearch className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{replaceLoading ? "Reading text…" : replaceMode ? "Pick a line" : "Replace text"}</span>
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" size="sm" onClick={undo} disabled={!canUndo} title="Undo (Ctrl+Z)" aria-label="Undo">
            <Undo2 className="h-3.5 w-3.5" />
          </Button>
          <Button variant="ghost" size="sm" onClick={redo} disabled={!canRedo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
            <Redo2 className="h-3.5 w-3.5" />
          </Button>
          <span className="mx-1 h-5 w-px bg-line" />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => selectedId && reorder(selectedId, "forward")}
            disabled={!selected}
            title="Bring forward"
            aria-label="Bring forward"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => selectedId && reorder(selectedId, "backward")}
            disabled={!selected}
            title="Send back"
            aria-label="Send back"
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => selectedId && reorder(selectedId, "front")}
            disabled={!selected}
            title="Bring to front"
            aria-label="Bring to front"
          >
            <BringToFront className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => selectedId && reorder(selectedId, "back")}
            disabled={!selected}
            title="Send to back"
            aria-label="Send to back"
          >
            <SendToBack className="h-3.5 w-3.5" />
          </Button>
          <Button variant="ghost" size="sm" onClick={() => selectedId && duplicate(selectedId)} disabled={!selected} title="Duplicate (Ctrl+D)" aria-label="Duplicate">
            <Copy className="h-3.5 w-3.5" />
          </Button>
          <Button variant="ghost" size="sm" onClick={() => selectedId && removeEl(selectedId)} disabled={!selected} title="Delete (Delete)" aria-label="Delete selected element">
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-paper p-2">
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setPageIndex((i) => Math.max(0, i - 1));
              setSelectedId(null);
            }}
            disabled={pageIndex === 0}
            title="Previous page"
            aria-label="Previous page"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <label className="flex items-center gap-1 text-[11.5px] font-medium text-ink/70">
            <span className="sr-only">Page number</span>
            <input
              type="number"
              min={1}
              max={Math.max(1, pdf.pageCount)}
              value={pageIndex + 1}
              onChange={(e) => {
                const next = clamp(Number(e.target.value) || 1, 1, Math.max(1, pdf.pageCount));
                setPageIndex(next - 1);
                setSelectedId(null);
              }}
              className="h-7 w-12 rounded-md border border-line bg-paper px-1.5 text-center text-[11.5px] tabular-nums"
            />
            <span className="text-muted">of {pdf.pageCount}</span>
          </label>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setPageIndex((i) => Math.min(pdf.pageCount - 1, i + 1));
              setSelectedId(null);
            }}
            disabled={pageIndex >= pdf.pageCount - 1}
            title="Next page"
            aria-label="Next page"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" onClick={() => zoomBy(-10)} title="Zoom out" aria-label="Zoom out">
            <ZoomOut className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setZoom("fit")}
            className={cn("min-w-[52px] text-[11px] font-semibold tabular-nums", zoom === "fit" && "text-forest")}
            title="Fit the page to the panel"
          >
            Fit
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setZoom(100)}
            className={cn("min-w-[52px] text-[11px] font-semibold tabular-nums", zoom === 100 && "text-forest")}
            title="Actual size"
          >
            100%
          </Button>
          <Button variant="ghost" size="sm" onClick={() => zoomBy(10)} title="Zoom in" aria-label="Zoom in">
            <ZoomIn className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-[11.5px] text-muted">{hint}</p>
            <span className="sr-only" aria-live="polite">{selectedIds.length} element{selectedIds.length === 1 ? "" : "s"} selected</span>
            {activeTool !== "select" && (
              <button type="button" onClick={() => setActiveTool("select")} className="text-[11.5px] font-medium text-forest hover:underline">
                Cancel
              </button>
            )}
          </div>
          {replaceMode && (
            <div className="mb-2 rounded-lg border border-clay/25 bg-clay/10 px-3 py-2 text-[11px] leading-relaxed text-clay-ink">
              <strong className="font-semibold">Edit text inline.</strong> Pick a highlighted line, type the replacement and press Enter. Paperly covers the original line and writes editable text on top. This is not true in-place editing, and the original text remains underneath — use <a href="/redact-pdf" className="font-semibold underline">Redact PDF</a> when content must be destroyed.
            </div>
          )}
          <div className="rounded-xl border border-line bg-bone-deep/50 p-3 sm:p-5">
            <div ref={viewportRef} className={cn("w-full", zoom !== "fit" && displayWidth > fitWidth && "overflow-x-auto pb-1")}>
              <div className="mx-auto min-w-0" style={{ width: zoom === "fit" ? "100%" : `${displayWidth}px` }}>
                <div
                  ref={surfaceRef}
                  onPointerDown={placeFromClick}
                  className={cn(
                    "relative w-full overflow-hidden rounded-sm bg-white pdf-page-shadow",
                    activeTool !== "select" && "cursor-crosshair",
                    activeTool === "select" && "cursor-default",
                    (activeTool === "pen" || activeTool === "marker" || SHAPE_DRAG_TOOLS.has(activeTool as ElType)) && "touch-none",
                  )}
                  style={{ aspectRatio: `${pageW} / ${pageH}` }}
                >
                  {preview ? (
                    <img src={preview.dataUrl} alt={`Page ${pageIndex + 1}`} className="pointer-events-none absolute inset-0 h-full w-full object-fill" loading="lazy" decoding="async" />
                  ) : (
                    <div className="absolute inset-0 flex items-center justify-center text-[12px] text-ink/70">
                      {previewLoading ? "Rendering page…" : "Loading page…"}
                    </div>
                  )}
                  {pageEls.map((el) => (
                    <div
                      key={el.id}
                      onPointerDown={(e) => startDrag(e, el, "move")}
                      className={cn(
                        "absolute",
                        activeTool === "select" ? "cursor-move" : "cursor-crosshair",
                        selectedIds.includes(el.id) && "ring-2 ring-clay ring-offset-0",
                      )}
                      style={{
                        left: el.x * scale,
                        top: el.y * scale,
                        width: el.w * scale,
                        height: el.h * scale,
                        minWidth: (el.type === "line" || el.type === "arrow") && el.w * scale < 1 ? 1 : undefined,
                        minHeight: (el.type === "line" || el.type === "arrow") && el.h * scale < 1 ? 1 : undefined,
                        opacity: el.opacity,
                        transform: el.rotation ? `rotate(${-el.rotation}deg)` : undefined,
                        transformOrigin: "center center",
                      }}
                    >
                      {(el.type === "image" || el.type === "signature") && el.image && (
                        <img src={el.image} alt="" className="pointer-events-none h-full w-full object-contain" draggable={false} loading="lazy" decoding="async" />
                      )}
                      {el.type === "text" && (
                        <div
                          className="h-full w-full overflow-hidden whitespace-pre-wrap break-words"
                          style={{
                            color: el.color,
                            background: el.background ?? undefined,
                            fontSize: fittedFontSize(el) * scale,
                            lineHeight: el.lineHeight,
                            fontFamily: FONT_OPTIONS.find((font) => font.value === el.fontFamily)?.css,
                            fontWeight: el.bold ? 700 : 400,
                            fontStyle: el.italic ? "italic" : "normal",
                            textAlign: el.align,
                            textDecorationLine: [el.underline ? "underline" : "", el.strikethrough ? "line-through" : ""].filter(Boolean).join(" ") || undefined,
                          }}
                        >
                          {el.text || "Text"}
                        </div>
                      )}
                      {el.type === "note" && (
                        <div className="flex h-full w-full flex-col overflow-hidden rounded-sm border border-amber-600/50 bg-amber-100 px-1.5 py-1 text-[8px] leading-tight text-amber-950">
                          <span className="truncate font-semibold">{el.text || "Note"}</span>
                        </div>
                      )}
                      {(el.type === "pen" || el.type === "marker") && el.points && el.points.length > 1 && (
                        <svg width="100%" height="100%" viewBox={`0 0 ${Math.max(1, el.w * scale)} ${Math.max(1, el.h * scale)}`} className="overflow-visible">
                          <polyline
                            points={el.points.map((point) => `${(point.x - el.x) * scale},${(point.y - el.y) * scale}`).join(" ")}
                            fill="none"
                            stroke={el.color}
                            strokeWidth={Math.max(1, el.strokeWidth * scale)}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      )}
                      {el.type === "rect" &&
                        (el.fill ? (
                          <div className="h-full w-full" style={{ background: el.color }} />
                        ) : (
                          <div className="h-full w-full" style={{ border: `${Math.max(1, el.strokeWidth * scale)}px solid ${el.color}` }} />
                        ))}
                      {el.type === "ellipse" &&
                        (el.fill ? (
                          <div className="h-full w-full rounded-full" style={{ background: el.color }} />
                        ) : (
                          <div className="h-full w-full rounded-full" style={{ border: `${Math.max(1, el.strokeWidth * scale)}px solid ${el.color}` }} />
                        ))}
                      {el.type === "highlight" && <div className="h-full w-full" style={{ background: el.color }} />}
                      {el.type === "whiteout" && <div className="h-full w-full border border-dashed border-ink/15 bg-white" />}
                      {(el.type === "line" || el.type === "arrow") && (
                        <svg width="100%" height="100%" viewBox={`0 0 ${Math.max(1, el.w * scale)} ${Math.max(1, el.h * scale)}`} className="overflow-visible">
                          <line
                            x1={(el.flipX ? el.w : 0) * scale}
                            y1={(el.flipY ? el.h : 0) * scale}
                            x2={(el.flipX ? 0 : el.w) * scale}
                            y2={(el.flipY ? 0 : el.h) * scale}
                            stroke={el.color}
                            strokeWidth={Math.max(1, el.strokeWidth * scale)}
                            strokeLinecap="round"
                          />
                          {el.type === "arrow" && (
                            <polygon
                              points={(() => {
                                const x1 = (el.flipX ? el.w : 0) * scale;
                                const y1 = (el.flipY ? el.h : 0) * scale;
                                const x2 = (el.flipX ? 0 : el.w) * scale;
                                const y2 = (el.flipY ? 0 : el.h) * scale;
                                const angle = Math.atan2(y2 - y1, x2 - x1);
                                const head = Math.min(Math.max(7, el.strokeWidth * scale * 5), 20);
                                const p1 = `${x2 - Math.cos(angle - 0.42) * head},${y2 - Math.sin(angle - 0.42) * head}`;
                                const p2 = `${x2 - Math.cos(angle + 0.42) * head},${y2 - Math.sin(angle + 0.42) * head}`;
                                return `${x2},${y2} ${p1} ${p2}`;
                              })()}
                              fill={el.color}
                            />
                          )}
                        </svg>
                      )}
                      {selectedId === el.id && (
                        <>
                          <button
                            type="button"
                            aria-label="Delete selected element"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={() => removeEl(el.id)}
                            className="absolute -right-2.5 -top-2.5 flex h-5 w-5 items-center justify-center rounded-full bg-ink text-paper"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                          <div
                            onPointerDown={(e) => startDrag(e, el, "resize")}
                            aria-hidden
                            className="absolute -bottom-1 -right-1 h-3 w-3 cursor-se-resize rounded-sm border border-white bg-clay"
                          />
                        </>
                      )}
                    </div>
                  ))}
                  {guides.x !== undefined && <span className="pointer-events-none absolute bottom-0 top-0 z-20 w-px bg-clay" style={{ left: guides.x * scale }} aria-hidden />}
                  {guides.y !== undefined && <span className="pointer-events-none absolute left-0 right-0 z-20 h-px bg-clay" style={{ top: guides.y * scale }} aria-hidden />}
                  {selected && toolbarStyle && (
                    <EditorFloatingToolbar
                      style={toolbarStyle}
                      count={selectedIds.length || 1}
                      type={selected.type}
                      fontSize={selected.fontSize}
                      color={selected.color}
                      autoFit={Boolean(selected.autoFit)}
                      locked={Boolean(selected.locked)}
                      onFontSize={(fontSize) => updateSelected({ fontSize })}
                      onColor={(color) => updateSelected({ color })}
                      onAutoFit={() => updateSelected({ autoFit: !selected.autoFit })}
                      onLock={() => updateSelected({ locked: !selected.locked })}
                      onDuplicate={duplicateSelection}
                      onDelete={removeSelection}
                      onFront={() => reorder(selected.id, "front")}
                      onBack={() => reorder(selected.id, "back")}
                      onAlign={alignSelection}
                      onDistribute={distributeSelection}
                    />
                  )}
                  {draftPoints.length > 1 && (
                    <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${pageW} ${pageH}`}>
                      <polyline
                        points={draftPoints.map((point) => `${point.x},${point.y}`).join(" ")}
                        fill="none"
                        stroke={prefs.value.shapeColor}
                        strokeWidth={prefs.value.strokeWidth}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  )}
                  {draftShape &&
                    (() => {
                      const tool = shapeStartRef.current?.tool;
                      const isSegment = tool === "line" || tool === "arrow";
                      const w = Math.max(1, draftShape.w * scale);
                      const h = Math.max(1, draftShape.h * scale);
                      return (
                        <svg
                          className="pointer-events-none absolute z-10 overflow-visible"
                          style={{ left: draftShape.x * scale, top: draftShape.y * scale, width: w, height: h }}
                          viewBox={`0 0 ${w} ${h}`}
                        >
                          {isSegment ? (
                            <line
                              x1={(draftShape.flipX ? draftShape.w : 0) * scale}
                              y1={(draftShape.flipY ? draftShape.h : 0) * scale}
                              x2={(draftShape.flipX ? 0 : draftShape.w) * scale}
                              y2={(draftShape.flipY ? 0 : draftShape.h) * scale}
                              stroke={prefs.value.shapeColor}
                              strokeWidth={Math.max(1.5, prefs.value.strokeWidth * scale)}
                              strokeLinecap="round"
                            />
                          ) : (
                            <rect
                              x={0.5}
                              y={0.5}
                              width={Math.max(1, w - 1)}
                              height={Math.max(1, h - 1)}
                              fill={prefs.value.shapeColor}
                              fillOpacity={0.12}
                              stroke={prefs.value.shapeColor}
                              strokeWidth={1}
                              strokeDasharray="5 3"
                            />
                          )}
                        </svg>
                      );
                    })()}
                  {replaceMode &&
                    textRuns.map((run) => (
                      <button
                        key={run.id}
                        type="button"
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          setInlineEdit({ run, value: run.text });
                        }}
                        title={`Replace: ${run.text}`}
                        aria-label={`Replace text: ${run.text.slice(0, 60)}`}
                        className="absolute z-10 rounded-[2px] border border-clay/70 bg-clay/10 hover:bg-clay/25"
                        style={{ left: run.x * scale, top: run.y * scale, width: run.w * scale, height: run.h * scale }}
                      />
                    ))}
                  {inlineEdit && (
                    <div
                      className="absolute z-20 flex items-center gap-1"
                      style={{
                        left: inlineEdit.run.x * scale,
                        top: inlineEdit.run.y * scale,
                        width: Math.max(180, inlineEdit.run.w * scale + 90),
                      }}
                      onPointerDown={(event) => event.stopPropagation()}
                    >
                      <input
                        autoFocus
                        value={inlineEdit.value}
                        aria-label="Edit existing text inline"
                        onChange={(event) => setInlineEdit({ ...inlineEdit, value: event.target.value })}
                        onKeyDown={(event) => {
                          event.stopPropagation();
                          if (event.key === "Enter") applyReplacement(inlineEdit.run, inlineEdit.value);
                          if (event.key === "Escape") setInlineEdit(null);
                        }}
                        className="min-h-11 min-w-0 flex-1 rounded-md border-2 border-clay bg-paper px-2 text-[16px] text-ink shadow-lift outline-none focus:ring-2 focus:ring-lime"
                        style={{ fontSize: Math.max(14, Math.min(22, inlineEdit.run.fontSize * scale)) }}
                      />
                      <button
                        type="button"
                        onClick={() => applyReplacement(inlineEdit.run, inlineEdit.value)}
                        className="min-h-11 shrink-0 rounded-md bg-forest px-2.5 text-[11px] font-semibold text-paper"
                      >
                        Apply
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button onClick={() => void exportPdf()} loading={job.busy}>
              <Download className="h-4 w-4" /> Export edited PDF
            </Button>
            {job.busy && (
              <Button variant="ghost" size="sm" onClick={job.cancel}>
                Cancel
              </Button>
            )}
            <span className="text-[11.5px] text-muted">
              {elements.length} edit{elements.length === 1 ? "" : "s"} across {new Set(elements.map((e) => e.page)).size || 0} page
              {new Set(elements.map((e) => e.page)).size === 1 ? "" : "s"}
            </span>
            {elements.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  snapshot();
                  setElements((els) => els.filter((el) => el.page !== pageIndex));
                  setSelectedId(null);
                  job.reset();
                }}
              >
                Clear page
              </Button>
            )}
            {elements.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  snapshot();
                  setElements([]);
                  setSelectedId(null);
                  job.reset();
                }}
              >
                Clear all
              </Button>
            )}
          </div>
          {job.busy && (
            <div className="mt-3">
              <Progress value={job.percent ?? undefined} label={job.label} detail={describeJobTime(job)} etaMs={job.etaMs} />
            </div>
          )}
          {job.status === "cancelled" && (
            <Alert tone="info" className="mt-3">
              Cancelled — nothing was downloaded. Your edits are still here.
            </Alert>
          )}
          {replaceNotice && (
            <Alert tone="warning" className="mt-3">{replaceNotice}</Alert>
          )}
          {error && (
            <Alert tone="error" className="mt-3">
              {error}
            </Alert>
          )}
          {job.failed && (
            <Alert tone="error" className="mt-3">
              {job.error}
            </Alert>
          )}

          <div className="mt-4">
            <AdvancedOptions
              scope="edit"
              badge="15 controls"
              description="Defaults for new text, shapes and images"
              onReset={prefs.reset}
            >
              <div className="space-y-4">
                <div>
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink/60">New text</p>
                  <OptionsGrid>
                    <NumberField label="Font size" value={prefs.value.fontSize} onChange={(v) => prefs.set("fontSize", v)} min={6} max={96} suffix="pt" />
                    <Field label="Colour">
                      <ColorInput value={prefs.value.color} onChange={(v) => prefs.set("color", v)} label="Default text colour" />
                    </Field>
                    <SliderField
                      label="Text opacity"
                      value={Math.round(prefs.value.textOpacity * 100)}
                      onChange={(v) => prefs.set("textOpacity", v / 100)}
                      min={10}
                      max={100}
                      format={(v) => `${v}%`}
                    />
                    <div>
                      <p className="mb-1.5 text-[12px] font-semibold uppercase tracking-[0.06em] text-ink/70">Alignment</p>
                      <div className="flex gap-1">
                        {ALIGN_OPTIONS.map((option) => (
                          <button
                            key={option.id}
                            type="button"
                            aria-pressed={prefs.value.align === option.id}
                            onClick={() => prefs.set("align", option.id)}
                            className={cn(
                              "flex h-9 flex-1 items-center justify-center gap-1 rounded-lg border text-[11.5px] font-medium",
                              prefs.value.align === option.id ? "border-forest bg-forest text-paper" : "border-line bg-paper text-ink/70",
                            )}
                          >
                            <option.icon className="h-3.5 w-3.5" /> {option.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="flex gap-2 sm:col-span-2">
                      <button
                        type="button"
                        aria-pressed={prefs.value.bold}
                        onClick={() => prefs.set("bold", !prefs.value.bold)}
                        className={cn(
                          "flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border text-[12px] font-semibold",
                          prefs.value.bold ? "border-forest bg-forest text-paper" : "border-line bg-paper text-ink/70",
                        )}
                      >
                        <BoldIcon className="h-3.5 w-3.5" /> Bold
                      </button>
                      <button
                        type="button"
                        aria-pressed={prefs.value.italic}
                        onClick={() => prefs.set("italic", !prefs.value.italic)}
                        className={cn(
                          "flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border text-[12px] font-semibold",
                          prefs.value.italic ? "border-forest bg-forest text-paper" : "border-line bg-paper text-ink/70",
                        )}
                      >
                        <Italic className="h-3.5 w-3.5" /> Italic
                      </button>
                    </div>
                    <Field label="Font family">
                      <Select value={prefs.value.fontFamily} onChange={(event) => prefs.set("fontFamily", event.target.value as ElFont)}>
                        {FONT_OPTIONS.map((font) => (
                          <option key={font.value} value={font.value}>{font.label}</option>
                        ))}
                      </Select>
                    </Field>
                    <NumberField label="Line height" value={prefs.value.lineHeight} onChange={(value) => prefs.set("lineHeight", clamp(value, 0.9, 3))} min={0.9} max={3} step={0.05} />
                    <NumberField label="Rotation" value={prefs.value.rotation} onChange={(value) => prefs.set("rotation", clamp(value, -180, 180))} min={-180} max={180} step={1} suffix="°" />
                    <div className="sm:col-span-2">
                      <Switch
                        checked={prefs.value.textBackground}
                        onChange={(value) => prefs.set("textBackground", value)}
                        label="Text background"
                        description="Places a solid rectangle behind new text."
                      />
                      {prefs.value.textBackground && (
                        <div className="mt-2">
                          <ColorInput value={prefs.value.textBackgroundColor} onChange={(value) => prefs.set("textBackgroundColor", value)} label="Text background colour" />
                        </div>
                      )}
                    </div>
                  </OptionsGrid>
                </div>
                <div>
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink/60">New shapes</p>
                  <OptionsGrid>
                    <Field label="Shape colour">
                      <ColorInput value={prefs.value.shapeColor} onChange={(v) => prefs.set("shapeColor", v)} label="Default shape colour" />
                    </Field>
                    <SliderField
                      label="Shape opacity"
                      value={Math.round(prefs.value.shapeOpacity * 100)}
                      onChange={(v) => prefs.set("shapeOpacity", v / 100)}
                      min={5}
                      max={100}
                      format={(v) => `${v}%`}
                    />
                    <SliderField
                      label="Stroke width"
                      value={prefs.value.strokeWidth}
                      onChange={(v) => prefs.set("strokeWidth", v)}
                      min={0.5}
                      max={8}
                      step={0.5}
                      format={(v) => `${v}pt`}
                    />
                  </OptionsGrid>
                  <div className="mt-3">
                    <Switch
                      checked={prefs.value.shapeFill}
                      onChange={(v) => prefs.set("shapeFill", v)}
                      label="Fill new shapes"
                      description="Turn off to place outlined boxes and circles instead."
                    />
                  </div>
                </div>
                <Switch
                  checked={prefs.value.lockAspect}
                  onChange={(v) => prefs.set("lockAspect", v)}
                  label="Keep image proportions"
                  description="Images and signatures resize without stretching."
                />
                <OptionNote>PDF fonts cover Latin characters only; other scripts are left out on export.</OptionNote>
              </div>
            </AdvancedOptions>
          </div>
        </div>

        <aside className="space-y-3">
          <div className="rounded-xl border border-line bg-paper p-3.5">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.09em] text-ink/75">Properties</p>
            {!selected && <p className="text-[12px] leading-relaxed text-muted">Select an element to change its text, colour, opacity and size.</p>}
            {selected && (
              <div className="space-y-3">
                {selected.type === "text" && (
                  <>
                    <Field label="Text">
                      <TextArea
                        value={selected.text}
                        rows={3}
                        onChange={(e) =>
                          updateSelected({
                            text: e.target.value,
                            ...(selected.autoFit ? {} : { h: textBlockHeight(e.target.value, selected.fontSize, selected.lineHeight, selected.w) }),
                          })
                        }
                        placeholder="Type your text"
                      />
                    </Field>
                    <div className="grid grid-cols-2 gap-2">
                      <Field label="Size">
                        <input
                          type="number"
                          min={6}
                          max={96}
                          value={selected.fontSize}
                          onChange={(e) => {
                            const fontSize = clamp(Number(e.target.value) || 12, 6, 96);
                            updateSelected({
                              fontSize,
                              ...(selected.autoFit ? {} : { h: textBlockHeight(selected.text, fontSize, selected.lineHeight, selected.w) }),
                            });
                          }}
                          className={cn(inputClass, "h-9")}
                        />
                      </Field>
                      <Field label="Colour">
                        <ColorInput value={selected.color} onChange={(color) => updateSelected({ color })} label="Text colour" />
                      </Field>
                    </div>
                    <div className="flex gap-1">
                      {ALIGN_OPTIONS.map((option) => (
                        <button
                          key={option.id}
                          type="button"
                          aria-label={`Align ${option.id}`}
                          aria-pressed={selected.align === option.id}
                          onClick={() => updateSelected({ align: option.id })}
                          className={cn(
                            "flex h-8 flex-1 items-center justify-center rounded-lg border",
                            selected.align === option.id ? "border-forest bg-forest text-paper" : "border-line bg-paper text-ink/70",
                          )}
                        >
                          <option.icon className="h-3.5 w-3.5" />
                        </button>
                      ))}
                      <button
                        type="button"
                        aria-label="Toggle bold"
                        aria-pressed={selected.bold}
                        onClick={() => updateSelected({ bold: !selected.bold })}
                        className={cn(
                          "flex h-8 w-8 items-center justify-center rounded-lg border",
                          selected.bold ? "border-forest bg-forest text-paper" : "border-line bg-paper text-ink/70",
                        )}
                      >
                        <BoldIcon className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label="Toggle italic"
                        aria-pressed={selected.italic}
                        onClick={() => updateSelected({ italic: !selected.italic })}
                        className={cn(
                          "flex h-8 w-8 items-center justify-center rounded-lg border",
                          selected.italic ? "border-forest bg-forest text-paper" : "border-line bg-paper text-ink/70",
                        )}
                      >
                        <Italic className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label="Toggle underline"
                        aria-pressed={selected.underline}
                        onClick={() => updateSelected({ underline: !selected.underline })}
                        className={cn(
                          "flex h-8 w-8 items-center justify-center rounded-lg border",
                          selected.underline ? "border-forest bg-forest text-paper" : "border-line bg-paper text-ink/70",
                        )}
                      >
                        <Underline className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label="Toggle strikethrough"
                        aria-pressed={selected.strikethrough}
                        onClick={() => updateSelected({ strikethrough: !selected.strikethrough })}
                        className={cn(
                          "flex h-8 w-8 items-center justify-center rounded-lg border",
                          selected.strikethrough ? "border-forest bg-forest text-paper" : "border-line bg-paper text-ink/70",
                        )}
                      >
                        <Strikethrough className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <Field label="Font family">
                      <Select value={selected.fontFamily} onChange={(event) => updateSelected({ fontFamily: event.target.value as ElFont })}>
                        {FONT_OPTIONS.map((font) => (
                          <option key={font.value} value={font.value}>{font.label}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Line height">
                      <input
                        type="number"
                        min={0.9}
                        max={3}
                        step={0.05}
                        value={selected.lineHeight}
                        onChange={(event) => updateSelected({ lineHeight: clamp(Number(event.target.value) || 1.28, 0.9, 3) })}
                        className={cn(inputClass, "h-9")}
                      />
                    </Field>
                    <div className="space-y-2">
                      <Switch
                        checked={Boolean(selected.background)}
                        onChange={(enabled) => updateSelected({ background: enabled ? prefs.value.textBackgroundColor : null })}
                        label="Background behind text"
                        description="Useful when covering a line before writing a replacement."
                      />
                      {selected.background && (
                        <ColorInput value={selected.background} onChange={(background) => updateSelected({ background })} label="Text background colour" />
                      )}
                    </div>
                  </>
                )}
                {selected.type === "note" && (
                  <Field label="Note text">
                    <TextArea value={selected.text} rows={3} onChange={(event) => updateSelected({ text: event.target.value })} placeholder="Add a note" />
                  </Field>
                )}
                {(selected.type === "rect" || selected.type === "ellipse" || selected.type === "line" || selected.type === "arrow" || selected.type === "highlight" || selected.type === "whiteout") && (
                  <Field label="Colour">
                    <ColorInput value={selected.color} onChange={(color) => updateSelected({ color })} label="Element colour" />
                  </Field>
                )}
                {(selected.type === "rect" || selected.type === "ellipse") && (
                  <Switch
                    checked={selected.fill}
                    onChange={(fill) => updateSelected({ fill })}
                    label="Filled"
                    description="Off draws an outline only."
                  />
                )}
                {(selected.type === "line" || selected.type === "arrow" || !selected.fill) && selected.type !== "text" && selected.type !== "image" && selected.type !== "signature" && (
                  <Field label={`Stroke · ${selected.strokeWidth}pt`}>
                    <input
                      type="range"
                      min={0.5}
                      max={8}
                      step={0.5}
                      value={selected.strokeWidth}
                      onChange={(e) => updateSelected({ strokeWidth: Number(e.target.value) })}
                      className="w-full accent-[#1c4c3b]"
                    />
                  </Field>
                )}
                <Field label={`Opacity · ${Math.round(selected.opacity * 100)}%`}>
                  <input
                    type="range"
                    min={5}
                    max={100}
                    value={Math.round(selected.opacity * 100)}
                    onChange={(e) => updateSelected({ opacity: Number(e.target.value) / 100 })}
                    className="w-full accent-[#1c4c3b]"
                  />
                </Field>
                <Field label={`Rotation · ${Math.round(selected.rotation)}°`}>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label="Rotate 90 degrees counter-clockwise"
                      onClick={() => updateSelected({ rotation: clamp(selected.rotation - 90, -180, 180) })}
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line bg-paper text-ink/70 hover:text-ink"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                    <input
                      type="range"
                      min={-180}
                      max={180}
                      step={5}
                      value={selected.rotation}
                      onChange={(event) => updateSelected({ rotation: clamp(Number(event.target.value) || 0, -180, 180) })}
                      className="w-full accent-[#1c4c3b]"
                      aria-label="Rotation in degrees"
                    />
                    <button
                      type="button"
                      aria-label="Rotate 90 degrees clockwise"
                      onClick={() => updateSelected({ rotation: clamp(selected.rotation + 90, -180, 180) })}
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line bg-paper text-ink/70 hover:text-ink"
                    >
                      <RotateCw className="h-3.5 w-3.5" />
                    </button>
                    <input
                      type="number"
                      min={-180}
                      max={180}
                      step={5}
                      value={Math.round(selected.rotation)}
                      onChange={(event) => updateSelected({ rotation: clamp(Number(event.target.value) || 0, -180, 180) })}
                      className={cn(inputClass, "h-9 w-16 shrink-0 text-center")}
                      aria-label="Rotation degrees"
                    />
                  </div>
                </Field>
                {(selected.type === "line" || selected.type === "arrow") && (
                  <Button variant="outline" size="sm" className="w-full" onClick={straightenSelected}>
                    <Slash className="h-3.5 w-3.5" /> Straighten to nearest angle
                  </Button>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Width pt">
                    <input
                      type="number"
                      value={Math.round(selected.w)}
                      min={selected.type === "line" || selected.type === "arrow" ? 0 : 10}
                      onChange={(e) =>
                        updateSelected({
                          w: clamp(
                            Number(e.target.value) || (selected.type === "line" || selected.type === "arrow" ? 2 : 20),
                            selected.type === "line" || selected.type === "arrow" ? 0 : 10,
                            pageW - selected.x,
                          ),
                        })
                      }
                      className={cn(inputClass, "h-9")}
                    />
                  </Field>
                  <Field label="Height pt">
                    <input
                      type="number"
                      value={Math.round(selected.h)}
                      min={selected.type === "line" || selected.type === "arrow" ? 0 : 8}
                      onChange={(e) =>
                        updateSelected({
                          h: clamp(
                            Number(e.target.value) || 0,
                            selected.type === "line" || selected.type === "arrow" ? 0 : 8,
                            pageH - selected.y,
                          ),
                        })
                      }
                      className={cn(inputClass, "h-9")}
                    />
                  </Field>
                </div>
                {(selected.type === "image" || selected.type === "signature") && (
                  <div className="space-y-2">
                    <Switch checked={prefs.value.lockAspect} onChange={(v) => prefs.set("lockAspect", v)} label="Keep proportions" />
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full"
                      onClick={() => {
                        replaceTarget.current = selected.id;
                        imageInput.current?.click();
                      }}
                    >
                      <Images className="h-3.5 w-3.5" /> Replace image
                    </Button>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <Switch checked={Boolean(selected.autoFit)} onChange={(autoFit) => updateSelected({ autoFit })} label="Auto-fit text" description="Shrink to fit box height." />
                  <Switch checked={Boolean(selected.locked)} onChange={(locked) => updateSelected({ locked })} label="Lock position" description="Prevent move and resize." />
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" className="flex-1" onClick={() => duplicate(selected.id)}>
                    <Copy className="h-3.5 w-3.5" /> Duplicate
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => removeEl(selected.id)} aria-label="Delete element">
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
                {selected.type === "text" && (
                  <p className="rounded-lg bg-lime/20 px-2 py-1.5 text-[10.5px] leading-snug text-forest">
                    Long text wraps to the element width. The built-in PDF fonts support Latin characters; other scripts are omitted on export.
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-line bg-bone-deep/30 p-3">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.09em] text-ink/75">On this page</p>
            {pageEls.length === 0 ? (
              <p className="text-[11.5px] text-muted">Nothing added yet.</p>
            ) : (
              <ul className="space-y-1">
                {[...pageEls].reverse().map((el) => (
                  <li key={el.id}>
                    <button
                      type="button"
                      onClick={(event) => {
                        setActiveTool("select");
                        setSelectedId(el.id);
                        setSelectedIds((current) => (event.shiftKey ? (current.includes(el.id) ? current.filter((id) => id !== el.id) : [...current, el.id]) : [el.id]));
                      }}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px]",
                        selectedId === el.id ? "bg-forest text-paper" : "hover:bg-paper",
                      )}
                    >
                      <span className="capitalize">{el.type}</span>
                      <span className="ml-auto truncate text-[10px] opacity-60">
                        {el.type === "text" ? el.text.slice(0, 16) || "text" : `p.${el.page + 1}`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-line bg-lime/15 p-3 text-[11px] leading-relaxed text-forest">
            <p className="font-semibold">Non-destructive by design</p>
            <p className="mt-1 text-forest/90">We write your edits into a copy. The original PDF on your device is never changed.</p>
          </div>
        </aside>
      </div>

      {result && (
        <DownloadPanel
          bytes={result.bytes}
          title="Your edited PDF is ready"
          filename={result.name}
          size={result.bytes.byteLength}
          pages={result.pages}
          originalSize={pdf.file?.size}
          onDownload={download}
          description={`${result.edits} element${result.edits === 1 ? "" : "s"} written across ${result.pagesTouched} page${result.pagesTouched === 1 ? "" : "s"} · original untouched`}
          facts={[
            { label: "Edits", value: String(result.edits) },
            { label: "Edited pages", value: String(result.pagesTouched) },
            ...(result.droppedCharacters
              ? [
                  {
                    label: "Dropped characters",
                    value: `${result.droppedCharacters} — non-Latin text needs the Unicode font (offline?)`,
                  },
                ]
              : []),
          ]}
        />
      )}
    </div>
  );
}

export { SignPdfTool } from "./SignPdf";
export { WatermarkTool } from "./Watermark";

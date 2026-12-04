/* The Sign PDF tool: draw, type or upload a signature, place it on the
 * page (with rotation) and optionally stamp a date. Shared code lives in
 * ./editShared. */

import { CalendarDays, ChevronLeft, ChevronRight, Lock, Plus, Signature, Trash2, UserRound, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { baseName, dataUrlToBytes, degrees, embedFonts, formatBytes, getPageDimensions, openPdfJs, openPdfLib, renderPdfPage, rgb, safePdfText, sanitizeName } from "@/lib/pdf";
import { type RenderedPage } from "@/lib/pdf";
import { useInitialFiles, usePdfFile } from "@/lib/usePdf";
import { SAMPLE } from "@/lib/sample";
import { useToolPreferences, readPreferences, writePreferences } from "@/lib/prefs";
import { describeJobTime, useJob } from "@/lib/job";
import { useDownloadShortcut, usePrimaryShortcut } from "@/lib/hotkeys";
import { downloadOutput } from "@/lib/output";
import { Alert, Button, Field, FileDrop, FileRow, Progress, Select, Switch, inputClass } from "@/components/ui";
import { DownloadPanel } from "@/components/toolParts";
import { AdvancedOptions, OptionsGrid } from "@/components/AdvancedOptions";
import { cn } from "@/utils/cn";
import {
  ImageData,
  textStamp,
  SignSource,
  SavedSignature,
  SignatureStudio,
  uid,
  clamp,
} from "./editShared";

/* ------------------------------------------------------------------ *
 * SIGN PDF
 * ------------------------------------------------------------------ */
interface SigPlacement {
  id: string;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  dataUrl: string;
  aspect: number;
  /** Degrees, clockwise on screen. */
  rotation: number;
}

interface SignResult {
  bytes: Uint8Array;
  name: string;
  pages: number;
  count: number;
  pagesSigned: number;
  locked: boolean;
}

const SAVED_SCOPE = "tool.sign.saved";
const MAX_SAVED_SIGNATURES = 6;

function readSavedSignatures(): SavedSignature[] {
  const stored = readPreferences<{ items: SavedSignature[] }>(SAVED_SCOPE, { items: [] });
  if (!Array.isArray(stored.items)) return [];
  return stored.items
    .filter((item): item is SavedSignature => Boolean(item) && typeof item.dataUrl === "string" && typeof item.id === "string")
    .slice(0, MAX_SAVED_SIGNATURES);
}

function writeSavedSignatures(items: SavedSignature[]): void {
  writePreferences(SAVED_SCOPE, { items: items.slice(0, MAX_SAVED_SIGNATURES) });
}

const todayValue = () => {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
};

type DateFormat = "iso" | "dmy" | "mdy" | "long";
const formatDateLabel = (value: string, format: DateFormat = "long"): string => {
  const parsed = new Date(`${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return value;
  const day = String(parsed.getDate()).padStart(2, "0");
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  if (format === "iso") return `${parsed.getFullYear()}-${month}-${day}`;
  if (format === "dmy") return `${day}/${month}/${parsed.getFullYear()}`;
  if (format === "mdy") return `${month}/${day}/${parsed.getFullYear()}`;
  return parsed.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
};

export function SignPdfTool() {
  const initial = useInitialFiles();
  const pdf = usePdfFile(initial);
  const prefs = useToolPreferences("sign", {
    rememberSignatures: true,
    lockAfterSigning: false,
    showBlock: false,
    showDate: false,
    dateFormat: "long" as DateFormat,
    initials: "",
  });
  const [pageIndex, setPageIndex] = useState(0);
  const [dims, setDims] = useState<{ width: number; height: number }[]>([]);
  const [preview, setPreview] = useState<RenderedPage | null>(null);
  const [signature, setSignature] = useState<{ dataUrl: string; aspect: number } | null>(null);
  const [studioOpen, setStudioOpen] = useState(false);
  const [placements, setPlacements] = useState<SigPlacement[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sessionSignatures, setSessionSignatures] = useState<SavedSignature[]>([]);
  const [savedSignatures, setSavedSignatures] = useState<SavedSignature[]>(() => readSavedSignatures());
  const [signerName, setSignerName] = useState("");
  const [initialsOpen, setInitialsOpen] = useState(false);
  const [initialsDraft, setInitialsDraft] = useState("");
  const [reason, setReason] = useState("");
  const [location, setLocation] = useState("");
  const [dateValue, setDateValue] = useState(todayValue);
  const [locked, setLocked] = useState(false);
  const [displayWidth, setDisplayWidth] = useState(720);
  const [error, setError] = useState("");
  const job = useJob<SignResult>();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: string; startX: number; startY: number; orig: SigPlacement } | null>(null);

  const currentDims = dims[pageIndex] ?? { width: 612, height: 792 };
  const pageW = currentDims.width;
  const pageH = currentDims.height;
  const scale = displayWidth / pageW;
  const pagePlacements = placements.filter((p) => p.page === pageIndex);
  const selected = placements.find((p) => p.id === selectedId) ?? null;
  const result = job.result;
  const library = useMemo(() => {
    const seen = new Set<string>();
    return [...sessionSignatures, ...savedSignatures].filter((entry) => {
      if (seen.has(entry.dataUrl)) return false;
      seen.add(entry.dataUrl);
      return true;
    });
  }, [sessionSignatures, savedSignatures]);

  useEffect(() => {
    if (!pdf.bytes) {
      setDims([]);
      return;
    }
    const bytes = pdf.bytes;
    getPageDimensions(bytes).then(setDims).catch(() => undefined);
  }, [pdf.bytes]);

  useEffect(() => {
    if (!pdf.bytes) return;
    let alive = true;
    const bytes = pdf.bytes;
    (async () => {
      const doc = await openPdfJs(bytes);
      const rendered = await renderPdfPage(doc, pageIndex + 1, { targetWidth: 1000, type: "image/jpeg", quality: 0.9, rotation: 0 });
      await doc.destroy();
      if (alive) setPreview(rendered);
    })().catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [pdf.bytes, pageIndex]);

  useEffect(() => {
    const node = surfaceRef.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => setDisplayWidth(entries[0].contentRect.width));
    observer.observe(node);
    setDisplayWidth(node.getBoundingClientRect().width);
    return () => observer.disconnect();
  }, [preview, pdf.bytes]);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      const node = surfaceRef.current;
      if (!drag || !node || locked) return;
      const rect = node.getBoundingClientRect();
      const dx = ((e.clientX - drag.startX) / rect.width) * pageW;
      const dy = ((e.clientY - drag.startY) / rect.height) * pageH;
      setPlacements((items) =>
        items.map((p) => (p.id === drag.id ? { ...p, x: clamp(drag.orig.x + dx, 0, pageW - p.w), y: clamp(drag.orig.y + dy, 0, pageH - p.h) } : p)),
      );
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [pageW, pageH, locked]);

  const place = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!signature || !surfaceRef.current || locked) return;
    const rect = surfaceRef.current.getBoundingClientRect();
    const cx = ((e.clientX - rect.left) / rect.width) * pageW;
    const cy = ((e.clientY - rect.top) / rect.height) * pageH;
    const w = 190;
    const h = w / signature.aspect;
    const next: SigPlacement = {
      id: uid(),
      page: pageIndex,
      x: clamp(cx - w / 2, 0, Math.max(0, pageW - w)),
      y: clamp(cy - h / 2, 0, Math.max(0, pageH - h)),
      w,
      h,
      dataUrl: signature.dataUrl,
      aspect: signature.aspect,
      rotation: 0,
    };
    setPlacements((p) => [...p, next]);
    setSelectedId(next.id);
    job.reset();
  };

  const toggleLock = (next: boolean) => {
    setLocked(next);
    if (next) setSelectedId(null);
  };

  const addSignatureToLibrary = (dataUrl: string, aspect: number, label?: string) => {
    const entry: SavedSignature = { id: uid(), label: label?.trim() || "Signature", dataUrl, aspect };
    setSessionSignatures((prev) => [entry, ...prev.filter((item) => item.dataUrl !== dataUrl)].slice(0, MAX_SAVED_SIGNATURES));
    if (prefs.value.rememberSignatures) {
      setSavedSignatures((prev) => {
        const next = [entry, ...prev.filter((item) => item.dataUrl !== dataUrl)].slice(0, MAX_SAVED_SIGNATURES);
        writeSavedSignatures(next);
        return next;
      });
    }
  };

  const applySignature = (dataUrl: string, aspect: number, label?: string, kind?: SignSource) => {
    setSignature({ dataUrl, aspect });
    setStudioOpen(false);
    addSignatureToLibrary(dataUrl, aspect, label);
    // A typed signature is the signer's name, so reuse it in the block.
    if (kind === "typed" && label && !signerName.trim()) setSignerName(label);
  };

  const forgetSignature = (id: string) => {
    setSessionSignatures((prev) => prev.filter((entry) => entry.id !== id));
    setSavedSignatures((prev) => {
      const next = prev.filter((entry) => entry.id !== id);
      writeSavedSignatures(next);
      return next;
    });
  };

  const addStamp = (image: ImageData, label: string) => {
    applySignature(image.dataUrl, image.width / image.height, label, "drawn");
    const aspect = image.width / image.height;
    const width = Math.min(pageW * 0.5, 84 * aspect);
    const height = width / Math.max(0.2, aspect);
    const id = uid();
    setPlacements((current) => [
      ...current,
      { id, page: pageIndex, x: (pageW - width) / 2, y: (pageH - height) / 2, w: width, h: height, dataUrl: image.dataUrl, aspect, rotation: 0 },
    ]);
    setSelectedId(id);
    setStudioOpen(false);
  };

  const save = async () => {
    const source = pdf.bytes;
    const file = pdf.file;
    if (!source || !file) return;
    if (!placements.length) {
      setError("Place your signature on the document first.");
      return;
    }
    setError("");
    await job.run(async ({ report, step, throwIfCancelled }) => {
      const doc = await openPdfLib(source);
      const fonts = await embedFonts(doc);
      const allPages = doc.getPages();
      const cache = new Map<string, Awaited<ReturnType<typeof doc.embedPng>>>();
      const dateLabel = prefs.value.showDate || prefs.value.showBlock ? formatDateLabel(dateValue, prefs.value.dateFormat) : "";
      const blockLines: string[] = [];
      if (prefs.value.showBlock) {
        if (signerName.trim()) blockLines.push(safePdfText(signerName.trim()));
        if (dateLabel) blockLines.push(safePdfText(dateLabel));
        if (reason.trim()) blockLines.push(safePdfText(`Reason: ${reason.trim()}`));
        if (location.trim()) blockLines.push(safePdfText(`Location: ${location.trim()}`));
        blockLines.push("Signed electronically with Paperly");
      }
      for (let index = 0; index < placements.length; index++) {
        throwIfCancelled();
        const p = placements[index];
        const page = allPages[p.page];
        if (page) {
          let image = cache.get(p.dataUrl);
          if (!image) {
            image = await doc.embedPng(dataUrlToBytes(p.dataUrl));
            cache.set(p.dataUrl, image);
          }
          const pageHeight = page.getHeight();
          const radians = (p.rotation * Math.PI) / 180;
          const centerX = p.x + p.w / 2;
          const centerY = pageHeight - p.y - p.h / 2;
          const drawX = centerX - (p.w / 2) * Math.cos(radians) + (p.h / 2) * Math.sin(radians);
          const drawY = centerY - (p.w / 2) * Math.sin(radians) - (p.h / 2) * Math.cos(radians);
          page.drawImage(image, {
            x: drawX,
            y: drawY,
            width: p.w,
            height: p.h,
            ...(p.rotation ? { rotate: degrees(p.rotation) } : {}),
          });
          if (prefs.value.showDate && dateLabel && !prefs.value.showBlock) {
            page.drawText(safePdfText(dateLabel), {
              x: p.x,
              y: pageHeight - p.y - p.h - 12,
              size: 8.5,
              font: fonts.regular,
              color: rgb(0.35, 0.42, 0.38),
            });
          }
          if (blockLines.length) {
            let cursor = pageHeight - p.y - p.h - 12;
            for (const line of blockLines) {
              page.drawText(line, {
                x: p.x,
                y: cursor,
                size: 7.5,
                font: fonts.regular,
                color: rgb(0.35, 0.42, 0.38),
              });
              cursor -= 9.5;
            }
          }
        }
        step(index + 1, placements.length, "Applying your signature…");
      }
      throwIfCancelled();
      report(96, "Saving the signed document…");
      const bytes = await doc.save();
      return {
        bytes,
        name: `${sanitizeName(baseName(file.name))}-signed.pdf`,
        pages: doc.getPageCount(),
        count: placements.length,
        pagesSigned: new Set(placements.map((p) => p.page)).size,
        locked: prefs.value.lockAfterSigning,
      };
    });
  };

  const download = () => {
    if (result) downloadOutput(result.bytes, result.name);
  };

  usePrimaryShortcut(() => void save(), Boolean(pdf.bytes) && placements.length > 0 && !job.busy && !locked);
  useDownloadShortcut(download, Boolean(result));

  useEffect(() => {
    if (job.succeeded && result?.locked) setLocked(true);
  }, [job.succeeded, result]);

  if (!pdf.file) {
    return (
      <div className="space-y-4">
        <FileDrop accept="application/pdf,.pdf" acceptLabel="A PDF to sign" onFiles={(f) => pdf.setFile(f[0])} sample={SAMPLE.pdf} />
        <div className="grid gap-3 sm:grid-cols-3">
          {[
            { title: "Draw, type or upload", body: "Create a signature with a trackpad, finger, your name or an image." },
            { title: "Place precisely", body: "Click any page, then drag and rotate each placement into position." },
            { title: "Never uploaded", body: "Your signature and document stay in this browser tab." },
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
      {studioOpen && (
        <SignatureStudio
          onClose={() => setStudioOpen(false)}
          onUse={applySignature}
          saved={library}
          onPick={(entry) => {
            setSignature({ dataUrl: entry.dataUrl, aspect: entry.aspect });
            setStudioOpen(false);
          }}
          onForget={forgetSignature}
        />
      )}
      <FileRow file={pdf.file} onRemove={pdf.clear} size={`${pdf.pageCount} pages · ${formatBytes(pdf.file.size)}`} />

      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-bone-deep/40 p-2">
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" disabled={pageIndex === 0} onClick={() => { setPageIndex((i) => i - 1); setSelectedId(null); }} title="Previous page" aria-label="Previous page">
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="min-w-[70px] text-center text-[11.5px] font-medium tabular-nums text-ink/70">
                Page {pageIndex + 1} / {pdf.pageCount}
              </span>
              <Button
                variant="ghost"
                size="sm"
                disabled={pageIndex >= pdf.pageCount - 1}
                onClick={() => { setPageIndex((i) => i + 1); setSelectedId(null); }}
                title="Next page"
                aria-label="Next page"
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
            <p className="text-[11.5px] text-muted">
              {locked ? "Locked — the document has been signed and flattened." : signature ? "Click a page to place your signature." : "Create a signature to begin."}
            </p>
          </div>

          {locked && (
            <Alert tone="success" title="Signed and locked">
              This document was flattened with your signature and the editor is locked so nothing can be moved afterwards.
              <button type="button" onClick={() => toggleLock(false)} className="ml-1 font-semibold underline">
                Unlock to edit
              </button>
            </Alert>
          )}

          <div className="rounded-xl border border-line bg-bone-deep/50 p-3 sm:p-5">
            <div className="mx-auto w-full max-w-[760px]">
              <div
                ref={surfaceRef}
                onPointerDown={place}
                className={cn("relative w-full overflow-hidden rounded-sm bg-white pdf-page-shadow", signature && !locked && "cursor-copy")}
                style={{ aspectRatio: `${pageW} / ${pageH}` }}
              >
                {preview ? (
                  <img src={preview.dataUrl} alt={`Page ${pageIndex + 1}`} className="pointer-events-none absolute inset-0 h-full w-full object-fill" loading="lazy" decoding="async" />
                ) : (
                  <div className="absolute inset-0 flex items-center justify-center text-[12px] text-ink/70">Rendering page…</div>
                )}
                {pagePlacements.map((p) => (
                  <div
                    key={p.id}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      if (locked) return;
                      setSelectedId(p.id);
                      dragRef.current = { id: p.id, startX: e.clientX, startY: e.clientY, orig: { ...p } };
                    }}
                    className={cn("absolute", locked ? "cursor-default" : "cursor-move", selectedId === p.id && !locked && "ring-2 ring-clay")}
                    style={{
                      left: p.x * scale,
                      top: p.y * scale,
                      width: p.w * scale,
                      height: p.h * scale,
                      transform: p.rotation ? `rotate(${-p.rotation}deg)` : undefined,
                    }}
                  >
                    <img src={p.dataUrl} alt="Placed signature" className="pointer-events-none h-full w-full object-contain" loading="lazy" decoding="async" />
                    {selectedId === p.id && !locked && (
                      <button
                        type="button"
                        aria-label="Remove signature"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => {
                          setPlacements((items) => items.filter((item) => item.id !== p.id));
                          setSelectedId(null);
                          job.reset();
                        }}
                        className="absolute -right-2 -top-2 flex h-5 w-5 items-center justify-center rounded-full bg-ink text-paper"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void save()} loading={job.busy} disabled={locked}>
              <Signature className="h-4 w-4" /> Save signed PDF
            </Button>
            {job.busy && (
              <Button variant="ghost" size="sm" onClick={job.cancel}>
                Cancel
              </Button>
            )}
            <Button variant="outline" onClick={() => setStudioOpen(true)}>
              <Plus className="h-3.5 w-3.5" /> New signature
            </Button>
            <span className="text-[11.5px] text-muted">
              {placements.length} signature{placements.length === 1 ? "" : "s"} placed on {new Set(placements.map((p) => p.page)).size || 0} page
              {new Set(placements.map((p) => p.page)).size === 1 ? "" : "s"}
            </span>
          </div>
          {job.busy && <Progress value={job.percent ?? undefined} label={job.label} detail={describeJobTime(job)} etaMs={job.etaMs} />}
          {job.status === "cancelled" && (
            <Alert tone="info">Cancelled — nothing was downloaded. Your placements are still here.</Alert>
          )}
          {error && <Alert tone="error">{error}</Alert>}
          {job.failed && <Alert tone="error">{job.error}</Alert>}

          <AdvancedOptions scope="sign" badge="5 controls" description="Signature block, date and locking" onReset={prefs.reset}>
            <div className="space-y-4">
              <Switch
                checked={prefs.value.showDate}
                onChange={(v) => prefs.set("showDate", v)}
                label="Add a date under each signature"
                description="Uses the date field below."
              />
              <Field label="Date on the document">
                <input type="date" value={dateValue} onChange={(e) => setDateValue(e.target.value)} className={inputClass} />
              </Field>
              <Field label="Date format" hint={`Preview: ${formatDateLabel(dateValue, prefs.value.dateFormat)}`}>
                <Select value={prefs.value.dateFormat} onChange={(event) => prefs.set("dateFormat", event.target.value as DateFormat)}>
                  <option value="iso">YYYY-MM-DD</option>
                  <option value="dmy">DD/MM/YYYY</option>
                  <option value="mdy">MM/DD/YYYY</option>
                  <option value="long">DD Month YYYY</option>
                </Select>
              </Field>
              <Switch
                checked={prefs.value.showBlock}
                onChange={(v) => prefs.set("showBlock", v)}
                label="Add a signature block"
                description="Name, date, reason and location printed beneath each signature."
              />
              {prefs.value.showBlock && (
                <OptionsGrid>
                  <Field label="Reason">
                    <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Approved for payment" className={inputClass} maxLength={90} />
                  </Field>
                  <Field label="Location">
                    <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="e.g. London, UK" className={inputClass} maxLength={70} />
                  </Field>
                </OptionsGrid>
              )}
              <Switch
                checked={prefs.value.lockAfterSigning}
                onChange={(v) => prefs.set("lockAfterSigning", v)}
                label="Lock after signing"
                description="Flattens the signature and freezes the editor once the file is saved."
              />
              <Switch
                checked={prefs.value.rememberSignatures}
                onChange={(v) => prefs.set("rememberSignatures", v)}
                label="Remember signatures on this device"
                description="Stores the signature image in this browser only. Turn off and forget them at any time."
              />
              {savedSignatures.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSavedSignatures([]);
                    writeSavedSignatures([]);
                  }}
                >
                  Forget {savedSignatures.length} saved signature{savedSignatures.length === 1 ? "" : "s"}
                </Button>
              )}
            </div>
          </AdvancedOptions>
        </div>

        <aside className="space-y-3">
          <div className="rounded-xl border border-line bg-paper p-3.5">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.09em] text-ink/75">Your signature</p>
            {signature ? (
              <div className="space-y-3">
                <div className="flex h-[86px] items-center justify-center rounded-lg border border-line bg-bone-deep/30 p-2">
                  <img src={signature.dataUrl} alt="Your signature" className="max-h-full max-w-full object-contain" loading="lazy" decoding="async" />
                </div>
                <Button variant="outline" size="sm" className="w-full" onClick={() => setStudioOpen(true)}>
                  Replace signature
                </Button>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-[12px] leading-relaxed text-muted">Draw, type or upload a signature. It stays on your device.</p>
                <Button size="sm" className="w-full" onClick={() => setStudioOpen(true)}>
                  <Signature className="h-3.5 w-3.5" /> Create signature
                </Button>
              </div>
            )}
            {library.length > 0 && (
              <ul className="mt-3 flex flex-wrap gap-1.5">
                {library.map((entry) => (
                  <li key={entry.id}>
                    <button
                      type="button"
                      onClick={() => setSignature({ dataUrl: entry.dataUrl, aspect: entry.aspect })}
                      aria-pressed={signature?.dataUrl === entry.dataUrl}
                      title={entry.label}
                      className={cn(
                        "flex h-9 items-center rounded-md border px-1.5",
                        signature?.dataUrl === entry.dataUrl ? "border-forest bg-lime/30" : "border-line bg-paper hover:border-forest/40",
                      )}
                    >
                      <img src={entry.dataUrl} alt={entry.label} className="h-6 max-w-[84px] object-contain" loading="lazy" decoding="async" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-line bg-paper p-3.5">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.09em] text-ink/75">Quick stamps</p>
            <div className="space-y-2">
              <Field label="Signer name" hint="Used for the initials stamp and the signature block.">
                <input value={signerName} onChange={(e) => setSignerName(e.target.value)} placeholder="Your full name" className={inputClass} maxLength={80} />
              </Field>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-1"
                  disabled={!formatDateLabel(dateValue, prefs.value.dateFormat)}
                  onClick={() => addStamp(textStamp(formatDateLabel(dateValue, prefs.value.dateFormat), { italic: false, size: 96 }), "Date stamp")}
                >
                  <CalendarDays className="h-3.5 w-3.5" /> Date stamp
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-1"
                  onClick={() => {
                    const derived = signerName
                      .trim()
                      .split(/\s+/)
                      .map((part) => part[0] ?? "")
                      .join("")
                      .slice(0, 3)
                      .toUpperCase();
                    const value = (initialsDraft || prefs.value.initials || derived).trim().slice(0, 3).toUpperCase();
                    if (!value) {
                      setInitialsOpen(true);
                      return;
                    }
                    prefs.set("initials", value);
                    addStamp(textStamp(value, { italic: true, size: 150 }), "Initials");
                  }}
                  title="Create or reuse an initials stamp"
                >
                  <UserRound className="h-3.5 w-3.5" /> Initials
                </Button>
              </div>
              {initialsOpen && (
                <div className="mt-2 flex items-end gap-2 rounded-xl border border-line bg-bone-deep/30 p-2.5">
                  <label className="min-w-0 flex-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink/70">
                    Your initials
                    <input
                      autoFocus
                      value={initialsDraft}
                      onChange={(event) => setInitialsDraft(event.target.value.toUpperCase().slice(0, 3))}
                      maxLength={3}
                      placeholder="e.g. AM"
                      className={cn(inputClass, "mt-1 h-10 uppercase")}
                    />
                  </label>
                  <Button
                    size="sm"
                    disabled={!initialsDraft.trim()}
                    onClick={() => {
                      const value = initialsDraft.trim().slice(0, 3).toUpperCase();
                      prefs.set("initials", value);
                      addStamp(textStamp(value, { italic: true, size: 150 }), "Initials");
                      setInitialsOpen(false);
                      setInitialsDraft("");
                    }}
                  >
                    Use initials
                  </Button>
                </div>
              )}
            </div>
          </div>

          {selected && !locked && (
            <div className="rounded-xl border border-line bg-paper p-3.5">
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.09em] text-ink/75">Selected signature</p>
              <div className="space-y-3">
                <Field label={`Width · ${Math.round(selected.w)}pt`}>
                  <input
                    type="range"
                    min={50}
                    max={400}
                    value={Math.round(selected.w)}
                    onChange={(e) => {
                      const width = Number(e.target.value);
                      setPlacements((items) =>
                        items.map((item) => (item.id === selected.id ? { ...item, w: width, h: width / Math.max(0.2, item.aspect) } : item)),
                      );
                    }}
                    className="w-full accent-[#1c4c3b]"
                  />
                </Field>
                <Field label={`Rotation · ${Math.round(selected.rotation)}°`}>
                  <input
                    type="range"
                    min={-45}
                    max={45}
                    step={1}
                    value={selected.rotation}
                    onChange={(e) => {
                      const rotation = Number(e.target.value);
                      setPlacements((items) => items.map((item) => (item.id === selected.id ? { ...item, rotation } : item)));
                    }}
                    className="w-full accent-[#1c4c3b]"
                  />
                </Field>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    onClick={() => {
                      const pageNumbers = Array.from({ length: pdf.pageCount }, (_, index) => index);
                      setPlacements((items) => {
                        const existing = new Set(items.filter((item) => item.dataUrl === selected.dataUrl).map((item) => item.page));
                        const additions = pageNumbers
                          .filter((page) => !existing.has(page))
                          .map((page) => ({ ...selected, id: uid(), page }));
                        return [...items, ...additions];
                      });
                    }}
                    title="Place the same signature on every page that has none"
                  >
                    All pages
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setPlacements((items) => items.filter((item) => item.id !== selected.id));
                      setSelectedId(null);
                      job.reset();
                    }}
                    aria-label="Remove selected signature"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            </div>
          )}

          <div className="rounded-xl border border-line bg-bone-deep/30 p-3 text-[11px] leading-relaxed text-muted">
            <p className="flex items-center gap-1.5 font-semibold text-ink/70">
              <Lock className="h-3.5 w-3.5 text-forest" /> About e-signatures
            </p>
            <p className="mt-1">
              This adds a visual signature. It isn’t a certificate-backed digital signature. For contracts that require identity verification, use a
              dedicated e-signature service.
            </p>
          </div>
        </aside>
      </div>

      {result && (
        <DownloadPanel
          bytes={result.bytes}
          title="Document signed"
          filename={result.name}
          size={result.bytes.byteLength}
          pages={result.pages}
          originalSize={pdf.file?.size}
          onDownload={download}
          description={`${result.count} signature${result.count === 1 ? "" : "s"} on ${result.pagesSigned} page${result.pagesSigned === 1 ? "" : "s"} · visual signature only · original file untouched`}
          facts={[
            { label: "Signatures", value: String(result.count) },
            { label: "Flattened", value: result.locked ? "Locked" : "Yes" },
          ]}
        />
      )}
    </div>
  );
}

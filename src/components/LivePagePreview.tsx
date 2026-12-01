import { ChevronLeft, ChevronRight, Eye, EyeOff, Loader2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { openPdfJs, renderPdfPage, type RenderedPage } from "@/lib/pdf";
import { cn } from "@/utils/cn";

export interface PreviewContext {
  pageWidth: number;
  pageHeight: number;
  /** CSS pixels per PDF point. */
  scale: number;
}

/**
 * Shared live page preview. Rendering is async and superseded requests are
 * discarded; option changes update the HTML overlay instantly without another
 * PDF.js render. On phones it starts collapsed to keep the workspace clear.
 */
export function LivePagePreview({
  bytes,
  page = 1,
  pageCount,
  onPageChange,
  rotation = 0,
  label,
  children,
  className,
  aside,
}: {
  bytes: ArrayBuffer | null;
  page?: number;
  pageCount?: number;
  onPageChange?: (page: number) => void;
  rotation?: number;
  label: string;
  children?: (ctx: PreviewContext) => ReactNode;
  className?: string;
  aside?: ReactNode;
}) {
  const [open, setOpen] = useState(() => (typeof window === "undefined" ? true : window.innerWidth >= 640));
  const [rendered, setRendered] = useState<RenderedPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [targetWidth, setTargetWidth] = useState(360);
  const cache = useRef(new Map<string, RenderedPage>());
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      const node = containerRef.current;
      if (node) setTargetWidth(Math.max(280, Math.min(460, node.clientWidth || 360)));
    }, 50);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!bytes || !open) return;
    const key = `${page}:${rotation}:${Math.round(targetWidth)}`;
    const cached = cache.current.get(key);
    if (cached) {
      setRendered(cached);
      setError("");
      return;
    }
    let alive = true;
    setBusy(true);
    setError("");
    const timer = window.setTimeout(() => {
      (async () => {
        const doc = await openPdfJs(bytes);
        try {
          const next = await renderPdfPage(doc, page, { targetWidth: targetWidth * Math.min(2, window.devicePixelRatio || 1), type: "image/jpeg", quality: 0.86, rotation });
          if (!alive) return;
          cache.current.set(key, next);
          setRendered(next);
        } finally {
          await doc.destroy().catch(() => undefined);
        }
      })()
        .catch(() => alive && setError("Preview couldn’t render this page."))
        .finally(() => alive && setBusy(false));
    }, 150);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [bytes, page, rotation, targetWidth, open]);

  const pageW = rendered?.pageWidth ?? 612;
  const pageH = rendered?.pageHeight ?? 792;
  const scale = rendered && containerRef.current ? containerRef.current.clientWidth / pageW : 1;

  return (
    <section className={cn("rounded-xl border border-line bg-bone-deep/25", className)} aria-label="Live preview">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink/70">
          <Eye className="h-3.5 w-3.5 text-forest" /> Live preview
        </p>
        <div className="flex items-center gap-1">
          {pageCount && pageCount > 1 && onPageChange && (
            <>
              <button type="button" aria-label="Previous preview page" disabled={page <= 1} onClick={() => onPageChange(Math.max(1, page - 1))} className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-paper disabled:opacity-35">
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="min-w-12 text-center font-mono text-[10.5px] text-ink/70">
                {page}/{pageCount}
              </span>
              <button type="button" aria-label="Next preview page" disabled={page >= pageCount} onClick={() => onPageChange(Math.min(pageCount, page + 1))} className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-paper disabled:opacity-35">
                <ChevronRight className="h-4 w-4" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            className="flex min-h-9 items-center gap-1 rounded-lg border border-line bg-paper px-2 text-[11px] font-medium text-ink/70 sm:hidden"
          >
            {open ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            {open ? "Hide" : "Show preview"}
          </button>
        </div>
      </div>
      {open && (
        <div className="px-3 pb-3">
          {aside}
          <div
            ref={containerRef}
            role="img"
            aria-label={label}
            className="relative mx-auto overflow-hidden rounded-lg border border-line bg-white pdf-page-shadow"
            style={{ aspectRatio: rendered ? `${pageW} / ${pageH}` : "3 / 4", maxWidth: 360 }}
          >
            {rendered ? (
              <img
                src={rendered.dataUrl}
                alt=""
                className="pointer-events-none absolute inset-0 h-full w-full object-fill"
                loading="lazy"
                decoding="async"
              />
            ) : (
              <div className="absolute inset-0 flex items-center justify-center text-[11px] text-ink/60">
                {busy ? "Rendering preview…" : error || "Preview unavailable"}
              </div>
            )}
            {rendered && children?.({ pageWidth: pageW, pageHeight: pageH, scale })}
            {busy && (
              <span className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-ink/75 px-2 py-1 text-[9.5px] font-medium text-paper">
                <Loader2 className="h-3 w-3 animate-spin" /> updating
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

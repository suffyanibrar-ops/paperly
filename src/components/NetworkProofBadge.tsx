import { ShieldCheck, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getNetworkProof, subscribeNetworkProof, type NetworkProofSnapshot } from "@/lib/netproof";
import { cn } from "@/utils/cn";

/**
 * Verifiable local-mode badge. It reports resource requests observed by the
 * browser, separating same-origin app assets from anything external. No
 * request URLs are sent anywhere; the panel is rendered from Performance API
 * entries already present in the tab.
 */
export function NetworkProofBadge({ className }: { className?: string }) {
  const [snapshot, setSnapshot] = useState<NetworkProofSnapshot>(() => getNetworkProof());
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const update = () => setSnapshot(getNetworkProof());
    const unsubscribe = subscribeNetworkProof(update);
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      unsubscribe();
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  const external = snapshot.externalSinceJob;
  const label = `Local mode · ${snapshot.total} request${snapshot.total === 1 ? "" : "s"} · 0 file bytes`;

  return (
    <span ref={rootRef} className={cn("relative inline-flex", className)}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`${label}. Open network proof.`}
        className={cn(
          "flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11.5px] font-semibold transition-colors",
          external > 0
            ? "border-clay/35 bg-clay/10 text-clay-ink"
            : "border-forest/15 bg-lime/25 text-forest hover:border-forest/30",
        )}
      >
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
        <span className="hidden sm:inline">{label}</span>
        <span className="sm:hidden">{external > 0 ? "Check network" : "Local · 0 KB"}</span>
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Network request proof"
          className="absolute right-0 top-[calc(100%+0.5rem)] z-[80] w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-line bg-paper p-3 text-left shadow-lift"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[12px] font-semibold">Network proof</p>
              <p className="mt-0.5 text-[10.5px] leading-snug text-muted">
                Requests observed by this browser tab. Document bytes are never included.
              </p>
            </div>
            <button type="button" aria-label="Close network proof" onClick={() => setOpen(false)} className="rounded p-1 text-ink/60 hover:bg-ink/5">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            <span className="rounded-lg bg-bone-deep/50 px-2 py-1.5 text-[10.5px] text-ink/70">
              Since job: <strong className="font-mono text-ink">{snapshot.sinceJob}</strong>
            </span>
            <span className={cn("rounded-lg px-2 py-1.5 text-[10.5px]", external ? "bg-clay/10 text-clay-ink" : "bg-lime/20 text-forest")}>
              External: <strong className="font-mono">{external}</strong>
            </span>
          </div>
          <div className="scrollbar-thin mt-2 max-h-56 space-y-1 overflow-y-auto">
            {snapshot.requests.length === 0 ? (
              <p className="rounded-lg border border-line bg-bone/50 px-2 py-3 text-center text-[10.5px] text-muted">No resource requests observed yet.</p>
            ) : (
              snapshot.requests.map((request) => (
                <div
                  key={`${request.url}-${request.startTime}`}
                  className={cn(
                    "rounded-lg border px-2 py-1.5",
                    request.sameOrigin ? "border-line bg-bone/40" : "border-clay/30 bg-clay/10",
                  )}
                >
                  <p className={cn("truncate font-mono text-[9.5px]", request.sameOrigin ? "text-ink/70" : "text-clay-ink")} title={request.url}>
                    {request.url}
                  </p>
                  <p className="mt-0.5 text-[9px] uppercase tracking-[0.06em] text-muted">
                    {request.sameOrigin ? "same-origin asset" : "external request"}
                  </p>
                </div>
              ))
            )}
          </div>
          <a href="/privacy#verify-zero-uploads" className="mt-2 inline-flex text-[10.5px] font-semibold text-forest hover:underline">
            Test it yourself
          </a>
        </div>
      )}
    </span>
  );
}

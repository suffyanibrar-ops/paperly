import { History, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { navigate, stashFiles } from "@/lib/router";
import { toolPath } from "@/lib/slugs";
import { clearSession, type RestoredSession } from "@/lib/session";

/**
 * Shows a recoverable OPFS working session for this tool. Restoring remounts
 * the tool with the saved files; nothing leaves the browser.
 */
export function SessionRestoreBanner({ toolId, toolName }: { toolId: string; toolName: string }) {
  const [session, setSession] = useState<RestoredSession | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    // Lazy import keeps OPFS code out of the initial shell path.
    void import("@/lib/session")
      .then((module) => module.loadSession(toolId))
      .then((value) => alive && setSession(value))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [toolId]);

  if (!session) return null;
  const total = session.files.reduce((sum, file) => sum + file.size, 0);
  const first = session.files[0];
  const label =
    session.files.length === 1
      ? `${first.name} · ${(total / 1024 / 1024).toFixed(1)} MB`
      : `${session.files.length} files · ${(total / 1024 / 1024).toFixed(1)} MB`;

  const restore = async () => {
    if (busy) return;
    setBusy(true);
    await clearSession(toolId);
    stashFiles(session.files, toolId);
    navigate("/tools");
    window.setTimeout(() => navigate(toolPath(toolId)), 220);
  };

  const discard = async () => {
    setBusy(true);
    await clearSession(toolId);
    setSession(null);
  };

  return (
    <div className="mb-4 flex flex-col gap-2 rounded-xl border border-forest/20 bg-lime/20 px-3.5 py-2.5 text-[11.5px] text-forest sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-start gap-2">
        <History className="mt-0.5 h-4 w-4 shrink-0" />
        <p className="min-w-0 leading-relaxed">
          <strong className="font-semibold">Restore your last {toolName} session?</strong>{" "}
          <span className="text-forest/80">{label} · kept on this device</span>
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => void restore()}
          disabled={busy}
          className="min-h-9 rounded-lg bg-forest px-3 text-[11.5px] font-semibold text-paper disabled:opacity-60"
        >
          Restore
        </button>
        <button type="button" onClick={() => void discard()} disabled={busy} aria-label="Discard kept session" className="flex h-9 w-9 items-center justify-center rounded-lg border border-forest/20 bg-paper text-forest">
          <Trash2 className="h-3.5 w-3.5" />
        </button>
        <button type="button" onClick={() => setSession(null)} aria-label="Dismiss restore banner" className="flex h-9 w-9 items-center justify-center rounded-lg text-forest/70 hover:bg-paper/70">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

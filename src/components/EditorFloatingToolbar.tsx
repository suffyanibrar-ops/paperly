import { BringToFront, Copy, Lock, Minus, Plus, SendToBack, Sparkles, Trash2, Unlock } from "lucide-react";
import type { CSSProperties } from "react";
import { cn } from "@/utils/cn";

/** Compact per-element toolbar shared by the editor canvas. */
export function EditorFloatingToolbar({
  style,
  count,
  type,
  fontSize,
  color,
  autoFit,
  locked,
  onFontSize,
  onColor,
  onAutoFit,
  onLock,
  onDuplicate,
  onDelete,
  onFront,
  onBack,
  onAlign,
  onDistribute,
}: {
  style: CSSProperties;
  count: number;
  type: string;
  fontSize: number;
  color: string;
  autoFit: boolean;
  locked: boolean;
  onFontSize: (size: number) => void;
  onColor: (color: string) => void;
  onAutoFit: () => void;
  onLock: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onFront: () => void;
  onBack: () => void;
  onAlign?: (mode: "left" | "center" | "right") => void;
  onDistribute?: () => void;
}) {
  const isText = type === "text";
  return (
    <div
      role="toolbar"
      aria-label={`Selected ${type} element controls`}
      className="absolute z-30 flex w-[184px] flex-wrap items-center gap-0.5 rounded-lg border border-line bg-paper/95 p-1 shadow-lift backdrop-blur"
      style={style}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {count > 1 && <span className="w-full px-1 text-[9px] font-bold uppercase tracking-[0.08em] text-forest">{count} elements selected</span>}
      {count > 1 && onAlign && (
        <div className="flex w-full gap-0.5 border-b border-line pb-1">
          {(["left", "center", "right"] as const).map((mode) => (
            <button key={mode} type="button" aria-label={`Align ${mode}`} onClick={() => onAlign(mode)} className="flex h-7 flex-1 items-center justify-center rounded text-[9.5px] font-semibold uppercase text-ink/60 hover:bg-bone-deep">
              {mode === "center" ? "C" : mode === "left" ? "L" : "R"}
            </button>
          ))}
          {onDistribute && (
            <button type="button" aria-label="Distribute horizontally" onClick={onDistribute} className="flex h-7 flex-1 items-center justify-center rounded text-[9.5px] font-semibold uppercase text-ink/60 hover:bg-bone-deep">
              D
            </button>
          )}
        </div>
      )}
      {isText && (
        <>
          <button type="button" aria-label="Decrease font size" onClick={() => onFontSize(Math.max(6, fontSize - 1))} className="flex h-8 w-8 items-center justify-center rounded-md text-ink/70 hover:bg-bone-deep">
            <Minus className="h-3.5 w-3.5" />
          </button>
          <span className="min-w-8 text-center font-mono text-[10px] text-ink/70">{Math.round(fontSize)}</span>
          <button type="button" aria-label="Increase font size" onClick={() => onFontSize(Math.min(96, fontSize + 1))} className="flex h-8 w-8 items-center justify-center rounded-md text-ink/70 hover:bg-bone-deep">
            <Plus className="h-3.5 w-3.5" />
          </button>
        </>
      )}
      <input
        type="color"
        value={color}
        onChange={(event) => onColor(event.target.value)}
        aria-label="Element colour"
        title="Colour"
        className="h-8 w-8 cursor-pointer rounded-md border border-line bg-paper p-1"
      />
      {isText && (
        <button
          type="button"
          aria-label="Toggle auto-fit text"
          aria-pressed={autoFit}
          title="Auto-fit text"
          onClick={onAutoFit}
          className={cn("flex h-8 w-8 items-center justify-center rounded-md hover:bg-bone-deep", autoFit ? "text-forest" : "text-ink/60")}
        >
          <Sparkles className="h-3.5 w-3.5" />
        </button>
      )}
      <button type="button" aria-label={locked ? "Unlock element" : "Lock element"} aria-pressed={locked} onClick={onLock} className={cn("flex h-8 w-8 items-center justify-center rounded-md hover:bg-bone-deep", locked ? "text-clay-ink" : "text-ink/60")}>
        {locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
      </button>
      <button type="button" aria-label="Duplicate selection" onClick={onDuplicate} className="flex h-8 w-8 items-center justify-center rounded-md text-ink/70 hover:bg-bone-deep">
        <Copy className="h-3.5 w-3.5" />
      </button>
      <button type="button" aria-label="Bring to front" onClick={onFront} className="flex h-8 w-8 items-center justify-center rounded-md text-ink/70 hover:bg-bone-deep">
        <BringToFront className="h-3.5 w-3.5" />
      </button>
      <button type="button" aria-label="Send to back" onClick={onBack} className="flex h-8 w-8 items-center justify-center rounded-md text-ink/70 hover:bg-bone-deep">
        <SendToBack className="h-3.5 w-3.5" />
      </button>
      <button type="button" aria-label="Delete selection" onClick={onDelete} className="flex h-8 w-8 items-center justify-center rounded-md text-clay-ink hover:bg-clay/10">
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

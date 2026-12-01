import { PDF_FONT_OPTIONS, type PdfFontFamily } from "@/lib/fontPacks";
import { cn } from "@/utils/cn";

/** Grouped Standard / Modern sans / Serif / Mono PDF font selector. */
export function PdfFontSelect({
  value,
  onChange,
  className,
  label = "Font",
}: {
  value: PdfFontFamily;
  onChange: (value: PdfFontFamily) => void;
  className?: string;
  label?: string;
}) {
  const groups = ["Standard", "Modern sans", "Serif", "Mono"] as const;
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value as PdfFontFamily)}
      className={cn("h-11 w-full rounded-xl border border-line bg-paper px-3 text-[14px] text-ink focus:border-forest/50 focus:outline-none", className)}
    >
      {groups.map((group) => (
        <optgroup key={group} label={group}>
          {PDF_FONT_OPTIONS.filter((option) => option.group === group).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

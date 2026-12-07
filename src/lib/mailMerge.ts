/**
 * Mail-merge engine for "Fill forms from data": parse CSV data, match columns
 * to AcroForm fields and fill a form PDF once per row.
 *
 * The pure parts (CSV parsing, field matching, value classification) live
 * here so they can be unit-tested without a browser; the pdf-lib fill runs on
 * the same data structures and is exercised by the unit tests too.
 */
import { PDFCheckBox, PDFDropdown, PDFField, PDFOptionList, PDFRadioGroup, PDFTextField, type PDFDocument } from "@cantoo/pdf-lib";

export interface CsvTable {
  headers: string[];
  /** Each row has exactly `headers.length` cells (padded/truncated while parsing). */
  rows: string[][];
  /** Rows skipped because every cell was empty (trailing blank lines). */
  skippedEmptyRows: number;
  /** Non-fatal structural problems detected while parsing. */
  problems: CsvCellProblem[];
}

const TRUE_VALUES = new Set(["true", "yes", "y", "on", "x", "checked", "1", "✓", "✔"]);
const FALSE_VALUES = new Set(["false", "no", "n", "off", "unchecked", "0", ""]);

export type CsvCellProblem = "unterminated-quote" | "inconsistent-column-count";

/**
 * RFC 4180 CSV parser: quoted fields, escaped quotes, CR/LF/CRLF line breaks
 * and a UTF-8 BOM. Falls back gracefully on the broken files people actually
 * export (missing final newline, stray trailing quotes).
 */
export function parseCsv(text: string, opts: { hasHeaderRow?: boolean } = {}): CsvTable {
  const problems: CsvCellProblem[] = [];
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let cell = "";
  let row: string[] = [];
  let inQuotes = false;

  const endCell = () => {
    row.push(cell);
    cell = "";
  };
  const endRow = () => {
    endCell();
    if (rows.length && row.length !== rows[0].length) {
      // Ragged export: remember it, then normalise to the first row's width.
      problems.push("inconsistent-column-count");
      if (row.length < rows[0].length) row = row.concat(new Array(rows[0].length - row.length).fill(""));
      else row = row.slice(0, rows[0].length);
    }
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (inQuotes) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += char;
      }
    } else if (char === '"' && cell === "") {
      inQuotes = true;
    } else if (char === ",") {
      endCell();
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") i++;
      endRow();
    } else {
      cell += char;
    }
  }
  if (inQuotes) problems.push("unterminated-quote");
  // A final cell/row without a trailing newline still counts.
  if (cell !== "" || row.length > 0) endRow();

  const skippedEmptyRows = rows.reduce((count, candidate) => (candidate.every((c) => c.trim() === "") ? count + 1 : count), 0);
  const meaningful = rows.filter((candidate) => !candidate.every((c) => c.trim() === ""));
  if (!meaningful.length) return { headers: [], rows: [], skippedEmptyRows: 0, problems };
  if (opts.hasHeaderRow === false) {
    return { headers: meaningful[0].map((_, index) => `Column ${index + 1}`), rows: meaningful, skippedEmptyRows: 0, problems };
  }
  const [headers, ...dataRows] = meaningful;
  return { headers: headers.map((h) => h.trim() || "Column"), rows: dataRows, skippedEmptyRows, problems };
}

/** Lowercase, keep letters/digits only — so "Full Name", "full_name" and "full-name" all match. */
export function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\u00c0-\uffff]/g, "");
}

export interface FieldMatch {
  /** AcroForm field name. */
  field: string;
  /** CSV header that supplies the value, or null when unmapped. */
  header: string | null;
  /** How the header was matched. */
  via: "exact" | "normalized" | "none";
}

/**
 * Match CSV columns to form fields: exact name first, then normalized
 * (case/punctuation/space-insensitive). Never ambiguous: a header claimed by
 * an earlier field is not reused for a second field.
 */
export function matchFields(fieldNames: string[], headers: string[]): FieldMatch[] {
  const used = new Set<string>();
  const exact = new Map(headers.map((h) => [h.trim(), h]));
  const normalized = new Map<string, string>();
  for (const header of headers) {
    const key = normalizeHeader(header);
    if (!normalized.has(key)) normalized.set(key, header);
  }
  return fieldNames.map((field) => {
    const trimmed = field.trim();
    if (exact.has(trimmed) && !used.has(exact.get(trimmed)!)) {
      const header = exact.get(trimmed)!;
      used.add(header);
      return { field, header, via: "exact" as const };
    }
    const key = normalizeHeader(trimmed);
    if (key && normalized.has(key) && !used.has(normalized.get(key)!)) {
      const header = normalized.get(key)!;
      used.add(header);
      return { field, header, via: "normalized" as const };
    }
    return { field, header: null, via: "none" as const };
  });
}

/** Interpret a free-text cell for a checkbox/radio field. Empty ⇒ leave untouched. */
export function classifyChoice(value: string): "on" | "off" | "leave" {
  const clean = value.trim().toLowerCase();
  if (TRUE_VALUES.has(clean)) return "on";
  if (FALSE_VALUES.has(clean) || clean === "") return "off";
  return "leave";
}

export interface FillOutcome {
  /** Fields actually written for this row. */
  filled: string[];
  /** Human-readable problems: empty mapped cells in strict mode, failed selects… */
  warnings: string[];
}

/**
 * Fill one AcroForm document from one CSV row. `doc` must be freshly opened
 * (one pdf-lib document per row). Non-data fields (signature, buttons) are
 * skipped. Missing values never throw — they become warnings so one blank
 * cell cannot abort a 500-row run.
 */
export async function fillRow(
  doc: PDFDocument,
  row: Record<string, string>,
  opts: { strict?: boolean; flatten?: boolean } = {},
): Promise<FillOutcome> {
  const warnings: string[] = [];
  const filled: string[] = [];
  const form = doc.getForm();
  let fields: PDFField[];
  try {
    fields = form.getFields();
  } catch {
    // Some damaged forms throw on field access — treat as no fillable fields.
    fields = [];
    warnings.push("This PDF has no readable form fields — nothing was filled.");
  }
  for (const field of fields) {
    const name = field.getName();
    const value = row[name] ?? row[normalizeHeader(name)] ?? "";
    if (field instanceof PDFTextField) {
      if (value.trim() === "") {
        if (opts.strict) warnings.push(`${name}: the matching column is empty for this row.`);
        continue;
      }
      try {
        field.setText(value);
        const maxLength = field.getMaxLength();
        if (maxLength && value.length > maxLength) {
          warnings.push(`${name}: value is longer than the field allows (${value.length} > ${maxLength}); it may be cut off.`);
        }
        filled.push(name);
      } catch (err) {
        warnings.push(`${name}: couldn’t be set (${(err as Error).message}).`);
      }
    } else if (field instanceof PDFCheckBox) {
      const state = classifyChoice(value);
      if (state === "leave") continue;
      try {
        if (state === "on") field.check();
        else field.uncheck();
        filled.push(name);
      } catch (err) {
        warnings.push(`${name}: couldn’t be ${state === "on" ? "checked" : "cleared"} (${(err as Error).message}).`);
      }
    } else if (field instanceof PDFDropdown) {
      if (value.trim() === "") {
        if (opts.strict) warnings.push(`${name}: the matching column is empty for this row.`);
        continue;
      }
      const options = field.getOptions();
      const match = options.find((option) => option === value) ?? options.find((option) => option.toLowerCase() === value.trim().toLowerCase());
      try {
        if (match) field.select(match);
        else if (field.isEditable()) field.select(value.trim());
        else warnings.push(`${name}: “${value.trim()}” isn’t one of the dropdown options (${options.slice(0, 6).join(", ")}${options.length > 6 ? "…" : ""}).`);
        if (match || field.isEditable()) filled.push(name);
      } catch (err) {
        warnings.push(`${name}: couldn’t be selected (${(err as Error).message}).`);
      }
    } else if (field instanceof PDFRadioGroup) {
      if (value.trim() === "") {
        if (opts.strict) warnings.push(`${name}: the matching column is empty for this row.`);
        continue;
      }
      const options = field.getOptions();
      const match = options.find((option) => option === value) ?? options.find((option) => option.toLowerCase() === value.trim().toLowerCase());
      try {
        if (match) field.select(match);
        else warnings.push(`${name}: “${value.trim()}” isn’t one of the radio choices (${options.join(", ")}).`);
        if (match) filled.push(name);
      } catch (err) {
        warnings.push(`${name}: couldn’t be selected (${(err as Error).message}).`);
      }
    } else if (field instanceof PDFOptionList) {
      if (value.trim() === "") continue;
      const options = field.getOptions();
      const match = options.find((option) => option.toLowerCase() === value.trim().toLowerCase());
      if (match) {
        field.select(match);
        filled.push(name);
      } else {
        warnings.push(`${name}: “${value.trim()}” isn’t one of the list options.`);
      }
    }
    // PDFButton / PDFSignature fields are ignored on purpose.
  }
  if (opts.flatten) {
    try {
      form.flatten();
    } catch (err) {
      warnings.push(`Flattening failed (${(err as Error).message}); answers stay editable.`);
    }
  }
  return { filled, warnings };
}

/** Safe, unique output name: `nameColumn` when given, otherwise `form-001`. */
export function outputNameFor(
  row: Record<string, string>,
  index: number,
  opts: { nameColumn?: string | null; base: string },
): string {
  const suffix = String(index + 1).padStart(3, "0");
  if (opts.nameColumn) {
    const raw = (row[opts.nameColumn] ?? "").trim();
    if (raw) {
      const safe = raw
        .replace(/[\\/:*?"<>|]+/g, "_")
        .split("")
        .filter((ch) => ch.charCodeAt(0) >= 32)
        .join("");
      return `${safe}.pdf`;
    }
  }
  return `${opts.base}-${suffix}.pdf`;
}

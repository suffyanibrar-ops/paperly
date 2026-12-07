/* Mail merge forms: fill one form PDF with rows from a CSV — one filled copy
 * per row, packaged as a ZIP. Engines live in @/lib/mailMerge. */

import { FileSpreadsheet, FileDown, ListChecks, Table2 } from "lucide-react";
import JSZip from "jszip";
import { useEffect, useMemo, useState } from "react";
import { openPdfLib, readFileBytes } from "@/lib/pdf";
import { useInitialFiles, usePdfFile } from "@/lib/usePdf";
import { friendlyProcessingError } from "@/lib/security";
import { useToolPreferences } from "@/lib/prefs";
import { describeJobTime, useJob } from "@/lib/job";
import { useDownloadShortcut, usePrimaryShortcut } from "@/lib/hotkeys";
import { formatBytes } from "@/lib/format";
import { Alert, Badge, Button, EmptyHint, Field, Progress, Select, StepHeader, Switch } from "@/components/ui";
import { DownloadPanel, SinglePdfInput } from "@/components/toolParts";
import {
  fillRow,
  matchFields,
  normalizeHeader,
  outputNameFor,
  parseCsv,
  type CsvTable,
  type FillOutcome,
} from "@/lib/mailMerge";

interface DetectedField {
  name: string;
  kind: "text" | "checkbox" | "dropdown" | "radio" | "list" | "other";
}

const KIND_LABEL: Record<DetectedField["kind"], string> = {
  text: "Text",
  checkbox: "Checkbox",
  dropdown: "Dropdown",
  radio: "Radio group",
  list: "List",
  other: "Other",
};

const ACCEPT_CSV = ".csv,text/csv,text/plain";

async function detectFields(bytes: ArrayBuffer): Promise<DetectedField[]> {
  const doc = await openPdfLib(bytes);
  try {
    const fields = doc.getForm().getFields();
    return fields.map((field) => {
      const ctor = field.constructor.name;
      const kind: DetectedField["kind"] = ctor.includes("Text")
        ? "text"
        : ctor.includes("CheckBox")
          ? "checkbox"
          : ctor.includes("Dropdown")
            ? "dropdown"
            : ctor.includes("RadioGroup")
              ? "radio"
              : ctor.includes("OptionList")
                ? "list"
                : "other";
      return { name: field.getName(), kind };
    });
  } catch {
    return [];
  }
}

interface MergeResult {
  zipBytes: Uint8Array;
  zipName: string;
  copies: number;
  rows: number;
  flatten: boolean;
  name: string;
  /** warnings accumulated across rows (capped) */
  warnings: string[];
  warningCount: number;
  filledFields: number;
}

export function MailMergeTool() {
  const initial = useInitialFiles();
  const pdf = usePdfFile(initial);
  const prefs = useToolPreferences("mail-merge", { flatten: false, strict: false, nameColumn: "" });
  const [csv, setCsv] = useState<File | null>(null);
  const [table, setTable] = useState<CsvTable | null>(null);
  const [csvError, setCsvError] = useState("");
  const [fields, setFields] = useState<DetectedField[] | null>(null);
  const [formError, setFormError] = useState("");
  const job = useJob<MergeResult>();
  const result = job.result;

  const value = prefs.value;

  useEffect(() => {
    let alive = true;
    setFields(null);
    setFormError("");
    if (!pdf.bytes) return;
    detectFields(pdf.bytes)
      .then((detected) => alive && setFields(detected))
      .catch((err) => alive && setFormError(friendlyProcessingError(err, "This PDF couldn’t be inspected for form fields.")));
    return () => {
      alive = false;
    };
  }, [pdf.bytes]);

  const pickCsv = async (file: File | undefined) => {
    if (!file) return;
    setCsv(file);
    setCsvError("");
    setTable(null);
    try {
      const bytes = await readFileBytes(file);
      const parsed = parseCsv(new TextDecoder("utf-8").decode(bytes));
      if (!parsed.headers.length) {
        setCsvError("The file has no columns. Export the data as CSV and try again.");
        return;
      }
      if (!parsed.rows.length) setCsvError("The CSV has headers but no data rows — add at least one row.");
      setTable(parsed);
    } catch (err) {
      setCsvError(`Couldn’t read the CSV: ${(err as Error).message}`);
    }
  };

  const matches = useMemo(
    () => (fields && table ? matchFields(fields.map((f) => f.name), table.headers) : []),
    [fields, table],
  );
  const matchByField = useMemo(() => new Map(matches.map((m) => [m.field, m])), [matches]);
  const mappedCount = matches.filter((m) => m.header).length;
  const fillableFields = fields?.filter((f) => f.kind !== "other") ?? [];
  const unusedHeaders = table && fields ? table.headers.filter((h) => !matches.some((m) => m.header === h)) : [];

  const rowRecords = useMemo(() => {
    if (!table) return [];
    return table.rows.map((cells) => {
      const record: Record<string, string> = {};
      table.headers.forEach((header, index) => {
        const cell = cells[index] ?? "";
        record[header] = cell;
        record[normalizeHeader(header)] = cell;
      });
      return record;
    });
  }, [table]);

  const uniqueNames = (rows: Record<string, string>[], base: string): string[] => {
    const used = new Set<string>();
    return rows.map((row, index) => {
      let name = outputNameFor(row, index, { nameColumn: value.nameColumn || null, base });
      if (used.has(name.toLowerCase())) {
        const stem = name.replace(/\.pdf$/, "");
        let counter = 2;
        while (used.has(`${stem}-${counter}.pdf`.toLowerCase())) counter++;
        name = `${stem}-${counter}.pdf`;
      }
      used.add(name.toLowerCase());
      return name;
    });
  };

  const run = async () => {
    const source = pdf.bytes;
    const file = pdf.file;
    if (!source || !file || !table) return;
    await job.run(async ({ report, step, throwIfCancelled }) => {
      report(2, "Preparing the merge…");
      const names = uniqueNames(rowRecords, "form");
      const results: { name: string; data: Uint8Array }[] = [];
      const warnings: string[] = [];
      let warningCount = 0;
      let filledFields = 0;
      for (let index = 0; index < rowRecords.length; index++) {
        throwIfCancelled();
        step(index + 1, rowRecords.length, "Filling copies…");
        const doc = await openPdfLib(source);
        const outcome: FillOutcome = await fillRow(doc, rowRecords[index], { strict: value.strict, flatten: value.flatten });
        filledFields += outcome.filled.length;
        for (const warning of outcome.warnings) {
          warningCount++;
          if (warnings.length < 8) warnings.push(`Row ${index + 1}: ${warning}`);
        }
        results.push({ name: names[index], data: await doc.save() });
        report(2 + ((index + 1) / rowRecords.length) * 88);
      }
      report(92, "Packaging the ZIP…");
      const zip = new JSZip();
      for (const item of results) zip.file(item.name, item.data);
      const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } });
      const zipBytes = new Uint8Array(await blob.arrayBuffer());
      const base = file.name.replace(/\.pdf$/i, "") || "form";
      report(100, "Done");
      return {
        zipBytes,
        zipName: `${base}-filled-${results.length}.zip`,
        copies: results.length,
        rows: rowRecords.length,
        flatten: value.flatten,
        name: base,
        warnings,
        warningCount,
        filledFields,
      };
    });
  };

  usePrimaryShortcut(() => void run(), Boolean(pdf.bytes && table) && !job.busy);
  useDownloadShortcut(() => undefined, Boolean(result));

  const canRun = Boolean(pdf.bytes && table && fillableFields.length && mappedCount > 0) && !job.busy;

  return (
    <div className="space-y-5">
      <StepHeader step={1} title="Add the form PDF" hint="A PDF with fillable fields — the fields are detected automatically, nothing is uploaded." />
      <SinglePdfInput state={pdf} acceptLabel="A PDF with form fields" />
      {formError && <Alert tone="error">{formError}</Alert>}

      {pdf.bytes && fields && (
        <>
          <StepHeader step={2} title="Add your CSV data" hint="The first row must be column headers. One data row becomes one filled PDF." />
          {!csv ? (
            <FileSpreadsheetInput onFile={pickCsv} />
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-paper p-3">
                <Table2 className="h-4 w-4 text-forest" />
                <span className="text-[12.5px] font-medium text-ink">{csv.name}</span>
                <Badge tone="forest">{formatBytes(csv.size)}</Badge>
                <span className="text-[11.5px] text-muted">
                  {table ? `${table.rows.length} row${table.rows.length === 1 ? "" : "s"} · ${table.headers.length} columns` : "Reading…"}
                </span>
                <label className="ml-auto cursor-pointer">
                  <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-paper px-2.5 text-[12px] font-medium text-ink/75 transition-colors hover:border-forest/30">
                    <FileSpreadsheet className="h-3.5 w-3.5" /> Replace CSV
                  </span>
                  <input
                    type="file"
                    accept={ACCEPT_CSV}
                    className="sr-only"
                    onChange={(e) => {
                      void pickCsv(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </label>
              </div>
              {csvError && <Alert tone="error" title="The CSV couldn’t be used">{csvError}</Alert>}
              {table && table.problems.includes("inconsistent-column-count") && (
                <Alert tone="warning" title="Ragged CSV repaired">
                  Some rows had more or fewer cells than the header row. Extra cells were dropped and missing cells left empty — check the first output
                  copy before sending it anywhere.
                </Alert>
              )}
              {table && table.problems.includes("unterminated-quote") && (
                <Alert tone="warning" title="The CSV has an unclosed quote">
                  Parsing recovered, but a quoted cell may be shorter than intended. Fix the CSV in your spreadsheet app if any value looks wrong.
                </Alert>
              )}
            </div>
          )}

          {table && fields.length === 0 && (
            <Alert tone="error" title="No fillable fields found">
              This PDF has no AcroForm fields, so there is nothing to fill. Flattened forms and scans can’t be merged — use{" "}
              <a href="/create-form-pdf" className="font-semibold underline">Create fillable form</a> to build a fillable version first.
            </Alert>
          )}

          {table && fillableFields.length > 0 && (
            <>
              <StepHeader step={3} title="Check the mapping, then run" hint="Green means a CSV column will fill that field. Unmapped fields stay empty." />
              <div className="overflow-hidden rounded-xl border border-line bg-paper">
                <table className="w-full text-left text-[12px]">
                  <thead>
                    <tr className="border-b border-line bg-lime/15 text-[10.5px] uppercase tracking-[0.08em] text-ink/70">
                      <th className="px-3 py-2 font-semibold">Form field</th>
                      <th className="px-3 py-2 font-semibold">Type</th>
                      <th className="px-3 py-2 font-semibold">CSV column</th>
                      <th className="px-3 py-2 font-semibold">First-row value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fillableFields.map((field) => {
                      const match = matchByField.get(field.name);
                      const sample = match?.header ? rowRecords[0]?.[match.header] ?? "" : "";
                      return (
                        <tr key={field.name} className="border-b border-line/60 last:border-0">
                          <td className="max-w-[220px] truncate px-3 py-1.5 font-mono text-[11.5px] text-ink" title={field.name}>
                            {field.name}
                          </td>
                          <td className="px-3 py-1.5 text-ink/60">{KIND_LABEL[field.kind]}</td>
                          <td className="px-3 py-1.5">
                            {match?.header ? (
                              <span className="font-medium text-forest">{match.header}</span>
                            ) : (
                              <span className="text-clay">not matched</span>
                            )}
                          </td>
                          <td className="max-w-[220px] truncate px-3 py-1.5 text-ink/70" title={sample}>
                            {sample || <span className="text-muted">(empty)</span>}
                          </td>
                        </tr>
                      );
                    })}
                    {unusedHeaders.map((header) => (
                      <tr key={header} className="border-b border-line/60 last:border-0 bg-clay/[0.04]">
                        <td className="px-3 py-1.5 text-muted">—</td>
                        <td className="px-3 py-1.5 text-muted">—</td>
                        <td className="px-3 py-1.5 font-medium text-ink/60">{header}</td>
                        <td className="px-3 py-1.5 text-muted">no form field uses this column</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Copy names from column" hint="Optional. Repeats get -2, -3… appended so no file is lost. Empty cells fall back to numbered names." htmlFor="name-column">
                  <Select
                    id="name-column"
                    value={value.nameColumn}
                    onChange={(e) => prefs.set("nameColumn", e.target.value)}
                  >
                    <option value="">Numbered automatically (form-001.pdf…)</option>
                    {table.headers.map((header) => (
                      <option key={header} value={header}>
                        {header}
                      </option>
                    ))}
                  </Select>
                </Field>
                <div className="flex items-end">
                  <Switch
                    checked={value.flatten}
                    onChange={(next) => prefs.set("flatten", next)}
                    label="Flatten each copy"
                    description="Bakes the answers into the page so nobody can edit them afterwards — what you send to clients or authorities."
                  />
                </div>
                <div className="flex items-end">
                  <Switch
                    checked={value.strict}
                    onChange={(next) => prefs.set("strict", next)}
                    label="Warn about empty cells"
                    description="Reports every mapped field whose cell is blank in a row, instead of silently leaving it empty."
                  />
                </div>
              </div>

              {!canRun && (
                <Alert tone="warning" title="Nothing to merge yet">
                  {!table ? "Add a CSV file first." : !fillableFields.length ? "This PDF has no fillable fields." : "No CSV column matched any form field — rename a column to match the field name exactly (case and punctuation don’t matter)."}
                </Alert>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => void run()} loading={job.busy} disabled={!canRun}>
                  <ListChecks className="h-4 w-4" /> Fill {table?.rows.length ?? 0} cop{table?.rows.length === 1 ? "y" : "ies"} & download ZIP
                </Button>
                {job.busy && (
                  <div className="min-w-[200px] flex-1">
                    <Progress value={job.percent ?? undefined} label={job.label} detail={describeJobTime(job)} etaMs={job.etaMs} />
                  </div>
                )}
              </div>
              {job.failed && <Alert tone="error">{job.error}</Alert>}
              {job.status === "cancelled" && <Alert tone="info">Cancelled — no copies were produced.</Alert>}

              {result && (
                <DownloadPanel
                  bytes={result.zipBytes}
                  mime="application/zip"
                  title={`${result.copies} filled PDF${result.copies === 1 ? "" : "s"} ready`}
                  filename={result.zipName}
                  size={result.zipBytes.byteLength}
                  onDownload={() => undefined}
                  description={`${result.rows} CSV row${result.rows === 1 ? "" : "s"} · ${result.flatten ? "flattened" : "answers stay editable"}${result.warningCount ? ` · ${result.warningCount} warning${result.warningCount === 1 ? "" : "s"}` : ""}`}
                />
              )}
              {result && result.warnings.length > 0 && (
                <Alert tone="warning" title={`${result.warningCount} issue${result.warningCount === 1 ? "" : "s"} during the merge`}>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {result.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                    {result.warningCount > result.warnings.length && <li>… and {result.warningCount - result.warnings.length} more.</li>}
                  </ul>
                </Alert>
              )}
            </>
          )}

          {!table && (
            <EmptyHint>
              Fields stay untouched until you add a CSV and press the fill button. Everything runs in this tab — your form and your data never leave the
              device.
            </EmptyHint>
          )}
        </>
      )}
    </div>
  );
}

function FileSpreadsheetInput({ onFile }: { onFile: (file: File | undefined) => void | Promise<void> }) {
  return (
    <div className="space-y-2">
      <label className="flex min-h-[120px] cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line bg-paper transition-colors hover:border-forest/40">
        <FileDown className="h-6 w-6 text-forest" />
        <span className="text-[13px] font-medium text-ink">Choose a .csv file</span>
        <span className="text-[11px] text-muted">Exported from Excel, Google Sheets, Numbers… headers in the first row.</span>
        <input
          type="file"
          accept={ACCEPT_CSV}
          className="sr-only"
          onChange={(e) => {
            const file = e.target.files?.[0];
            void onFile(file);
            e.target.value = "";
          }}
        />
      </label>
    </div>
  );
}

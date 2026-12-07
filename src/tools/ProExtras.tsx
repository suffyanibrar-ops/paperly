import {
  Check,
  Copy,
  Download,
  FileImage,
  FileOutput,
  FileText,
  Images,
  Quote,
  ScanText,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import JSZip from "jszip";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  decodePDFRawStream,
  type PDFRef,
} from "@cantoo/pdf-lib";
import {
  baseName,
  dataUrlToBytes,
  downloadBytes,
  formatBytes,
  openPdfLib,
  parseRanges,
  sanitizeName,
  uniqueInOrder,
} from "@/lib/pdf";
import { extractDocument } from "@/lib/extract";
import { useInitialFiles, usePdfFile } from "@/lib/usePdf";
import { copyText } from "@/lib/router";
import { Alert, Badge, Button, Field, Progress, Segmented, Switch } from "@/components/ui";
import { DownloadPanel, RangeField, SinglePdfInput } from "@/components/toolParts";
import { PagePicker } from "@/components/PagePicker";
import {
  AdvancedOptions,
  NumberField,
  OptionNote,
  OptionsGrid,
  PresetChips,
  SliderField,
} from "@/components/AdvancedOptions";
import { describeJobTime, useJob } from "@/lib/job";
import { useDownloadShortcut, usePrimaryShortcut } from "@/lib/hotkeys";
import { useToolPreferences } from "@/lib/prefs";
import { pagesToQuery } from "@/lib/pageQuery";
import { renderMarkdownToPdf } from "@/tools/MarkdownTools";
import { cn } from "@/utils/cn";

/** Keep an output-name suffix safe for every platform. */
const cleanSuffix = (raw: string): string =>
  raw
    .replace(/[\\/:*?"<>|\s]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

/* ================================================================== *
 * REMOVE PAGES
 * ================================================================== */
interface RemoveResult {
  bytes: Uint8Array;
  name: string;
  kept: number;
  removed: number;
}

export function RemovePagesTool() {
  const initial = useInitialFiles();
  const pdf = usePdfFile(initial);
  const opts = useToolPreferences("remove-pages", { suffix: "-removed" });
  const job = useJob<RemoveResult>();
  const [range, setRange] = useState("");
  const [outputStem, setOutputStem] = useState("");
  const [error, setError] = useState("");

  const total = pdf.pageCount;

  useEffect(() => {
    setRange("");
    setOutputStem("");
    setError("");
    job.reset();
    // `job` is a stable controller; the document is the real dependency here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdf.bytes]);

  const removeSet = useMemo(() => {
    if (!total) return new Set<number>();
    try {
      return new Set(parseRanges(range, total));
    } catch {
      return new Set<number>();
    }
  }, [range, total]);

  const defaultStem = pdf.file
    ? `${sanitizeName(baseName(pdf.file.name))}${cleanSuffix(opts.value.suffix)}`
    : `paperly${cleanSuffix(opts.value.suffix) || "-removed"}`;
  const stem = outputStem.trim() ? sanitizeName(outputStem.trim()) : defaultStem;
  const kept = Math.max(0, total - removeSet.size);

  const apply = () => {
    const source = pdf.bytes;
    const file = pdf.file;
    if (!source || !file) return;
    setError("");
    const remove = (() => {
      try {
        return uniqueInOrder(parseRanges(range, total));
      } catch (err) {
        setError((err as Error).message);
        return null;
      }
    })();
    if (!remove) return;
    if (!remove.length) {
      setError("Choose at least one page to remove.");
      return;
    }
    if (remove.length >= total) {
      setError("You can’t remove every page. Leave at least one.");
      return;
    }
    const name = `${stem}.pdf`;
    void job.run(async ({ report, throwIfCancelled }) => {
      report(15, "Copying the pages you keep…");
      const src = await openPdfLib(source);
      const out = await PDFDocument.create();
      const keep = src.getPageIndices().filter((index) => !remove.includes(index + 1));
      const copied = await out.copyPages(src, keep);
      copied.forEach((page) => out.addPage(page));
      throwIfCancelled();
      report(85, "Saving the PDF…");
      const bytes = await out.save();
      return { bytes, name, kept: keep.length, removed: remove.length };
    });
  };

  const result = job.result;
  usePrimaryShortcut(apply, Boolean(pdf.bytes) && removeSet.size > 0 && !job.busy);
  useDownloadShortcut(() => {
    if (result) downloadBytes(result.bytes, result.name);
  }, Boolean(result));

  return (
    <div className="space-y-5">
      <SinglePdfInput state={pdf} acceptLabel="A PDF with pages to remove" />
      {pdf.bytes && (
        <>
          <RangeField
            value={range}
            onChange={(value) => {
              setRange(value);
              setError("");
            }}
            total={total}
            label="Pages to remove"
            hint="Read only the pages you want gone — everything else is kept. The picker below stays in sync."
            showAll={false}
          />

          <PagePicker
            bytes={pdf.bytes}
            pageCount={total}
            selected={[...removeSet].sort((a, b) => a - b)}
            onChange={(pages) => {
              setRange(pagesToQuery(pages, total));
              setError("");
            }}
            label="Choose pages to remove"
            hint="shift-click for a run"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-bone-deep/35 px-3.5 py-2.5 text-[11.5px]">
            <span className="font-semibold text-clay-ink">
              {removeSet.size} page{removeSet.size === 1 ? "" : "s"} selected for removal
            </span>
            <span className="text-muted">
              {kept} of {total} page{total === 1 ? "" : "s"} will remain
            </span>
          </div>

          <Field label="Output file name" hint="Rename the download before saving it.">
            <input
              value={outputStem}
              onChange={(event) => setOutputStem(event.target.value)}
              placeholder={defaultStem}
              className="h-11 w-full rounded-xl border border-line bg-paper px-3.5 text-[14px] text-ink placeholder:text-ink/50 focus:border-forest/50 focus:outline-none focus:ring-2 focus:ring-forest/10"
              aria-label="Output file name"
              spellCheck={false}
            />
          </Field>

          <AdvancedOptions
            scope="remove-pages"
            badge="1 control"
            description="Remembered output naming"
            onReset={opts.reset}
          >
            <div className="space-y-3">
              <Field label="Suggested name suffix" hint={`Suggested file: ${stem}.pdf`}>
                <input
                  value={opts.value.suffix}
                  onChange={(event) => opts.set("suffix", event.target.value)}
                  placeholder="-removed"
                  maxLength={40}
                  spellCheck={false}
                  aria-label="Suggested name suffix"
                  className="h-11 w-full rounded-xl border border-line bg-paper px-3.5 text-[14px] text-ink placeholder:text-ink/50 focus:border-forest/50 focus:outline-none focus:ring-2 focus:ring-forest/10"
                />
              </Field>
              <OptionNote>
                Remembered for next time. The output file name above always wins when you type one.
              </OptionNote>
            </div>
          </AdvancedOptions>

          {error && <Alert tone="error">{error}</Alert>}
          {job.failed && <Alert tone="error">{job.error}</Alert>}
          {job.status === "cancelled" && <Alert tone="info">Cancelled — nothing was downloaded.</Alert>}
          {job.busy && <Progress value={job.percent ?? undefined} label={job.label} detail={describeJobTime(job)} />}

          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
            <Button onClick={apply} loading={job.busy} disabled={!removeSet.size || job.busy}>
              <Trash2 className="h-4 w-4" />{" "}
              {removeSet.size
                ? `Remove ${removeSet.size} page${removeSet.size === 1 ? "" : "s"}`
                : "Remove pages"}
            </Button>
            {job.busy && (
              <Button variant="outline" onClick={job.cancel}>
                Cancel
              </Button>
            )}
            <Button variant="ghost" onClick={() => setRange("")} disabled={!removeSet.size}>
              Clear selection
            </Button>
          </div>
        </>
      )}
      {result && (
        <DownloadPanel
          title="Pages removed"
          filename={result.name}
          size={result.bytes.byteLength}
          pages={result.kept}
          onDownload={() => downloadBytes(result.bytes, result.name)}
          description={`${result.removed} page${result.removed === 1 ? "" : "s"} removed · ${result.kept} kept · original quality`}
          bytes={result.bytes}
          facts={[
            { label: "Removed", value: `${result.removed}` },
            { label: "Kept", value: `${result.kept}` },
          ]}
        />
      )}
    </div>
  );
}

/* ================================================================== *
 * EXTRACT PAGES
 * ================================================================== */
type ExtractResult =
  | { kind: "pdf"; bytes: Uint8Array; name: string; pages: number }
  | { kind: "zip"; bytes: Uint8Array; entries: { name: string; bytes: Uint8Array }[]; name: string; pages: number };

export function ExtractPagesTool() {
  const initial = useInitialFiles();
  const pdf = usePdfFile(initial);
  const job = useJob<ExtractResult>();
  const opts = useToolPreferences("extract-pages", { separate: false, suffix: "-extracted" });
  const [range, setRange] = useState("");
  const [picked, setPicked] = useState<number[] | null>(null);
  const [outputStem, setOutputStem] = useState("");
  const [error, setError] = useState("");

  const total = pdf.pageCount;

  useEffect(() => {
    setRange("");
    setPicked(null);
    setOutputStem("");
    setError("");
    job.reset();
    // `job` is a stable controller; the document is the real dependency here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdf.bytes]);

  const pages = useMemo(() => {
    if (!total) return [];
    if (picked) return picked;
    try {
      return uniqueInOrder(parseRanges(range, total));
    } catch {
      return [];
    }
  }, [picked, range, total]);

  const defaultStem = pdf.file
    ? `${sanitizeName(baseName(pdf.file.name))}${cleanSuffix(opts.value.suffix)}`
    : `paperly${cleanSuffix(opts.value.suffix)}`;
  const stem = outputStem.trim() ? sanitizeName(outputStem.trim()) : defaultStem;

  const apply = () => {
    const source = pdf.bytes;
    const file = pdf.file;
    if (!source || !file) return;
    setError("");
    if (!pages.length) {
      setError("Choose at least one page to extract.");
      return;
    }
    const separate = opts.value.separate;
    void job.run(async ({ report, throwIfCancelled }) => {
      report(10, "Opening the PDF…");
      const src = await openPdfLib(source);
      const base = stem;
      if (separate) {
        const entries: { name: string; bytes: Uint8Array }[] = [];
        for (let index = 0; index < pages.length; index += 1) {
          throwIfCancelled();
          const page = pages[index];
          const out = await PDFDocument.create();
          const [copied] = await out.copyPages(src, [page - 1]);
          out.addPage(copied);
          entries.push({
            name: `${base}-page-${String(page).padStart(2, "0")}.pdf`,
            bytes: await out.save(),
          });
          report(((index + 1) / pages.length) * 80, "Splitting pages…", `${index + 1} of ${pages.length}`);
        }
        const zip = new JSZip();
        entries.forEach((entry) => zip.file(entry.name, entry.bytes));
        report(90, "Packaging the ZIP…");
        const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
        return { kind: "zip" as const, bytes, entries, name: `${base}-pages.zip`, pages: pages.length };
      }
      const out = await PDFDocument.create();
      const copied = await out.copyPages(
        src,
        pages.map((page) => page - 1),
      );
      copied.forEach((page, index) => {
        out.addPage(page);
        if (index % 25 === 0) report(10 + (index / Math.max(1, pages.length)) * 75, "Copying pages…");
      });
      throwIfCancelled();
      report(90, "Saving the PDF…");
      const bytes = await out.save();
      return { kind: "pdf" as const, bytes, name: `${base}.pdf`, pages: pages.length };
    });
  };

  const result = job.result;
  usePrimaryShortcut(apply, Boolean(pdf.bytes) && pages.length > 0 && !job.busy);
  useDownloadShortcut(() => {
    if (!result) return;
    if (result.kind === "pdf") downloadBytes(result.bytes, result.name);
    else downloadBytes(result.bytes, result.name, "application/zip");
  }, Boolean(result));

  return (
    <div className="space-y-5">
      <SinglePdfInput state={pdf} acceptLabel="A PDF to extract pages from" />
      {pdf.bytes && (
        <>
          <RangeField
            value={range}
            onChange={(value) => {
              setRange(value);
              setPicked(null);
              setError("");
            }}
            total={total}
            label="Pages to extract"
            hint="Example: 1-3, 7, 10-12 — or odd, even, last, last-2, >10. Leave empty for all pages."
          />

          <PagePicker
            bytes={pdf.bytes}
            pageCount={total}
            selected={pages}
            onChange={(next) => {
              setPicked(next);
              setRange(pagesToQuery(next, total));
              setError("");
            }}
            label="Choose pages to extract"
            hint="shift-click for a run"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-bone-deep/35 px-3.5 py-2.5 text-[11.5px]">
            <span className="font-semibold text-forest">
              {pages.length} of {total} page{total === 1 ? "" : "s"} selected
            </span>
            <span className="text-muted">
              {opts.value.separate
                ? `Will produce ${pages.length} single-page PDF${pages.length === 1 ? "" : "s"} in a ZIP`
                : "Will produce one PDF"}
            </span>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Output file name" hint="Base name for the download.">
              <input
                value={outputStem}
                onChange={(event) => setOutputStem(event.target.value)}
                placeholder={defaultStem}
                className="h-11 w-full rounded-xl border border-line bg-paper px-3.5 text-[14px] text-ink placeholder:text-ink/50 focus:border-forest/50 focus:outline-none focus:ring-2 focus:ring-forest/10"
                aria-label="Output file name"
                spellCheck={false}
              />
            </Field>
            <div className="flex items-end">
              <Switch
                checked={opts.value.separate}
                onChange={(value) => opts.set("separate", value)}
                label="One PDF per page"
                description="Packages each extracted page as its own PDF in a ZIP"
              />
            </div>
          </div>

          <AdvancedOptions
            scope="extract-pages"
            badge="1 control"
            description="Remembered output naming"
            onReset={opts.reset}
          >
            <div className="space-y-3">
              <Field label="Suggested name suffix" hint={`Suggested file: ${stem}.pdf`}>
                <input
                  value={opts.value.suffix}
                  onChange={(event) => opts.set("suffix", event.target.value)}
                  placeholder="-extracted"
                  maxLength={40}
                  spellCheck={false}
                  aria-label="Suggested name suffix"
                  className="h-11 w-full rounded-xl border border-line bg-paper px-3.5 text-[14px] text-ink placeholder:text-ink/50 focus:border-forest/50 focus:outline-none focus:ring-2 focus:ring-forest/10"
                />
              </Field>
              <OptionNote>
                Remembered for next time. The output file name above always wins when you type one.
              </OptionNote>
            </div>
          </AdvancedOptions>

          {error && <Alert tone="error">{error}</Alert>}
          {job.failed && <Alert tone="error">{job.error}</Alert>}
          {job.status === "cancelled" && <Alert tone="info">Cancelled — nothing was downloaded.</Alert>}
          {job.busy && <Progress value={job.percent ?? undefined} label={job.label} detail={describeJobTime(job)} />}

          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
            <Button onClick={apply} loading={job.busy} disabled={!pages.length || job.busy}>
              <FileOutput className="h-4 w-4" /> Extract pages
            </Button>
            {job.busy && (
              <Button variant="outline" onClick={job.cancel}>
                Cancel
              </Button>
            )}
            <span className="text-[11.5px] text-muted">Original text, links and quality are kept.</span>
          </div>
        </>
      )}
      {result && (
        <DownloadPanel
          title={result.kind === "zip" ? `${result.entries.length} single-page PDFs ready` : "Pages extracted"}
          filename={result.name}
          size={result.bytes.byteLength}
          pages={result.pages}
          onDownload={() => {
            if (result.kind === "pdf") downloadBytes(result.bytes, result.name);
            else downloadBytes(result.bytes, result.name, "application/zip");
          }}
          bytes={result.bytes}
          mime={result.kind === "zip" ? "application/zip" : "application/pdf"}
          description={`${result.pages} page${result.pages === 1 ? "" : "s"} copied with original text, links and quality`}
          extra={
            result.kind === "zip" ? (
              <div className="mt-2 max-h-36 overflow-y-auto rounded-lg border border-paper/15 bg-paper/[0.05] p-2 text-[11px] text-paper/70 scrollbar-thin">
                {result.entries.slice(0, 40).map((entry) => (
                  <p key={entry.name} className="flex items-center justify-between gap-2 py-0.5">
                    <span className="truncate">{entry.name}</span>
                    <span className="shrink-0 tabular-nums text-paper/75">{formatBytes(entry.bytes.byteLength)}</span>
                  </p>
                ))}
              </div>
            ) : undefined
          }
        />
      )}
    </div>
  );
}

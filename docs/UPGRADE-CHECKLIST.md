# Paperly PDF — 51-tool upgrade checklist

Status legend: **VERIFIED** = implemented and output-checked this cycle. **NOT REVIEWED** = existing baseline only; do not treat as upgraded. **BLOCKED** = requires a decision or missing capability.

## Phase 1.3 — PDF font packs (this cycle)

- Added ten self-hosted Latin TTFs: Inter, Roboto, Open Sans, Lato (regular+bold), Noto Serif, JetBrains Mono.
- Added grouped `PdfFontSelect` and `src/lib/fontPacks.ts`; fontkit is dynamically imported only when a custom font is exported.
- Wired custom fonts into Edit PDF, Watermark, Page Numbers, Headers & Footers and Bates. Preview uses the same self-hosted face; output embeds the TTF with subsetting.
- Verified: Inter export embeds `Inter-Regular` and remains searchable (`Custom Inter font` extracted); no external requests; initial entry unchanged.
- Fill-forms appearance fonts and same-origin OCR language data remain separate work.

## Phase 2 — Editor maturity (previous cycle)

- 2.1 added a reusable floating element toolbar: font size, colour, auto-fit, lock, duplicate, delete, bring-to-front/back.
- 2.2 text boxes wrap at width, width resizing grows height, auto-fit shrinks text to the box, multi-line paste/Enter remain supported.
- 2.3 added page/element snapping within 6 px with 1 px guides (Alt disables), Shift+click multi-select, group drag/delete/duplicate, and left/centre/right alignment plus horizontal distribution.
- Locked elements ignore move/resize; selection count is announced via `aria-live`.
- Phase 1.3 full PDF font packs remain outstanding: requires adding fontkit and committing ~10 binary font assets; no fake/stub font support shipped.

## Phase 3.1/3.3/3.5 — Inline edit, OCR UX, OPFS (this cycle)

- 3.1 upgraded to one-step inline text replacement: pick a highlighted text line, type directly over it, Enter applies (Esc cancels), whiteout + replacement export remains searchable. Longer-than-original replacements show a warning.
- 3.3 added a preflight “already has searchable text” warning and per-page low-confidence chips; first-run size/accuracy copy remains.
- 3.5 added OPFS working-session persistence: accepted files are stored locally, a restore banner appears on the next visit, Restore remounts the tool with all files, Discard clears them. 7-day expiry, 200 MB LRU cap, private-mode failures degrade silently.
- Verified: merge session restored with 2 files after reload; inline replacement text present in exported searchable PDF; OCR preflight visible; no console errors.

## Phase 3.4 — Trust badge (previous cycle)

- Added a passive PerformanceObserver (`src/lib/netproof.ts`) that records same-origin and external resource requests; no request is made by the monitor.
- Every job marks a start boundary; the shared tool shell badge shows total requests since load and “0 file bytes”.
- Clicking the badge opens an inspectable list with same-origin assets in neutral style and any external request highlighted red.
- Panel links to the existing DevTools/airplane-mode verification guide at `/privacy#verify-zero-uploads`.
- Verified: 28 same-origin requests, 0 external, no console errors; document data is never included.

## Phase 1.4 — Sign PDF (previous cycle)

- Initials no longer dead-end: clicking with no name opens an inline 1–3 character editor; initials persist in local preferences and the button auto-places the stamp.
- Typed signatures use three self-hosted handwriting fonts (Dancing Script, Caveat, Great Vibes) plus editorial; fonts load only when selected, same-origin.
- Date formats: YYYY-MM-DD, DD/MM/YYYY, MM/DD/YYYY, DD Month YYYY with live preview; remembered in local preferences.
- “Remember signatures on this device” now defaults ON; existing max-6 saved signatures and delete controls retained.
- Verified mobile + desktop, initials and typed signature placement, font request is same-origin, zero external requests, no console errors.
- Phase 1.3 full PDF font embedding remains outstanding (needs fontkit + font assets); no stub shipped.

## Phase 1.1–1.2 batch (previous cycle)

- Added shared `LivePagePreview`: async PDF.js preview, superseded-render cancellation, ARIA image label, page selector, mobile-collapsible.
- Wired live previews into Headers & Footers, Bates, Rotate, N-up (sheet composite) and Crop. Watermark and Page Numbers already had previews.
- Crop now has a draggable/resizable rectangle with eight 36 px touch handles, page-edge snapping (Shift disables), arrow-key nudging (1 pt / 10 pt with Shift), and two-way sync with the existing numeric fields and unit conversion.
- Verified: crop drag changes numeric fields; numeric change moves the rect; keyboard nudges; exported crop box honors the result; no console errors; mobile preview collapses/expands correctly.
- Font packs (1.3) and signature fixes (1.4) remain next; no stubs shipped.

## PDF → Word batch (previous cycle)

- Added `src/lib/wordLayout.ts`: geometry-based heading levels, paragraphs, bullets, alignment and indentation.
- DOCX now uses real Word Heading 1/2/3 styles, bullet lists, source font sizes (converted to half-points), left indents and centre/right alignment.
- Preserves page breaks and images; numbered lists keep their visible marker because Word numbering IDs are document-global.
- Added **Visual pages** mode: each page becomes a high-resolution DOCX snapshot for image-heavy/multi-column PDFs; clearly labeled as non-editable.
- Fixed the “0 pictures” defect: PDF.js stores decoded images in `page.objs`/`commonObjs` with an `ImageBitmap` wrapper; the converter now reads both.
- Verified by `tests/unit/wordLayout.test.ts` (4 tests), the DOCX output E2E test, and a manual image+text PDF output check (1 media file embedded).

## Edit PDF batch (previous cycle)

- Added Helvetica/Times/Courier text families, line height, rotation, text backgrounds, underline and strikethrough.
- Added freehand pen, translucent marker and visual note elements.
- Added **cover-and-replace**: selects an existing text line from the PDF.js text layer, places a background cover and editable text on top. Clearly disclosed as not in-place text editing; underlying text remains (use Redact PDF to destroy it).
- Fixed mobile editor fit-width overflow (0px horizontal overflow at 390px).
- Verified by `tests/e2e/edit-v2.spec.ts`, unit suite and critical/feature/mobile regressions.

## Master checklist

| ID | Tool | Status | Notes |
| --- | --- | --- | --- |
| `merge` | Merge PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `split` | Split PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `organize` | Organize PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `rotate` | Rotate | IMPLEMENTED | Live rotated-page preview with page selector. |
| `crop` | Crop | VERIFIED | Draggable/resizable crop rectangle, 8 handles, snapping, keyboard, numeric sync, export verified. |
| `compress` | Compress PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `repair` | Repair PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `page-numbers` | Page Numbers | AUDITED | Existing live page-number preview verified. |
| `jpg-to-pdf` | JPG to PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `pdf-to-jpg` | PDF to JPG | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `pdf-to-word` | PDF to Word | VERIFIED | Geometry headings/bullets/alignment/indent; visual page-snapshot mode; embedded raster images now found via PDF.js page/common stores + bitmap wrapper. DOCX E2E + 4 layout unit tests. |
| `pdf-to-excel` | PDF to Excel | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `pdf-to-ppt` | PDF to PowerPoint | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `word-to-pdf` | Word to PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `excel-to-pdf` | Excel to PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `ppt-to-pdf` | PowerPoint to PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `extract-text` | Extract text | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `edit` | Edit PDF | VERIFIED | Formatting, freehand, notes, inline replacement, floating toolbar, auto-fit, snapping, shift multi-select and group align/distribute; output tests pass. |
| `sign` | Sign PDF | VERIFIED | Inline initials editor + persisted initials, 3 self-hosted typed fonts, 4 date formats, remember-on-device default; E2E + manual verified. |
| `watermark` | Watermark | AUDITED | Existing live watermark preview verified; image mode included. |
| `redact` | Redact PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `compare` | Compare PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `protect` | Protect PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `unlock` | Unlock PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `ocr` | OCR PDF | IMPLEMENTED | Preflight text-layer warning, per-page low-confidence chips, first-run size/accuracy copy; engine remains Tesseract CDN cached after first use. |
| `markdown-to-pdf` | Markdown to PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `pdf-to-markdown` | PDF to Markdown | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `resize` | Resize PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `n-up` | N Up | IMPLEMENTED | Sheet-composite preview with margin/gap/border approximation. |
| `headers-footers` | Headers Footers | IMPLEMENTED | Live page preview with header/footer slots, rule and page selector. |
| `bates` | Bates | IMPLEMENTED | Live Bates number + stamp preview. |
| `fill-forms` | Fill PDF forms | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `flatten` | Flatten PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `scan` | Scan to PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `html-to-pdf` | HTML to PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `archive` | Archive PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `batch` | Batch processing | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `create-form` | Create fillable form | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `remove-pages` | Remove pages | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `extract-pages` | Extract pages | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `extract-images` | Extract images | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `summarize` | Summarise PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `ask-pdf` | Ask Your PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `inspect-pdf` | Inspect PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `find-redact` | Find & Redact | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `sanitize` | Sanitize PDF | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `bookmarks` | Edit Bookmarks | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `split-bookmarks` | Split by Bookmarks | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `metadata` | Edit Metadata | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `workflow` | PDF Workflow | NOT REVIEWED | Baseline E2E coverage only in this cycle. |
| `tables-to-csv` | Tables to CSV | NOT REVIEWED | Baseline E2E coverage only in this cycle. |

## Next batch

1. Fill-forms appearance fonts and same-origin OCR language packs.
2. PDF → Excel/PPT fidelity and remaining tools.
3. Clear-session control in Help/settings.
4. Rubber-band selection refinement if required.

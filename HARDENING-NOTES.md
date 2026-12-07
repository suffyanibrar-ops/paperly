# Production hardening — delivery notes

This branch carries the root-cause fixes for production readiness of Paperly
(a fully client-side PDF toolkit). The final state of this branch has been
verified locally with all gates green:

- `npm run typecheck` — clean
- `npm run lint` — clean
- `npm test` — 324/324 unit tests pass
- `npm run build` — full production build succeeds (63 prerendered routes,
  self-hosted OCR engine assembled into `dist/tesseract`, service worker with
  155 precached entries, brand images generated at build time)

## Root fixes delivered

1. **Memory safety** — `src/lib/pdf.ts` / `src/lib/usePdf.ts` guarantee pdf.js
   document teardown on every error and cancel path (no leaked `PDFDocumentProxy`
   instances on tool switches or failures).
2. **Airtight network proof** — the OCR engine (WASM core + English traineddata)
   is self-hosted same-origin under `/tesseract/`, pinned by lockfile versions
   and hash-checked at build time. The page CSP allows **no** third-party
   origins: `script-src 'self' 'wasm-unsafe-eval' blob:` and `connect-src`
   only `self` plus the payment API. Non-English language data is fetched
   inside the OCR worker, which does not inherit the page CSP.
3. **Service worker safety** — `scripts/build-sw.mjs` fails closed on missing
   precache entries, sweeps stale OPFS sessions, and fingerprints fonts per
   release; the sitemap and prerender output are stable across builds.
4. **Brand assets at build time** — `scripts/gen-brand-assets.cjs` regenerates
   `og-image.png` (1200x630) and the raster `apple-touch-icon.png` (180x180,
   required because iOS Safari ignores SVG touch icons) from base64 payload
   chunks in `scripts/brand/`. No Python/Pillow dependency in CI. The binaries
   are no longer tracked in git; `.gitignore` covers them.
5. **Cache correctness** — `netlify.toml` gives fonts (non-content-hashed
   filenames) 7-day revalidate instead of a stale-pinning year, and the
   pinned self-hosted OCR engine an aggressive cache window.
6. **Build correctness** — `copy-ocr.cjs` runs inside `npm run build` so the
   OCR engine always ships to `dist/`; `@types/react` is pinned to the
   lockfile version.
7. **Raster share cards** — `scripts/prerender.mjs` points og:image and
   twitter:image at the build-time PNG (Facebook, LinkedIn and Slack do not
   render SVG), and derives the sitemap lastmod from the last content commit
   instead of the build date, so no-op deploys no longer invalidate the
   service-worker precache for every returning client.

## Verification

Every push to this branch runs the GitHub Actions CI workflow
(`.github/workflows/ci.yml`): typecheck, lint, unit tests + coverage,
production build, build-artifact verification, and the Playwright e2e suite.

## Session hand-off: new tools + sync state (2026-12-05)

### New tools (4) — built, tested, committed on production-hardening
- `mail-merge` ("Mail merge forms", /mail-merge-pdf-forms): fill one AcroForm
  PDF per CSV row → ZIP. Engine `src/lib/mailMerge.ts` (RFC-4180 CSV, field
  matching exact→normalized, strict warnings, flatten), UI `src/tools/MailMerge.tsx`.
- `trim-margins` (/trim-pdf-margins): content detection → crop-box trim
  (per page or uniform min-margin), vector-safe, blank pages kept.
- `deskew` (/deskew-pdf): projection-profile skew estimate (±12°, 0.1° fine),
  canvas straighten + optional autocrop, 150/200/300 DPI rebuild.
- `grayscale` (/grayscale-pdf): luma grayscale or B&W threshold rebuild.
- Shared raster helpers `src/lib/pageRaster.ts` (pure, unit-tested); UI in
  `src/tools/PageTune.tsx`.
- Registered in toolRegistry (55 tools now), slugs, groups, ToolPage lazy
  map; `tests/unit/registry.test.ts` updated; `scripts/prerender.mjs` now
  derives the tool count dynamically (was hard-coded 51).
- Tests: `tests/unit/mailMerge.test.ts`, `tests/unit/pageRaster.test.ts`.
  Full unit suite 374+ tests green; build + prerender green.

### Sync debt to GitHub main (MCP push_files is the only write channel; CLI
has no credentials; create_pull_request is forbidden)
- origin/main is topologically 39+ commits behind production-hardening, but
  tree-wise only these 9 files differ (all modifications; staged copies also
  under /home/z/my-project/pushstage/):
  ConvertDocs.tsx, DataExtract.tsx, Edit.tsx, MarkdownTools.tsx,
  MetadataEdit.tsx, OcrTool.tsx, Pro.tsx, ProExtras.tsx, Watermark.tsx
  (local production-hardening 45be806..f5cf932 content is authoritative).
- These 4 new-tool files + 6 modified registration files (toolRegistry.ts,
  slugs.ts, groups.ts, ToolPage.tsx, registry.test.ts, prerender.mjs) +
  6 new files also need pushing to main.
- Reads >25KB persist to disk instead of inline, so push big files in
  chunks or delegate file-by-file across sessions.

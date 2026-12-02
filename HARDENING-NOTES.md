# Production hardening — delivery notes

This branch carries the root-cause fixes for production readiness.

## Why this file exists

The agent could not push commits directly (integration permissions), so each
changed file is delivered via the contents API. Binary brand images are NOT
committed here; they are regenerated at build time by
`scripts/gen-brand-assets.mjs` (base64-embedded, no Python/Pillow dependency).

## Changes (squashed from 4 reviewed commits)

1. fix(memory): guarantee pdf.js document teardown on every error/cancel path
2. feat(privacy): self-host OCR engine + airtight network proof + tighter CSP
3. fix(build): SW generation safety, raster brand images, OPFS sweep, stable sitemap
4. refactor(ocr): English traineddata from the lockfile-pinned npm package

All gates pass locally: typecheck, eslint, 324 unit tests, 88 e2e tests,
full production build.

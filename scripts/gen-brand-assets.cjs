#!/usr/bin/env node
/**
 * Paperly PDF — brand image generator (committed artifact).
 *
 * The Open Graph card and the iOS home-screen icon must be raster PNGs: the
 * major social scrapers (Facebook, LinkedIn, Slack) and iOS Safari do not
 * render SVG, so the previous SVG-only images rendered blank on every shared
 * link and home-screen bookmark.
 *
 * The human-editable source of these images is scripts/make_brand_images.py
 * (Pillow drawing code). This script is the dependency-free build step: the
 * generated PNGs are stored as base64 text chunks in scripts/brand/ so
 * `npm run build` needs nothing but Node. Regenerate after a rebrand:
 *
 *   python3 scripts/make_brand_images.py
 *   base64 -w 76 public/og-image.png | split -b 6000 --numeric-suffixes=1 \
 *     --additional-suffix=.b64 - scripts/brand/og-image.b64.
 *   base64 -w 76 public/icons/apple-touch-icon.png > scripts/brand/apple-touch-icon.b64
 *
 * Runs first in `npm run build`, before vite copies public/ into dist/.
 */
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const brandDir = path.join(__dirname, "brand");

/** sha256 is not used here on purpose: the payload is build-time brand art,
 *  not security-sensitive input. Size sanity checks are enough. */
const targets = [
  { pattern: /^og-image\.b64\.\d+$/, out: path.join(root, "public/og-image.png"), minBytes: 20000, label: "og-image.png (1200x630)" },
  { pattern: /^apple-touch-icon\.b64$/, out: path.join(root, "public/icons/apple-touch-icon.png"), minBytes: 500, label: "apple-touch-icon.png (180x180)" },
];

let written = 0;
for (const target of targets) {
  const parts = fs.readdirSync(brandDir).filter((f) => target.pattern.test(f)).sort();
  if (!parts.length) {
    console.error(`[gen-brand-assets] no payload chunks found for ${target.label}`);
    process.exit(1);
  }
  const b64 = parts.map((p) => fs.readFileSync(path.join(brandDir, p), "utf8")).join("");
  const bytes = Buffer.from(b64.replace(/\s+/g, ""), "base64");
  if (bytes.length < target.minBytes) {
    console.error(`[gen-brand-assets] ${target.label} payload looks truncated (${bytes.length} bytes)`);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(target.out), { recursive: true });
  fs.writeFileSync(target.out, bytes);
  written += bytes.length;
}

console.log(`Generated brand images → public/ (${(written / 1024).toFixed(1)} KB total: og-image.png, apple-touch-icon.png)`);

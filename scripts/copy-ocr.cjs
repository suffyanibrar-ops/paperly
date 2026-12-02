#!/usr/bin/env node
/**
 * Paperly PDF — self-hosted OCR engine assembler.
 *
 * OCR used to fetch the Tesseract worker script and WebAssembly core from
 * cdn.jsdelivr.net inside a Web Worker — invisible to the network-proof
 * observer and a hard dependency on a third-party CDN. This step assembles the
 * engine into dist/ so every OCR request is same-origin:
 *
 *   /tesseract/worker.min.js            — Tesseract worker script
 *   /tesseract/core/tesseract-core[-simd]-lstm.wasm[.js] — WASM core
 *   /tesseract/tessdata/eng.traineddata.gz — English language data
 *
 * Only the LSTM core variants are copied: the app always creates workers with
 * OEM = 1 (LSTM only), so the legacy engine binaries are never requested.
 * Non-English language data still comes from the pinned CDN and is disclosed
 * in the UI.
 *
 * The worker script and WASM cores come from the locked node_modules tree.
 * The English language file is fetched from the same pinned host the app used
 * before, but it is hash-pinned: the download is rejected unless it matches
 * ENG_TRAINEDDATA_SHA256 below, so builds are reproducible and the shipped
 * bytes are exactly the ones that were audited.
 *
 * Runs between `vite build` and `prerender.mjs` as part of `npm run build`.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const dist = path.join(root, "dist");

// sha256 of eng.traineddata.gz (tessdata 4.0.0, the file
// https://tessdata.projectnaptha.com/4.0.0/eng.traineddata.gz serves —
// identical to the @tesseract.js-data/eng@1.0.0 package payload).
const ENG_TRAINEDDATA_URL = "https://tessdata.projectnaptha.com/4.0.0/eng.traineddata.gz";
const ENG_TRAINEDDATA_SHA256 = "ed350f3752f81ee8f38769edc14d92d997dababe23b565c59879372cc46a2468";

const copies = [
  { src: path.join(root, "node_modules/tesseract.js/dist/worker.min.js"), out: path.join(dist, "tesseract/worker.min.js") },
  { src: path.join(root, "node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js"), out: path.join(dist, "tesseract/core/tesseract-core-lstm.wasm.js") },
  { src: path.join(root, "node_modules/tesseract.js-core/tesseract-core-lstm.wasm"), out: path.join(dist, "tesseract/core/tesseract-core-lstm.wasm") },
  { src: path.join(root, "node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js"), out: path.join(dist, "tesseract/core/tesseract-core-simd-lstm.wasm.js") },
  { src: path.join(root, "node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm"), out: path.join(dist, "tesseract/core/tesseract-core-simd-lstm.wasm") },
];

let total = 0;
for (const item of copies) {
  if (!fs.existsSync(item.src)) {
    console.error(`[copy-ocr] missing dependency asset: ${path.relative(root, item.src)}`);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(item.out), { recursive: true });
  fs.copyFileSync(item.src, item.out);
  total += fs.statSync(item.out).size;
}

// English language data: prefer the local cache, then the npm payload when the
// optional package is present, then a hash-pinned download.
const tessdataDir = path.join(dist, "tesseract/tessdata");
fs.mkdirSync(tessdataDir, { recursive: true });
const tessdataOut = path.join(tessdataDir, "eng.traineddata.gz");

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function fetchEngTraineddata() {
  // Reuse an identical copy already in the repo/build cache when present.
  const cacheCandidates = [
    path.join(root, ".ocr-cache/eng.traineddata.gz"),
    path.join(root, "node_modules/@tesseract.js-data/eng/4.0.0/eng.traineddata.gz"),
  ];
  for (const candidate of cacheCandidates) {
    if (fs.existsSync(candidate)) {
      const bytes = fs.readFileSync(candidate);
      if (sha256(bytes) === ENG_TRAINEDDATA_SHA256) {
        fs.writeFileSync(tessdataOut, bytes);
        return `${path.relative(root, candidate)} (cache)`;
      }
      console.warn(`[copy-ocr] ignoring cached ${path.relative(root, candidate)} — sha256 mismatch`);
    }
  }
  if (typeof fetch !== "function") {
    throw new Error("No cached eng.traineddata.gz and this Node has no fetch; cannot pin-download the OCR language data.");
  }
  const response = await fetch(ENG_TRAINEDDATA_URL);
  if (!response.ok) throw new Error(`Downloading eng.traineddata.gz failed: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = sha256(bytes);
  if (digest !== ENG_TRAINEDDATA_SHA256) {
    throw new Error(`eng.traineddata.gz sha256 mismatch: expected ${ENG_TRAINEDDATA_SHA256}, got ${digest}`);
  }
  fs.writeFileSync(tessdataOut, bytes);
  fs.mkdirSync(path.join(root, ".ocr-cache"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ocr-cache/eng.traineddata.gz"), bytes);
  return `${ENG_TRAINEDDATA_URL} (sha256-verified download)`;
}

(async () => {
  try {
    const source = await fetchEngTraineddata();
    total += fs.statSync(tessdataOut).size;
    console.log(`Assembled self-hosted OCR engine → dist/tesseract (${(total / 1024 / 1024).toFixed(1)} MB; eng data: ${source})`);
  } catch (error) {
    console.error(`[copy-ocr] ${error.message}`);
    process.exit(1);
  }
})();

/**
 * Single source of truth for OCR engine loading.
 *
 * The Tesseract worker script and WebAssembly core are self-hosted from
 * /tesseract/ (see scripts/copy-ocr.cjs), so the engine download — and the
 * English language data committed at /tesseract/tessdata/ — never leaves this
 * origin. Non-English language data still comes from the pinned CDN hosts and
 * is disclosed in the privacy page and the OCR tool UI.
 */
type TesseractModule = typeof import("tesseract.js");
export type OcrWorker = Awaited<ReturnType<TesseractModule["createWorker"]>>;
export type CreateOcrWorker = TesseractModule["createWorker"];

export interface OcrEnginePaths {
  workerPath: string;
  corePath: string;
  langPath: string;
}

const BASE = import.meta.env.BASE_URL;
const ENGINE_BASE = `${BASE}tesseract`;

/** Pinned fallback hosts for languages that are not vendored locally. */
export const OCR_CDN_LANG_PATH = "https://tessdata.projectnaptha.com/4.0.0";

/** Language data vendored into the app bundle; everything else uses the CDN. */
const VENDORED_LANGUAGES = new Set(["eng"]);

export function ocrEnginePaths(language: string): OcrEnginePaths {
  return {
    workerPath: `${ENGINE_BASE}/worker.min.js`,
    corePath: `${ENGINE_BASE}/core`,
    langPath: VENDORED_LANGUAGES.has(language) ? `${ENGINE_BASE}/tessdata` : OCR_CDN_LANG_PATH,
  };
}

/**
 * Creates a Tesseract worker whose script, WASM core and (for English) language
 * data all load same-origin. OEM is fixed to 1 (LSTM only), matching the core
 * variants the build ships.
 */

/** Languages offered by the OCR tools. English data is vendored on-origin;
 * the rest download their traineddata once from the pinned CDN host. */
export const OCR_LANGUAGES = [
  { code: "eng", name: "English" },
  { code: "deu", name: "German" },
  { code: "fra", name: "French" },
  { code: "spa", name: "Spanish" },
  { code: "ita", name: "Italian" },
  { code: "por", name: "Portuguese" },
  { code: "nld", name: "Dutch" },
  { code: "pol", name: "Polish" },
  { code: "swe", name: "Swedish" },
  { code: "tur", name: "Turkish" },
  { code: "rus", name: "Russian" },
  { code: "ukr", name: "Ukrainian" },
  { code: "ara", name: "Arabic" },
  { code: "hin", name: "Hindi" },
  { code: "chi_sim", name: "Chinese (Simplified)" },
  { code: "chi_tra", name: "Chinese (Traditional)" },
  { code: "jpn", name: "Japanese" },
  { code: "kor", name: "Korean" },
] as const;

export async function createOcrWorker(
  createWorker: CreateOcrWorker,
  language: string,
  options: { logger?: (message: { status: string; progress?: number }) => void } = {},
): Promise<OcrWorker> {
  const paths = ocrEnginePaths(language);
  return createWorker(language, 1, {
    workerPath: paths.workerPath,
    corePath: paths.corePath,
    langPath: paths.langPath,
    ...(options.logger ? { logger: options.logger } : {}),
  });
}

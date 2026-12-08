/**
 * Pure pixel math for the page-tuning tools (Trim margins, Deskew, Grayscale).
 *
 * Everything here works on plain `{ data, width, height }` RGBA buffers so the
 * math is unit-testable without a canvas; the tools feed it pixels rendered by
 * pdf.js and write results back to a canvas.
 */

export interface PixelBuffer {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

/** Rec. 601 luma — the classic conversion used by JPEG and most scan filters. */
export function luma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

export interface BBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Bounding box of "content" (anything darker than `threshold` luma) in pixels.
 * Alpha is honoured: fully transparent pixels never count as content.
 * Returns null for a blank page.
 */
export function contentBBox(pixels: PixelBuffer, threshold = 240): BBox | null {
  const { data, width, height } = pixels;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      const alpha = data[row + x * 4 + 3];
      if (alpha < 16) continue;
      const value = luma(data[row + x * 4], data[row + x * 4 + 1], data[row + x * 4 + 2]);
      if (value < threshold) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  return { x0, y0, x1, y1 };
}

/**
 * Grow `bbox` by `margin` pixels, clamped to the buffer. Returns null when
 * the grown box would be degenerate (zero area).
 */
export function expandBBox(bbox: BBox, margin: number, width: number, height: number): BBox | null {
  const x0 = Math.max(0, Math.round(bbox.x0 - margin));
  const y0 = Math.max(0, Math.round(bbox.y0 - margin));
  const x1 = Math.min(width - 1, Math.round(bbox.x1 + margin));
  const y1 = Math.min(height - 1, Math.round(bbox.y1 + margin));
  if (x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, x1, y1 };
}

/** Union of several boxes — for a uniform trim across pages. */
export function unionBBox(boxes: (BBox | null)[]): BBox | null {
  const present = boxes.filter((b): b is BBox => b !== null);
  if (!present.length) return null;
  return {
    x0: Math.min(...present.map((b) => b.x0)),
    y0: Math.min(...present.map((b) => b.y0)),
    x1: Math.max(...present.map((b) => b.x1)),
    y1: Math.max(...present.map((b) => b.y1)),
  };
}

export interface SkewPoint {
  x: number;
  y: number;
}

/**
 * Extract ink pixels (dark + opaque) for skew estimation. Sub-samples on a
 * grid and skips near-blank rows so huge scanned pages stay fast. Max ~40k
 * points keeps the angle search well under a second.
 */
export function inkPoints(pixels: PixelBuffer, threshold = 200): SkewPoint[] {
  const { data, width, height } = pixels;
  const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / 40000)));
  const points: SkewPoint[] = [];
  for (let y = 0; y < height; y += step) {
    const row = y * width * 4;
    for (let x = 0; x < width; x += step) {
      if (data[row + x * 4 + 3] < 16) continue;
      const value = luma(data[row + x * 4], data[row + x * 4 + 1], data[row + x * 4 + 2]);
      if (value < threshold) points.push({ x, y });
    }
  }
  return points;
}

/**
 * Estimate how far the content is tilted clockwise (degrees, positive =
 * tilted clockwise in y-down screen space, i.e. lines slope down to the
 * right) with the projection-profile method: the angle that makes horizontal
 * ink projections "spikiest" is the one where text lines align. Two passes —
 * coarse ±`range`° in 1° steps, fine ±1° in 0.1° steps.
 */
export function estimateSkewAngle(points: SkewPoint[], opts: { range?: number; height?: number; binScale?: number } = {}): number {
  const { range = 12, binScale = 1 } = opts;
  if (points.length < 30) return 0;
  // Bin scale relative to the ink's vertical extent (passed in or derived).
  const extent = opts.height ?? Math.max(...points.map((point) => point.y)) + 1;
  const maxBins = Math.ceil(extent * binScale) + 2;

  const score = (angleDeg: number): number => {
    const rad = (angleDeg * Math.PI) / 180;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    const bins = new Float64Array(maxBins);
    for (const point of points) {
      const y = Math.round(point.x * sin + point.y * cos);
      const index = y < 0 ? 0 : y >= maxBins ? maxBins - 1 : y;
      bins[index] += 1;
    }
    // Sum of squares — maximal when ink concentrates in few rows (aligned lines).
    let total = 0;
    for (let i = 0; i < maxBins; i++) total += bins[i] * bins[i];
    return total;
  };

  let best = 0;
  let bestScore = score(0);
  for (let angle = -range; angle <= range; angle += 1) {
    const value = score(angle);
    if (value > bestScore) {
      bestScore = value;
      best = angle;
    }
  }
  const fineFrom = best - 1;
  for (let angle = fineFrom; angle <= best + 1; angle += 0.1) {
    const value = score(angle);
    if (value > bestScore) {
      bestScore = value;
      best = Math.round(angle * 10) / 10;
    }
  }
  // The projection y' = x·sin(a) + y·cos(a) aligns at a = -tilt, so flip the
  // sign to report the clockwise tilt itself.
  return -best;
}

/**
 * Grayscale conversion in place (or to a separate buffer). `mode "bw"` maps
 * everything above `threshold` to white and below to black. `brightness`
 * shifts every pixel (-100…100) and `contrast` expands or compresses the tonal
 * range around mid-grey (-100…100); both are applied before the black & white
 * threshold so a dark scan can be lifted above the cut-off.
 */
export function toGrayscale(
  data: Uint8ClampedArray,
  opts: { mode?: "gray" | "bw"; threshold?: number; brightness?: number; contrast?: number } = {},
): void {
  const mode = opts.mode ?? "gray";
  const threshold = opts.threshold ?? 170;
  const brightness = opts.brightness ?? 0;
  const contrast = opts.contrast ?? 0;
  const hasAdjust = brightness !== 0 || contrast !== 0;
  // Classic contrast curve on a -255…255 pivot: ±100 slider maps to ±255, so
  // full contrast never sign-flips a pixel, it only pins it to white/black.
  const factor = (259 * (contrast * 2.55 + 255)) / (255 * (259 - contrast * 2.55));
  for (let i = 0; i < data.length; i += 4) {
    let value = luma(data[i], data[i + 1], data[i + 2]);
    if (hasAdjust) value = (value - 128) * factor + 128 + brightness;
    const out = mode === "bw" ? (value < threshold ? 0 : 255) : value;
    data[i] = out;
    data[i + 1] = out;
    data[i + 2] = out;
  }
}

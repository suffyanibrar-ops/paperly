import { describe, expect, it } from "vitest";
import { contentBBox, estimateSkewAngle, expandBBox, inkPoints, luma, toGrayscale, unionBBox, type PixelBuffer } from "@/lib/pageRaster";

function makeBuffer(width: number, height: number, fill: (x: number, y: number) => [number, number, number, number]): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = fill(x, y);
      const index = (y * width + x) * 4;
      data[index] = r;
      data[index + 1] = g;
      data[index + 2] = b;
      data[index + 3] = a;
    }
  }
  return { data, width, height };
}

describe("contentBBox", () => {
  it("finds the ink rectangle on a white page", () => {
    const pixels = makeBuffer(50, 40, (x, y) => (x >= 10 && x < 30 && y >= 5 && y < 20 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
    expect(contentBBox(pixels)).toEqual({ x0: 10, y0: 5, x1: 29, y1: 19 });
  });

  it("returns null for a blank page", () => {
    const pixels = makeBuffer(20, 20, () => [250, 250, 250, 255]);
    expect(contentBBox(pixels)).toBeNull();
  });

  it("honours the threshold: light grey content counts only when loose", () => {
    const pixels = makeBuffer(20, 20, () => [243, 243, 243, 255]);
    expect(contentBBox(pixels, 240)).toBeNull();
    expect(contentBBox(pixels, 252)).toEqual({ x0: 0, y0: 0, x1: 19, y1: 19 });
  });

  it("ignores transparent pixels", () => {
    const pixels = makeBuffer(10, 10, (x, y) => (x === 0 ? [255, 0, 0, 0] : [0, 0, 0, 255]));
    expect(contentBBox(pixels)).toEqual({ x0: 1, y0: 0, x1: 9, y1: 9 });
  });
});

describe("expandBBox / unionBBox", () => {
  it("grows and clamps", () => {
    expect(expandBBox({ x0: 2, y0: 3, x1: 8, y1: 9 }, 5, 20, 20)).toEqual({ x0: 0, y0: 0, x1: 13, y1: 14 });
    expect(expandBBox({ x0: 0, y0: 0, x1: 1, y1: 1 }, 0, 2, 2)).toEqual({ x0: 0, y0: 0, x1: 1, y1: 1 });
  });

  it("returns null when the grown box collapses", () => {
    expect(expandBBox({ x0: 0, y0: 0, x1: 0, y1: 0 }, 0, 1, 1)).toBeNull();
  });

  it("unions boxes", () => {
    expect(unionBBox([{ x0: 2, y0: 4, x1: 6, y1: 8 }, { x0: 0, y0: 5, x1: 4, y1: 10 }, null])).toEqual({ x0: 0, y0: 4, x1: 6, y1: 10 });
    expect(unionBBox([null])).toBeNull();
  });
});

describe("estimateSkewAngle", () => {
  it("recovers a 5° clockwise tilt", () => {
    // Lines drawn with y = x·tan(5°) + offset in y-down screen space.
    const points = [];
    for (let offset = 20; offset < 300; offset += 40) {
      for (let x = 0; x < 400; x += 3) {
        points.push({ x, y: offset + x * Math.tan((5 * Math.PI) / 180) });
      }
    }
    const angle = estimateSkewAngle(points, { height: 320 });
    expect(Math.abs(angle - 5)).toBeLessThan(0.35);
  });

  it("returns 0 for straight text", () => {
    const points = [];
    for (let offset = 20; offset < 300; offset += 40) {
      for (let x = 0; x < 400; x += 3) points.push({ x, y: offset });
    }
    expect(Math.abs(estimateSkewAngle(points, { height: 320 }))).toBeLessThan(0.11);
  });

  it("gives up quietly on too little ink", () => {
    expect(estimateSkewAngle([{ x: 1, y: 1 }])).toBe(0);
  });

  it("inkPoints sub-samples and finds dark pixels", () => {
    const pixels = makeBuffer(100, 100, (x, y) => (x > 50 && y < 50 ? [30, 30, 30, 255] : [255, 255, 255, 255]));
    const points = inkPoints(pixels);
    expect(points.length).toBeGreaterThan(0);
    expect(points.every((p) => p.x > 50 && p.y < 50)).toBe(true);
  });
});

describe("toGrayscale", () => {
  it("converts to luma gray", () => {
    const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 10, 20, 30, 255]);
    toGrayscale(data);
    expect(data[0]).toBeCloseTo(luma(255, 0, 0), 0);
    expect(data[4]).toBeCloseTo(luma(0, 255, 0), 0);
    expect(data[8]).toBeCloseTo(luma(10, 20, 30), 0);
    expect(data[1]).toBe(data[0]);
  });

  it("thresholds to pure black and white", () => {
    const data = new Uint8ClampedArray([200, 200, 200, 255, 100, 100, 100, 255]);
    toGrayscale(data, { mode: "bw", threshold: 170 });
    expect([data[0], data[4]]).toEqual([255, 0]);
  });

  it("plain gray output is untouched when no adjustments are set", () => {
    const data = new Uint8ClampedArray([123, 45, 67, 255]);
    toGrayscale(data, { brightness: 0, contrast: 0 });
    expect(data[0]).toBeCloseTo(luma(123, 45, 67), 0);
    expect([data[1], data[2]]).toEqual([data[0], data[0]]);
  });

  it("brightness lifts dark scans above the black & white threshold", () => {
    const data = new Uint8ClampedArray([100, 100, 100, 255]);
    toGrayscale(data, { mode: "bw", threshold: 170, brightness: 80 });
    expect(data[0]).toBe(255);
  });

  it("contrast pushes light pixels whiter and dark pixels darker", () => {
    const data = new Uint8ClampedArray([160, 160, 160, 255, 90, 90, 90, 255]);
    toGrayscale(data, { contrast: 80 });
    expect(data[0]).toBeGreaterThan(160);
    expect(data[4]).toBeLessThan(90);
  });

  it("clamps extreme adjustments instead of flipping sign", () => {
    const data = new Uint8ClampedArray([160, 160, 160, 255, 90, 90, 90, 255]);
    toGrayscale(data, { contrast: 100, brightness: -100 });
    expect(data[0]).toBeLessThanOrEqual(255);
    expect(data[4]).toBeGreaterThanOrEqual(0);
  });
});

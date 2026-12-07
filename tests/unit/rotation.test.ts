import { describe, expect, it } from "vitest";
import { normalizeRotation, visualMapper } from "@/lib/rotation";

/** Known corner correspondences for each /Rotate value (A4-ish 595×842 page).
 * Rotating a sheet 90° clockwise moves its bottom-left corner to the top-left
 * of the visual page, and so on. */
describe("visualMapper", () => {
  const W = 595;
  const H = 842;

  it("is identity for unrotated pages", () => {
    const map = visualMapper(W, H, 0);
    expect(map.visualWidth).toBe(W);
    expect(map.visualHeight).toBe(H);
    expect(map.toPage(100, 200)).toEqual({ x: 100, y: 200 });
    expect(map.drawAngle(35)).toBe(35);
  });

  it("maps corners for /Rotate 90 (clockwise display)", () => {
    const map = visualMapper(W, H, 90);
    expect(map.visualWidth).toBe(H);
    expect(map.visualHeight).toBe(W);
    // Visual top-left = PDF bottom-left; visual size (H, W).
    expect(map.toPage(0, W)).toEqual({ x: 0, y: 0 });
    // Visual top-right = PDF top-left.
    expect(map.toPage(H, W)).toEqual({ x: 0, y: H });
    // Visual bottom-left = PDF bottom-right.
    expect(map.toPage(0, 0)).toEqual({ x: W, y: 0 });
    // Visual bottom-right = PDF top-right.
    expect(map.toPage(H, 0)).toEqual({ x: W, y: H });
    // Horizontal visual text needs a +90° PDF draw angle.
    expect(map.drawAngle(0)).toBe(90);
  });

  it("maps corners for /Rotate 180", () => {
    const map = visualMapper(W, H, 180);
    expect(map.visualWidth).toBe(W);
    expect(map.visualHeight).toBe(H);
    expect(map.toPage(0, 0)).toEqual({ x: W, y: H });
    expect(map.toPage(W, H)).toEqual({ x: 0, y: 0 });
    expect(map.drawAngle(35)).toBe(215);
  });

  it("maps corners for /Rotate 270 (counter-clockwise display)", () => {
    const map = visualMapper(W, H, 270);
    expect(map.visualWidth).toBe(H);
    expect(map.visualHeight).toBe(W);
    // Visual bottom-right = PDF bottom-left.
    expect(map.toPage(H, 0)).toEqual({ x: 0, y: 0 });
    // Visual top-right = PDF top-left... rotated CCW: top-left corner of the
    // sheet becomes bottom-left? Verified against the pdf.js viewport matrix.
    expect(map.toPage(0, 0)).toEqual({ x: 0, y: H });
    expect(map.drawAngle(0)).toBe(270);
  });

  it("normalises arbitrary angles to the nearest quarter", () => {
    expect(normalizeRotation(450)).toBe(90);
    expect(normalizeRotation(-90)).toBe(270);
    expect(normalizeRotation(723)).toBe(0);
  });
});

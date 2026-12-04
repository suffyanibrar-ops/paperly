/**
 * Rotation-aware page placement.
 *
 * Pages with /Rotate 90/180/270 display rotated, but drawing coordinates are
 * always in unrotated PDF user space. Any tool that stamps content at a
 * "visual" position (watermark, Bates numbers, headers/footers) must map
 * visual coordinates back to user space or the stamp lands on the wrong side.
 */

export interface VisualMapper {
  /** Visual page size after rotation. */
  visualWidth: number;
  visualHeight: number;
  /** Content rotation in degrees (0/90/180/270). */
  rotation: number;
  /** Visual point → PDF user-space point (both y-up). */
  toPage: (vx: number, vy: number) => { x: number; y: number };
  /** Angle a stamp must be drawn at in PDF space to appear at `visualAngle`
   * (counter-clockwise, degrees) on screen. */
  drawAngle: (visualAngle: number) => number;
}

export function normalizeRotation(angle: number): 0 | 90 | 180 | 270 {
  const normalized = ((((Math.round(angle / 90) * 90) % 360) + 360) % 360) as 0 | 90 | 180 | 270;
  return normalized;
}

export function visualMapper(pageWidth: number, pageHeight: number, rotation: number): VisualMapper {
  const r = normalizeRotation(rotation);
  const swap = r === 90 || r === 270;
  const visualWidth = swap ? pageHeight : pageWidth;
  const visualHeight = swap ? pageWidth : pageHeight;
  return {
    visualWidth,
    visualHeight,
    rotation: r,
    toPage: (vx: number, vy: number) => {
      switch (r) {
        case 90:
          return { x: pageWidth - vy, y: vx };
        case 180:
          return { x: pageWidth - vx, y: pageHeight - vy };
        case 270:
          return { x: vy, y: pageHeight - vx };
        default:
          return { x: vx, y: vy };
      }
    },
    drawAngle: (visualAngle: number) => visualAngle + r,
  };
}

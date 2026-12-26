/** Stroke width on the map in metres, limited to these pixel values. */
const WIDTH_M = 15;
const MIN_WIDTH_PX = 3;
const MAX_WIDTH_PX = 9;

/** Stroke width in pixels: grows while zooming in but never covers the map. */
export function strokeWidth(pixelsPerMeter: number): number {
  return Math.max(MIN_WIDTH_PX, Math.min(MAX_WIDTH_PX, WIDTH_M * pixelsPerMeter));
}

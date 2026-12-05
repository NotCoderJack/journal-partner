/**
 * Pure math helpers behind the timeline image lightbox. Kept free of any
 * Obsidian/DOM imports so unit tests can bundle this file directly.
 */

export const MIN_SCALE = 1;
export const MAX_SCALE = 6;
export const DOUBLE_TAP_SCALE = 2.5;

export interface Transform {
  x: number;
  y: number;
  scale: number;
}

/** Clamp a zoom level into the supported range (NaN → 1x, ±Infinity clamps). */
export function clampScale(scale: number): number {
  if (Number.isNaN(scale)) return MIN_SCALE;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/**
 * Zoom around a viewport point: the content point currently under (px, py)
 * stays under it while the scale multiplies by `factor`.
 */
export function zoomAroundPoint(t: Transform, factor: number, px: number, py: number): Transform {
  const scale = clampScale(t.scale * factor);
  const applied = scale / t.scale;
  return {
    scale,
    x: px - (px - t.x) * applied,
    y: py - (py - t.y) * applied,
  };
}

/** Normalize `-0` to `+0` so consumers never see signed zero. */
function normalizeZero(v: number): number {
  return v === 0 ? 0 : v;
}

/**
 * Clamp panning so the scaled image never leaves empty gaps inside the
 * viewport. Content smaller than the viewport stays centred (x = y = 0).
 */
export function clampTranslate(
  t: Transform,
  viewW: number,
  viewH: number,
  contentW: number,
  contentH: number,
): Transform {
  const maxX = Math.max(0, (contentW * t.scale - viewW) / 2);
  const maxY = Math.max(0, (contentH * t.scale - viewH) / 2);
  return {
    scale: t.scale,
    x: normalizeZero(Math.min(maxX, Math.max(-maxX, t.x))),
    y: normalizeZero(Math.min(maxY, Math.max(-maxY, t.y))),
  };
}

/** A short, mostly-still pointer gesture counts as a tap. */
export function isTap(startedAt: number, endedAt: number, dx: number, dy: number): boolean {
  return endedAt - startedAt <= 300 && Math.hypot(dx, dy) <= 12;
}

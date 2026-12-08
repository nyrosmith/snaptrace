/** Shared helpers for the exporters. */
import type { Obj } from '../types.ts';

/** Bounding box of the objects: origin and size of every export. */
export function exportFrame(objs: readonly Obj[]): { x0: number; y0: number; w: number; h: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const o of objs) { x0 = Math.min(x0, o.bbox[0]); y0 = Math.min(y0, o.bbox[1]); x1 = Math.max(x1, o.bbox[2]); y1 = Math.max(y1, o.bbox[3]); }
  return { x0, y0, w: x1 - x0, h: y1 - y0 };
}


/** Number with at most three decimals, no trailing zeros. */
export const f3 = (v: number): string => (Math.round(v * 1000) / 1000).toString();


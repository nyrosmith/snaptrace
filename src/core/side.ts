/**
 * Side view of a part: its outline from a photo with the part tipped onto its side, in the
 * coordinates of the side sketch (x along the part from its left end, z up from the table).
 */
import type { Obj, Prim, Pt, Ring } from './types.ts';

export interface SideProfile { outline: Ring; length: number; height: number }

/**
 * `flipX` mirrors left/right, `flipZ` top/bottom. Without flips the sheet's upward direction
 * (towards the top edge of the sheet) is up in the part.
 */
export function sideProfile(o: Obj, flipX: boolean, flipZ: boolean): SideProfile {
  const [x0, y0, x1, y1] = o.bbox, L = x1 - x0, H = y1 - y0;
  const f = ([x, y]: Pt): Pt => {
    const u = x - x0, v = y1 - y; // sheet y points down
    return [flipX ? L - u : u, flipZ ? H - v : v];
  };
  // an odd number of reflections reverses arcs (the y flip is one)
  const mirror = !(flipX !== flipZ);
  const prims: Prim[] | null = o.outer.prims ? o.outer.prims.map((p): Prim => p.t === 'line' ? { ...p, a: f(p.a), b: f(p.b) }
    : p.t === 'arc' ? { ...p, a: f(p.a), b: f(p.b), c: f(p.c), sweep: mirror ? -p.sweep : p.sweep } : { ...p, c: f(p.c) }) : null;
  const outline: Ring = o.outer.map(f);
  outline.prims = prims;
  return { outline, length: L, height: H };
}

/**
 * Transfer format between worker and UI. Rings carry their fitted primitives as array
 * properties, which structured cloning drops; they travel as plain objects instead.
 */
import type { Geometry, Obj, Prim, Pt, Ring } from './types.ts';

export interface WireRing { pts: Pt[]; prims: Prim[] | null; dense: Pt[] | null }
export type WireObj = Omit<Obj, 'outer' | 'holes' | 'clearance'> & { outer: WireRing; holes: WireRing[]; clearance?: WireRing };
export type WireGeometry = Omit<Geometry, 'objects' | 'side'> & { objects: WireObj[]; side?: WireGeometry | null };

export function ringToWire(r: Ring): WireRing {
  return { pts: Array.from(r), prims: r.prims ?? null, dense: r.dense ?? null };
}

export function ringFromWire(w: WireRing): Ring {
  const r: Ring = w.pts.slice();
  r.prims = w.prims;
  if (w.dense) r.dense = w.dense;
  return r;
}

export function geometryToWire(G: Geometry): WireGeometry {
  return { ...G, side: G.side ? geometryToWire(G.side) : null, objects: G.objects.map(o => ({ ...o, outer: ringToWire(o.outer), holes: o.holes.map(ringToWire), clearance: o.clearance && ringToWire(o.clearance) })) };
}

export function geometryFromWire(G: WireGeometry): Geometry {
  return { ...G, side: G.side ? geometryFromWire(G.side) : null, objects: G.objects.map(o => ({ ...o, outer: ringFromWire(o.outer), holes: o.holes.map(ringFromWire), clearance: o.clearance && ringFromWire(o.clearance) })) };
}

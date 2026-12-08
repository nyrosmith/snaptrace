/**
 * Pure operations on fitted shapes: final transform, alignment, standard sizes,
 * measurements. Shared by the worker and the UI (editor).
 */
import { lineIntersect, minAreaRect, pointDist, ringArea, ringCentroid, ringPerimeter } from './geom.ts';
import { arcThrough } from './fit.ts';
import type { Line, Obj, Prim, Pt, Ring, Shape, Xf } from './types.ts';

/* ---------- final transform: scale and rotation about a centre ---------- */
export function xfApply(xf: Xf, p: Pt): Pt {
  const dx = p[0] - xf.c[0], dy = p[1] - xf.c[1];
  return [xf.c[0] + xf.s * (xf.cos * dx - xf.sin * dy), xf.c[1] + xf.s * (xf.sin * dx + xf.cos * dy)];
}

export function xfInv(xf: Xf, p: Pt): Pt {
  const dx = (p[0] - xf.c[0]) / xf.s, dy = (p[1] - xf.c[1]) / xf.s;
  return [xf.c[0] + xf.cos * dx + xf.sin * dy, xf.c[1] - xf.sin * dx + xf.cos * dy];
}

export function rotatePrims(prims: Prim[], f: (p: Pt) => Pt): Prim[] {
  return prims.map((p): Prim => p.t === 'line' ? { t: 'line', a: f(p.a), b: f(p.b) }
    : p.t === 'circle' ? { ...p, c: f(p.c) }
    : { ...p, a: f(p.a), b: f(p.b), c: f(p.c) });
}

/** Rotation that puts the longest straight edge (or the minimum-area rectangle) on an axis. */
export function alignAngle(o: Shape): number {
  let best: Line | null = null, bl = 0;
  if (o.outer.prims) for (const p of o.outer.prims) if (p.t === 'line') { const l = pointDist(p.a, p.b); if (l > bl) { bl = l; best = p; } }
  let ang: number;
  if (best && bl > 0.15 * ringPerimeter(o.outer)) ang = Math.atan2(best.b[1] - best.a[1], best.b[0] - best.a[0]);
  else if (o.outer.prims && o.outer.prims.length === 1 && o.outer.prims[0].t === 'circle') return 0;
  else {
    const rr = minAreaRect(o.outer);
    ang = rr.angle + (rr.width < rr.height ? Math.PI / 2 : 0); // long side
  }
  // rotate the edge onto the horizontal (smallest such rotation)
  const r = -(ang - Math.round(ang / Math.PI) * Math.PI);
  return Math.abs(r) < 1e-4 ? 0 : r;
}

/* ---------- standard sizes ---------- */
export const STD_DIAMETERS = [1, 1.5, 2, 2.5, 3, 3.2, 3.3, 3.4, 3.5, 4, 4.2, 4.3, 4.5, 5, 5.3, 5.5, 6, 6.4, 6.6, 6.8, 7, 8, 8.4, 8.5, 9, 10, 10.2, 10.5, 11,
  12, 13, 14, 15, 16, 17, 18, 19, 20, 22, 24, 25, 26, 28, 30];

export function snapDiameter(d: number): number | null {
  const tol = Math.max(0.12, 0.012 * d);
  const cands = d <= 30 ? STD_DIAMETERS.concat([Math.round(d * 2) / 2]) : [Math.round(d * 2) / 2, Math.round(d)];
  let best: number | null = null;
  for (const c of cands) if (Math.abs(c - d) <= tol && (best === null || Math.abs(c - d) < Math.abs(best - d))) best = c;
  return best;
}

/**
 * Straighten lines that are within a hair of horizontal, vertical or 45° and rebuild
 * the junctions so the ring stays closed. Returns null when nothing changed or when the
 * result would move a junction too far.
 */
export function regularizePrims(prims: Prim[] | null | undefined, maxMove: number): Prim[] | null {
  if (!prims || prims.length < 2 || prims[0].t === 'circle') return null;
  const K = prims.length;
  const lines = prims.map((p): { m: Pt; u: Pt; snap: boolean; exact: boolean } | null => {
    if (p.t !== 'line') return null;
    const ang = Math.atan2(p.b[1] - p.a[1], p.b[0] - p.a[0]);
    const q = Math.PI / 4, t = Math.round(ang / q) * q;
    const tolA = (Math.round(ang / q) % 2 === 0 ? 1.0 : 0.6) * Math.PI / 180;
    const snap = Math.abs(ang - t) < tolA;
    const m: Pt = [(p.a[0] + p.b[0]) / 2, (p.a[1] + p.b[1]) / 2];
    const a2 = snap ? t : ang;
    return { m, u: [Math.cos(a2), Math.sin(a2)], snap, exact: snap && Math.round(t / q) % 2 === 0 };
  });
  if (!lines.some(l => l && l.snap)) return null;
  const J: Pt[] = [];
  for (let k = 0; k < K; k++) {
    const A = prims[k], LA = lines[k], LB = lines[(k + 1) % K];
    if (A.t === 'circle') return null;
    const old = A.b;
    let P: Pt | null = null;
    if (LA && LB && Math.abs(LA.u[0] * LB.u[0] + LA.u[1] * LB.u[1]) < Math.cos(5 * Math.PI / 180)) P = lineIntersect(LA.m, LA.u, LB.m, LB.u);
    if (!P) {
      const L = LA || LB;
      if (L) { const t = (old[0] - L.m[0]) * L.u[0] + (old[1] - L.m[1]) * L.u[1]; P = [L.m[0] + L.u[0] * t, L.m[1] + L.u[1] * t]; }
      else P = old;
    }
    if (pointDist(P, old) > maxMove) return null;
    J.push(P);
  }
  const out: Prim[] = [];
  for (let k = 0; k < K; k++) {
    const p = prims[k], a = J[(k - 1 + K) % K], b = J[k];
    if (p.t === 'circle') return null;
    if (p.t === 'line') {
      const l: Line = { t: 'line', a, b };
      const L = lines[k]!;
      if (L.exact) l.axis = Math.abs(L.u[0]) > 0.5 ? 'h' : 'v';
      out.push(l); continue;
    }
    const t0 = Math.atan2(p.a[1] - p.c[1], p.a[0] - p.c[0]) + p.sweep / 2;
    const arc = arcThrough(a, [p.c[0] + p.r * Math.cos(t0), p.c[1] + p.r * Math.sin(t0)], b);
    if (!arc) return null;
    out.push(arc);
  }
  return out;
}

export function measureObject(o: Partial<Obj> & Shape): asserts o is Obj {
  o.area = Math.abs(ringArea(o.outer)) - o.holes.reduce((s, r) => s + Math.abs(ringArea(r)), 0);
  o.perimeter = ringPerimeter(o.outer);
  const rr = minAreaRect(o.outer);
  o.size = [Math.max(rr.width, rr.height), Math.min(rr.width, rr.height)];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of o.outer) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  o.bbox = [x0, y0, x1, y1];
}


export function holeInfo(h: Ring): { d: number; round: boolean; centre: Pt; fitted?: boolean } {
  const p0 = h.prims && h.prims.length === 1 ? h.prims[0] : null;
  if (p0 && p0.t === 'circle') return { d: 2 * p0.r, round: true, centre: p0.c, fitted: true };
  const A = Math.abs(ringArea(h)), P = ringPerimeter(h), round = 4 * Math.PI * A / (P * P);
  // fitted rings are round only when they became one circle (a hexagon is ~0.91 round)
  return { d: 2 * Math.sqrt(A / Math.PI), round: !h.prims && round > 0.95, centre: ringCentroid(h) };
}

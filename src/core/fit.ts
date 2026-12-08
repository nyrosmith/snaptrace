/**
 * Shape fitting: a dense closed ring becomes lines, arcs or a single circle.
 * Greedy: from each start take the primitive that reaches furthest (lines preferred),
 * then merge, drop blurred-corner pieces and rebuild the junctions (sharp corners as
 * line intersections).
 */
import { TAU, lineIntersect, pointDist, ringPerimeter, solveLinear } from './geom.ts';
import type { Arc, Prim, Pt } from './types.ts';

type Arr = Float64Array;
export interface CircleFitResult { c: Pt; r: number; maxd: number; sweep: number; monotone: boolean }
interface Seg { t: 'line' | 'arc'; i: number; j: number; p?: Pt; u?: Pt; c?: Pt; r?: number; ok?: boolean; flat?: boolean }

/** Total-least-squares line over P[i..j]; returns max distance and the line. */
export function lineFit(X: Arr, Y: Arr, i: number, j: number): { maxd: number; p: Pt; u: Pt } {
  const n = j - i + 1;
  let mx = 0, my = 0;
  for (let k = i; k <= j; k++) { mx += X[k]; my += Y[k]; }
  mx /= n; my /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (let k = i; k <= j; k++) { const dx = X[k] - mx, dy = Y[k] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(th), uy = Math.sin(th);
  let maxd = 0;
  for (let k = i; k <= j; k++) maxd = Math.max(maxd, Math.abs(-(X[k] - mx) * uy + (Y[k] - my) * ux));
  return { maxd, p: [mx, my], u: [ux, uy] };
}

/** Algebraic circle fit (Kasa, centred) with a few geometric refinement steps. */
export function circleFit(X: Arr, Y: Arr, i: number, j: number, refine = 0): CircleFitResult | null {
  const n = j - i + 1;
  if (n < 5) return null;
  let mx = 0, my = 0;
  for (let k = i; k <= j; k++) { mx += X[k]; my += Y[k]; }
  mx /= n; my /= n;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (let k = i; k <= j; k++) {
    const u = X[k] - mx, v = Y[k] - my, uu = u * u, vv = v * v;
    suu += uu; svv += vv; suv += u * v; suuu += uu * u; svvv += vv * v; suvv += u * vv; svuu += v * uu;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-12) return null;
  const b1 = 0.5 * (suuu + suvv), b2 = 0.5 * (svvv + svuu);
  let cx = (b1 * svv - b2 * suv) / det, cy = (suu * b2 - suv * b1) / det;
  let r = Math.sqrt(cx * cx + cy * cy + (suu + svv) / n);
  cx += mx; cy += my;
  for (let it = 0; it < refine; it++) { // Gauss-Newton on the geometric distance
    let a00 = 0, a01 = 0, a02 = 0, a11 = 0, a12 = 0, a22 = 0, g0 = 0, g1 = 0, g2 = 0;
    for (let k = i; k <= j; k++) {
      const dx = X[k] - cx, dy = Y[k] - cy, d = Math.hypot(dx, dy) || 1e-12;
      const jx = -dx / d, jy = -dy / d, res = d - r;
      a00 += jx * jx; a01 += jx * jy; a02 -= jx; a11 += jy * jy; a12 -= jy; a22 += 1;
      g0 += jx * res; g1 += jy * res; g2 -= res;
    }
    const sol = solveLinear([a00, a01, a02, a01, a11, a12, a02, a12, a22], [-g0, -g1, -g2], 3);
    cx += sol[0]; cy += sol[1]; r += sol[2];
  }
  let maxd = 0, sweep = 0, absSweep = 0, prev = Math.atan2(Y[i] - cy, X[i] - cx);
  for (let k = i; k <= j; k++) {
    maxd = Math.max(maxd, Math.abs(Math.hypot(X[k] - cx, Y[k] - cy) - r));
    if (k > i) {
      const ang = Math.atan2(Y[k] - cy, X[k] - cx);
      let d = ang - prev; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU;
      sweep += d; absSweep += Math.abs(d); prev = ang;
    }
  }
  return { c: [cx, cy], r, maxd, sweep, monotone: absSweep < Math.abs(sweep) * 1.15 + 0.02 };
}

/** Points fit a circle well enough (while growing a candidate). */
export function arcFits(f: CircleFitResult | null, tol: number): boolean {
  return !!f && f.maxd <= tol && f.r > 0.3 && f.r < 2000 && f.monotone && Math.abs(f.sweep) < TAU - 0.05;
}

/** A finished candidate is a real arc: enough bulge to differ from a line. */
export function arcOk(f: CircleFitResult | null, tol: number): boolean {
  return arcFits(f, tol) && f!.r * (1 - Math.cos(Math.abs(f!.sweep) / 2)) > 2 * tol;
}

/** Furthest j such that test(i, j) holds (exponential search, then bisection). */
export function reach(i: number, last: number, minEnd: number, test: (i: number, j: number) => boolean): number {
  if (minEnd > last || !test(i, minEnd)) return -1;
  let good = minEnd, step = 4, bad = -1;
  while (good < last) {
    const cand = Math.min(last, good + step);
    if (test(i, cand)) { good = cand; step *= 2; } else { bad = cand; break; }
  }
  if (bad < 0) return good;
  while (bad - good > 1) { const mid = (good + bad) >> 1; if (test(i, mid)) good = mid; else bad = mid; }
  return good;
}

export function projectOn(prim: { t: string; p?: Pt; u?: Pt; c?: Pt; r?: number }, d: Pt): Pt {
  if (prim.t === 'line') {
    const [px, py] = prim.p!, [ux, uy] = prim.u!, t = (d[0] - px) * ux + (d[1] - py) * uy;
    return [px + ux * t, py + uy * t];
  }
  const c = prim.c!, r = prim.r!;
  const dx = d[0] - c[0], dy = d[1] - c[1], l = Math.hypot(dx, dy) || 1e-12;
  return [c[0] + dx / l * r, c[1] + dy / l * r];
}

export function circleThrough(a: Pt, m: Pt, b: Pt): { c: Pt; r: number } | null {
  const ax = a[0], ay = a[1], bx = m[0], by = m[1], cx = b[0], cy = b[1];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  return { c: [ux, uy], r: Math.hypot(ax - ux, ay - uy) };
}

/** Arc from a through m to b: centre, radius and signed sweep. */
export function arcThrough(a: Pt, m: Pt, b: Pt): Arc | null {
  const C = circleThrough(a, m, b);
  if (!C || C.r > 2000) return null;
  const ang = (p: Pt) => Math.atan2(p[1] - C.c[1], p[0] - C.c[0]);
  const ta = ang(a), tm = ang(m), tb = ang(b);
  const ccw = ((tb - ta) % TAU + TAU) % TAU, mo = ((tm - ta) % TAU + TAU) % TAU;
  return { t: 'arc', c: C.c, r: C.r, a, b, sweep: mo < ccw ? ccw : ccw - TAU };
}

/** Greedy segmentation of the ring starting at data index `start`. */
function segmentRing(X0: Float64Array, Y0: Float64Array, n: number, start: number, tol: number): { segs: Seg[]; X: Float64Array; Y: Float64Array } | null {
  const m = n + 1, X = new Float64Array(m), Y = new Float64Array(m);
  for (let k = 0; k <= n; k++) { X[k] = X0[(start + k) % n]; Y[k] = Y0[(start + k) % n]; }

  // greedy: from each start take the primitive that reaches furthest (lines preferred)
  const lineTest = (i: number, j: number) => lineFit(X, Y, i, j).maxd <= tol;
  const arcTest = (i: number, j: number) => arcFits(circleFit(X, Y, i, j), tol);
  let segs: Seg[] = [];
  for (let i = 0; i < m - 1;) {
    const jl = Math.max(i + 1, reach(i, m - 1, Math.min(m - 1, i + 2), lineTest));
    let ja = reach(i, m - 1, Math.min(m - 1, i + 6), arcTest);
    if (ja > 0 && !arcOk(circleFit(X, Y, i, ja), tol)) ja = -1;
    if (ja > 0 && ja - i > (jl - i) * 1.15 + 3) { segs.push({ t: 'arc', i, j: ja }); i = ja; }
    else { segs.push({ t: 'line', i, j: jl }); i = jl; }
  }
  const segLen = (s: Seg) => { let l = 0; for (let k = s.i + 1; k <= s.j; k++) l += Math.hypot(X[k] - X[k - 1], Y[k] - Y[k - 1]); return l; };
  const fitSeg = (s: Seg): Seg => {
    if (s.t === 'line') { const f = lineFit(X, Y, s.i, s.j); s.p = f.p; s.u = f.u; s.ok = f.maxd <= tol; }
    else {
      const f = circleFit(X, Y, s.i, s.j, 2); s.ok = arcFits(f, tol);
      if (f) { s.c = f.c; s.r = f.r; s.flat = f.r * (1 - Math.cos(Math.min(Math.PI, Math.abs(f.sweep)) / 2)) <= 2 * tol; }
    }
    return s;
  };
  // merge neighbours of the same kind when the combined fit still holds
  const tryMerge = () => {
    for (let k = 0; k + 1 < segs.length; k++) {
      const A = segs[k], B = segs[k + 1];
      if (A.t !== B.t) continue;
      const M = fitSeg({ t: A.t, i: A.i, j: B.j });
      const Au = A.u as Pt, Bu = B.u as Pt;
      if (!M.ok && A.t === 'line' && Math.abs(Au[0] * Bu[0] + Au[1] * Bu[1]) > Math.cos(1.5 * Math.PI / 180)
          && lineFit(X, Y, A.i, B.j).maxd <= 1.5 * tol) M.ok = true;
      if (!M.ok && A.t === 'arc' && A.c && B.c && pointDist(A.c, B.c) < Math.max(0.5, 0.05 * A.r!) && Math.abs(A.r! - B.r!) < Math.max(0.3, 0.03 * A.r!)) {
        const f = circleFit(X, Y, A.i, B.j, 2);
        if (f && f.maxd <= 1.5 * tol && f.monotone) { M.ok = true; M.c = f.c; M.r = f.r; M.flat = false; }
      }
      if (M.ok) { segs.splice(k, 2, M); return true; }
    }
    return false;
  };
  segs.forEach(fitSeg);
  while (tryMerge());
  // arcs that hardly bulge are lines
  segs = segs.map(s => s.t === 'arc' && s.flat ? fitSeg({ t: 'line', i: s.i, j: s.j }) : s);
  while (tryMerge());
  // drop tiny pieces (blurred corners); the neighbours meet at their intersection instead
  const minLen = Math.max(0.4, 3 * tol);
  segs = segs.filter(s => segs.length <= 2 || (segLen(s) >= minLen && !(s.t === 'arc' && s.r! < 0.75)));
  // short pieces between two non-parallel lines are blurred or clipped corners: let the lines meet
  const cornerLen = Math.max(2, 15 * tol);
  for (let changed = true; changed && segs.length > 3;) {
    changed = false;
    for (let k = 0; k < segs.length; k++) {
      const P = segs[(k - 1 + segs.length) % segs.length], S = segs[k], N = segs[(k + 1) % segs.length];
      const l = segLen(S);
      if (P.t !== 'line' || N.t !== 'line') continue;
      const Pu = P.u!, Nu = N.u!;
      const cosPN = Math.abs(Pu[0] * Nu[0] + Pu[1] * Nu[1]);
      if (cosPN > Math.cos(20 * Math.PI / 180)) continue; // the neighbours must form a real corner
      const shortCorner = l < cornerLen && segLen(P) >= 2 * l && segLen(N) >= 2 * l;
      // a slight kink at the end of a much longer line (corner blur, perspective clipping)
      const kink = S.t === 'line' && l < Math.max(3, 20 * tol) && [P, N].some(Q =>
        segLen(Q) > 5 * l && Math.abs(S.u![0] * Q.u![0] + S.u![1] * Q.u![1]) > Math.cos(12 * Math.PI / 180));
      if (!shortCorner && !kink) continue;
      segs.splice(k, 1); changed = true; break;
    }
  }
  if (segs.length < 2) return null;
  while (tryMerge());
  if (segs.length > n / 3) return null; // no real simplification
  return { segs, X, Y };

}

/**
 * Fit a closed ring. Returns an array of primitives, or null when nothing better than
 * the polyline was found.
 */
export function fitRing(ring: readonly Pt[], tol: number): Prim[] | null {
  const n = ring.length;
  if (n < 12) return null;
  const X0 = new Float64Array(n), Y0 = new Float64Array(n);
  ring.forEach(([x, y], k) => { X0[k] = x; Y0[k] = y; });
  // a single circle?
  const full = circleFit(X0, Y0, 0, n - 1, 3);
  if (full && full.maxd <= tol && Math.abs(Math.abs(full.sweep) - TAU) < 0.3 && full.r > 0.3)
    return [{ t: 'circle', c: full.c, r: full.r }];

  // start at the sharpest corner, so that no primitive has to wrap around the seam
  const L = ringPerimeter(ring), step = Math.max(1, Math.round(0.5 / (L / n)));
  let start = 0, best = -1;
  for (let k = 0; k < n; k++) {
    const p = ring[(k - step + n) % n], q = ring[k], r = ring[(k + step) % n];
    const a1 = Math.atan2(q[1] - p[1], q[0] - p[0]), a2 = Math.atan2(r[1] - q[1], r[0] - q[0]);
    let d = Math.abs(a2 - a1); if (d > Math.PI) d = TAU - d;
    if (d > best) { best = d; start = k; }
  }
  // Without a sharp corner the seam may cut a primitive in two: start again at a
  // line/arc transition of the first result.
  let res = segmentRing(X0, Y0, n, start, tol);
  if (res && best < 30 * Math.PI / 180) {
    const S = res.segs, k = S.findIndex((q, i) => i + 1 < S.length && q.t !== S[i + 1].t);
    const again = k >= 0 ? segmentRing(X0, Y0, n, (start + S[k].j) % n, tol) : null;
    if (again && again.segs.length <= S.length) res = again;
  }
  if (!res) return null;
  const { segs, X, Y } = res;

  // junctions between consecutive primitives
  const K = segs.length, J: Pt[] = new Array(K);
  for (let k = 0; k < K; k++) {
    const A = segs[k], B = segs[(k + 1) % K];
    const di = k + 1 < K ? Math.round((A.j + B.i) / 2) : 0; // data index at the joint
    const d: Pt = [X[di], Y[di]];
    let P: Pt | null = null;
    if (A.t === 'line' && B.t === 'line') {
      const cosang = Math.abs(A.u![0] * B.u![0] + A.u![1] * B.u![1]);
      if (cosang < Math.cos(8 * Math.PI / 180)) {
        const q = lineIntersect(A.p!, A.u!, B.p!, B.u!);
        if (q && pointDist(q, d) < Math.max(2, 10 * tol)) P = q;
      }
    }
    if (!P && A.t !== B.t) {
      // line meeting an arc tangentially: the joint is the foot of the arc centre on the line
      const Ln = A.t === 'line' ? A : B, C = A.t === 'line' ? B : A;
      const c = C.c!, u = Ln.u!, p = Ln.p!, t = (c[0] - p[0]) * u[0] + (c[1] - p[1]) * u[1];
      const f: Pt = [p[0] + t * u[0], p[1] + t * u[1]], dist = pointDist(f, c);
      // only for a real tangent: line at distance r from the centre
      if (Math.abs(dist - C.r!) < 1.5 * tol && pointDist(f, d) < Math.max(1.5, 0.3 * C.r!)) P = f;
    }
    if (!P) { const pa = projectOn(A, d), pb = projectOn(B, d); P = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2]; }
    J[k] = P;
  }
  const prims: Prim[] = [];
  for (let k = 0; k < K; k++) {
    const s = segs[k], a = J[(k - 1 + K) % K], b = J[k];
    if (s.t === 'line') { prims.push({ t: 'line', a, b }); continue; }
    const mid = projectOn(s, [X[(s.i + s.j) >> 1], Y[(s.i + s.j) >> 1]]);
    const arc = arcThrough(a, mid, b);
    prims.push(arc && Math.abs(arc.r - s.r!) < Math.max(0.5, 0.2 * s.r!) ? arc : { t: 'line', a, b });
  }
  // two straight pieces cannot close a ring
  if (prims.length < 3 && prims.every(p => p.t === 'line')) return null;
  return prims;
}

/** Dense polyline of primitives (chord error ≤ 0.005 mm). */
export function samplePrims(prims: readonly Prim[]): Pt[] {
  const out: Pt[] = [];
  const arcPts = (c: Pt, r: number, t0: number, sweep: number, inclEnd: boolean) => {
    const dt = 2 * Math.acos(Math.max(-1, 1 - 0.005 / Math.max(r, 0.01)));
    const nn = Math.max(2, Math.ceil(Math.abs(sweep) / dt));
    for (let q = 0; q < nn + (inclEnd ? 1 : 0); q++) {
      const t = t0 + sweep * q / nn;
      out.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]);
    }
  };
  for (const p of prims) {
    if (p.t === 'circle') arcPts(p.c, p.r, 0, TAU, false);
    else if (p.t === 'line') out.push(p.a);
    else arcPts(p.c, p.r, Math.atan2(p.a[1] - p.c[1], p.a[0] - p.c[0]), p.sweep, false);
  }
  return out;
}

export function primLength(p: Prim): number { return p.t === 'line' ? pointDist(p.a, p.b) : p.t === 'circle' ? TAU * p.r : Math.abs(p.sweep) * p.r; }

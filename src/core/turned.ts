/**
 * Turned parts (shafts, bushes, knobs) photographed lying on the sheet.
 *
 * Seen from above, the outline of a body of revolution is formed by the points at axis
 * height, not on the table, so the prism-style perspective correction does not apply.
 * Per cross-section (plane perpendicular to the axis) the camera sees two tangent rays
 * through the left and right silhouette edges; the circle of the section touches both rays
 * and has its centre at axis height. With the camera position from the markers this gives
 * the true radius exactly. The axis height is the largest radius (the part rests on it);
 * a part resting on a flange and a smaller diameter lies tilted, which is handled with a
 * linear axis height along the part.
 */
import { fitRing, samplePrims, arcThrough } from './fit.ts';
import { regularizePrims, snapDiameter, measureObject } from './shape.ts';
import type { Camera, Obj, Prim, Pt, Ring, Shape } from './types.ts';

export interface TurnedProfile {
  /** half profile: x along the axis from 0, y = radius (y up), closed along the axis */
  profile: Prim[];
  length: number;
  /** distinct diameters of the cylindrical sections, largest first */
  diameters: number[];
  /** height of the axis above the table at the start, mm */
  axisHeight: number;
  /** tilt of the axis, degrees */
  tilt: number;
  /** axis in sheet coordinates: start point and direction */
  axis: { p0: Pt; u: Pt };
}

const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s[s.length >> 1]; };

/** Main direction of a ring (principal axis of its points weighted by edge length). */
function principalAxis(r: readonly Pt[]): { c: Pt; u: Pt } {
  let sw = 0, cx = 0, cy = 0;
  const n = r.length, w: number[] = [];
  for (let i = 0; i < n; i++) { const p = r[i], q = r[(i + 1) % n], l = Math.hypot(q[0] - p[0], q[1] - p[1]); w.push(l); sw += l; cx += l * p[0]; cy += l * p[1]; }
  cx /= sw; cy /= sw;
  let xx = 0, xy = 0, yy = 0;
  for (let i = 0; i < n; i++) { const dx = r[i][0] - cx, dy = r[i][1] - cy; xx += w[i] * dx * dx; xy += w[i] * dx * dy; yy += w[i] * dy * dy; }
  const a = 0.5 * Math.atan2(2 * xy, xx - yy);
  return { c: [cx, cy], u: [Math.cos(a), Math.sin(a)] };
}

/**
 * Radius of the section whose silhouette edges lie at lateral positions v1 < v2 (table plane),
 * camera at lateral position wc and height D, axis at height zc. Also returns the lateral
 * position of the axis.
 */
export function sectionRadius(v1: number, v2: number, wc: number, D: number, zc: number): { r: number; w: number } {
  const d1x = v1 - wc, d1z = -D, l1 = Math.hypot(d1x, d1z), d2x = v2 - wc, d2z = -D, l2 = Math.hypot(d2x, d2z);
  const bx = d1x / l1 + d2x / l2, bz = d1z / l1 + d2z / l2, lb = Math.hypot(bx, bz);
  const ux = bx / lb, uz = bz / lb;
  const s = (zc - D) / uz;
  const qx = wc + s * ux, qz = D + s * uz;
  // distance from the centre to ray 1
  const r = Math.abs((qx - wc) * (d1z / l1) - (qz - D) * (d1x / l1));
  return { r, w: qx };
}

/** Upper convex hull of points sorted by x. */
function upperHull(p: Pt[]): Pt[] {
  const h: Pt[] = [];
  for (const q of p) {
    while (h.length >= 2) {
      const a = h[h.length - 2], b = h[h.length - 1];
      if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) >= 0) h.pop(); else break;
    }
    h.push(q);
  }
  return h;
}

export function turnedProfile(sil: Shape, cam: Camera, o: { tol: number; snap: boolean }): TurnedProfile | null {
  const ring = sil.outer;
  if (ring.length < 20) return null;
  const D = cam.height;
  let { c, u } = principalAxis(ring);
  let samples: { t: number; v1: number; v2: number }[] = [], rad: { r: number; w: number }[] = [];
  let za = 0, zb = 0, n: Pt = [0, 0], wc = 0, ft = 0;
  const step = 0.1;
  // the axis direction follows the section centres (one refinement pass)
  for (let pass = 0; pass < 2; pass++) {
    n = [-u[1], u[0]];
    const T = ring.map(p => (p[0] - c[0]) * u[0] + (p[1] - c[1]) * u[1]);
    const V = ring.map(p => (p[0] - c[0]) * n[0] + (p[1] - c[1]) * n[1]);
    const tmin = Math.min(...T), tmax = Math.max(...T);
    samples = [];
    for (let t = tmin + step / 2; t < tmax; t += step) {
      let v1 = Infinity, v2 = -Infinity;
      for (let i = 0, m = ring.length; i < m; i++) {
        const j = (i + 1) % m, a = T[i] - t, b = T[j] - t;
        if (a * b > 0 || a === b) continue;
        const v = V[i] + (V[j] - V[i]) * (a / (a - b));
        if (v < v1) v1 = v; if (v > v2) v2 = v;
      }
      if (v2 > v1) samples.push({ t, v1, v2 });
    }
    if (samples.length < 10) return null;
    wc = (cam.foot[0] - c[0]) * n[0] + (cam.foot[1] - c[1]) * n[1];
    ft = (cam.foot[0] - c[0]) * u[0] + (cam.foot[1] - c[1]) * u[1];
    // axis height: constant first, then the support line of the resting part
    za = median(samples.map(q => (q.v2 - q.v1) / 2)); zb = 0;
    for (let it = 0; it < 6; it++) {
      rad = samples.map(q => sectionRadius(q.v1, q.v2, wc, D, za + zb * q.t));
      const rs = rad.map(x => x.r);
      if (it < 3) { za = [...rs].sort((a, b) => a - b)[Math.floor(rs.length * 0.98)]; zb = 0; continue; }
      // the part rests on the hull edge under its centre of mass
      const pts: Pt[] = samples.map((q, i) => [q.t, rs[i]]);
      const hull = upperHull(pts);
      let mw = 0, mt = 0;
      pts.forEach(([t, r]) => { mw += r * r; mt += r * r * t; });
      const tc = mt / mw;
      let k = 0;
      while (k + 1 < hull.length - 1 && hull[k + 1][0] < tc) k++;
      const a = hull[k], b = hull[Math.min(k + 1, hull.length - 1)];
      zb = b[0] > a[0] ? (b[1] - a[1]) / (b[0] - a[0]) : 0;
      za = a[1] - zb * a[0];
      if (Math.abs(zb) < 0.005) { zb = 0; za = Math.max(...rs); }
    }
    if (pass === 0) {
      // straight axis: fit the lateral centre positions, turn u accordingly
      let st = 0, sw = 0, stt = 0, stw = 0;
      const m = samples.length;
      samples.forEach((q, i) => { st += q.t; sw += rad[i].w; stt += q.t * q.t; stw += q.t * rad[i].w; });
      const slope = (m * stw - st * sw) / (m * stt - st * st || 1), w0 = (sw - slope * st) / m;
      const ang = Math.atan(slope);
      c = [c[0] + w0 * n[0], c[1] + w0 * n[1]];
      u = [u[0] * Math.cos(ang) + n[0] * Math.sin(ang), u[1] * Math.cos(ang) + n[1] * Math.sin(ang)];
    }
  }
  const zAt = (t: number) => za + zb * t;
  // perspective along the axis: points at axis height appear stretched about the camera foot
  const axial = (t: number, z: number) => ft + (t - ft) * (D - z) / D;
  const rs = rad.map(x => x.r), sm = rs.map((_, i) => median(rs.slice(Math.max(0, i - 2), i + 3)));
  // the end faces: their top (or bottom) edge sets the observed end, depending on the side of the camera
  const endRadius = (from: number, dir: number) => {
    const v: number[] = [];
    for (let i = 0; i < samples.length; i++) { const d = (samples[i].t - from) * dir; if (d >= 2 && d <= 5) v.push(sm[i]); }
    return v.length ? median(v) : sm[dir > 0 ? 0 : sm.length - 1];
  };
  const t0 = samples[0].t - step / 2, t1 = samples[samples.length - 1].t + step / 2;
  const r0 = endRadius(t0, 1), r1 = endRadius(t1, -1);
  const s0 = axial(t0, t0 < ft ? zAt(t0) + r0 : zAt(t0) - r0);
  const s1 = axial(t1, t1 > ft ? zAt(t1) + r1 : zAt(t1) - r1);
  const stretch = Math.sqrt(1 + zb * zb);
  const L = (s1 - s0) * stretch;
  // closed half profile, densely sampled everywhere (also along the ends and the axis)
  const prof: Pt[] = [];
  const dense = (a: Pt, b: Pt) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.max(1, Math.round(l / step)); for (let i = 0; i < k; i++) prof.push([a[0] + (b[0] - a[0]) * i / k, a[1] + (b[1] - a[1]) * i / k]); };
  const inner = samples.map((q, i) => [(axial(q.t, zAt(q.t)) - s0) * stretch, sm[i]] as Pt).filter(([x]) => x > 0 && x < L);
  removeStepSmear(inner, (ft - s0) * stretch, D, za);
  if (inner.length < 10) return null;
  dense([0, 0], [0, inner[0][1]]);
  // sharp steps get points along their face, like the ends
  inner.forEach((q, i) => {
    const prev = inner[i - 1];
    if (prev && Math.abs(q[1] - prev[1]) > 2 * step) dense([q[0], prev[1]], q);
    else prof.push(q);
  });
  dense([L, inner[inner.length - 1][1]], [L, 0]);
  dense([L, 0], [0, 0]);
  let prims = fitRing(prof, o.tol);
  if (!prims) return null;
  if (o.snap) prims = regularizePrims(prims, 4 * o.tol) || prims;
  prims = cleanProfile(prims, L, o.snap);
  const diameters = [...new Set(prims.filter(p => p.t === 'line' && p.axis === 'h' && p.a[1] > 0.2).map(p => Math.round(2 * (p as { a: Pt }).a[1] * 100) / 100))].sort((a, b) => b - a);
  // start of the axis on the table (vertical projection)
  const p0: Pt = [c[0] + s0 * u[0], c[1] + s0 * u[1]];
  return { profile: prims, length: L, diameters, axisHeight: zAt(s0), tilt: Math.atan(zb) * 180 / Math.PI, axis: { p0, u } };
}

/**
 * The end face of a larger section is seen partly beyond the step (its upper half when it
 * faces away from the camera, its lower half when it faces the camera) and looks like a ramp
 * down to the smaller section. Where a transition between two
 * cylindrical runs is as long as that effect predicts, it is replaced by a sharp step at the
 * end of the larger run. Longer transitions are real cones or chamfers and stay.
 */
function removeStepSmear(p: Pt[], ftx: number, D: number, zc: number) {
  // runs of constant radius, at least 1 mm long
  const runs: { i0: number; i1: number; r: number }[] = [];
  for (let i = 0; i < p.length;) {
    let j = i;
    const ref = p[i][1];
    while (j + 1 < p.length && Math.abs(p[j + 1][1] - ref) < 0.08) j++;
    if (p[j][0] - p[i][0] >= 1) runs.push({ i0: i, i1: j, r: median(p.slice(i, j + 1).map(q => q[1])) });
    i = j + 1;
  }
  for (let k = 0; k + 1 < runs.length; k++) {
    const A = runs[k], B = runs[k + 1];
    if (Math.abs(A.r - B.r) < 0.2) continue;
    const big = A.r > B.r ? A : B, x = A.r > B.r ? p[A.i1][0] : p[B.i0][0];
    const gap = p[B.i0][0] - p[A.i1][0];
    const predicted = Math.abs(x - ftx) * big.r / (D - zc - big.r);
    if (gap > 1.3 * predicted + 0.5) continue;
    const small = A.r > B.r ? B.r : A.r;
    for (let i = A.i1 + 1; i < B.i0; i++) p[i] = [p[i][0], small];
  }
}

/** Axis exactly on y = 0, end faces vertical, diameters on standard values. */
function cleanProfile(prims: Prim[], L: number, snap: boolean): Prim[] {
  const out = prims.map(p => ({ ...p })) as Prim[];
  const K = out.length;
  const setY = (k: number, end: 'a' | 'b', y: number) => {
    const p = out[k] as { a: Pt; b: Pt };
    p[end] = [p[end][0], y];
    // the neighbour shares the point
    const j = end === 'a' ? (k - 1 + K) % K : (k + 1) % K, q = out[j] as Prim;
    if (q.t === 'line') { if (end === 'a') q.b = [q.b[0], y]; else q.a = [q.a[0], y]; }
  };
  out.forEach((p, k) => {
    if (p.t !== 'line') return;
    if (Math.abs(p.a[1]) < 0.05 && Math.abs(p.b[1]) < 0.05) { setY(k, 'a', 0); setY(k, 'b', 0); p.axis = 'h'; }
    if (snap && p.axis === 'h' && p.a[1] > 0.2) {
      const prev = out[(k - 1 + K) % K], next = out[(k + 1) % K];
      const d = snapDiameter(2 * p.a[1]);
      if (d && prev.t === 'line' && next.t === 'line') { setY(k, 'a', d / 2); setY(k, 'b', d / 2); }
    }
  });
  // arcs whose end points moved: rebuild through their middle
  return out.map(p => {
    if (p.t !== 'arc') return p;
    const t = Math.atan2(p.a[1] - p.c[1], p.a[0] - p.c[0]) + p.sweep / 2;
    return arcThrough(p.a, [p.c[0] + p.r * Math.cos(t), p.c[1] + p.r * Math.sin(t)], p.b) || p;
  }).map(p => (p.t === 'line' && Math.abs(p.a[0] - p.b[0]) < 1e-9 && (Math.abs(p.a[0]) < 0.05 || Math.abs(p.a[0] - L) < 0.05)) ? { ...p, axis: 'v' as const } : p);
}

/** Maps a primitive with an affine map; `mirror` flips the arc direction. */
function mapPrim(p: Prim, f: (q: Pt) => Pt, mirror: boolean): Prim {
  if (p.t === 'line') return { t: 'line', a: f(p.a), b: f(p.b) };
  if (p.t === 'circle') return { ...p, c: f(p.c) };
  return { ...p, a: f(p.a), b: f(p.b), c: f(p.c), sweep: mirror ? -p.sweep : p.sweep };
}

/**
 * Full outline (both halves) in the coordinates given by `place` (axial x, radius y →
 * target point), as a measured object.
 */
export function turnedOutline(t: TurnedProfile, place: (q: Pt) => Pt): Obj {
  // the half profile without the axis line, from (0,0) to (L,0)
  const isAxis = (p: Prim) => p.t === 'line' && Math.abs(p.a[1]) < 1e-6 && Math.abs(p.b[1]) < 1e-6;
  let chain = t.profile.filter(p => !isAxis(p));
  // rotate so that it starts at x = 0, y = 0
  const k0 = chain.findIndex(p => p.t !== 'circle' && Math.abs((p as { a: Pt }).a[0]) < 1e-6 && Math.abs((p as { a: Pt }).a[1]) < 1e-6);
  if (k0 > 0) chain = [...chain.slice(k0), ...chain.slice(0, k0)];
  // orientation: the chain must go from x = 0 to x = L
  const first = chain[0] as { a: Pt; b: Pt };
  if (first.b[0] > t.length / 2) chain = chain.reverse().map(p => p.t === 'arc' ? { ...p, a: p.b, b: p.a, sweep: -p.sweep } : p.t === 'line' ? { ...p, a: p.b, b: p.a } : p);
  const mirrorY = ([x, y]: Pt): Pt => [x, -y];
  const lower = chain.slice().reverse().map(p => mapPrim(p.t === 'arc' ? { ...p, a: p.b, b: p.a, sweep: -p.sweep } : p.t === 'line' ? { ...p, a: p.b, b: p.a } : p, mirrorY, true));
  const full = [...chain, ...lower].map(p => mapPrim(p, place, false));
  // join the two halves of each end face into one line
  const merged: Prim[] = [];
  for (const p of full) {
    const q = merged[merged.length - 1];
    if (q && q.t === 'line' && p.t === 'line') {
      const d1: Pt = [q.b[0] - q.a[0], q.b[1] - q.a[1]], d2: Pt = [p.b[0] - p.a[0], p.b[1] - p.a[1]];
      if (Math.abs(d1[0] * d2[1] - d1[1] * d2[0]) < 1e-9 * Math.hypot(...d1) * Math.hypot(...d2)) { merged[merged.length - 1] = { t: 'line', a: q.a, b: p.b }; continue; }
    }
    merged.push(p);
  }
  if (merged.length > 2) {
    const a = merged[0], z = merged[merged.length - 1];
    if (a.t === 'line' && z.t === 'line') {
      const d1: Pt = [z.b[0] - z.a[0], z.b[1] - z.a[1]], d2: Pt = [a.b[0] - a.a[0], a.b[1] - a.a[1]];
      if (Math.abs(d1[0] * d2[1] - d1[1] * d2[0]) < 1e-9 * Math.hypot(...d1) * Math.hypot(...d2)) { merged[0] = { t: 'line', a: z.a, b: a.b }; merged.pop(); }
    }
  }
  const outer: Ring = samplePrims(merged); outer.prims = merged;
  const obj = { outer, holes: [] } as Partial<Obj> & Shape;
  measureObject(obj);
  return obj;
}

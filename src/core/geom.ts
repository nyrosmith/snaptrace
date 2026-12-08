/**
 * Small geometry and linear-algebra helpers. Pure functions, no dependencies.
 */
import type { Pt, Shape } from './types.ts';

export const TAU = Math.PI * 2;

export type Mat3 = number[]; // row-major 3x3

export function mat3mul(a: Mat3, b: Mat3): Mat3 {
  const r = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++)
    for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return r;
}

export function mat3inv(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
    B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
    C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}

/** Apply a homography to (x, y). */
export function applyH(H: Mat3, x: number, y: number): Pt {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

/** Gaussian elimination with partial pivoting; A is row-major n×n (inputs are copied). */
export function solveLinear(A: ArrayLike<number>, b: ArrayLike<number>, n: number): number[] {
  const M = Array.from(A), v = Array.from(b);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r * n + c]) > Math.abs(M[p * n + c])) p = r;
    if (p !== c) {
      for (let k = 0; k < n; k++) { const t = M[c * n + k]; M[c * n + k] = M[p * n + k]; M[p * n + k] = t; }
      const t = v[c]; v[c] = v[p]; v[p] = t;
    }
    const d = M[c * n + c] || 1e-12;
    for (let r = c + 1; r < n; r++) {
      const f = M[r * n + c] / d;
      if (!f) continue;
      for (let k = c; k < n; k++) M[r * n + k] -= f * M[c * n + k];
      v[r] -= f * v[c];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = v[r];
    for (let k = r + 1; k < n; k++) s -= M[r * n + k] * x[k];
    x[r] = s / (M[r * n + r] || 1e-12);
  }
  return x;
}

/** Signed area (shoelace); positive for clockwise rings in y-down coordinates. */
export function ringArea(r: readonly Pt[]): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return a / 2;
}

export function ringPerimeter(r: readonly Pt[]): number {
  let p = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) p += Math.hypot(r[i][0] - r[j][0], r[i][1] - r[j][1]);
  return p;
}

/** Douglas–Peucker simplification of a closed ring. */
export function rdp(pts: Pt[], tol: number): Pt[] {
  if (pts.length < 4 || tol <= 0) return pts;
  // split at the point farthest from the first one: two open polylines
  let b = 0, best = -1;
  for (let i = 0; i < pts.length; i++) {
    const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2;
    if (d > best) { best = d; b = i; }
  }
  const open = (seq: Pt[]): Pt[] => {
    const keep = new Uint8Array(seq.length); keep[0] = keep[seq.length - 1] = 1;
    const stack: [number, number][] = [[0, seq.length - 1]];
    while (stack.length) {
      const [s, e] = stack.pop()!;
      const [x1, y1] = seq[s], [x2, y2] = seq[e];
      const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1e-12;
      let md = -1, mi = -1;
      for (let i = s + 1; i < e; i++) {
        const d = Math.abs(dy * seq[i][0] - dx * seq[i][1] + x2 * y1 - y2 * x1) / L;
        if (d > md) { md = d; mi = i; }
      }
      if (md > tol) { keep[mi] = 1; stack.push([s, mi], [mi, e]); }
    }
    return seq.filter((_, i) => keep[i]);
  };
  const p1 = open(pts.slice(0, b + 1));
  const p2 = open(pts.slice(b).concat([pts[0]]));
  const out = p1.concat(p2.slice(1, -1));
  return out.length >= 3 ? out : pts;
}

/** Intersection of the lines p + t·u and q + s·v, or null when parallel. */
export function lineIntersect(p: Pt, u: Pt, q: Pt, v: Pt): Pt | null {
  const den = u[0] * v[1] - u[1] * v[0];
  if (Math.abs(den) < 1e-9) return null;
  const t = ((q[0] - p[0]) * v[1] - (q[1] - p[1]) * v[0]) / den;
  return [p[0] + u[0] * t, p[1] + u[1] * t];
}

export const pointDist = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Closest point on any outline or hole edge. */
export function nearestOnObjects(p: Pt, objs: readonly Shape[]): Pt | null {
  let best: Pt | null = null, bd = Infinity;
  for (const o of objs) for (const r of [o.outer, ...o.holes]) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [ax, ay] = r[j], [bx, by] = r[i];
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-12;
      const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / l2));
      const qx = ax + t * dx, qy = ay + t * dy, d = (qx - p[0]) ** 2 + (qy - p[1]) ** 2;
      if (d < bd) { bd = d; best = [qx, qy]; }
    }
  }
  return best;
}

export function ringCentroid(r: readonly Pt[]): Pt {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const f = r[j][0] * r[i][1] - r[i][0] * r[j][1];
    a += f; cx += (r[j][0] + r[i][0]) * f; cy += (r[j][1] + r[i][1]) * f;
  }
  return a ? [cx / (3 * a), cy / (3 * a)] : r[0];
}

export function pointInRing(p: Pt, r: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    if ((r[i][1] > p[1]) !== (r[j][1] > p[1]) &&
        p[0] < (r[j][0] - r[i][0]) * (p[1] - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) inside = !inside;
  }
  return inside;
}

/** Convex hull (monotone chain). */
export function convexHull(pts: readonly Pt[]): Pt[] {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Pt[] = [], upper: Pt[] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * Minimum-area enclosing rectangle (rotating calipers over the convex hull).
 * width/height follow the edge direction `angle` (radians).
 */
export function minAreaRect(pts: readonly Pt[]): { width: number; height: number; angle: number } {
  const h = convexHull(pts);
  if (h.length < 3) return { width: 0, height: 0, angle: 0 };
  let best = { area: Infinity, width: 0, height: 0, angle: 0 };
  for (let i = 0; i < h.length; i++) {
    const a = h[i], b = h[(i + 1) % h.length];
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]), c = Math.cos(ang), s = Math.sin(ang);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const q of h) {
      const u = q[0] * c + q[1] * s, v = -q[0] * s + q[1] * c;
      if (u < x0) x0 = u; if (u > x1) x1 = u; if (v < y0) y0 = v; if (v > y1) y1 = v;
    }
    const area = (x1 - x0) * (y1 - y0);
    if (area < best.area) best = { area, width: x1 - x0, height: y1 - y0, angle: ang };
  }
  return { width: best.width, height: best.height, angle: best.angle };
}

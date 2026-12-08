/**
 * Spur gears: tooth count from the radius profile around the centre (dominant frequency),
 * module from the tip diameter, optional ideal involute outline.
 */
import { TAU } from './geom.ts';
import type { Gear, Pt } from './types.ts';

export const STD_MODULES = [0.3, 0.4, 0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1, 1.125, 1.25, 1.375, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.5, 4, 4.5, 5, 5.5, 6, 7, 8, 9, 10, 11, 12];

export function detectGear(ring: readonly Pt[]): Gear | null {
  const n = ring.length;
  if (n < 200) return null;
  // centroid of the outline area
  let A = 0, cx = 0, cy = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    A += f; cx += (ring[j][0] + ring[i][0]) * f; cy += (ring[j][1] + ring[i][1]) * f;
  }
  cx /= 3 * A; cy /= 3 * A;
  // radius as a function of angle, resampled evenly (outline must be star-shaped)
  const N = 2048, rad = new Float64Array(N), cnt = new Float64Array(N);
  for (const [x, y] of ring) {
    const t = Math.atan2(y - cy, x - cx), b = Math.floor(((t + Math.PI) / TAU) * N) % N;
    const r = Math.hypot(x - cx, y - cy);
    if (r > rad[b]) rad[b] = r; // outermost point per direction
    cnt[b]++;
  }
  for (let i = 0; i < N; i++) if (!cnt[i]) { // fill gaps
    let a = i, b = i;
    while (!cnt[(a - 1 + N) % N] && a > i - N) a--;
    while (!cnt[(b + 1) % N] && b < i + N) b++;
    rad[i] = (rad[(a - 1 + N) % N] + rad[(b + 1) % N]) / 2;
  }
  let mean = 0; for (const v of rad) mean += v; mean /= N;
  let rmin = Infinity, rmax = 0; for (const v of rad) { rmin = Math.min(rmin, v); rmax = Math.max(rmax, v); }
  if ((rmax - rmin) / mean < 0.04) return null;
  // spectrum of the radius profile: the tooth count is the dominant frequency
  const mag = new Float64Array(301), ph = new Float64Array(301);
  for (let k = 4; k <= 300; k++) {
    let re = 0, im = 0;
    for (let i = 0; i < N; i++) { const a = TAU * k * i / N, v = rad[i] - mean; re += v * Math.cos(a); im -= v * Math.sin(a); }
    mag[k] = Math.hypot(re, im); ph[k] = Math.atan2(im, re);
  }
  let z = 4;
  for (let k = 4; k <= 300; k++) if (mag[k] > mag[z]) z = k;
  const sorted = Array.from(mag.slice(4)).sort((a, b) => a - b), med = sorted[sorted.length >> 1];
  if (mag[z] < 8 * med || z < 6) return null;
  // the fundamental, not a harmonic of a smaller count
  for (const d of [2, 3]) if (z % d === 0 && z / d >= 6 && mag[z / d] > 0.5 * mag[z]) z = z / d;
  // tip and root radius per tooth period
  const tips: number[] = [], roots: number[] = [];
  for (let k = 0; k < z; k++) {
    let hi = 0, lo = Infinity;
    for (let i = Math.floor(k * N / z); i < Math.floor((k + 1) * N / z); i++) { hi = Math.max(hi, rad[i]); lo = Math.min(lo, rad[i]); }
    tips.push(hi); roots.push(lo);
  }
  const medOf = (a: number[]) => { const b = a.slice().sort((x, y) => x - y); return b[b.length >> 1]; };
  const ra = medOf(tips), rf = medOf(roots);
  const spread = Math.max(...tips) - Math.min(...tips);
  if (spread > 0.06 * ra) return null; // irregular: not a gear
  const da = 2 * ra, df = 2 * rf;
  const m = da / (z + 2), mRoot = df / (z - 2.5);
  let mStd = STD_MODULES[0];
  for (const v of STD_MODULES) if (Math.abs(v - m) < Math.abs(mStd - m)) mStd = v;
  // tooth centre angle: the profile peaks where cos(z t + phase) = 1, binned from -π
  const phase = -ph[z] / z - Math.PI;
  return { z, m, mRoot, mStd, dev: (m - mStd) / mStd, da, df, c: [cx, cy] as Pt, phase };
}

/** Standard involute spur gear (α = 20°, addendum m, dedendum 1.25 m, no profile shift). */
export function involuteGearRing(z: number, m: number, c: Pt, phase: number): Pt[] {
  const a = 20 * Math.PI / 180, rp = m * z / 2, rb = rp * Math.cos(a), ra = rp + m, rf = rp - 1.25 * m;
  const inv = (t: number) => Math.tan(t) - t, psiP = Math.PI / (2 * z);
  const psi = (r: number) => psiP + inv(a) - inv(Math.acos(rb / Math.max(r, rb)));
  const r0 = Math.max(rf, rb), flank: [number, number][] = [];
  for (let i = 0; i <= 15; i++) { const r = r0 + (ra - r0) * i / 15; flank.push([r, psi(r)]); }
  const pts: Pt[] = [];
  const P = (r: number, t: number) => pts.push([c[0] + r * Math.cos(t + phase), c[1] + r * Math.sin(t + phase)]);
  for (let k = 0; k < z; k++) {
    const cc = TAU * k / z;
    if (rf < rb) P(rf, cc - psi(rb));
    for (const [r, p] of flank) P(r, cc - p);
    for (let i = 1; i < 6; i++) P(ra, cc - psi(ra) + 2 * psi(ra) * i / 6);
    for (let i = flank.length - 1; i >= 0; i--) P(flank[i][0], cc + flank[i][1]);
    if (rf < rb) P(rf, cc + psi(rb));
    const cur = cc + psi(r0), nxt = TAU * (k + 1) / z - psi(r0);
    for (let i = 1; i < 6; i++) P(rf, cur + (nxt - cur) * i / 6);
  }
  return pts;
}

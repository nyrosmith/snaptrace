/**
 * Analysis stage 2 (worker only, needs OpenCV): object mask and sub-pixel contours.
 */
import { cv } from './deps.ts';
import { ringArea } from './geom.ts';
import type { Analysis, Options, Pt, Segmentation } from './types.ts';

/** Bilinear sample of the contrast map. */
export function sampleC(C: Float32Array, W: number, H: number, x: number, y: number): number {
  if (x < 0) x = 0; if (y < 0) y = 0; if (x > W - 1.001) x = W - 1.001; if (y > H - 1.001) y = H - 1.001;
  const xi = x | 0, yi = y | 0, fx = x - xi, fy = y - yi, i = yi * W + xi;
  return (C[i] * (1 - fx) + C[i + 1] * fx) * (1 - fy) + (C[i + W] * (1 - fx) + C[i + W + 1] * fx) * fy;
}

/**
 * Move every contour point onto the physical edge along its normal.
 * The edge is the outermost *sharp* step in the contrast profile (soft
 * shadow borders are skipped), placed at the given fraction between the
 * paper level outside and the object level inside (0.5 = optical edge).
 */
export function refineRing(pts: Pt[], C: Float32Array, W: number, H: number, frac: number, ppm: number, objLevel: number, Kmap?: Float32Array): { pts: Pt[]; weak: Pt[] } {
  const n = pts.length;
  if (n < 8) return { pts: pts.map(p => [p[0], p[1]] as Pt), weak: [] };
  const weakFlag = new Uint8Array(n);
  const step = 0.5;
  const deep = Math.round(6 * ppm), outR = Math.round(0.8 * ppm), half = 0.6 * ppm;
  const K = Math.round((deep + outR) / step) + 1;
  const P = new Float32Array(K), D = new Float32Array(K);
  const shift = new Float32Array(n), nrm: Pt[] = new Array(n);
  /** Edge position along the normal in one map; weak if there is no clear step. */
  const edge = (M: Float32Array, px: number, py: number, nx: number, ny: number, level: number): { s: number; weak: boolean } => {
    for (let k = 0; k < K; k++) { const sv = -deep + k * step; P[k] = sampleC(M, W, H, px + nx * sv, py + ny * sv); }
    let dmax = 0;
    for (let k = 3; k < K - 3; k++) { D[k] = (P[k - 3] - P[k + 3]) / 3; if (D[k] > dmax) dmax = D[k]; }
    // outermost local maximum of the falloff that is at least half as steep as the steepest one
    let kp = -1;
    for (let k = K - 4; k >= 3; k--) {
      if (D[k] >= 0.5 * dmax && D[k] >= D[k - 1] && D[k] >= D[k + 1]) { kp = k; break; }
    }
    if (kp < 0 || dmax < 0.01) return { s: 0, weak: true };
    const sp = -deep + kp * step;
    const cin = sampleC(M, W, H, px + nx * (sp - half), py + ny * (sp - half));
    const cout = sampleC(M, W, H, px + nx * (sp + half), py + ny * (sp + half));
    const L = cout + frac * (cin - cout);
    let best = sp, bd = Infinity;
    for (let k = Math.max(1, kp - 2 * half / step | 0); k <= Math.min(K - 1, kp + 2 * half / step | 0); k++) {
      const p0 = P[k - 1] - L, p1 = P[k] - L;
      if (p0 >= 0 && p1 < 0) {
        const sc = -deep + (k - 1) * step + step * p0 / (p0 - p1);
        if (Math.abs(sc - sp) < bd) { bd = Math.abs(sc - sp); best = sc; }
      }
    }
    return { s: best, weak: cin - cout < 0.35 * level };
  };
  // normals from the contour geometry; one sign for the whole ring, chosen by a vote of
  // "object (high C) inside". A per-point decision flips at edges where the object and a
  // dark shadow have similar contrast, which throws single points to the wrong side.
  let vote = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 3 + n) % n], b = pts[(i + 3) % n];
    let tx = b[0] - a[0], ty = b[1] - a[1];
    const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
    nrm[i] = [ty, -tx];
    const [px, py] = pts[i];
    vote += Math.sign(sampleC(C, W, H, px - ty * 2, py + tx * 2) - sampleC(C, W, H, px + ty * 2, py - tx * 2));
  }
  if (vote < 0) for (const v of nrm) { v[0] = -v[0]; v[1] = -v[1]; }
  for (let i = 0; i < n; i++) {
    const [px, py] = pts[i], [nx, ny] = nrm[i];
    const e = edge(C, px, py, nx, ny, objLevel);
    shift[i] = e.s; weakFlag[i] = e.weak ? 1 : 0;
  }
  // coloured objects: where the brightness step is weak (dark shadow next to the part), the
  // chromaticity step usually is not
  if (Kmap) {
    const ks: number[] = [];
    for (let i = 0; i < n; i += 2) ks.push(sampleC(Kmap, W, H, pts[i][0] - nrm[i][0] * 2 * ppm, pts[i][1] - nrm[i][1] * 2 * ppm));
    ks.sort((a, b) => a - b);
    const kLevel = ks[ks.length >> 1];
    if (kLevel > 0.06) for (let i = 0; i < n; i++) {
      if (!weakFlag[i]) continue;
      const e = edge(Kmap, pts[i][0], pts[i][1], nrm[i][0], nrm[i][1], kLevel);
      if (!e.weak) { shift[i] = e.s; weakFlag[i] = 0; }
    }
  }
  // median filter of the shifts along the contour removes single outliers
  const MW = Math.max(4, Math.round(0.5 * ppm)), med = new Float32Array(n), win = new Float32Array(2 * MW + 1);
  for (let i = 0; i < n; i++) {
    for (let j = -MW; j <= MW; j++) win[j + MW] = shift[(i + j + n) % n];
    win.sort(); med[i] = win[MW];
  }
  // weak points: a wide median over the neighbourhood instead of their own noisy value
  const WW = Math.max(8, Math.round(1.5 * ppm)), wide = new Float32Array(n), ww = new Float32Array(2 * WW + 1);
  for (let i = 0; i < n; i++) {
    if (!weakFlag[i]) continue;
    for (let j = -WW; j <= WW; j++) ww[j + WW] = shift[(i + j + n) % n];
    ww.sort(); wide[i] = ww[WW];
  }
  const out: Pt[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const s = weakFlag[i] ? wide[i] : (Math.abs(shift[i] - med[i]) > 1.5 ? med[i] : shift[i]);
    out[i] = [pts[i][0] + nrm[i][0] * s, pts[i][1] + nrm[i][1] * s];
  }
  // light smoothing (3-tap) against pixel noise
  const sm: Pt[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const p = out[(i - 1 + n) % n], q = out[i], r = out[(i + 1) % n];
    sm[i] = [(p[0] + 2 * q[0] + r[0]) / 4, (p[1] + 2 * q[1] + r[1]) / 4];
  }
  const weak: Pt[] = [];
  for (let i = 0; i < n; i++) if (weakFlag[i]) weak.push(sm[i]);
  return { pts: sm, weak };
}

export function segment(A: Analysis, opts: Pick<Options, 'minArea' | 'holes' | 'threshold'>): Segmentation {
  const { rect, C, K, ppm } = A;
  const W = rect.w, H = rect.h;
  // the mask only decides topology; the edge position comes from refineRing
  const level = Math.min(0.7, Math.max(0.05, A.objLevel * 0.65));
  const mask = new cv.Mat(H, W, cv.CV_8UC1);
  const md = mask.data;
  const b = Math.max(1, Math.round(0.5 * ppm));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    md[i] = (x < b || y < b || x >= W - b || y >= H - b) ? 0 : (C[i] > level ? 255 : 0);
  }
  // touching the border of the work area?
  let touches = false;
  for (let x = b; x < W - b && !touches; x++) if (C[b * W + x] > level || C[(H - b - 1) * W + x] > level) touches = true;
  for (let y = b; y < H - b && !touches; y++) if (C[y * W + b] > level || C[y * W + W - b - 1] > level) touches = true;

  const r = Math.max(1, Math.round(0.3 * ppm));
  const k = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(2 * r + 1, 2 * r + 1));
  cv.morphologyEx(mask, mask, cv.MORPH_OPEN, k);
  cv.morphologyEx(mask, mask, cv.MORPH_CLOSE, k);
  k.delete();
  const contours = new cv.MatVector(), hier = new cv.Mat();
  cv.findContours(mask, contours, hier, cv.RETR_CCOMP, cv.CHAIN_APPROX_NONE);
  mask.delete();
  const minArea = opts.minArea * ppm * ppm, minHole = 3 * ppm * ppm;
  const outers = new Map<number, { pts: Pt[]; holes: Pt[][] }>(), holes: { parent: number; pts: Pt[] }[] = [];
  for (let i = 0; i < contours.size(); i++) {
    const c = contours.get(i);
    const area = cv.contourArea(c);
    const parent = hier.data32S[i * 4 + 3];
    const d = c.data32S, pts: Pt[] = [];
    for (let j = 0; j < d.length; j += 2) pts.push([d[j], d[j + 1]]);
    if (parent < 0) { if (area >= minArea) outers.set(i, { pts, holes: [] }); }
    else if (area >= minHole) holes.push({ parent, pts });
  }
  contours.delete(); hier.delete();
  for (const h of holes) if (outers.has(h.parent)) outers.get(h.parent)!.holes.push(h.pts);

  const toMm = (p: Pt): Pt => [rect.x0 + p[0] / ppm, rect.y0 + p[1] / ppm];
  const rings: Pt[][] = [], weak: Pt[] = [];
  let nPts = 0;
  for (const o of outers.values()) {
    const r = refineRing(o.pts, C, W, H, opts.threshold, ppm, A.objLevel, K);
    // blobs without any sharp edge are shadows or stains, not objects
    if (r.weak.length > 0.6 * r.pts.length) continue;
    const group = [r];
    if (opts.holes) {
      for (const h of o.holes) group.push(refineRing(h, C, W, H, opts.threshold, ppm, A.objLevel, K));
      const found = shadowedHoles(o, C, W, H, ppm, minHole, opts.threshold, 0.8, 0.02);
      // coloured parts: the paper in a hole keeps its chromaticity even when shadowed
      if (K) for (const h of shadowedHoles({ pts: o.pts, holes: [...o.holes, ...found.map(f => f.pts)] }, K, W, H, ppm, minHole, opts.threshold, 0.35, 0.06)) found.push(h);
      for (const h of found) group.push(h);
    }
    group.forEach((g, gi) => {
      const mm = g.pts.map(toMm);
      // orient for a positive-winding union: outer positive in Clipper's sense
      // (Clipper's area has the opposite sign of ringArea), holes negative
      if ((ringArea(mm) < 0) !== (gi === 0)) mm.reverse();
      rings.push(mm); nPts += g.pts.length;
      for (const p of g.weak) weak.push(toMm(p));
    });
  }
  return { rings, level, touches, weak, weakShare: nPts ? weak.length / nPts : 0 };
}

/**
 * Holes the global mask misses: in light parts the paper seen through a hole can be in the
 * part's contact shadow and almost as dark as the part. Inside each object, regions clearly
 * brighter than the object itself (relative to its own contrast level) are hole candidates;
 * they are kept if their boundary is a sharp step, which a shading gradient is not.
 */
function shadowedHoles(o: { pts: Pt[]; holes: Pt[][] }, C: Float32Array, W: number, H: number, ppm: number, minHole: number, frac: number, below: number, minLevel: number): { pts: Pt[]; weak: Pt[] }[] {
  let x0 = W, y0 = H, x1 = 0, y1 = 0;
  for (const [x, y] of o.pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  if (bw < 10 || bh < 10) return [];
  const toMat = (rings: Pt[][]) => { const mv = new cv.MatVector(); for (const r of rings) mv.push_back(cv.matFromArray(r.length, 1, cv.CV_32SC2, r.flatMap(([x, y]) => [x - x0, y - y0]))); return mv; };
  // the object without its known holes
  const obj = cv.Mat.zeros(bh, bw, cv.CV_8UC1);
  const outer = toMat([o.pts]), known = toMat(o.holes);
  cv.drawContours(obj, outer, -1, new cv.Scalar(255), -1);
  if (o.holes.length) cv.drawContours(obj, known, -1, new cv.Scalar(0), -1);
  for (const mv of [outer, known]) { for (let i = 0; i < mv.size(); i++) mv.get(i).delete(); mv.delete(); }
  // stay away from the object's border (soft edge, shadow)
  const er = Math.max(1, Math.round(0.8 * ppm));
  const ke = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(2 * er + 1, 2 * er + 1));
  const core = new cv.Mat();
  cv.erode(obj, core, ke);
  ke.delete(); obj.delete();
  const cd = core.data, vals: number[] = [];
  for (let y = 0; y < bh; y += 2) for (let x = 0; x < bw; x += 2) if (cd[y * bw + x]) vals.push(C[(y + y0) * W + x + x0]);
  if (vals.length < 50) { core.delete(); return []; }
  vals.sort((a, b) => a - b);
  const level = vals[vals.length >> 1];
  if (level < minLevel) { core.delete(); return []; }
  // candidates: clearly less contrast (brighter) than the object itself
  const cand = cv.Mat.zeros(bh, bw, cv.CV_8UC1), md = cand.data;
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (cd[y * bw + x] && C[(y + y0) * W + x + x0] < below * level) md[y * bw + x] = 255;
  core.delete();
  const r = Math.max(1, Math.round(0.3 * ppm)), k = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(2 * r + 1, 2 * r + 1));
  cv.morphologyEx(cand, cand, cv.MORPH_OPEN, k);
  k.delete();
  const cs = new cv.MatVector(), hier = new cv.Mat();
  cv.findContours(cand, cs, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_NONE);
  cand.delete(); hier.delete();
  const out: { pts: Pt[]; weak: Pt[] }[] = [];
  for (let i = 0; i < cs.size(); i++) {
    const c = cs.get(i);
    if (cv.contourArea(c) >= minHole) {
      const d = c.data32S, pts: Pt[] = [];
      for (let j = 0; j < d.length; j += 2) pts.push([d[j] + x0, d[j + 1] + y0]);
      // the interior level decides how large a step the rim must be
      const m = cv.Mat.zeros(bh, bw, cv.CV_8UC1), one = new cv.MatVector();
      one.push_back(c); cv.drawContours(m, one, 0, new cv.Scalar(255), -1); one.delete();
      let sum = 0, nIn = 0;
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (m.data[y * bw + x]) { sum += C[(y + y0) * W + x + x0]; nIn++; }
      m.delete();
      const inner = nIn ? sum / nIn : below * level;
      const ref = refineRing(pts, C, W, H, frac, ppm, Math.max(0.02, level - inner));
      if (ref.weak.length < 0.4 * ref.pts.length) out.push(ref);
    }
    c.delete();
  }
  cs.delete();
  return out;
}

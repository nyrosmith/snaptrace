/**
 * Analysis stage 1 (worker only, needs OpenCV): markers, homography, lens distortion,
 * rectification, paper model and contrast map. Everything that does not depend on the
 * user-adjustable settings.
 */
import { cv } from './deps.ts';
import { applyH, mat3inv, mat3mul, solveLinear, type Mat3 } from './geom.ts';
import { formatKeyForId, layoutFor } from './sheet.ts';
import { cameraFromHomography, estimateFocal } from './camera.ts';
import { distortPt, undistortPt } from './lens.ts';
import { userError } from './errors.ts';
import type { Analysis, FoundMarker, Lens, Pt, SheetLayout } from './types.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Mat = any;

/** sRGB (8 bit) to linear light. */
const SRGB2LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB2LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export const PPM = 10;          // rectified resolution, px per mm

export const LOW_PPM = 2;       // resolution for background estimation

export const MAX_WORK_PX = 9e6; // memory guard for large sheets

export function detectMarkers(gray: Mat): FoundMarker[] {
  const dict = cv.getPredefinedDictionary(cv.DICT_4X4_50);
  const params = new cv.aruco_DetectorParameters();
  params.cornerRefinementMethod = 1; // SUBPIX
  params.cornerRefinementWinSize = 5;
  params.cornerRefinementMaxIterations = 50;
  params.cornerRefinementMinAccuracy = 0.01;
  const refine = new cv.aruco_RefineParameters(10, 3, true);
  const det = new cv.aruco_ArucoDetector(dict, params, refine);
  const corners = new cv.MatVector(), ids = new cv.Mat(), rej = new cv.MatVector();
  det.detectMarkers(gray, corners, ids, rej);
  const found: FoundMarker[] = [];
  const nFound = Math.min(corners.size(), ids.data32S.length);
  for (let i = 0; i < nFound; i++) {
    const c = corners.get(i).data32F;
    found.push({ id: ids.data32S[i], pts: [[c[0], c[1]], [c[2], c[3]], [c[4], c[5]], [c[6], c[7]]] });
  }
  corners.delete(); ids.delete(); rej.delete(); det.delete(); params.delete(); refine.delete();
  if (dict.delete) dict.delete();
  return found;
}

export function homographyFrom(src: Pt[], dst: Pt[]): { H: number[]; inliers: number[] } | null {
  const a = cv.matFromArray(src.length, 1, cv.CV_32FC2, src.flat());
  const b = cv.matFromArray(dst.length, 1, cv.CV_32FC2, dst.flat());
  const mask = new cv.Mat();
  const H = cv.findHomography(a, b, cv.RANSAC, 0.6, mask);
  const out: number[] | null = H.rows === 3 ? Array.from(H.data64F as Float64Array) : null;
  const inl: number[] = mask.rows ? Array.from(mask.data as Uint8Array) : [];
  a.delete(); b.delete(); H.delete(); mask.delete();
  return out ? { H: out, inliers: inl } : null;
}

export function homographyLSQ(src: Pt[], dst: Pt[]): { H: number[]; rms: number } | null {
  const a = cv.matFromArray(src.length, 1, cv.CV_32FC2, src.flat());
  const b = cv.matFromArray(dst.length, 1, cv.CV_32FC2, dst.flat());
  const H = cv.findHomography(a, b, 0);
  const out: number[] | null = H.rows === 3 ? Array.from(H.data64F as Float64Array) : null;
  a.delete(); b.delete(); H.delete();
  if (!out) return null;
  let se = 0;
  for (let i = 0; i < src.length; i++) {
    const p = applyH(out, src[i][0], src[i][1]);
    se += (p[0] - dst[i][0]) ** 2 + (p[1] - dst[i][1]) ** 2;
  }
  return { H: out, rms: Math.sqrt(se / src.length) };
}

/** Estimate k from the marker corners: the k for which they fit a plane best. */
export function estimateDistortion(imgPts: Pt[], mmPts: Pt[], w: number, h: number): Lens {
  const L: Lens = { k: 0, cx: w / 2, cy: h / 2, norm: Math.max(w, h) / 2 };
  const cost = (k: number) => { const r = homographyLSQ(imgPts.map(p => undistortPt(p, { ...L, k })), mmPts); return r ? r.rms : Infinity; };
  const base = cost(0);
  let bestK = 0, best = base;
  for (let k = -0.2; k <= 0.2001; k += 0.01) { const c = cost(k); if (c < best) { best = c; bestK = k; } }
  // golden section refinement around the best grid value
  let a = bestK - 0.01, b = bestK + 0.01;
  const g = (Math.sqrt(5) - 1) / 2;
  for (let i = 0; i < 25; i++) {
    const c1 = b - g * (b - a), c2 = a + g * (b - a);
    if (cost(c1) < cost(c2)) b = c2; else a = c1;
  }
  const k = (a + b) / 2, rms = cost(k);
  // use it only when it clearly helps
  return (rms < base * 0.8 && base - rms > 0.03) ? { ...L, k, rmsBefore: base, rmsAfter: rms } : { ...L, k: 0, rmsBefore: base, rmsAfter: base };
}

/** Rectify: output pixel (i, j) -> H (out -> undistorted image) -> lens distortion -> sample. */
export function warp(srcMat: Mat, Hout2img: Mat3, w: number, h: number, lens: Lens | null): Mat {
  const dst = new cv.Mat();
  if (!lens || !lens.k) {
    const M = cv.matFromArray(3, 3, cv.CV_64F, mat3inv(Hout2img));
    cv.warpPerspective(srcMat, dst, M, new cv.Size(w, h), cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(0, 0, 0, 0));
    M.delete();
    return dst;
  }
  const mx = new cv.Mat(h, w, cv.CV_32FC1), my = new cv.Mat(h, w, cv.CV_32FC1);
  const X = mx.data32F, Y = my.data32F, H = Hout2img;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const p = distortPt(applyH(H, i, j), lens);
    X[j * w + i] = p[0]; Y[j * w + i] = p[1];
  }
  cv.remap(srcMat, dst, mx, my, cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(0, 0, 0, 0));
  mx.delete(); my.delete();
  return dst;
}

export const POLY_TERMS = 10;

export function polyRow(u: number, v: number, out: Float64Array): void {
  out[0] = 1; out[1] = u; out[2] = v; out[3] = u * u; out[4] = u * v; out[5] = v * v;
  out[6] = u * u * u; out[7] = u * u * v; out[8] = u * v * v; out[9] = v * v * v;
}

/** Fit a smooth model of the paper colour (linear RGB) over the sheet. */
export function fitBackground(low: Mat, layout: SheetLayout): number[][] | null {
  const { fmt, markers, work } = layout;
  const W = low.cols, H = low.rows, d = low.data;
  const n = W * H;
  const lin = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  const valid = new Uint8Array(n), band = new Uint8Array(n);
  const keepOut: number[][] = [];
  for (const q of markers.values()) keepOut.push([q[0][0] - 3, q[0][1] - 3, q[2][0] + 3, q[2][1] + 3]);
  keepOut.push([fmt.m + fmt.s, fmt.m - 1, fmt.w / 2 - fmt.s / 2, fmt.m + fmt.s + 1]); // label text
  const U = new Float32Array(n), V = new Float32Array(n);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, xm = x / LOW_PPM, ym = y / LOW_PPM;
    U[i] = xm / fmt.w * 2 - 1; V[i] = ym / fmt.h * 2 - 1;
    lin[0][i] = SRGB2LIN[d[i * 4]]; lin[1][i] = SRGB2LIN[d[i * 4 + 1]]; lin[2][i] = SRGB2LIN[d[i * 4 + 2]];
    if (xm < 3 || ym < 3 || xm > fmt.w - 3 || ym > fmt.h - 3 || d[i * 4 + 3] === 0) continue;
    let out = false;
    for (const k of keepOut) if (xm >= k[0] && xm <= k[2] && ym >= k[1] && ym <= k[3]) { out = true; break; }
    if (out) continue;
    valid[i] = 1;
    if (!(xm > work[0] && xm < work[2] && ym > work[1] && ym < work[3])) band[i] = 1;
  }
  let use = band.slice();
  let coef: number[][] | null = null;
  const row = new Float64Array(POLY_TERMS);
  for (let iter = 0; iter < 4; iter++) {
    const AtA = new Float64Array(POLY_TERMS * POLY_TERMS);
    const Atb = [new Float64Array(POLY_TERMS), new Float64Array(POLY_TERMS), new Float64Array(POLY_TERMS)];
    let cnt = 0;
    for (let i = 0; i < n; i++) {
      if (!use[i]) continue;
      cnt++;
      polyRow(U[i], V[i], row);
      for (let a = 0; a < POLY_TERMS; a++) {
        const ra = row[a];
        for (let b = a; b < POLY_TERMS; b++) AtA[a * POLY_TERMS + b] += ra * row[b];
        Atb[0][a] += ra * lin[0][i]; Atb[1][a] += ra * lin[1][i]; Atb[2][a] += ra * lin[2][i];
      }
    }
    if (cnt < 200) break;
    for (let a = 0; a < POLY_TERMS; a++) {
      AtA[a * POLY_TERMS + a] += 1e-6 * cnt;
      for (let b = 0; b < a; b++) AtA[a * POLY_TERMS + b] = AtA[b * POLY_TERMS + a];
    }
    const A = Array.from(AtA);
    coef = [0, 1, 2].map(c => solveLinear(A, Array.from(Atb[c]), POLY_TERMS));
    // re-select: every valid pixel that looks like paper under the current model
    const lim = iter < 2 ? 0.08 : 0.05;
    use = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (!valid[i]) continue;
      polyRow(U[i], V[i], row);
      let e2 = 0, b2 = 0;
      for (let c = 0; c < 3; c++) {
        let bg = 0; for (let a = 0; a < POLY_TERMS; a++) bg += coef[c][a] * row[a];
        e2 += (lin[c][i] - bg) ** 2; b2 += bg * bg;
      }
      if (Math.sqrt(e2 / b2) < lim) use[i] = 1;
    }
  }
  return coef;
}

/** Contrast of every rectified pixel against the paper model: |rgb - bg| / |bg| in linear light. */
export function contrastMap(rect: Mat, coef: number[][], layout: SheetLayout, x0mm: number, y0mm: number, ppm: number): { C: Float32Array; K: Float32Array } {
  const { fmt } = layout;
  const W = rect.cols, H = rect.rows, d = rect.data;
  const C = new Float32Array(W * H);
  // K: chromaticity distance from the paper, independent of brightness. Shadowed paper keeps
  // the paper's chromaticity, a coloured part does not.
  const K = new Float32Array(W * H);
  const cu = [new Float64Array(4), new Float64Array(4), new Float64Array(4)];
  for (let y = 0; y < H; y++) {
    const v = (y0mm + y / ppm) / fmt.h * 2 - 1;
    for (let c = 0; c < 3; c++) {
      const a = coef[c];
      cu[c][0] = a[0] + a[2] * v + a[5] * v * v + a[9] * v * v * v;
      cu[c][1] = a[1] + a[4] * v + a[8] * v * v;
      cu[c][2] = a[3] + a[7] * v;
      cu[c][3] = a[6];
    }
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (d[i * 4 + 3] === 0) { C[i] = 0; continue; }
      const u = (x0mm + x / ppm) / fmt.w * 2 - 1;
      const u2 = u * u, u3 = u2 * u;
      const br = cu[0][0] + cu[0][1] * u + cu[0][2] * u2 + cu[0][3] * u3;
      const bgc = cu[1][0] + cu[1][1] * u + cu[1][2] * u2 + cu[1][3] * u3;
      const bb = cu[2][0] + cu[2][1] * u + cu[2][2] * u2 + cu[2][3] * u3;
      const dr = SRGB2LIN[d[i * 4]] - br, dg = SRGB2LIN[d[i * 4 + 1]] - bgc, db = SRGB2LIN[d[i * 4 + 2]] - bb;
      C[i] = Math.sqrt((dr * dr + dg * dg + db * db) / (br * br + bgc * bgc + bb * bb));
      const r = SRGB2LIN[d[i * 4]], g = SRGB2LIN[d[i * 4 + 1]], b = SRGB2LIN[d[i * 4 + 2]];
      const sp = r + g + b, sb = br + bgc + bb;
      if (sp > 0.02 * sb) {
        const kr = r / sp - br / sb, kg = g / sp - bgc / sb, kb = b / sp - bb / sb;
        K[i] = Math.sqrt(kr * kr + kg * kg + kb * kb);
      }
    }
  }
  return { C, K };
}

export function analyzeImage(imgData: ImageData, exif: { f35?: number } | null, onStep: (s: string) => void = () => {}): Analysis {
  const warnings: string[] = [];
  const src = cv.matFromImageData(imgData);
  const gray = new cv.Mat();
  cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
  onStep('Marker suchen …');
  let found = detectMarkers(gray);
  gray.delete();
  // keep markers of the dominant sheet format
  const votes: Record<string, number> = {};
  for (const f of found) { const k = formatKeyForId(f.id); if (k) votes[k] = (votes[k] || 0) + 1; }
  const fmtKey = Object.keys(votes).sort((a, b) => votes[b] - votes[a])[0];
  if (!fmtKey) { src.delete(); throw userError('Keine Marker gefunden. Ist das ganze Markerblatt scharf und ausreichend groß im Bild?', found); }
  const layout = layoutFor(fmtKey);
  found = found.filter(f => layout.markers.has(f.id));
  if (found.length < 2) { src.delete(); throw userError(`Nur ${found.length} von 8 Markern erkannt, mindestens 2 sind nötig. Alle Marker ins Bild nehmen.`, found); }
  if (found.length < 4) warnings.push(`Nur ${found.length} von 8 Markern erkannt – Genauigkeit eingeschränkt.`);

  const imgPts: Pt[] = [], mmPts: Pt[] = [];
  for (const f of found) {
    const q = layout.markers.get(f.id)!;
    for (let k = 0; k < 4; k++) { imgPts.push(f.pts[k]); mmPts.push(q[k]); }
  }
  // lens distortion needs corners spread over the frame: at least 5 markers
  const lens: Lens = found.length >= 5 ? estimateDistortion(imgPts, mmPts, imgData.width, imgData.height)
                                 : { k: 0, cx: imgData.width / 2, cy: imgData.height / 2, norm: Math.max(imgData.width, imgData.height) / 2 };
  const imgPtsU = imgPts.map(p => undistortPt(p, lens));
  const hr = homographyFrom(imgPtsU, mmPts);
  if (!hr) { src.delete(); throw userError('Entzerrung fehlgeschlagen. Bitte Foto erneut aufnehmen.', found); }
  const Himg2mm = hr.H;
  const Hmm2img = mat3inv(Himg2mm);
  let se = 0, maxe = 0, nIn = 0;
  for (let i = 0; i < imgPts.length; i++) {
    const p = applyH(Himg2mm, imgPtsU[i][0], imgPtsU[i][1]);
    const e = Math.hypot(p[0] - mmPts[i][0], p[1] - mmPts[i][1]);
    se += e * e; nIn++; maxe = Math.max(maxe, e);
  }
  const rms = Math.sqrt(se / nIn);
  if (rms > 0.4) warnings.push(`Marker passen schlecht zusammen (Abweichung ${rms.toFixed(2)} mm). Liegt das Blatt ganz flach?`);

  // photo resolution at the work area centre (image px per mm)
  const wc: Pt = [(layout.work[0] + layout.work[2]) / 2, (layout.work[1] + layout.work[3]) / 2];
  const pA = applyH(Hmm2img, wc[0], wc[1]), pB = applyH(Hmm2img, wc[0] + 1, wc[1]), pC = applyH(Hmm2img, wc[0], wc[1] + 1);
  const photoPpm = Math.sqrt(Math.abs((pB[0] - pA[0]) * (pC[1] - pA[1]) - (pB[1] - pA[1]) * (pC[0] - pA[0])));
  if (photoPpm < 4) warnings.push(`Geringe Auflösung im Foto (${photoPpm.toFixed(1)} px/mm). Näher heran oder höhere Auflösung.`);

  // camera pose (needed for perspective correction of thick parts)
  const diag = Math.hypot(imgData.width, imgData.height);
  let f35: number | null = exif && exif.f35 ? exif.f35 : null;
  let focalSource = f35 ? 'Foto (EXIF)' : 'Standard';
  if (!f35) {
    const fe = estimateFocal(Hmm2img, imgData.width / 2, imgData.height / 2, diag);
    if (fe) { f35 = Math.round(fe / diag * 43.27); focalSource = 'aus Markern geschätzt'; }
    else f35 = 26;
  }
  const pose = (f: number) => cameraFromHomography(Hmm2img, f / 43.27 * diag, imgData.width / 2, imgData.height / 2);
  const cam = pose(f35);
  // the tilt warning is up to the caller: with several photos oblique views are wanted

  onStep('Entzerren …');
  // low-res whole sheet for the paper model
  const S = (k: number, ox: number, oy: number): Mat3 => [k, 0, -ox * k, 0, k, -oy * k, 0, 0, 1];
  const lw = Math.round(layout.fmt.w * LOW_PPM), lh = Math.round(layout.fmt.h * LOW_PPM);
  const low = warp(src, mat3inv(mat3mul(S(LOW_PPM, 0, 0), Himg2mm)), lw, lh, lens);
  const coef = fitBackground(low, layout);
  low.delete();
  if (!coef) { src.delete(); throw userError('Papierfläche nicht erkennbar. Ist das Blatt gut beleuchtet?', found); }

  const [x0, y0, x1, y1] = layout.work;
  let ppm = PPM;
  if ((x1 - x0) * (y1 - y0) * ppm * ppm > MAX_WORK_PX) ppm = Math.sqrt(MAX_WORK_PX / ((x1 - x0) * (y1 - y0)));
  const rw = Math.round((x1 - x0) * ppm), rh = Math.round((y1 - y0) * ppm);
  const rect = warp(src, mat3inv(mat3mul(S(ppm, x0, y0), Himg2mm)), rw, rh, lens);
  src.delete();

  onStep('Kontrast berechnen …');
  const { C, K } = contrastMap(rect, coef, layout, x0, y0, ppm);

  // object contrast level: Otsu on the contrast histogram, then the median above it
  const BINS = 600, CMAX = 1.5;
  const hist = new Float64Array(BINS);
  const border = Math.round(ppm);
  for (let y = border; y < rh - border; y++) for (let x = border; x < rw - border; x++) {
    hist[Math.min(BINS - 1, Math.floor(C[y * rw + x] / CMAX * BINS))]++;
  }
  const total = hist.reduce((a, b) => a + b, 0);
  let sumAll = 0; for (let i = 0; i < BINS; i++) sumAll += i * hist[i];
  let wB = 0, sumB = 0, best = -1, tBin = 0;
  for (let i = 0; i < BINS; i++) {
    wB += hist[i]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; tBin = i; }
  }
  let t0 = Math.max(0.06, (tBin + 1) / BINS * CMAX);
  let above = 0; for (let i = Math.floor(t0 / CMAX * BINS); i < BINS; i++) above += hist[i];
  let objLevel = 0, acc = 0;
  for (let i = Math.floor(t0 / CMAX * BINS); i < BINS; i++) {
    acc += hist[i]; if (acc >= above / 2) { objLevel = (i + 0.5) / BINS * CMAX; break; }
  }
  if (above / (ppm * ppm) < 10) {
    rect.delete();
    throw userError('Kein Objekt im gestrichelten Arbeitsbereich gefunden.', found);
  }
  if (objLevel < 0.2) warnings.push('Geringer Kontrast zwischen Objekt und Papier. Ein dunkler oder farbiger Gegenstand wird genauer erkannt.');

  // rectified image for display (RGBA)
  const image = new ImageData(new Uint8ClampedArray(rect.data), rw, rh);
  rect.delete();

  return {
    layout, found, Himg2mm, Hmm2img, lens, rms, maxErr: maxe, photoPpm, ppm,
    rect: { image, w: rw, h: rh, x0, y0 }, C, K, objLevel,
    camera: { ...cam, f35: f35 as number, focalSource }, pose, warnings,
    image: { w: imgData.width, h: imgData.height },
  };
}



export interface LiveCheck {
  /** markers of the dominant sheet format, in image pixels */
  markers: FoundMarker[];
  formatKey: string | null;
  /** corners of the work area in image pixels (needs at least 2 markers) */
  work: Pt[] | null;
  /** approximate camera tilt in degrees */
  tilt: number | null;
}

/** Fast check of a camera frame: which markers are visible, where the work area is, how oblique. */
export function liveCheck(imgData: ImageData): LiveCheck {
  const src = cv.matFromImageData(imgData), gray = new cv.Mat();
  cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
  src.delete();
  let found: FoundMarker[] = [];
  try { found = detectMarkers(gray); } finally { gray.delete(); }
  const votes: Record<string, number> = {};
  for (const f of found) { const k = formatKeyForId(f.id); if (k) votes[k] = (votes[k] || 0) + 1; }
  const fmtKey = Object.keys(votes).sort((a, b) => votes[b] - votes[a])[0] || null;
  if (!fmtKey) return { markers: [], formatKey: null, work: null, tilt: null };
  const layout = layoutFor(fmtKey);
  found = found.filter(f => layout.markers.has(f.id));
  if (found.length < 2) return { markers: found, formatKey: fmtKey, work: null, tilt: null };
  const imgPts: Pt[] = [], mmPts: Pt[] = [];
  for (const f of found) { const q = layout.markers.get(f.id)!; for (let k = 0; k < 4; k++) { imgPts.push(f.pts[k]); mmPts.push(q[k]); } }
  const h = homographyLSQ(mmPts, imgPts);
  if (!h) return { markers: found, formatKey: fmtKey, work: null, tilt: null };
  const [x0, y0, x1, y1] = layout.work;
  const work = ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as Pt[]).map(p => applyH(h.H, p[0], p[1]));
  const diag = Math.hypot(imgData.width, imgData.height);
  const fe = found.length >= 4 ? estimateFocal(h.H, imgData.width / 2, imgData.height / 2, diag) : null;
  const f = fe || 26 / 43.27 * diag;
  const cam = cameraFromHomography(h.H, f, imgData.width / 2, imgData.height / 2);
  return { markers: found, formatKey: fmtKey, work, tilt: Number.isFinite(cam.tilt) ? cam.tilt : null };
}

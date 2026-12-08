/**
 * Several photos of the same part (the part stays on the sheet, the camera moves).
 *
 * Every photo yields a silhouette in sheet coordinates and its camera position. For a
 * trial height h each photo gives a footprint estimate B_i(h) (see footprint()). At the
 * true height all estimates agree; below it each one is too large on the side facing
 * away from its camera, above it too small – on different sides for different photos.
 * The height is therefore found where the estimates disagree least,
 *   h* = argmin area(∪ B_i(h)) − area(∩ B_i(h)),
 * and the result is ∩ B_i(h*). The intersection also joins what the individual photos
 * see through holes, which a single oblique photo partly hides.
 */
import { ClipperLib } from './deps.ts';
import { clipperUnion, footprint, objectsToPaths } from './clip.ts';
import { rdp, ringArea, ringPerimeter } from './geom.ts';
import type { Camera, Shape } from './types.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type CPaths = any[];

function combine(sets: Shape[][], type: 'union' | 'intersection'): Shape[] {
  if (!sets.length) return [];
  let acc: CPaths = objectsToPaths(sets[0]);
  const ct = type === 'union' ? ClipperLib.ClipType.ctUnion : ClipperLib.ClipType.ctIntersection;
  for (let i = 1; i < sets.length; i++) {
    const c = new ClipperLib.Clipper();
    c.AddPaths(acc, ClipperLib.PolyType.ptSubject, true);
    c.AddPaths(objectsToPaths(sets[i]), ClipperLib.PolyType.ptClip, true);
    const sol = new ClipperLib.Paths();
    c.Execute(ct, sol, ClipperLib.PolyFillType.pftEvenOdd, ClipperLib.PolyFillType.pftEvenOdd);
    acc = sol;
  }
  return clipperUnion(acc);
}

export const intersectAll = (sets: Shape[][]) => combine(sets, 'intersection');
export const unionAll = (sets: Shape[][]) => combine(sets, 'union');

export const shapesArea = (objs: readonly Shape[]) =>
  objs.reduce((s, o) => s + Math.abs(ringArea(o.outer)) - o.holes.reduce((t, h) => t + Math.abs(ringArea(h)), 0), 0);

export const shapesPerimeter = (objs: readonly Shape[]) =>
  objs.reduce((s, o) => s + ringPerimeter(o.outer) + o.holes.reduce((t, h) => t + ringPerimeter(h), 0), 0);

export interface ViewInput { sil: Shape[]; cam: Camera }

/** Mean width (mm) of the region where the footprint estimates of the photos disagree. */
export function disagreement(views: ViewInput[], h: number): number {
  const B = views.map(v => footprint(v.sil, h, v.cam));
  const U = unionAll(B), I = intersectAll(B);
  const per = shapesPerimeter(I) || shapesPerimeter(U) || 1;
  return (shapesArea(U) - shapesArea(I)) / per;
}

const simplified = (views: ViewInput[], tol: number): ViewInput[] =>
  views.map(v => ({ cam: v.cam, sil: v.sil.map(o => ({ outer: rdp(o.outer, tol), holes: o.holes.map(r => rdp(r, tol)) })) }));

/** `d`: remaining disagreement at the optimum (mm) – large when a photo does not fit. */
export interface HeightEstimate { h: number; d: number; sharpness: number; curve: [number, number][] }

/**
 * Height at which the photos agree best. `sharpness` is how much the disagreement grows
 * 3 mm away from the optimum (mm); small values mean the photos do not pin down the height
 * (e.g. all taken from the same direction).
 */
export function estimateHeight(views: ViewInput[]): HeightEstimate {
  const V = simplified(views, 0.03);
  const hMax = Math.min(150, 0.4 * Math.min(...V.map(v => v.cam.height)));
  const curve: [number, number][] = [];
  const f = (h: number) => { const d = disagreement(V, h); curve.push([h, d]); return d; };
  // coarse scan, then golden section around the best sample
  const N = 15;
  let bi = 0, bd = Infinity;
  const samples: number[] = [];
  for (let i = 0; i <= N; i++) { const d = f(hMax * i / N); samples.push(d); if (d < bd) { bd = d; bi = i; } }
  let lo = hMax * Math.max(0, bi - 1) / N, hi = hMax * Math.min(N, bi + 1) / N;
  const g = (Math.sqrt(5) - 1) / 2;
  let x1 = hi - g * (hi - lo), x2 = lo + g * (hi - lo), f1 = f(x1), f2 = f(x2);
  for (let it = 0; it < 14 && hi - lo > 0.05; it++) {
    if (f1 < f2) { hi = x2; x2 = x1; f2 = f1; x1 = hi - g * (hi - lo); f1 = f(x1); }
    else { lo = x1; x1 = x2; f1 = f2; x2 = lo + g * (hi - lo); f2 = f(x2); }
  }
  let h = (lo + hi) / 2, dh = f(h);
  if (bd < dh) { h = hMax * bi / N; dh = bd; }
  const around = [h + 3, h - 3].filter(x => x >= 0 && x <= hMax).map(f);
  const sharpness = Math.min(...around) - dh;
  curve.sort((a, b) => a[0] - b[0]);
  return { h, d: dh, sharpness, curve };
}

export interface MultiResult {
  objs: Shape[];
  devs: number[];
}

/** ∩ of the footprints at height h, and how far each photo is from it (mm). */
export function combineViews(views: ViewInput[], h: number): MultiResult {
  const B = views.map(v => footprint(v.sil, h, v.cam));
  const objs = intersectAll(B);
  const per = shapesPerimeter(objs) || 1, a = shapesArea(objs);
  const devs = B.map(b => Math.max(0, shapesArea(b) - a) / per);
  return { objs, devs };
}

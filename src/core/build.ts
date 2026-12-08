/**
 * Analysis stage 3 (worker only): from the refined contours to measured objects.
 * Perspective correction of thick parts, calibration, offset, shape fitting,
 * alignment, standard sizes, gear detection.
 */
import { ClipperLib } from './deps.ts';
import { CS, footprint, objectsToPaths, toPath, treeToObjects } from './clip.ts';
import { nearestOnObjects, pointDist, rdp, ringArea } from './geom.ts';
import { fitRing, samplePrims } from './fit.ts';
import { detectGear, involuteGearRing } from './gear.ts';
import { alignAngle, measureObject, regularizePrims, rotatePrims, snapDiameter, xfApply } from './shape.ts';
import { fmtNum } from './format.ts';
import { turnedOutline, turnedProfile } from './turned.ts';
import { combineViews, estimateHeight, intersectAll, shapesArea, shapesPerimeter, unionAll, type HeightEstimate, type ViewInput } from './multi.ts';
import type { Analysis, CalibResult, Camera, Geometry, ViewReport, Obj, Options, Prim, Pt, Ring, Segmentation, Shape } from './types.ts';

export function printScale(opts: Pick<Options, 'check'>, A: Pick<Analysis, 'layout'>): number {
  if (!opts.check) return 1;
  const s = opts.check / A.layout.checkDist;
  return Math.abs(s - 1) > 0.05 ? 1 : s; // implausible values are ignored
}

/** Silhouette of the refined contours in sheet mm (one photo). */
export function silhouetteOf(seg: Segmentation, minArea: number): Shape[] {
  // positive winding: drops the inverted loops a jagged ring can form
  const c0 = new ClipperLib.Clipper();
  c0.AddPaths(seg.rings.map(toPath), ClipperLib.PolyType.ptSubject, true);
  const t0 = new ClipperLib.PolyTree();
  c0.Execute(ClipperLib.ClipType.ctUnion, t0, ClipperLib.PolyFillType.pftPositive, ClipperLib.PolyFillType.pftPositive);
  return treeToObjects(t0).filter(o => Math.abs(ringArea(o.outer)) >= minArea);
}

export const cameraOf = (A: Analysis, opts: Pick<Options, 'focal'>): Camera => opts.focal ? A.pose(opts.focal) : A.camera;

export function buildGeometry(A: Analysis, seg: Segmentation, opts: Options): Geometry {
  let objs = silhouetteOf(seg, opts.minArea);
  const silhouette = objs;
  const cam = cameraOf(A, opts);
  const sPrint = printScale(opts, A);
  let h = 0, uniform = 1, calib: CalibResult | null = null, error: string | null = null;

  if (opts.thick === 'height') {
    h = opts.height;
    if (h >= cam.height * 0.8) { error = 'Objekthöhe unplausibel groß im Verhältnis zum Kameraabstand.'; h = 0; }
  } else if (opts.thick === 'known' && opts.calib && opts.calib.p1 && opts.calib.p2 && objs.length) {
    // the clicked points sit on the silhouette; follow them onto the footprint for a trial
    // height and find the height at which their distance equals the known length
    const { p1, p2 } = opts.calib;
    const [fx, fy] = cam.foot, D = cam.height;
    // A clicked silhouette point is the image of an object point at some height z in [0, h]:
    // walk it back down the viewing ray and take the position where it meets the footprint edge.
    const onFootprint = (q: Pt, B: Shape[], hh: number): Pt => {
      let best: Pt = q, bd = Infinity;
      const n = hh > 0 ? 16 : 0;
      for (let j = 0; j <= n; j++) {
        const z = n ? hh * j / n : 0, k = (D - z) / D;
        const qz: Pt = [fx + (q[0] - fx) * k, fy + (q[1] - fy) * k];
        const e = nearestOnObjects(qz, B);
        if (!e) continue;
        const d = pointDist(e, qz);
        if (d < bd) { bd = d; best = e; }
      }
      return best;
    };
    const measure = (hh: number) => {
      const B = footprint(silhouette, hh, cam);
      return B.length ? pointDist(onFootprint(p1, B, hh), onFootprint(p2, B, hh)) * sPrint : 0;
    };
    const L0 = measure(0);
    calib = { measured: L0 };
    const Lt = opts.calib.length || 0;
    if (Lt > 0 && L0 > 0) {
      if (Lt >= L0) {
        // known length is larger than the photo shows: no perspective explanation, scale uniformly
        uniform = Lt / L0;
        if (uniform > 1.03) error = `Bekanntes Maß ist ${fmtNum((uniform - 1) * 100, 1)} % größer als gemessen. Punkte und Länge prüfen; die Kontur wird gleichmäßig skaliert.`;
      } else {
        let lo = 0, hi = cam.height * 0.6;
        if (measure(hi) > Lt) {
          error = 'Das bekannte Maß ist mit der Perspektive nicht erklärbar. Punkte und Länge prüfen.';
        } else {
          for (let it = 0; it < 16; it++) { const mid = (lo + hi) / 2; if (measure(mid) > Lt) lo = mid; else hi = mid; }
          h = (lo + hi) / 2;
        }
      }
      calib.height = h; calib.uniform = uniform;
    }
  }
  objs = footprint(objs, h, cam);
  // scale about the calibration midpoint (or the work area centre) so the outline stays in place
  const sc0: Pt = opts.thick === 'known' && opts.calib && opts.calib.p1
    ? [(opts.calib.p1[0] + opts.calib.p2[0]) / 2, (opts.calib.p1[1] + opts.calib.p2[1]) / 2]
    : workCentre(A);
  const parallax: Geometry['parallax'] = h > 0 ? { D: cam.height, h, k: (cam.height - h) / cam.height, foot: cam.foot } : (error ? { error } : null);
  const fin = finishGeometry(objs, opts, { scale: sPrint * uniform, sc0, photoPpm: A.photoPpm });
  return { ...fin, parallax, calib, silhouette, error, cam, multi: null };
}

const workCentre = (A: Pick<Analysis, 'layout'>): Pt => [(A.layout.work[0] + A.layout.work[2]) / 2, (A.layout.work[1] + A.layout.work[3]) / 2];

/**
 * From footprint outlines to measured objects: printer/calibration scale, offset, shape
 * fitting, alignment, standard sizes, gears.
 */
function finishGeometry(objs: Shape[], opts: Options, ctx: { scale: number; sc0: Pt; photoPpm: number }): Pick<Geometry, 'objects' | 'scale' | 'xf' | 'rot'> {
  const { scale, sc0, photoPpm } = ctx;

  // printer and calibration scale before the offset, so the offset stays in real mm
  if (scale !== 1) {
    const sc = (r: Pt[]): Pt[] => r.map(([x, y]) => [sc0[0] + (x - sc0[0]) * scale, sc0[1] + (y - sc0[1]) * scale]);
    objs = objs.map(o => ({ outer: sc(o.outer), holes: o.holes.map(sc) }));
  }
  if (opts.offset) {
    const co = new ClipperLib.ClipperOffset(2, 0.01 * CS);
    co.AddPaths(objectsToPaths(objs), ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
    const t = new ClipperLib.PolyTree();
    co.Execute(t, opts.offset * CS);
    objs = treeToObjects(t);
  }
  if (!opts.holes) objs.forEach(o => { o.holes = []; });
  objs = objs.filter(o => o.outer.length >= 3);
  for (const o of objs) o.holes = o.holes.filter(hr => Math.abs(ringArea(hr)) >= 3);
  // lines, arcs and circles; rings that do not fit stay polylines
  objs = objs.map(o => {
    const conv = (ring: Pt[]): Ring => {
      // never stricter than what the photo resolution can deliver
      const prims = opts.fit ? fitRing(ring, Math.max(opts.fitTol, 0.4 / photoPpm)) : null;
      const r: Ring | null = prims ? samplePrims(prims) : null;
      // a fit that crosses itself (weak, noisy edges) is worse than the polyline
      if (!prims || !r || !isSimple(r)) { const p: Ring = rdp(ring, opts.simplify); p.prims = null; return p; }
      r.prims = prims; r.dense = ring; return r;
    };
    return { outer: conv(o.outer), holes: o.holes.map(conv) };
  });
  // align: the largest object decides one rotation for all, so relative positions are kept
  let rot = 0;
  if (opts.align && objs.length) {
    const big = objs.reduce((p, q) => Math.abs(ringArea(q.outer)) > Math.abs(ringArea(p.outer)) ? q : p);
    rot = alignAngle(big);
  }
  if (rot) {
    const c = Math.cos(rot), sn = Math.sin(rot);
    const f = (p: Pt): Pt => [sc0[0] + c * (p[0] - sc0[0]) - sn * (p[1] - sc0[1]), sc0[1] + sn * (p[0] - sc0[0]) + c * (p[1] - sc0[1])];
    const rr = (ring: Ring): Ring => {
      const r2: Ring = ring.prims ? samplePrims(ring.prims = rotatePrims(ring.prims, f)) : ring.map(f);
      if (ring.prims) r2.prims = ring.prims; else r2.prims = null;
      if (ring.dense) r2.dense = ring.dense.map(f);
      return r2;
    };
    objs = objs.map(o => ({ outer: rr(o.outer), holes: o.holes.map(rr) }));
  }
  // standard sizes: straight edges onto the axes, hole diameters onto standard values
  if (opts.snap && opts.fit) {
    const tolF = Math.max(opts.fitTol, 0.4 / photoPpm);
    for (const o of objs) {
      for (const [k, ring] of [o.outer, ...o.holes].entries()) {
        if (!ring.prims) continue;
        let prims: Prim[] = ring.prims;
        const reg = regularizePrims(prims, 4 * tolF);
        if (reg) prims = reg;
        prims = prims.map((p): Prim => {
          if (p.t !== 'circle') return p;
          const d = snapDiameter(2 * p.r);
          return d ? { ...p, r: d / 2, rMeasured: p.r } : p;
        });
        if (prims !== ring.prims) {
          const r2: Ring = samplePrims(prims); r2.prims = prims; r2.dense = ring.dense;
          if (!isSimple(r2)) continue;
          if (k === 0) o.outer = r2; else o.holes[k - 1] = r2;
        }
      }
    }
  }
  // spur gears
  const ideal = opts.idealGears instanceof Set ? opts.idealGears : new Set(opts.idealGears || []);
  if (opts.fit) objs.forEach((o: Shape & Partial<Obj>, i) => {
    const g = detectGear(o.outer.dense || o.outer);
    if (!g) return;
    o.gear = g;
    if (ideal.has(i)) {
      const r: Ring = involuteGearRing(g.z, g.mStd, g.c, g.phase); r.prims = null;
      o.outer = r; o.gearIdeal = true;
    }
  });
  for (const o of objs) measureObject(o);
  // slivers left over by the perspective correction or the offset
  const measured = (objs as Obj[]).filter(o => o.area >= opts.minArea);
  measured.sort((p, q) => q.area - p.area);
  if (opts.clearance) for (const o of measured) o.clearance = clearanceRing(o, opts.clearance, Math.max(opts.fitTol, 0.4 / photoPpm), opts.snap);
  return { objects: measured, scale, xf: { c: sc0, s: scale, cos: Math.cos(rot), sin: Math.sin(rot) }, rot };
}



export interface ViewData { A: Analysis; seg: Segmentation }

const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };

/** Below this the photos do not determine the height (mm of disagreement growth for ±3 mm). */
export const MIN_SHARPNESS = 0.06;
/** A photo whose typical pairwise disagreement (mm) exceeds this, and the others' by far, does not fit. */
const MIN_OUTLIER = 0.25;
const DROP_REASON = 'Passt nicht zu den anderen Fotos (Teil verschoben, anderes Teil oder Foto unscharf?).';

// small caches across calls (top and side view each use one entry)
const heightCache = new Map<string, HeightEstimate>();
const dropCache = new Map<string, number>();
const remember = <T,>(m: Map<string, T>, k: string, v: T) => { m.delete(k); m.set(k, v); while (m.size > 8) m.delete(m.keys().next().value!); };

/**
 * Several photos of the same part. `cacheKey` identifies the inputs of the height search
 * (photos, segmentation, focal length) so that unrelated setting changes skip it.
 */
export function buildMultiGeometry(views: ViewData[], opts: Options, cacheKey = ''): Geometry {
  const inputs: ViewInput[] = views.map(v => ({ sil: silhouetteOf(v.seg, opts.minArea), cam: cameraOf(v.A, opts) }));
  const reports: ViewReport[] = inputs.map(v => ({ cam: v.cam, dev: 0, used: v.sil.length > 0 }));
  inputs.forEach((v, i) => { if (!v.sil.length) reports[i].reason = 'Keine Kontur gefunden.'; });
  let error: string | null = null, heightAuto: number | null = null, sharpness = 0;
  const minD = Math.min(...inputs.map(v => v.cam.height));
  // height estimates of photo subsets, the last one also across calls
  const memo = new Map<string, HeightEstimate>();
  const estimateFor = (ids: number[], keep = false): HeightEstimate => {
    const k = ids.join(',');
    const ck = cacheKey && `${cacheKey}|${k}`;
    if (memo.has(k)) return memo.get(k)!;
    const est = (ck && heightCache.get(ck)) || estimateHeight(ids.map(i => inputs[i]));
    memo.set(k, est);
    if (ck && keep) remember(heightCache, ck, est);
    return est;
  };
  const decideHeight = (): number => {
    const ids = inputs.map((_, i) => i).filter(i => reports[i].used);
    if (opts.thick === 'height') {
      if (opts.height >= minD * 0.8) { error = 'Objekthöhe unplausibel groß im Verhältnis zum Kameraabstand.'; return 0; }
      return opts.height;
    }
    if (opts.thick === 'none' || ids.length < 2) return 0;
    // 'auto' (and 'known', which needs a single photo)
    const est = estimateFor(ids, true);
    sharpness = est.sharpness;
    if (est.sharpness < MIN_SHARPNESS) {
      error = 'Die Höhe des Teils lässt sich aus diesen Fotos nicht bestimmen. Fotos rundum aus verschiedenen Richtungen schräg aufnehmen.';
      return 0;
    }
    heightAuto = est.h;
    return est.h;
  };

  const selected = () => inputs.filter((_, i) => reports[i].used);
  // A photo that does not fit (part moved, another part, blurred): compare every photo with
  // every other one at the common height. Pairwise widths do not depend on the number of
  // photos, unlike the overall disagreement.
  const fixedH = opts.thick === 'height' ? opts.height : 0;
  const heightFor = (ids: number[]) => (opts.thick === 'auto' || opts.thick === 'known') ? estimateFor(ids).h : fixedH;
  const rowMedians = (ids: number[], hh: number) => {
    const B = ids.map(i => footprint(inputs[i].sil, hh, inputs[i].cam));
    const w = ids.map(() => [] as number[]);
    for (let p = 0; p < ids.length; p++) for (let q = p + 1; q < ids.length; q++) {
      const I = intersectAll([B[p], B[q]]), x = (shapesArea(unionAll([B[p], B[q]])) - shapesArea(I)) / (shapesPerimeter(I) || 1);
      w[p].push(x); w[q].push(x);
    }
    return w.map(median);
  };
  {
    const idx = reports.map((r, i) => (r.used ? i : -1)).filter(i => i >= 0);
    const dropKey = cacheKey && `${cacheKey}|${opts.thick}|${opts.height}`;
    if (dropKey && dropCache.has(dropKey)) {
      const d = dropCache.get(dropKey)!;
      if (d >= 0) { reports[d].used = false; reports[d].reason = DROP_REASON; }
    } else if (idx.length >= 3 && opts.thick !== 'none') {
      let drop = -1;
      const outlier = (rm: number[]) => {
        let k = 0;
        rm.forEach((v, j) => { if (v > rm[k]) k = j; });
        const rest = median(rm.filter((_, j) => j !== k));
        return { k, ratio: rm[k] / Math.max(rest, 0.02), value: rm[k] };
      };
      // candidate: the photo farthest from the others, at the common height and at 0 (a gross
      // outlier also spoils the common height)
      const cands = [outlier(rowMedians(idx, heightFor(idx))), outlier(rowMedians(idx, fixedH))]
        .filter((c, j, all) => c.value > MIN_OUTLIER && c.ratio > 1.8 && all.findIndex(d => d.k === c.k) === j)
        .sort((p, q) => q.ratio - p.ratio);
      // confirm with the height of the others (the outlier may have spoiled the common one)
      for (const c of cands) {
        const rest = idx.filter((_, j) => j !== c.k);
        const again = outlier(rowMedians(idx, heightFor(rest)));
        if (again.k === c.k && again.value > MIN_OUTLIER && again.ratio > 4) { drop = idx[c.k]; break; }
      }
      if (drop >= 0) { reports[drop].used = false; reports[drop].reason = DROP_REASON; }
      if (dropKey) remember(dropCache, dropKey, drop);
    }
  }
  const h = decideHeight();
  const res = combineViews(selected(), h);
  // distance of every photo (also the dropped ones) from the result
  const F = res.objs, per = shapesPerimeter(F) || 1;
  inputs.forEach((v, i) => {
    if (!v.sil.length) return;
    const b = footprint(v.sil, h, v.cam);
    reports[i].dev = (shapesArea(unionAll([b, F])) - shapesArea(intersectAll([b, F]))) / per;
  });
  const usedIdx = reports.map((r, i) => (r.used ? i : -1)).filter(i => i >= 0);
  if (usedIdx.length === 2 && Math.max(reports[usedIdx[0]].dev, reports[usedIdx[1]].dev) > 0.5)
    error = error || 'Die Fotos passen nicht gut zusammen. Wurde das Teil zwischen den Fotos bewegt?';

  const objs = F.filter(o => Math.abs(ringArea(o.outer)) >= opts.minArea);
  const silhouette = intersectAll(selected().map(v => v.sil));
  const A0 = views[0].A, cam = inputs[usedIdx[0] ?? 0].cam;
  const photoPpm = Math.min(...usedIdx.map(i => views[i].A.photoPpm));
  const fin = finishGeometry(objs, opts, { scale: printScale(opts, A0), sc0: workCentre(A0), photoPpm: Number.isFinite(photoPpm) ? photoPpm : A0.photoPpm });
  const parallax: Geometry['parallax'] = h > 0 ? { D: cam.height, h, k: (cam.height - h) / cam.height, foot: cam.foot } : (error ? { error } : null);
  return { ...fin, parallax, calib: null, silhouette, error, cam, multi: { views: reports, height: h, heightAuto, sharpness } };
}

/** Outline enlarged by the clearance (for a receptacle), refitted to lines and arcs. */
function clearanceRing(o: Obj, clearance: number, tol: number, snap: boolean): Ring {
  const src = o.outer.prims ? samplePrims(o.outer.prims) : o.outer;
  const co = new ClipperLib.ClipperOffset(2, 0.005 * CS);
  co.AddPath(toPath(src), ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  const t = new ClipperLib.PolyTree();
  co.Execute(t, clearance * CS);
  const shapes = treeToObjects(t);
  if (!shapes.length) return o.outer;
  const ring = shapes.reduce((a, b) => (Math.abs(ringArea(b.outer)) > Math.abs(ringArea(a.outer)) ? b : a)).outer;
  let prims = fitRing(ring, tol);
  if (!prims) { const r: Ring = rdp(ring, 0.02); r.prims = null; return r; }
  if (snap) prims = regularizePrims(prims, 4 * tol) || prims;
  const r: Ring = samplePrims(prims); r.prims = prims;
  return r;
}

/** Turned part lying on the sheet: profile from the silhouette (see turned.ts). */
export function buildTurnedGeometry(A: Analysis, seg: Segmentation, opts: Options): Geometry {
  const sil = silhouetteOf(seg, opts.minArea);
  const cam = cameraOf(A, opts), sc0 = workCentre(A), s = printScale(opts, A);
  const base = { parallax: null, calib: null, silhouette: sil, cam, multi: null, side: null };
  const big = sil.length ? sil.reduce((a, b) => (Math.abs(ringArea(b.outer)) > Math.abs(ringArea(a.outer)) ? b : a)) : null;
  const tp = big ? turnedProfile(big, cam, { tol: Math.max(opts.fitTol, 0.4 / A.photoPpm), snap: opts.snap }) : null;
  if (!tp) return { ...base, objects: [], scale: s, xf: { c: sc0, s, cos: 1, sin: 0 }, rot: 0, error: 'Kein Drehteil erkannt. Das Teil liegend und vollständig im Arbeitsbereich fotografieren.', turned: null };
  // align the axis with +x; print scale on the profile
  const rot = -Math.atan2(tp.axis.u[1], tp.axis.u[0]);
  const xf = { c: sc0, s, cos: Math.cos(rot), sin: Math.sin(rot) };
  const p0 = xfApply(xf, tp.axis.p0);
  const scaleP = (q: Pt): Pt => [q[0] * s, q[1] * s];
  const profile = tp.profile.map((p): Prim => p.t === 'line' ? { ...p, a: scaleP(p.a), b: scaleP(p.b) } : p.t === 'arc' ? { ...p, a: scaleP(p.a), b: scaleP(p.b), c: scaleP(p.c), r: p.r * s } : { ...p, c: scaleP(p.c), r: p.r * s });
  const scaled = { ...tp, profile, length: tp.length * s, diameters: tp.diameters.map(d => Math.round(d * s * 100) / 100) };
  const obj = turnedOutline(scaled, ([x, y]) => [p0[0] + x, p0[1] + y]);
  const warn = Math.abs(tp.tilt) > 1 ? `Das Teil liegt ${fmtNum(Math.abs(tp.tilt), 1)}° schräg (auf einem Bund). Das ist berücksichtigt, aber weniger genau als liegend auf dem größten Durchmesser.` : null;
  return { ...base, objects: [obj], scale: s, xf, rot, error: warn,
    turned: { profile, length: scaled.length, diameters: scaled.diameters, axisHeight: tp.axisHeight * s, tilt: tp.tilt, x0: p0[0], axisY: p0[1] } };
}

/** True if the ring does not cross or touch itself. */
function isSimple(r: readonly Pt[]): boolean {
  return ClipperLib.Clipper.SimplifyPolygon(toPath(r), ClipperLib.PolyFillType.pftNonZero).length === 1;
}

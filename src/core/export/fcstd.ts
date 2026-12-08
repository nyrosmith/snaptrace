/**
 * FreeCAD document (.FCStd).
 *
 * Per object a sketch with lines, arcs and circles. With `dims` the sketch is fully
 * constrained with rounded dimensions (see sketch.ts); round holes that match a screw size
 * carry its name on the diameter. Optionally:
 * - a PartDesign body: pad of the outline (extrusion), pad cut by the side profile
 *   (top + side view), or a revolution of the half profile (turned part)
 * - a receptacle: block with a pocket of the outline (with clearance)
 * - the rectified photo as an image plane under the sketches
 * Features are marked as touched; FreeCAD builds them with one recompute.
 */
import { exportFrame } from './common.ts';
import { FcDoc } from './fcdoc.ts';
import { dimension, constraintXml, geometryXml, solveSketch, CT, type Loop, type SCon, type SGeo } from '../sketch.ts';
import { holeGuesses } from '../holes.ts';
import { holeInfo } from '../shape.ts';
import type { Obj, Prim, Pt, Ring } from '../types.ts';

export interface FcOptions {
  /** fully constrained sketches with dimensions */
  dims: boolean;
  /** rounding of dimensions (mm, degrees) */
  lengthStep: number;
  angleStep: number;
  body: 'none' | 'extrude' | 'side' | 'turned';
  /** extrusion height (mm) */
  height: number | null;
  /** side profile for object 1: x from its left end, z up from the table */
  side: { outline: Ring; height: number } | null;
  /** half profile of a turned part (object 1): x along the axis from 0, y = radius; axis height above the table */
  turned: { profile: Prim[]; axisHeight: number; axisY: number; x0: number } | null;
  /** block with a pocket of the outline */
  receptacle: { wall: number; floor: number; depth: number } | null;
  /** rectified photo: centre and angle in final coordinates, size in mm */
  image: { data: Uint8Array<ArrayBuffer>; centre: Pt; angle: number; w: number; h: number } | null;
}

export const DEFAULT_FC: FcOptions = { dims: true, lengthStep: 0.1, angleStep: 0.1, body: 'none', height: null, side: null, turned: null, receptacle: null, image: null };

type Transform = (p: Pt) => Pt;

/** Sketch geometry of a ring; circles are not loops. */
function addRing(ring: Ring, T: Transform, geo: SGeo[], flip: boolean): { loop: Loop | null; circle: number | null; dim: boolean } {
  const prims: Prim[] = ring.prims || ring.map((p, i): Prim => ({ t: 'line', a: p, b: ring[(i + 1) % ring.length] }));
  if (prims.length === 1 && prims[0].t === 'circle') {
    const p = prims[0];
    geo.push({ kind: 'circle', c: T(p.c), r: p.r, std: p.rMeasured !== undefined });
    return { loop: null, circle: geo.length - 1, dim: true };
  }
  const loop: Loop = { geos: [], rev: [] };
  for (const p of prims) {
    if (p.t === 'line') geo.push({ kind: 'line', a: T(p.a), b: T(p.b), axis: p.axis });
    else if (p.t === 'arc') {
      // FreeCAD arcs run counter-clockwise (y up); a mirroring transform flips the sweep
      const c = T(p.c), a = T(p.a), b = T(p.b), sw = flip ? -p.sweep : p.sweep;
      const angA = Math.atan2(a[1] - c[1], a[0] - c[0]), angB = Math.atan2(b[1] - c[1], b[0] - c[0]);
      if (sw > 0) { geo.push({ kind: 'arc', c, r: p.r, s: angA, e: angA + sw }); loop.rev.push(false); }
      else { geo.push({ kind: 'arc', c, r: p.r, s: angB, e: angB - sw }); loop.rev.push(true); }
      loop.geos.push(geo.length - 1);
      continue;
    } else continue;
    loop.geos.push(geo.length - 1); loop.rev.push(false);
  }
  return { loop, circle: null, dim: !!ring.prims };
}

/** Geometry and constraint XML for a set of rings (outer first). */
function sketchOf(rings: Ring[], T: Transform, flip: boolean, o: FcOptions): { geometry: string[]; constraints: string[]; full: boolean } {
  const geo: SGeo[] = [];
  const dimLoops: Loop[] = [], polyLoops: Loop[] = [], circles: number[] = [];
  const names = new Map<number, string>();
  for (const r of rings) {
    const { loop, circle, dim } = addRing(r, T, geo, flip);
    if (circle !== null) {
      circles.push(circle);
      const g = geo[circle] as Extract<SGeo, { kind: 'circle' }>, guess = holeGuesses(2 * g.r)[0];
      if (guess && rings[0] !== r) names.set(circle, guess.id);
    } else if (loop) (dim ? dimLoops : polyLoops).push(loop);
  }
  // dimension the fitted loops and circles; polylines only get their joints
  const sub = [...new Set([...dimLoops.flatMap(l => l.geos), ...circles])].sort((a, b) => a - b);
  const toSub = new Map(sub.map((g, i) => [g, i]));
  const subGeo = sub.map(i => geo[i]), subLoops = dimLoops.map(l => ({ geos: l.geos.map(g => toSub.get(g)!), rev: l.rev }));
  // rounded dimensions first; if the sketch cannot satisfy them (or would move too much),
  // exact values, and last without tangency
  const attempts = [
    { lengthStep: o.lengthStep, angleStep: o.angleStep, tangent: true },
    { lengthStep: 0.001, angleStep: 0.001, tangent: true },
    { lengthStep: 0.001, angleStep: 0.001, tangent: false },
  ];
  let cons: SCon[] = [], full = false;
  for (const a of o.dims ? attempts : [attempts[0]]) {
    const d = dimension(subGeo, subLoops, a, o.dims ? 100 : 0);
    const solved = solveSketch(subGeo, d.cons, Math.max(0.3, 3 * a.lengthStep));
    if (solved) { cons = d.cons; full = d.full; solved.forEach((g, i) => { geo[sub[i]] = g; }); break; }
    cons = []; full = false;
  }
  if (!cons.length && dimLoops.length) {
    // nothing solvable: joints only (always consistent with the measured geometry)
    cons = dimension(subGeo, subLoops, { ...attempts[2] }, 0).cons.filter(c => c.type === CT.Coincident);
  }
  const back = (r: SCon['first']) => (r.g >= 0 ? { g: sub[r.g], p: r.p } : r);
  const all: SCon[] = cons.map(c => ({ ...c, first: back(c.first), second: c.second && back(c.second) }));
  for (const c of all) if (c.type === CT.Diameter && names.has(c.first.g)) c.name = names.get(c.first.g);
  for (const l of polyLoops) for (let k = 0; k < l.geos.length && l.geos.length > 1; k++)
    all.push({ type: CT.Coincident, first: { g: l.geos[k], p: 2 }, second: { g: l.geos[(k + 1) % l.geos.length], p: 1 }, value: 0 });
  return { geometry: geo.map((g, i) => geometryXml(g, i + 1)), constraints: all.map(constraintXml), full: full && !polyLoops.length };
}

const rectRing = (x0: number, y0: number, x1: number, y1: number): Ring => {
  const p: Pt[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const r: Ring = p.slice();
  r.prims = p.map((a, i) => ({ t: 'line' as const, a, b: p[(i + 1) % 4], axis: i % 2 ? 'v' as const : 'h' as const }));
  return r;
};

export function toFCStd(objs: readonly Obj[], title: string, options: Partial<FcOptions> = {}): Blob {
  const o: FcOptions = { ...DEFAULT_FC, ...options };
  const F = exportFrame(objs);
  const T: Transform = ([x, y]) => [x - F.x0, F.h - (y - F.y0)];
  const id: Transform = p => p;
  const doc = new FcDoc(title);
  const many = objs.length > 1;

  objs.forEach((ob, k) => {
    const suffix = many ? ` ${k + 1}` : '';
    const sk = sketchOf([ob.outer, ...ob.holes], T, true, o);
    const sketchName = doc.name('Umriss');
    const first = k === 0;
    const extrude = o.body === 'extrude' && o.height && o.height > 0 || (o.body === 'side' && !first && o.height && o.height > 0);
    const side = o.body === 'side' && first && o.side;
    const turned = o.body === 'turned' && first && o.turned;

    if (extrude || side) {
      const org = doc.origin(), body = doc.name('Body'), pad = doc.name('Pad');
      doc.sketch(sketchName, `Umriss${suffix}`, sk.geometry, sk.constraints, { plane: org.planes.XY_Plane });
      const group = [sketchName, pad];
      doc.feature('Pad', pad, 'Extrusion', sketchName, { length: side ? o.side!.height : o.height! });
      let tip = pad;
      if (side) {
        // pocket of the frame around the side profile, through all: what remains is the profile
        const dx = ob.bbox[0] - F.x0, S = o.side!;
        const sb = S.outline.reduce((b, p) => [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])], [Infinity, Infinity, -Infinity, -Infinity]);
        const m = 5, frame = rectRing(sb[0] - m + dx, sb[1] - m, sb[2] + m + dx, sb[3] + m);
        const shifted = shiftRing(S.outline, dx, 0);
        const ss = sketchOf([frame, shifted], id, false, o);
        const sideName = doc.name('Seitenprofil'), pocket = doc.name('Pocket');
        doc.sketch(sideName, 'Seitenprofil', ss.geometry, ss.constraints, { plane: org.planes.XZ_Plane });
        doc.feature('Pocket', pocket, 'Seitenprofil', sideName, { type: 1, midplane: true, base: pad });
        group.push(sideName, pocket); tip = pocket;
      }
      doc.body(body, `Teil${suffix}`, org.origin, group, tip);
    } else {
      doc.sketch(sketchName, `Umriss${suffix}`, sk.geometry, sk.constraints);
    }

    if (turned) {
      const t = o.turned!;
      const org = doc.origin(), body = doc.name('Body'), rev = doc.name('Revolution'), prof = doc.name('Drehprofil');
      const ring: Ring = []; ring.prims = t.profile;
      const ps = sketchOf([ring], id, false, o);
      // sketch origin on the axis: x where the part starts, y and height of the axis
      doc.sketch(prof, 'Drehprofil', ps.geometry, ps.constraints, { plane: org.planes.XZ_Plane, offset: [t.x0 - F.x0, t.axisHeight, -(F.h - (t.axisY - F.y0))] });
      doc.revolution(rev, 'Drehteil', prof);
      doc.body(body, `Drehteil${suffix}`, org.origin, [prof, rev], rev);
    }

    if (o.receptacle) {
      const R = o.receptacle, ring = ob.clearance || ob.outer;
      const org = doc.origin(), body = doc.name('Body'), blockSk = doc.name('Block'), pad = doc.name('Pad'), potSk = doc.name('Tasche'), pocket = doc.name('Pocket');
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of ring.map(T)) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
      const bs = sketchOf([rectRing(x0 - R.wall, y0 - R.wall, x1 + R.wall, y1 + R.wall)], id, false, o);
      doc.sketch(blockSk, 'Block', bs.geometry, bs.constraints, { plane: org.planes.XY_Plane });
      doc.feature('Pad', pad, 'Block', blockSk, { length: R.floor + R.depth });
      const ts = sketchOf([ring], T, true, o);
      doc.sketch(potSk, 'Tasche', ts.geometry, ts.constraints, { plane: org.planes.XY_Plane, offset: [0, 0, R.floor + R.depth] });
      doc.feature('Pocket', pocket, 'Tasche', potSk, { length: R.depth, base: pad });
      doc.body(body, `Aufnahme${suffix}`, org.origin, [blockSk, pad, potSk, pocket], pocket);
    }
  });

  if (o.image) {
    const im = o.image, name = doc.name('Foto');
    doc.file('foto.jpg', im.data);
    // sheet y points down, FreeCAD y up: the rotation changes its sign
    doc.imagePlane(name, 'Foto', 'foto.jpg', T(im.centre), -0.1, -im.angle, im.w, im.h);
  }
  return doc.toBlob();
}

function shiftRing(r: Ring, dx: number, dy: number): Ring {
  const f = ([x, y]: Pt): Pt => [x + dx, y + dy];
  const out: Ring = r.map(f);
  out.prims = r.prims ? r.prims.map((p): Prim => p.t === 'line' ? { ...p, a: f(p.a), b: f(p.b) } : p.t === 'arc' ? { ...p, a: f(p.a), b: f(p.b), c: f(p.c) } : { ...p, c: f(p.c) }) : null;
  return out;
}

/** Hole hints for the result table. */
export function holeHint(h: Ring): string {
  const i = holeInfo(h);
  if (!i.round) return '';
  const g = holeGuesses(i.d);
  return g.length ? g[0].label : '';
}


/**
 * Polygon booleans and offsets with Clipper (integer coordinates in µm).
 */
import { ClipperLib } from './deps.ts';
import type { Camera, Pt, Shape } from './types.ts';

export const CS = 1000; // clipper scale: µm

type CPath = { X: number; Y: number }[];
export const toPath = (r: readonly Pt[]): CPath => r.map(([x, y]) => ({ X: Math.round(x * CS), Y: Math.round(y * CS) }));
export const fromPath = (p: CPath): Pt[] => p.map(q => [q.X / CS, q.Y / CS]);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function treeToObjects(tree: any): Shape[] {
  const objs: Shape[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const visit = (node: any) => {
    for (const ch of node.Childs()) {
      if (!ch.IsHole()) {
        const o: Shape = { outer: fromPath(ch.Contour()), holes: [] };
        for (const h of ch.Childs()) { o.holes.push(fromPath(h.Contour())); visit(h); }
        objs.push(o);
      }
    }
  };
  visit(tree);
  return objs;
}

export function objectsToPaths(objs: readonly Shape[]): CPath[] {
  const p: CPath[] = [];
  for (const o of objs) { p.push(toPath(o.outer)); for (const h of o.holes) p.push(toPath(h)); }
  return p;
}

export function clipperUnion(paths: CPath[]): Shape[] {
  const c = new ClipperLib.Clipper();
  c.AddPaths(paths, ClipperLib.PolyType.ptSubject, true);
  const t = new ClipperLib.PolyTree();
  c.Execute(ClipperLib.ClipType.ctUnion, t, ClipperLib.PolyFillType.pftEvenOdd, ClipperLib.PolyFillType.pftEvenOdd);
  return treeToObjects(t);
}

/**
 * Footprint of a part of height h from its silhouette S (perspective, "visual hull"):
 * S = union of the outline projected from every height z in [0, h]; the footprint is
 * the largest B whose projections all stay inside S: B = ∩_z shrink_z(S), shrink about
 * the camera foot point by (D - z) / D.
 */
export function footprint(objs: Shape[], h: number, cam: Camera): Shape[] {
  if (!(h > 0) || !objs.length) return objs;
  const D = cam.height, [fx, fy] = cam.foot;
  const sc = (q: number) => ([x, y]: Pt): Pt => [fx + (x - fx) * q, fy + (y - fy) * q];
  const scaled = (q: number): Shape[] => objs.map(o => ({ outer: o.outer.map(sc(q)), holes: o.holes.map(r => r.map(sc(q))) }));
  let acc = objectsToPaths(objs);
  const steps = 6;
  for (let j = 1; j <= steps; j++) {
    const z = h * j / steps;
    const c = new ClipperLib.Clipper();
    c.AddPaths(acc, ClipperLib.PolyType.ptSubject, true);
    c.AddPaths(objectsToPaths(scaled((D - z) / D)), ClipperLib.PolyType.ptClip, true);
    const sol = new ClipperLib.Paths();
    c.Execute(ClipperLib.ClipType.ctIntersection, sol, ClipperLib.PolyFillType.pftEvenOdd, ClipperLib.PolyFillType.pftEvenOdd);
    acc = sol;
  }
  return clipperUnion(acc);
}

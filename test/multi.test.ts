// Multi-photo combination with analytic silhouettes of prisms (Clipper, no OpenCV).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setDeps } from '../src/core/deps.ts';
import { combineViews, estimateHeight, shapesArea, unionAll, type ViewInput } from '../src/core/multi.ts';
import type { Camera, Pt, Shape } from '../src/core/types.ts';

setDeps({ cv: null, ClipperLib: createRequire(import.meta.url)('clipper-lib') });

const circle = (cx: number, cy: number, r: number, n = 256, ccw = true): Pt[] =>
  Array.from({ length: n }, (_, i) => { const t = (ccw ? 1 : -1) * 2 * Math.PI * i / n; return [cx + r * Math.cos(t), cy + r * Math.sin(t)] as Pt; });
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/** Plate 80×40 with two Ø10 holes at (105,150)±25, centred on an A4 sheet. */
const part: Shape = { outer: rect(65, 130, 145, 170), holes: [circle(80, 150, 5, 256, false), circle(130, 150, 5, 256, false)] };

/** What a camera sees of a prism of height h: union of the outline lifted to every height. */
function silhouette(shape: Shape, h: number, cam: Camera): Shape[] {
  const [fx, fy] = cam.foot, D = cam.height;
  const layers: Shape[][] = [];
  for (let j = 0; j <= 24; j++) {
    const k = D / (D - h * j / 24), f = ([x, y]: Pt): Pt => [fx + (x - fx) * k, fy + (y - fy) * k];
    layers.push([{ outer: shape.outer.map(f), holes: shape.holes.map(r => r.map(f)) }]);
  }
  // see-through of a hole needs both openings in line: intersect the hole projections
  const outer = unionAll(layers.map(l => [{ outer: l[0].outer, holes: [] }]));
  const holes = shape.holes.map((_, hi) => {
    let acc: Pt[] = layers[0][0].holes[hi];
    for (const l of layers.slice(1)) {
      acc = intersectRing(acc, l[0].holes[hi]);
    }
    return acc;
  });
  return [{ outer: outer[0].outer, holes: holes.filter(r => r.length >= 3) }];
}

function intersectRing(a: Pt[], b: Pt[]): Pt[] {
  // both are convex (circles): Sutherland–Hodgman is enough for the test geometry
  let out = a;
  const n = b.length, area = b.reduce((s, p, i) => s + p[0] * b[(i + 1) % n][1] - b[(i + 1) % n][0] * p[1], 0);
  const sgn = Math.sign(area);
  for (let i = 0; i < n; i++) {
    const p = b[i], q = b[(i + 1) % n], inside = (r: Pt) => sgn * ((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])) >= 0;
    const res: Pt[] = [];
    for (let j = 0; j < out.length; j++) {
      const c = out[j], d = out[(j + 1) % out.length], ci = inside(c), di = inside(d);
      if (ci) res.push(c);
      if (ci !== di) {
        const t = ((p[0] - c[0]) * (q[1] - p[1]) - (p[1] - c[1]) * (q[0] - p[0])) / ((d[0] - c[0]) * (q[1] - p[1]) - (d[1] - c[1]) * (q[0] - p[0]));
        res.push([c[0] + t * (d[0] - c[0]), c[1] + t * (d[1] - c[1])]);
      }
    }
    out = res;
    if (!out.length) break;
  }
  return out;
}

const cam = (fx: number, fy: number, D = 320): Camera => ({ center: [fx, fy, -D], height: D, foot: [fx, fy], tilt: 0 });
const around = (d: number) => [cam(105 + d, 150), cam(105, 150 + d), cam(105 - d, 150), cam(105, 150 - d)];
const views = (h: number, cams: Camera[]): ViewInput[] => cams.map(c => ({ cam: c, sil: silhouette(part, h, c) }));
const trueArea = 80 * 40 - 2 * Math.PI * 25;

test('height from four oblique photos', () => {
  for (const h of [0, 4, 12, 25]) {
    const est = estimateHeight(views(h, around(110)));
    assert.ok(Math.abs(est.h - h) < 0.3, `h=${h}: estimated ${est.h}`);
  }
});

test('combined outline and holes match the part', () => {
  const V = views(12, around(110));
  const { objs, devs } = combineViews(V, estimateHeight(V).h);
  assert.equal(objs.length, 1);
  assert.equal(objs[0].holes.length, 2);
  assert.ok(Math.abs(shapesArea(objs) - trueArea) / trueArea < 0.005, `area ${shapesArea(objs)} vs ${trueArea}`);
  for (const d of devs) assert.ok(d < 0.05, `dev ${d}`);
});

test('photos from one direction do not determine the height', () => {
  const est = estimateHeight(views(12, [cam(215, 150), cam(220, 152), cam(212, 148)]));
  assert.ok(est.sharpness < 0.06, `sharpness ${est.sharpness}`);
});

test('two opposite photos are enough', () => {
  const est = estimateHeight(views(10, [cam(215, 150), cam(-5, 150)]));
  assert.ok(Math.abs(est.h - 10) < 0.5 && est.sharpness > 0.06, JSON.stringify({ h: est.h, s: est.sharpness }));
});

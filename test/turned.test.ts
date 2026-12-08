// Turned parts: silhouettes of shafts lying on the table, projected exactly (side bands,
// step and end faces) and combined with Clipper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setDeps } from '../src/core/deps.ts';
import { unionAll } from '../src/core/multi.ts';
import { sectionRadius, turnedProfile, turnedOutline } from '../src/core/turned.ts';
import type { Camera, Pt, Shape } from '../src/core/types.ts';

setDeps({ cv: null, ClipperLib: createRequire(import.meta.url)('clipper-lib') });

/** Table points of the two tangent rays from the camera (lateral wc, height D) to a circle. */
function tangents(r: number, w0: number, zc: number, wc: number, D: number): { v: number; w: number; z: number }[] {
  const dx = w0 - wc, dz = zc - D, d = Math.hypot(dx, dz), a = Math.atan2(dz, dx), b = Math.asin(r / d);
  return [a - b, a + b].map(ang => {
    // tangent point: from the camera along the ray by sqrt(d² − r²)
    const l = Math.sqrt(d * d - r * r);
    return { v: wc + (-D) / Math.sin(ang) * Math.cos(ang), w: wc + l * Math.cos(ang), z: D + l * Math.sin(ang) };
  });
}

test('section radius inverts the tangent construction', () => {
  for (const [r, w0, wc] of [[10, 0, 0], [6, 30, -50], [20, -40, 80]]) {
    const zc = 20, D = 320;
    const [p, q] = tangents(r, w0, zc, wc, D).sort((a, b) => a.v - b.v);
    const s = sectionRadius(p.v, q.v, wc, D, zc);
    assert.ok(Math.abs(s.r - r) < 1e-9 && Math.abs(s.w - w0) < 1e-9, JSON.stringify(s));
  }
});

/** Exact silhouette of a shaft along x (axis at y = y0, height = largest radius). */
export function shaft(sections: [number, number][], x0: number, y0: number, cam: Camera): Shape {
  const R = Math.max(...sections.map(s => s[1])) / 2, D = cam.height, [fx, fy] = cam.foot;
  const proj = (x: number, y: number, z: number): Pt => [fx + (x - fx) * D / (D - z), fy + (y - fy) * D / (D - z)];
  const parts: Shape[][] = [];
  let x = x0;
  for (const [len, d] of sections) {
    const r = d / 2, [p, q] = tangents(r, 0, R, fy - y0, D);
    // side band between the two silhouette lines
    const band: Pt[] = [proj(x, y0 + p.w, p.z), proj(x + len, y0 + p.w, p.z), proj(x + len, y0 + q.w, q.z), proj(x, y0 + q.w, q.z)];
    parts.push([{ outer: band, holes: [] }]);
    // both end discs of the section
    for (const xe of [x, x + len]) {
      const disc: Pt[] = Array.from({ length: 180 }, (_, k) => { const t = 2 * Math.PI * k / 180; return proj(xe, y0 + r * Math.cos(t), R + r * Math.sin(t)); });
      parts.push([{ outer: disc, holes: [] }]);
    }
    x += len;
  }
  const u = unionAll(parts);
  return u.reduce((a, b) => (b.outer.length > a.outer.length ? b : a));
}

export const cases: { name: string; sections: [number, number][]; cam: Camera }[] = [
  { name: 'above the middle', sections: [[15, 12], [40, 20], [25, 8]], cam: { center: [120, 150, -320], height: 320, foot: [120, 150], tilt: 0 } },
  { name: 'oblique, beside', sections: [[15, 12], [40, 20], [25, 8]], cam: { center: [60, 230, -300], height: 300, foot: [60, 230], tilt: 20 } },
  { name: 'beyond the end', sections: [[30, 16], [30, 10]], cam: { center: [230, 120, -280], height: 280, foot: [230, 120], tilt: 25 } },
];

for (const c of cases) test(`shaft ${c.name}: length and diameters`, () => {
  const sil = shaft(c.sections, 80, 150, c.cam);
  const t = turnedProfile(sil, c.cam, { tol: 0.05, snap: true })!;
  assert.ok(t, 'profile');
  const L = c.sections.reduce((s, x) => s + x[0], 0), dmax = Math.max(...c.sections.map(x => x[1]));
  assert.ok(Math.abs(t.length - L) < 0.25, `length ${t.length} vs ${L}`);
  assert.deepEqual(t.diameters, [...new Set(c.sections.map(x => x[1]))].sort((a, b) => b - a));
  assert.ok(Math.abs(t.axisHeight - dmax / 2) < 0.15, `axis ${t.axisHeight}`);
  const o = turnedOutline(t, ([x, y]) => [x, y]);
  assert.ok(Math.abs(o.size[0] - L) < 0.25 && Math.abs(o.size[1] - dmax) < 0.05, String(o.size));
});

// Unit tests for the pure core modules (no OpenCV needed): node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitRing, samplePrims, circleThrough } from '../src/core/fit.ts';
import { detectGear, involuteGearRing } from '../src/core/gear.ts';
import { minAreaRect, ringArea, pointInRing, applyH, mat3inv, mat3mul } from '../src/core/geom.ts';
import { snapDiameter, measureObject, holeInfo, regularizePrims } from '../src/core/shape.ts';
import { layoutFor, markerBits, MARKERS_PER_SHEET, FORMATS, formatKeyForId } from '../src/core/sheet.ts';
import { readExifFocal } from '../src/core/exif.ts';
import { crc32 } from '../src/core/export/zip.ts';
import { toDXF } from '../src/core/export/dxf.ts';
import { toSVG } from '../src/core/export/svg.ts';
import { buildPdf } from '../src/core/export/pdf.ts';
import { geometryFromWire, geometryToWire, ringFromWire, ringToWire } from '../src/core/wire.ts';
import { fmtNum } from '../src/core/format.ts';
import type { Geometry, Obj, Pt, Ring } from '../src/core/types.ts';

/** Rounded rectangle w×h with corner radius r, sampled every `step` mm, with a little noise. */
function roundedRect(w: number, h: number, r: number, step = 0.1, noise = 0.01, seed = 1): Pt[] {
  let s = seed;
  const rnd = () => { s = (s * 16807) % 2147483647; return (s / 2147483647 - 0.5) * 2 * noise; };
  const pts: Pt[] = [];
  const corners: [number, number, number][] = [[w - r, r, -Math.PI / 2], [w - r, h - r, 0], [r, h - r, Math.PI / 2], [r, r, Math.PI]];
  for (const [cx, cy, a0] of corners) {
    for (let t = 0; t < Math.PI / 2; t += step / r) pts.push([cx + r * Math.cos(a0 + t) + rnd(), cy + r * Math.sin(a0 + t) + rnd()]);
    const a1 = a0 + Math.PI / 2, ex = cx + r * Math.cos(a1), ey = cy + r * Math.sin(a1);
    // straight edge to the next corner
    const next = corners[(corners.findIndex(c => c[2] === a0) + 1) % 4];
    const nx = next[0] + r * Math.cos(next[2]), ny = next[1] + r * Math.sin(next[2]);
    const L = Math.hypot(nx - ex, ny - ey);
    for (let d = 0; d < L; d += step) pts.push([ex + (nx - ex) * d / L + rnd(), ey + (ny - ey) * d / L + rnd()]);
  }
  return pts;
}

function circle(cx: number, cy: number, r: number, n = 400, ccw = true): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) { const t = (ccw ? 1 : -1) * 2 * Math.PI * i / n; out.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); }
  return out;
}

test('fitRing: rounded rectangle → 4 lines + 4 arcs with the right radius', () => {
  const prims = fitRing(roundedRect(60, 40, 5), 0.1);
  assert.ok(prims);
  const lines = prims.filter(p => p.t === 'line'), arcs = prims.filter(p => p.t === 'arc');
  assert.equal(lines.length, 4);
  assert.equal(arcs.length, 4);
  for (const a of arcs) assert.ok(Math.abs((a as { r: number }).r - 5) < 0.1, `r = ${(a as { r: number }).r}`);
  // closed chain
  for (let i = 0; i < prims.length; i++) {
    const p = prims[i] as { b: Pt }, q = prims[(i + 1) % prims.length] as { a: Pt };
    assert.ok(Math.hypot(p.b[0] - q.a[0], p.b[1] - q.a[1]) < 1e-6);
  }
});

test('fitRing: circle → one circle primitive', () => {
  const prims = fitRing(circle(10, 20, 4.25), 0.05);
  assert.ok(prims);
  assert.equal(prims.length, 1);
  const c = prims[0];
  assert.equal(c.t, 'circle');
  if (c.t === 'circle') { assert.ok(Math.abs(c.r - 4.25) < 0.01); assert.ok(Math.hypot(c.c[0] - 10, c.c[1] - 20) < 0.01); }
});

test('samplePrims stays on the primitives', () => {
  const prims = fitRing(roundedRect(30, 20, 3), 0.1)!;
  const pts = samplePrims(prims);
  assert.ok(Math.abs(Math.abs(ringArea(pts)) - (30 * 20 - (4 - Math.PI) * 9)) < 0.5);
});

test('circleThrough', () => {
  const c = circleThrough([1, 0], [0, 1], [-1, 0]);
  assert.ok(c && Math.abs(c.r - 1) < 1e-12 && Math.abs(c.c[0]) < 1e-12 && Math.abs(c.c[1]) < 1e-12);
});

test('gear: involute outline is recognised with z and module', () => {
  for (const [z, m] of [[24, 1], [17, 1.5], [40, 0.8]] as const) {
    const ring = involuteGearRing(z, m, [50, 50], 0.1);
    const g = detectGear(ring);
    assert.ok(g, `z=${z}`);
    assert.equal(g.z, z);
    assert.ok(Math.abs(g.m - m) / m < 0.01, `m=${g.m}`);
    assert.equal(g.mStd, m);
  }
});

test('gear: a plain circle or rectangle is no gear', () => {
  assert.equal(detectGear(circle(0, 0, 20, 2000)), null);
  assert.equal(detectGear(roundedRect(50, 30, 4, 0.05)), null);
});

test('minAreaRect of a rotated rectangle', () => {
  const a = 0.3, pts: Pt[] = [[0, 0], [40, 0], [40, 10], [0, 10]].map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]);
  const r = minAreaRect(pts);
  const [w, h] = [Math.max(r.width, r.height), Math.min(r.width, r.height)];
  assert.ok(Math.abs(w - 40) < 1e-9 && Math.abs(h - 10) < 1e-9);
});

test('homography helpers', () => {
  const H = [2, 0.1, 5, -0.2, 1.5, 3, 0.001, 0.002, 1];
  const I = mat3mul(H, mat3inv(H));
  for (let i = 0; i < 9; i++) assert.ok(Math.abs(I[i] - (i % 4 === 0 ? 1 : 0)) < 1e-12);
  const p = applyH(H, 10, 20), q = applyH(mat3inv(H), p[0], p[1]);
  assert.ok(Math.abs(q[0] - 10) < 1e-9 && Math.abs(q[1] - 20) < 1e-9);
});

test('pointInRing', () => {
  const sq: Pt[] = [[0, 0], [10, 0], [10, 10], [0, 10]];
  assert.ok(pointInRing([5, 5], sq));
  assert.ok(!pointInRing([15, 5], sq));
});

test('snapDiameter: standard sizes within tolerance only', () => {
  assert.equal(snapDiameter(6.05), 6);
  assert.equal(snapDiameter(8.47), 8.5);
  assert.equal(snapDiameter(3.33), 3.3);
  assert.equal(snapDiameter(52.3), 52.5);
});

test('regularizePrims makes nearly axis-parallel lines exact', () => {
  const prims = fitRing(roundedRect(60, 40, 5).map(([x, y]): Pt => [x + 0.004 * y, y]), 0.1)!;
  const reg = regularizePrims(prims, 0.5)!;
  assert.ok(reg);
  for (const p of reg) if (p.t === 'line') {
    const dx = Math.abs(p.a[0] - p.b[0]), dy = Math.abs(p.a[1] - p.b[1]);
    assert.ok(Math.min(dx, dy) < 1e-9, `line not axis-parallel: ${dx} ${dy}`);
  }
});

test('measureObject and holeInfo', () => {
  const hole: Ring = circle(30, 20, 3, 300, false);
  const o = { outer: roundedRect(60, 40, 5, 0.1, 0) as Ring, holes: [hole] } as Obj;
  measureObject(o);
  assert.ok(Math.abs(o.size[0] - 60) < 0.05 && Math.abs(o.size[1] - 40) < 0.05, String(o.size));
  assert.ok(Math.abs(o.area - (60 * 40 - (4 - Math.PI) * 25 - Math.PI * 9)) < 0.5);
  const hi = holeInfo(hole);
  assert.ok(hi.round && Math.abs(hi.d - 6) < 0.01);
});

test('sheet layouts and marker ids', () => {
  for (const key of Object.keys(FORMATS)) {
    const L = layoutFor(key);
    assert.equal(L.markers.size, MARKERS_PER_SHEET);
    const [x0, y0, x1, y1] = L.work;
    assert.ok(x1 > x0 && y1 > y0 && x0 > 0 && y0 > 0 && x1 < L.fmt.w && y1 < L.fmt.h);
    for (const id of L.markers.keys()) assert.equal(formatKeyForId(id), key);
  }
});

test('marker bits: border set, distinct codes', () => {
  const seen = new Set<string>();
  for (let id = 0; id < 32; id++) {
    const b = markerBits(id);
    assert.equal(b.length, 6);
    for (let i = 0; i < 6; i++) for (const [r, c] of [[0, i], [5, i], [i, 0], [i, 5]]) assert.equal(b[r][c], true);
    const k = b.map(r => r.map(v => (v ? 1 : 0)).join('')).join('');
    assert.ok(!seen.has(k)); seen.add(k);
  }
});

test('EXIF: non-JPEG data gives null', () => {
  assert.equal(readExifFocal(new Uint8Array([1, 2, 3, 4, 5, 6]).buffer), null);
});

test('crc32 reference value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
});

test('exports: DXF and SVG contain the outline', () => {
  const ring = roundedRect(60, 40, 5) as Ring;
  ring.prims = fitRing(ring, 0.1);
  const o = { outer: ring, holes: [circle(30, 20, 3) as Ring] } as Obj;
  o.holes[0].prims = fitRing(o.holes[0], 0.05);
  measureObject(o);
  const dxf = toDXF([o]);
  assert.match(dxf, /ENTITIES/);
  // arcs are bulges (group 42) on the closed polyline
  assert.equal((dxf.match(/\n\s*42\r?\n/g) || []).length, 4);
  assert.equal((dxf.match(/\nCIRCLE\r?\n/g) || []).length, 1);
  assert.match(dxf, /EOF\s*$/);
  const svg = toSVG([o]);
  assert.match(svg, /^<\?xml|^<svg/);
  assert.match(svg, /width="60(\.0\d*)?mm"/);
});

test('PDF writer: valid header, xref offsets', () => {
  const pdf = buildPdf(210, 297, '0 0 m 10 10 l S', 'Test – „Umlaut“ äöü');
  const s = new TextDecoder('latin1').decode(pdf);
  assert.ok(s.startsWith('%PDF-1.4'));
  const xref = Number(/startxref\n(\d+)/.exec(s)![1]);
  assert.ok(s.slice(xref).startsWith('xref'));
  const offs = [...s.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map(m => Number(m[1]));
  offs.forEach((o, i) => assert.ok(s.slice(o).startsWith(`${i + 1} 0 obj`)));
});

test('wire format keeps primitives through structured clone', () => {
  const ring = roundedRect(30, 20, 3) as Ring;
  ring.prims = fitRing(ring, 0.1);
  ring.dense = ring.slice(0, 10);
  const back = ringFromWire(structuredClone(ringToWire(ring)));
  assert.deepEqual(back.prims, ring.prims);
  assert.deepEqual(back.dense, ring.dense);
  assert.deepEqual(Array.from(back), Array.from(ring));
  const o = { outer: ring, holes: [] } as unknown as Obj;
  measureObject(o);
  const G = { objects: [o], parallax: null, scale: 1, xf: { c: [0, 0], s: 1, cos: 1, sin: 0 }, rot: 0, calib: null, silhouette: [], error: null, cam: {} } as unknown as Geometry;
  const G2 = geometryFromWire(structuredClone(geometryToWire(G)));
  assert.deepEqual(G2.objects[0].outer.prims, ring.prims);
});

test('number format (de-AT)', () => {
  assert.equal(fmtNum(1234.5, 1).replace(/\s/g, ''), '1234,5');
  assert.equal(fmtNum(0.05, 2), '0,05');
});

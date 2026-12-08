// Fully constrained sketches: constraint selection and solving (no FreeCAD needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dimension, solveSketch, CT, type SGeo, type Loop } from '../src/core/sketch.ts';
import { holeGuesses } from '../src/core/holes.ts';

/** Rounded rectangle 80.03 × 40.02 with R5.02 corners at the origin, plus a Ø 6.6 hole. */
function plate(): { geo: SGeo[]; loops: Loop[] } {
  const W = 80.03, H = 40.02, r = 5.02, q = Math.PI / 2;
  const geo: SGeo[] = [
    { kind: 'line', a: [r, 0], b: [W - r, 0], axis: 'h' },
    { kind: 'arc', c: [W - r, r], r, s: -q, e: 0 },
    { kind: 'line', a: [W, r], b: [W, H - r], axis: 'v' },
    { kind: 'arc', c: [W - r, H - r], r, s: 0, e: q },
    { kind: 'line', a: [W - r, H], b: [r, H], axis: 'h' },
    { kind: 'arc', c: [r, H - r], r, s: q, e: 2 * q },
    { kind: 'line', a: [0, H - r], b: [0, r], axis: 'v' },
    { kind: 'arc', c: [r, r], r, s: 2 * q, e: 3 * q },
    { kind: 'circle', c: [20.04, 20.01], r: 3.3 },
  ];
  return { geo, loops: [{ geos: [0, 1, 2, 3, 4, 5, 6, 7], rev: [false, false, false, false, false, false, false, false] }] };
}

test('rounded plate: fully constrained with rounded ordinate dimensions', () => {
  const { geo, loops } = plate();
  const { cons, full } = dimension(geo, loops, { lengthStep: 0.1, angleStep: 0.1 });
  assert.ok(full, 'fully constrained');
  const solved = solveSketch(geo, cons, 0.3);
  assert.ok(solved, 'solvable');
  const right = solved![2] as Extract<SGeo, { kind: 'line' }>, top = solved![4] as Extract<SGeo, { kind: 'line' }>;
  assert.ok(Math.abs(right.a[0] - 80) < 1e-6 && Math.abs(top.a[1] - 40) < 1e-6, 'overall size 80 × 40');
  // one radius for all corners (equal), one diameter, no tangent dropped
  assert.equal(cons.filter(c => c.type === CT.Radius).length, 1);
  assert.equal(cons.filter(c => c.type === CT.Equal).length, 3);
  assert.equal(cons.filter(c => c.type === CT.Tangent).length, 8);
});

test('inconsistent rounding is detected (solver refuses large moves)', () => {
  const { geo, loops } = plate();
  const { cons } = dimension(geo, loops, { lengthStep: 7, angleStep: 1 }); // absurdly coarse
  assert.equal(solveSketch(geo, cons, 0.3), null);
});

test('hole guesses', () => {
  assert.equal(holeGuesses(4.2)[0].label, 'Kernloch M5');
  assert.equal(holeGuesses(6.6)[0].label, 'Durchgang mittel M6');
  assert.equal(holeGuesses(7.3).length, 0);
});

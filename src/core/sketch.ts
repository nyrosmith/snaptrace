/**
 * Sketch model for the FreeCAD export: geometry in sketch coordinates (y up) and a set of
 * constraints that makes the sketch fully constrained with meaningful dimensions.
 *
 * Constraints are proposed in order of preference (joints, horizontal/vertical, equal radii,
 * radii, lengths, angles, positions …) and kept only when they are independent of the ones
 * already accepted. Independence is decided numerically: the rows of the constraint
 * Jacobian must increase its rank. The sketch is done when the rank equals the number of
 * geometry parameters. Redundant constraints, such as the length of the last edge of a closed
 * loop, are skipped automatically, so FreeCAD never sees conflicts.
 */
import type { Pt } from './types.ts';

export type SGeo =
  | { kind: 'line'; a: Pt; b: Pt; axis?: 'h' | 'v' }
  /** counter-clockwise from s to e (radians) */
  | { kind: 'arc'; c: Pt; r: number; s: number; e: number }
  | { kind: 'circle'; c: Pt; r: number; std?: boolean };

/** Point of a geometry: 1 start, 2 end, 3 centre (FreeCAD PointPos). Geometry -1 is the root/H axis. */
export interface PRef { g: number; p: 0 | 1 | 2 | 3 }

/** FreeCAD Sketcher constraint types */
export const CT = { Coincident: 1, Horizontal: 2, Vertical: 3, Tangent: 5, Distance: 6, DistanceX: 7, DistanceY: 8, Angle: 9, Radius: 11, Equal: 12, Diameter: 18 } as const;
export type CT = typeof CT[keyof typeof CT];

export interface SCon { type: CT; first: PRef; second?: PRef; value: number; name?: string }

/** A closed chain of geometry indices, in path order, with the path direction of each arc. */
export interface Loop { geos: number[]; rev: boolean[] }

const PARAMS = { line: 4, arc: 5, circle: 3 } as const;

function offsets(geo: SGeo[]): number[] {
  const o: number[] = []; let n = 0;
  for (const g of geo) { o.push(n); n += PARAMS[g.kind]; }
  o.push(n);
  return o;
}

function toVector(geo: SGeo[]): Float64Array {
  const off = offsets(geo), x = new Float64Array(off[off.length - 1]);
  geo.forEach((g, i) => {
    const k = off[i];
    if (g.kind === 'line') { x[k] = g.a[0]; x[k + 1] = g.a[1]; x[k + 2] = g.b[0]; x[k + 3] = g.b[1]; }
    else if (g.kind === 'arc') { x[k] = g.c[0]; x[k + 1] = g.c[1]; x[k + 2] = g.r; x[k + 3] = g.s; x[k + 4] = g.e; }
    else { x[k] = g.c[0]; x[k + 1] = g.c[1]; x[k + 2] = g.r; }
  });
  return x;
}

/** Point of a geometry for the parameter vector x. */
function point(geo: SGeo[], off: number[], x: Float64Array, r: PRef): Pt {
  if (r.g < 0) return [0, 0];
  const g = geo[r.g], k = off[r.g];
  if (g.kind === 'line') return r.p === 2 ? [x[k + 2], x[k + 3]] : [x[k], x[k + 1]];
  if (g.kind === 'circle' || r.p === 3) return [x[k], x[k + 1]];
  const t = r.p === 1 ? x[k + 3] : x[k + 4];
  return [x[k] + x[k + 2] * Math.cos(t), x[k + 1] + x[k + 2] * Math.sin(t)];
}

/** Residuals of a constraint (zero when satisfied). */
function residual(geo: SGeo[], off: number[], x: Float64Array, c: SCon): number[] {
  const P = (r: PRef) => point(geo, off, x, r);
  const k1 = off[c.first.g];
  switch (c.type) {
    case CT.Coincident: { const a = P(c.first), b = P(c.second!); return [b[0] - a[0], b[1] - a[1]]; }
    case CT.Horizontal: return [x[k1 + 3] - x[k1 + 1]];
    case CT.Vertical: return [x[k1 + 2] - x[k1]];
    case CT.DistanceX: { const a = P(c.first), b = P(c.second!); return [b[0] - a[0] - c.value]; }
    case CT.DistanceY: { const a = P(c.first), b = P(c.second!); return [b[1] - a[1] - c.value]; }
    case CT.Distance: {
      if (!c.second) return [Math.hypot(x[k1 + 2] - x[k1], x[k1 + 3] - x[k1 + 1]) - c.value];
      const a = P(c.first), b = P(c.second); return [Math.hypot(b[0] - a[0], b[1] - a[1]) - c.value];
    }
    case CT.Angle: {
      const g = geo[c.first.g];
      const ang = g.kind === 'line' ? Math.atan2(x[k1 + 3] - x[k1 + 1], x[k1 + 2] - x[k1]) : x[k1 + 4] - x[k1 + 3];
      let d = ang - c.value; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
      return [d];
    }
    case CT.Radius: return [x[k1 + 2] - c.value];
    case CT.Diameter: return [2 * x[k1 + 2] - c.value];
    case CT.Equal: { const k2 = off[c.second!.g]; return [x[k1 + 2] - x[k2 + 2]]; }
    case CT.Tangent: {
      if (c.first.p && c.second && c.second.p) {
        // tangent at a shared end point (FreeCAD endpoint-to-endpoint tangency): coincidence and
        // perpendicular radius; this form is not singular at the solution
        const a = P(c.first), b = P(c.second), ga = geo[c.first.g], gb = geo[c.second.g], kb = off[c.second.g];
        let t: number;
        if (ga.kind === 'line') {
          const dx = x[k1 + 2] - x[k1], dy = x[k1 + 3] - x[k1 + 1], L = Math.hypot(dx, dy) || 1, r = x[kb + 2] || 1;
          t = (dx * (b[0] - x[kb]) + dy * (b[1] - x[kb + 1])) / (L * r);
        } else if (gb.kind === 'line') {
          const dx = x[kb + 2] - x[kb], dy = x[kb + 3] - x[kb + 1], L = Math.hypot(dx, dy) || 1, r = x[k1 + 2] || 1;
          t = (dx * (a[0] - x[k1]) + dy * (a[1] - x[k1 + 1])) / (L * r);
        } else {
          const r1 = x[k1 + 2] || 1, r2 = x[kb + 2] || 1;
          t = ((a[0] - x[k1]) * (a[1] - x[kb + 1]) - (a[1] - x[k1 + 1]) * (a[0] - x[kb])) / (r1 * r2);
        }
        return [b[0] - a[0], b[1] - a[1], t];
      }
      // edge to edge: line to circle distance = r, or circle to circle centre distance = r1 ± r2
      const ga = geo[c.first.g], k2 = off[c.second!.g];
      if (ga.kind === 'line') {
        const ax = x[k1], ay = x[k1 + 1], dx = x[k1 + 2] - ax, dy = x[k1 + 3] - ay, L = Math.hypot(dx, dy) || 1;
        const d = Math.abs((x[k2] - ax) * dy - (x[k2 + 1] - ay) * dx) / L;
        return [d - x[k2 + 2]];
      }
      const d = Math.hypot(x[k2] - x[k1], x[k2 + 1] - x[k1 + 1]), r1 = x[k1 + 2], r2 = x[k2 + 2];
      return [c.value > 0 ? d - (r1 + r2) : d - Math.abs(r1 - r2)]; // value: 1 external, 0 internal
    }
  }
  return [];
}

/** Accepts constraints while they raise the rank of the Jacobian. */
class RankTracker {
  private basis: Float64Array[] = [];
  private readonly n: number;
  constructor(n: number) { this.n = n; }
  get rank() { return this.basis.length; }
  get full() { return this.basis.length >= this.n; }
  /** Adds the rows if all of them are independent; returns whether they were added. */
  tryAdd(rows: Float64Array[]): boolean {
    const added: Float64Array[] = [];
    for (const row0 of rows) {
      const v = Float64Array.from(row0);
      const n0 = Math.hypot(...v);
      if (n0 < 1e-12) return false;
      for (const b of [...this.basis, ...added]) {
        let d = 0; for (let i = 0; i < v.length; i++) d += v[i] * b[i];
        for (let i = 0; i < v.length; i++) v[i] -= d * b[i];
      }
      const n1 = Math.hypot(...v);
      if (n1 < 1e-7 * n0) return false;
      for (let i = 0; i < v.length; i++) v[i] /= n1;
      added.push(v);
    }
    this.basis.push(...added);
    return true;
  }
}

function jacobianRows(geo: SGeo[], off: number[], x: Float64Array, c: SCon): Float64Array[] {
  // only the parameters of the involved geometry matter
  const gs = [c.first.g, c.second?.g].filter((g): g is number => g !== undefined && g >= 0);
  const r0 = residual(geo, off, x, c);
  const rows = r0.map(() => new Float64Array(x.length));
  for (const g of new Set(gs)) for (let i = off[g]; i < off[g + 1]; i++) {
    const h = 1e-6 * Math.max(1, Math.abs(x[i])), save = x[i];
    x[i] = save + h; const rp = residual(geo, off, x, c);
    x[i] = save - h; const rm = residual(geo, off, x, c);
    x[i] = save;
    for (let k = 0; k < r0.length; k++) rows[k][i] = (rp[k] - rm[k]) / (2 * h);
  }
  return rows;
}

export interface DimOptions {
  /** rounding of lengths and positions, mm */
  lengthStep: number;
  /** rounding of angles, degrees */
  angleStep: number;
}

const roundTo = (v: number, step: number) => Math.round(v / step) * step;
const deg = Math.PI / 180;

/** Endpoint of a loop element in path direction (start = 0, end = 1). */
const pathPos = (geo: SGeo[], loop: Loop, k: number, end: 0 | 1): PRef => {
  const g = loop.geos[k];
  if (geo[g].kind === 'line') return { g, p: end ? 2 : 1 };
  return { g, p: (end ? !loop.rev[k] : loop.rev[k]) ? 2 : 1 };
};

/**
 * Constraints for the sketch. Loops with more than `maxElements` elements (e.g. gears) only
 * get their joints and diameters, which keeps the export fast.
 */
export function dimension(geo: SGeo[], loops: Loop[], o: DimOptions & { tangent?: boolean }, maxElements = 100): { cons: SCon[]; full: boolean } {
  const off = offsets(geo), x = toVector(geo);
  const total = loops.reduce((s, l) => s + l.geos.length, 0) + geo.filter(g => g.kind === 'circle').length;
  const rank = new RankTracker(x.length);
  const cons: SCon[] = [];
  const P = (r: PRef) => point(geo, off, x, r);
  const tryAdd = (c: SCon) => { if (rank.full) return false; if (rank.tryAdd(jacobianRows(geo, off, x, c))) { cons.push(c); return true; } return false; };
  const always = (c: SCon) => { rank.tryAdd(jacobianRows(geo, off, x, c)); cons.push(c); };
  const L = (v: number) => roundTo(v, o.lengthStep);
  // chains of lengths and angles add up their rounding errors, so they stay fine
  const Lf = (v: number) => roundTo(v, Math.min(o.lengthStep, 0.01));
  const Af = (rad: number) => roundTo(rad / deg, Math.min(o.angleStep, 0.01)) * deg;
  const ROOT: PRef = { g: -1, p: 1 };

  // tangent joints: line–arc or arc–arc meeting smoothly in the measured geometry
  const tangentAt = (loop: Loop, k: number): boolean => {
    const n = loop.geos.length, A = geo[loop.geos[k]], B = geo[loop.geos[(k + 1) % n]];
    if (o.tangent === false || (A.kind === 'line' && B.kind === 'line')) return false;
    const q = P(pathPos(geo, loop, k, 1));
    const dirOf = (g: SGeo, at: Pt): Pt => g.kind === 'line' ? [g.b[0] - g.a[0], g.b[1] - g.a[1]] : [-(at[1] - g.c[1]), at[0] - g.c[0]];
    const da = dirOf(A, q), db = dirOf(B, q);
    const cos = Math.abs(da[0] * db[0] + da[1] * db[1]) / (Math.hypot(...da) * Math.hypot(...db) || 1);
    if (cos < Math.cos(2 * deg)) return false;
    const L1 = A.kind === 'line' ? A : B.kind === 'line' ? B : null, C2 = A.kind === 'line' ? B : A;
    if (L1 && L1.kind === 'line' && C2.kind !== 'line') {
      const dx = L1.b[0] - L1.a[0], dy = L1.b[1] - L1.a[1], len = Math.hypot(dx, dy) || 1;
      const dist = Math.abs((C2.c[0] - L1.a[0]) * dy - (C2.c[1] - L1.a[1]) * dx) / len;
      if (Math.abs(dist - C2.r) > Math.max(0.05, 0.01 * C2.r)) return false;
    }
    return true;
  };
  // 1. joints: endpoint tangency where smooth (only when dimensioning), else coincidence;
  // always added, they define the topology even when the sketch stays under-constrained
  const dims = total <= maxElements;
  for (const loop of loops) {
    const n = loop.geos.length;
    if (n < 2) continue;
    for (let k = 0; k < n; k++) {
      const a = pathPos(geo, loop, k, 1), b = pathPos(geo, loop, (k + 1) % n, 0);
      if (dims && tangentAt(loop, k)) {
        const c: SCon = { type: CT.Tangent, first: a, second: b, value: 0 };
        if (!tryAdd(c)) always({ type: CT.Coincident, first: a, second: b, value: 0 });
      } else always({ type: CT.Coincident, first: a, second: b, value: 0 });
    }
  }
  if (!dims) {
    geo.forEach((g, i) => {
      if (g.kind === 'circle') always({ type: CT.Diameter, first: { g: i, p: 0 }, value: 2 * g.r });
      else if (g.kind === 'line' && g.axis) always({ type: g.axis === 'h' ? CT.Horizontal : CT.Vertical, first: { g: i, p: 0 }, value: 0 });
    });
    return { cons, full: false };
  }
  // 2. horizontal / vertical
  geo.forEach((g, i) => { if (g.kind === 'line' && g.axis) tryAdd({ type: g.axis === 'h' ? CT.Horizontal : CT.Vertical, first: { g: i, p: 0 }, value: 0 }); });
  // 3. equal radii
  const round = geo.map((g, i) => ({ g, i })).filter(({ g }) => g.kind !== 'line') as { g: Extract<SGeo, { r: number }>; i: number }[];
  const radKey = (g: { r: number; kind: string }) => g.kind === 'circle' ? `c${L(2 * g.r)}` : `a${L(g.r)}`;
  const groups = new Map<string, number[]>();
  for (const { g, i } of round) { const k = radKey(g); groups.set(k, [...(groups.get(k) || []), i]); }
  for (const ids of groups.values()) for (let j = 1; j < ids.length; j++) tryAdd({ type: CT.Equal, first: { g: ids[0], p: 0 }, second: { g: ids[j], p: 0 }, value: 0 });
  // 4. radii and diameters
  for (const { g, i } of round) {
    if (g.kind === 'circle') tryAdd({ type: CT.Diameter, first: { g: i, p: 0 }, value: g.std ? 2 * g.r : L(2 * g.r) });
    else tryAdd({ type: CT.Radius, first: { g: i, p: 0 }, value: L(g.r) });
  }
  // 5. positions of horizontal and vertical edges from the origin (ordinate dimensions:
  // rounding errors do not add up, overall sizes stay right)
  geo.forEach((g, i) => {
    if (g.kind !== 'line' || !g.axis) return;
    const s: PRef = { g: i, p: 1 }, v = g.axis === 'h' ? g.a[1] : g.a[0];
    const type = g.axis === 'h' ? CT.DistanceY : CT.DistanceX;
    tryAdd(v >= 0 ? { type, first: ROOT, second: s, value: L(v) } : { type, first: s, second: ROOT, value: L(-v) });
  });
  // 6. remaining line lengths, 7. angles of oblique lines
  geo.forEach((g, i) => {
    if (g.kind !== 'line') return;
    const s: PRef = { g: i, p: 1 }, e: PRef = { g: i, p: 2 };
    if (g.axis === 'h') tryAdd(g.b[0] >= g.a[0] ? { type: CT.DistanceX, first: s, second: e, value: Lf(g.b[0] - g.a[0]) } : { type: CT.DistanceX, first: e, second: s, value: Lf(g.a[0] - g.b[0]) });
    else if (g.axis === 'v') tryAdd(g.b[1] >= g.a[1] ? { type: CT.DistanceY, first: s, second: e, value: Lf(g.b[1] - g.a[1]) } : { type: CT.DistanceY, first: e, second: s, value: Lf(g.a[1] - g.b[1]) });
    else tryAdd({ type: CT.Distance, first: { g: i, p: 0 }, value: Lf(Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1])) });
  });
  geo.forEach((g, i) => {
    if (g.kind !== 'line' || g.axis) return;
    tryAdd({ type: CT.Angle, first: { g: i, p: 0 }, value: Af(Math.atan2(g.b[1] - g.a[1], g.b[0] - g.a[0])) });
  });
  // 8. arc sweeps
  // (FreeCAD does not take sweeps above 180° reliably; those arcs get positions instead)
  geo.forEach((g, i) => { if (g.kind === 'arc' && g.e - g.s < Math.PI - 0.02) tryAdd({ type: CT.Angle, first: { g: i, p: 0 }, value: Af(g.e - g.s) }); });
  // 9. position: the outer loop's point nearest the origin
  const xy = (r: PRef, root = ROOT): SCon[] => {
    const p = P(r);
    const dx: SCon = p[0] >= 0 ? { type: CT.DistanceX, first: root, second: r, value: L(p[0]) } : { type: CT.DistanceX, first: r, second: root, value: L(-p[0]) };
    const dy: SCon = p[1] >= 0 ? { type: CT.DistanceY, first: root, second: r, value: L(p[1]) } : { type: CT.DistanceY, first: r, second: root, value: L(-p[1]) };
    return [dx, dy];
  };
  const anchorOf = (loop: Loop): PRef => {
    let best: PRef = pathPos(geo, loop, 0, 0), bd = Infinity;
    for (let k = 0; k < loop.geos.length; k++) { const r = pathPos(geo, loop, k, 0), p = P(r), d = Math.hypot(p[0], p[1]); if (d < bd) { bd = d; best = r; } }
    return best;
  };
  if (loops.length) {
    const a = anchorOf(loops[0]), p = P(a);
    if (Math.hypot(p[0], p[1]) < o.lengthStep / 2) tryAdd({ type: CT.Coincident, first: ROOT, second: a, value: 0 });
    else for (const c of xy(a)) tryAdd(c);
  }
  // 10. circles and further loops relative to the origin
  geo.forEach((g, i) => { if (g.kind === 'circle') for (const c of xy({ g: i, p: 3 })) tryAdd(c); });
  for (const loop of loops.slice(1)) for (const c of xy(anchorOf(loop))) tryAdd(c);
  // 11. whatever is left: positions of all joints and arc centres
  for (const loop of loops) for (let k = 0; k < loop.geos.length && !rank.full; k++) for (const c of xy(pathPos(geo, loop, k, 0))) tryAdd(c);
  geo.forEach((g, i) => { if (g.kind === 'arc') for (const c of xy({ g: i, p: 3 })) tryAdd(c); });
  return { cons, full: rank.full };
}

/** FreeCAD XML of a constraint. */
export function constraintXml(c: SCon): string {
  const s = c.second;
  const n6 = (v: number) => (Math.round(v * 1e9) / 1e9).toString();
  const name = (c.name || '').replace(/[^A-Za-z0-9_]/g, '_');
  return `<Constrain Name="${name}" Type="${c.type}" Value="${n6(c.value)}" First="${c.first.g}" FirstPos="${c.first.p}" ` +
    `Second="${s ? s.g : -2000}" SecondPos="${s ? s.p : 0}" Third="-2000" ThirdPos="0" LabelDistance="10" LabelPosition="${c.type === CT.Diameter || c.type === CT.Radius ? 10 : 0}" ` +
    `IsDriving="1" IsInVirtualSpace="0" IsActive="1"/>`;
}

/** FreeCAD XML of a geometry entry. */
export function geometryXml(g: SGeo, id: number, construction = false): string {
  const n6 = (v: number) => (Math.round(v * 1e6) / 1e6).toString();
  const ext = `<GeoExtensions count="1"><GeoExtension type="Sketcher::SketchGeometryExtension" id="${id}" internalGeometryType="0" geometryModeFlags="00000000000000000000000000000000" geometryLayer="0"/></GeoExtensions>`;
  const con = `<Construction value="${construction ? 1 : 0}"/>`;
  if (g.kind === 'line') return `<Geometry type="Part::GeomLineSegment" id="${id}" migrated="1">${ext}<LineSegment StartX="${n6(g.a[0])}" StartY="${n6(g.a[1])}" StartZ="0" EndX="${n6(g.b[0])}" EndY="${n6(g.b[1])}" EndZ="0"/>${con}</Geometry>`;
  if (g.kind === 'circle') return `<Geometry type="Part::GeomCircle" id="${id}" migrated="1">${ext}<Circle CenterX="${n6(g.c[0])}" CenterY="${n6(g.c[1])}" CenterZ="0" NormalX="0" NormalY="0" NormalZ="1" AngleXU="0" Radius="${n6(g.r)}"/>${con}</Geometry>`;
  return `<Geometry type="Part::GeomArcOfCircle" id="${id}" migrated="1">${ext}<ArcOfCircle CenterX="${n6(g.c[0])}" CenterY="${n6(g.c[1])}" CenterZ="0" NormalX="0" NormalY="0" NormalZ="1" AngleXU="0" Radius="${n6(g.r)}" StartAngle="${g.s.toFixed(12)}" EndAngle="${g.e.toFixed(12)}"/>${con}</Geometry>`;
}

/** Geometry from a parameter vector (inverse of toVector). */
function fromVector(geo: SGeo[], x: Float64Array): SGeo[] {
  const off = offsets(geo);
  return geo.map((g, i) => {
    const k = off[i];
    if (g.kind === 'line') return { ...g, a: [x[k], x[k + 1]] as Pt, b: [x[k + 2], x[k + 3]] as Pt };
    if (g.kind === 'arc') return { ...g, c: [x[k], x[k + 1]] as Pt, r: x[k + 2], s: x[k + 3], e: x[k + 4] };
    return { ...g, c: [x[k], x[k + 1]] as Pt, r: x[k + 2] };
  });
}

/** Solves A x = b for a symmetric positive definite A (Cholesky, in place). */
function cholSolve(A: Float64Array, b: Float64Array, n: number): Float64Array | null {
  for (let j = 0; j < n; j++) {
    let d = A[j * n + j];
    for (let k = 0; k < j; k++) d -= A[j * n + k] * A[j * n + k];
    if (d <= 0) return null;
    d = Math.sqrt(d); A[j * n + j] = d;
    for (let i = j + 1; i < n; i++) {
      let s = A[i * n + j];
      for (let k = 0; k < j; k++) s -= A[i * n + k] * A[j * n + k];
      A[i * n + j] = s / d;
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= A[i * n + k] * y[k]; y[i] = s / A[i * n + i]; }
  for (let i = n - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < n; k++) s -= A[k * n + i] * y[k]; y[i] = s / A[i * n + i]; }
  return y;
}

/**
 * Damped Gauss–Newton on the constraint equations, starting from the measured geometry.
 * Returns the solved geometry if all constraints hold and no point moved by more than
 * `maxMove` (mm), else null.
 */
export function solveSketch(geo: SGeo[], cons: SCon[], maxMove: number): SGeo[] | null {
  const off = offsets(geo), x0 = toVector(geo), n = x0.length, x = Float64Array.from(x0);
  const evalAll = () => cons.flatMap(c => residual(geo, off, x, c));
  let r = evalAll(), err = Math.hypot(...r), lambda = 1e-6;
  for (let it = 0; it < 60 && err > 1e-9; it++) {
    const JTJ = new Float64Array(n * n), JTr = new Float64Array(n);
    let row = 0;
    for (const c of cons) {
      const rows = jacobianRows(geo, off, x, c);
      for (const J of rows) {
        const nz: number[] = [];
        for (let i = 0; i < n; i++) if (J[i] !== 0) nz.push(i);
        for (const i of nz) { JTr[i] += J[i] * r[row]; for (const j of nz) JTJ[i * n + j] += J[i] * J[j]; }
        row++;
      }
    }
    let improved = false;
    for (let tries = 0; tries < 8 && !improved; tries++) {
      const A = Float64Array.from(JTJ);
      for (let i = 0; i < n; i++) A[i * n + i] += lambda * (1 + JTJ[i * n + i]);
      const dx = cholSolve(A, JTr.map(v => -v), n);
      if (!dx) { lambda *= 10; continue; }
      const save = Float64Array.from(x);
      for (let i = 0; i < n; i++) x[i] += dx[i];
      const r2 = evalAll(), e2 = Math.hypot(...r2);
      if (e2 < err) { r = r2; err = e2; lambda = Math.max(1e-9, lambda / 10); improved = true; }
      else { x.set(save); lambda *= 10; }
    }
    if (!improved) break;
  }
  if (err > 1e-4) return null;
  const solved = fromVector(geo, x);
  // the solution must stay close to the measurement and keep the arcs' direction
  for (let i = 0; i < geo.length; i++) {
    const a = geo[i], b = solved[i];
    const pts = (g: SGeo): Pt[] => g.kind === 'line' ? [g.a, g.b] : g.kind === 'circle' ? [g.c] : [g.c, [g.c[0] + g.r * Math.cos(g.s), g.c[1] + g.r * Math.sin(g.s)], [g.c[0] + g.r * Math.cos(g.e), g.c[1] + g.r * Math.sin(g.e)]];
    const pa = pts(a), pb = pts(b);
    for (let k = a.kind === 'arc' ? 1 : 0; k < pa.length; k++) if (Math.hypot(pa[k][0] - pb[k][0], pa[k][1] - pb[k][1]) > maxMove) return null;
    if (b.kind === 'arc' && (b.r <= 0 || b.e - b.s <= 0 || b.e - b.s >= 2 * Math.PI)) return null;
    if (b.kind === 'circle' && (b.r <= 0 || Math.abs(b.r - (a as { r: number }).r) > maxMove)) return null;
  }
  return solved;
}

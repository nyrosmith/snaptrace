/**
 * Contour editor. Works on the fitted primitives of the current result (final
 * coordinates). Ring index 0 is the outer ring, 1.. the holes.
 */
import { $, shieldOverlay, toast } from './io.ts';
import { activate, state, type EditSnapshot, type ElementRef, type Handle } from './state.ts';
import { ctx, draw, finalToScreen, screenToSheet, setView, sheetToFinal, vs } from './viewer.ts';
import { renderTable } from './panels.ts';
import { stopPick } from './calibrate.ts';
import { stopMeasure } from './measure.ts';
import { arcThrough, samplePrims } from '../core/fit.ts';
import { measureObject } from '../core/shape.ts';
import { lineIntersect, nearestOnObjects, pointDist, ringCentroid } from '../core/geom.ts';
import { fmtNum } from '../core/format.ts';
import type { Arc, Line, Obj, Prim, Pt, Ring } from '../core/types.ts';

export function ringOf(o: Obj, ri: number): Ring { return ri === 0 ? o.outer : o.holes[ri - 1]; }

export function setRing(o: Obj, ri: number, prims: Prim[]) {
  const r: Ring = samplePrims(prims); r.prims = prims;
  const old = ringOf(o, ri); r.dense = old.dense;
  if (ri === 0) o.outer = r; else o.holes[ri - 1] = r;
  measureObject(o);
}

export const clonePrims = (prims: Prim[]): Prim[] => prims.map(p => JSON.parse(JSON.stringify(p)));

export function arcMid(p: Arc): Pt {
  const t = Math.atan2(p.a[1] - p.c[1], p.a[0] - p.c[0]) + p.sweep / 2;
  return [p.c[0] + p.r * Math.cos(t), p.c[1] + p.r * Math.sin(t)];
}

/** Move the shared point between primitive k and k+1; arcs keep their middle point. */
export function moveJoint(prims: Prim[], k: number, P: Pt, mids: (Pt | null)[]): Prim[] {
  const K = prims.length, A = prims[k], B = prims[(k + 1) % K];
  const upd = (p: Prim, a: Pt, b: Pt, mid: Pt | null): Prim => p.t === 'line' || !mid ? line(a, b) : (arcThrough(a, mid, b) || line(a, b));
  const out = prims.slice();
  out[k] = upd(A, (A as Arc).a, P, mids[k]);
  out[(k + 1) % K] = upd(B, P, (B as Arc).b, mids[(k + 1) % K]);
  return out;
}

export function snapshotEdits(): EditSnapshot { return state.G!.objects.map(o => [o.outer, ...o.holes].map(r => r.prims ? clonePrims(r.prims) : null)); }

export function restoreEdits(snap: EditSnapshot) {
  state.G!.objects.forEach((o, i) => snap[i].forEach((prims, ri) => { if (prims) setRing(o, ri, clonePrims(prims)); }));
}

export function pushUndo() { state.edit.undo.push(snapshotEdits()); state.edit.redo = []; state.edit.dirty = true; }

export const editScreen = finalToScreen;

export function editHandles(): Handle[] {
  const hs: Handle[] = [];
  state.G!.objects.forEach((o, oi) => [o.outer, ...o.holes].forEach((r, ri) => {
    if (!r.prims) return;
    r.prims.forEach((p, k) => {
      if (p.t === 'circle') {
        hs.push({ oi, ri, k, kind: 'centre', p: p.c });
        hs.push({ oi, ri, k, kind: 'radius', p: [p.c[0] + p.r, p.c[1]] });
      } else {
        hs.push({ oi, ri, k, kind: 'joint', p: p.b });
        if (p.t === 'arc') hs.push({ oi, ri, k, kind: 'mid', p: arcMid(p) });
      }
    });
  }));
  return hs;
}

export function hitHandle(sx: number, sy: number): Handle | null {
  let best: Handle | null = null, bd = 12;
  for (const h of editHandles()) {
    const [x, y] = editScreen(h.p), d = Math.hypot(x - sx, y - sy);
    if (d < bd) { bd = d; best = h; }
  }
  return best;
}

export function hitElement(sx: number, sy: number): ElementRef | null {
  let best: ElementRef | null = null, bd = 10;
  state.G!.objects.forEach((o, oi) => [o.outer, ...o.holes].forEach((r, ri) => {
    if (!r.prims) return;
    r.prims.forEach((p, k) => {
      const pts = samplePrims([p]); if (p.t === 'line') pts.push(p.b);
        for (let i = 0; i + 1 < pts.length; i++) {
        const [ax, ay] = editScreen(pts[i]), [bx, by] = editScreen(pts[i + 1]);
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((sx - ax) * dx + (sy - ay) * dy) / l2));
        const d = Math.hypot(ax + t * dx - sx, ay + t * dy - sy);
        if (d < bd) { bd = d; best = { oi, ri, k }; }
      }
    });
  }));
  return best;
}

export function startEdit() {
  if (!state.G || !state.G.objects.some(o => o.outer.prims)) { toast('Bearbeiten braucht „Kreise und Bögen erkennen“.'); return; }
  if (state.showingSide >= 0) activate(state.active); // tools work on the top view
  stopPick(); stopMeasure();
  if (state.view !== 'rect') setView('rect');
  state.edit.active = true; state.edit.sel = null;
  $('stage').classList.add('picking');
  renderEditBar(); draw();
}

export function stopEdit() {
  state.edit.active = false; state.edit.sel = null; state.edit.drag = null;
  $('stage').classList.remove('picking');
  renderEditBar(); draw();
}

/** The selected element, or null. */
function selected(): { ref: ElementRef; o: Obj; prims: Prim[]; p: Prim } | null {
  const ref = state.edit.sel;
  if (!ref || !state.G) return null;
  const o = state.G.objects[ref.oi], prims = ringOf(o, ref.ri).prims;
  return prims && prims[ref.k] ? { ref, o, prims, p: prims[ref.k] } : null;
}

const line = (a: Pt, b: Pt): Line => ({ t: 'line', a, b });

export function renderEditBar() {
  const e = state.edit, s = selected(), sel = s && s.p;
  $('editbar').classList.toggle('hidden', !e.active);
  $('btnEdit').classList.toggle('active', e.active);
  $('editConvert').classList.toggle('hidden', !sel || sel.t === 'circle');
  $('editDelete').classList.toggle('hidden', !sel || sel.t === 'circle' || s!.prims.length <= 3);
  if (sel) $('editConvert').textContent = sel.t === 'line' ? 'Als Bogen' : 'Als Gerade';
  $('editUndo').disabled = !e.undo.length; $('editRedo').disabled = !e.redo.length;
  $('editText').textContent = sel ? (sel.t === 'line' ? `Gerade, ${fmtNum(pointDist(sel.a, sel.b), 2)} mm`
    : sel.t === 'arc' ? `Bogen R ${fmtNum(sel.r, 2)}` : `Kreis Ø ${fmtNum(2 * sel.r, 2)}`) : 'Punkt ziehen oder Element antippen';
}

export function editAfterChange() { renderTable(); renderEditBar(); draw(); }

/** Line ↔ arc. */
export function editConvert() {
  const s = selected();
  if (!s || s.p.t === 'circle') return;
  const { ref: { ri, k }, o } = s, prims = clonePrims(s.prims), p = prims[k] as Line | Arc;
  pushUndo();
  if (p.t === 'arc') prims[k] = line(p.a, p.b);
  else {
    // bulge towards the measured contour if it deviates, else a gentle default bulge (outwards)
    const m: Pt = [(p.a[0] + p.b[0]) / 2, (p.a[1] + p.b[1]) / 2], L = pointDist(p.a, p.b);
    const nx = -(p.b[1] - p.a[1]) / L, ny = (p.b[0] - p.a[0]) / L;
    const dense = ringOf(o, ri).dense;
    let off = 0;
    const q = dense ? nearestOnObjects(m, [{ outer: dense, holes: [] }]) : null;
    if (q) off = (q[0] - m[0]) * nx + (q[1] - m[1]) * ny;
    if (Math.abs(off) < 0.05 * L) {
      // no clear bulge in the measurement: bulge away from the object centre
      const c = ringCentroid(o.outer);
      off = ((m[0] - c[0]) * nx + (m[1] - c[1]) * ny >= 0 ? 1 : -1) * 0.1 * L;
      if (ri > 0) off = -off; // holes bulge into the material
    }
    prims[k] = arcThrough(p.a, [m[0] + nx * off, m[1] + ny * off], p.b) || p;
  }
  setRing(o, ri, prims); editAfterChange();
}

/** Removes a line or arc; the neighbours are extended to meet. */
export function editDelete() {
  const s = selected();
  if (!s || s.p.t === 'circle' || s.prims.length <= 3) return;
  const { ref: { ri, k }, o } = s, prims = clonePrims(s.prims);
  const K = prims.length, iP = (k - 1 + K) % K, iN = (k + 1) % K;
  const P = prims[iP] as Line | Arc, N = prims[iN] as Line | Arc, S = prims[k] as Line | Arc;
  pushUndo();
  // neighbours meet at their intersection (two lines) or in the middle of the removed element
  let J: Pt = S.t === 'line' ? [(S.a[0] + S.b[0]) / 2, (S.a[1] + S.b[1]) / 2] : arcMid(S);
  if (P.t === 'line' && N.t === 'line') {
    const u: Pt = [P.b[0] - P.a[0], P.b[1] - P.a[1]], v: Pt = [N.b[0] - N.a[0], N.b[1] - N.a[1]];
    const q = lineIntersect(P.a, u, N.a, v);
    if (q && pointDist(q, J) < 3 * pointDist(S.a, S.b) + 5) J = q;
  }
  prims[iP] = P.t === 'line' ? line(P.a, J) : (arcThrough(P.a, arcMid(P), J) || line(P.a, J));
  prims[iN] = N.t === 'line' ? line(J, N.b) : (arcThrough(J, arcMid(N), N.b) || line(J, N.b));
  prims.splice(k, 1);
  state.edit.sel = null;
  setRing(o, ri, prims); editAfterChange();
}

export function editUndo() {
  const e = state.edit, snap = e.undo.pop();
  if (!snap) return;
  e.redo.push(snapshotEdits()); restoreEdits(snap); e.sel = null; editAfterChange();
}

export function editRedo() {
  const e = state.edit, snap = e.redo.pop();
  if (!snap) return;
  e.undo.push(snapshotEdits()); restoreEdits(snap); e.sel = null; editAfterChange();
}

export function editDragStart(h: Handle) {
  const prims = ringOf(state.G!.objects[h.oi], h.ri).prims!;
  state.edit.drag = { h, start: clonePrims(prims), mids: prims.map(p => p.t === 'arc' ? arcMid(p) : null) };
  pushUndo();
}

export function editDragMove(sx: number, sy: number) {
  const d = state.edit.drag;
  if (!d) return;
  const o = state.G!.objects[d.h.oi], k = d.h.k;
  const P = sheetToFinal(screenToSheet(sx, sy));
  let prims = clonePrims(d.start);
  const p = prims[k];
  if (d.h.kind === 'joint') {
    // keep adjacent straight edges on the axes when they are close to it
    const K = prims.length, A = prims[k], B = prims[(k + 1) % K];
    const tol = 6 / (vs.scale * state.A!.ppm * state.G!.xf.s);
    if (A.t === 'line') { if (Math.abs(P[1] - A.a[1]) < tol) P[1] = A.a[1]; else if (Math.abs(P[0] - A.a[0]) < tol) P[0] = A.a[0]; }
    if (B.t === 'line') { if (Math.abs(P[1] - B.b[1]) < tol) P[1] = B.b[1]; else if (Math.abs(P[0] - B.b[0]) < tol) P[0] = B.b[0]; }
    prims = moveJoint(prims, k, P, d.mids);
    for (const q of [prims[k], prims[(k + 1) % K]]) if (q.t === 'line') {
      if (Math.abs(q.a[1] - q.b[1]) < 1e-9) q.axis = 'h'; else if (Math.abs(q.a[0] - q.b[0]) < 1e-9) q.axis = 'v';
    }
  }
  else if (d.h.kind === 'mid' && p.t === 'arc') prims[k] = arcThrough(p.a, P, p.b) || p;
  else if (d.h.kind === 'centre' && p.t !== 'line') prims[k] = { ...p, c: P };
  else if (d.h.kind === 'radius' && p.t !== 'line') prims[k] = { ...p, r: Math.max(0.2, pointDist(P, p.c)) };
  setRing(o, d.h.ri, prims);
  draw();
}

export function drawEditor(css: CSSStyleDeclaration) {
  if (!state.edit.active) return;
  const acc = css.getPropertyValue('--accent').trim() || '#0b6bcb';
  const e = state.edit;
  if (e.sel) { // highlight the selected element
    const p = ringOf(state.G!.objects[e.sel.oi], e.sel.ri).prims![e.sel.k];
    const pts = samplePrims([p]); if (p.t === 'line') pts.push(p.b); else if (p.t === 'circle') pts.push(pts[0]);
    ctx.strokeStyle = acc; ctx.lineWidth = 5; ctx.globalAlpha = 0.5;
    ctx.beginPath(); pts.forEach((q, i) => { const [x, y] = editScreen(q); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke();
    ctx.globalAlpha = 1;
  }
  for (const h of editHandles()) {
    const [x, y] = editScreen(h.p);
    ctx.lineWidth = 1.5; ctx.strokeStyle = acc; ctx.fillStyle = '#fff';
    ctx.beginPath();
    if (h.kind === 'joint') ctx.rect(x - 4, y - 4, 8, 8); else ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
  }
}
export function initEditor() {
  $('btnEdit').addEventListener('click', () => state.edit.active ? stopEdit() : startEdit());
  $('editDone').addEventListener('click', stopEdit);
  $('editConvert').addEventListener('click', editConvert);
  $('editDelete').addEventListener('click', editDelete);
  $('editUndo').addEventListener('click', editUndo);
  $('editRedo').addEventListener('click', editRedo);
  shieldOverlay('editbar');
}

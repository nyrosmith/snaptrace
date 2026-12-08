/** Distance measuring tool and zoom to an object. */
import { $, shieldOverlay } from './io.ts';
import { activate, state } from './state.ts';
import { canvas, ctx, displayBox, draw, finalToSheet, screenToSheet, setView, sheetToFinal, vs } from './viewer.ts';
import { stopPick } from './calibrate.ts';
import { stopEdit } from './editor.ts';
import { holeInfo } from '../core/shape.ts';
import { nearestOnObjects, pointDist, pointInRing } from '../core/geom.ts';
import { fmtNum } from '../core/format.ts';
import type { Pt } from '../core/types.ts';

export function measureAt(sx: number, sy: number) {
  const G = state.G!, s = G.xf.s;
  let p = sheetToFinal(screenToSheet(sx, sy));
  let snapped = false;
  // inside a round hole: its centre
  for (const o of G.objects) for (const h of o.holes) {
    if (pointInRing(p, h)) { const hi = holeInfo(h); if (hi.round && hi.centre) { p = hi.centre; snapped = true; } }
  }
  if (!snapped) {
    const q = nearestOnObjects(p, G.objects);
    if (q && pointDist(p, q) < Math.min(0.75, 10 / (vs.scale * state.A!.ppm)) * s) p = q;
  }
  const m = state.measure;
  if (!m.first) { m.first = p; }
  else { state.measures.push({ a: m.first, b: p }); m.first = null; }
  renderMeasureBar(); draw();
}

export function renderMeasureBar() {
  const m = state.measure, last = state.measures[state.measures.length - 1];
  $('measurebar').classList.toggle('hidden', !m.active);
  $('btnMeasure').classList.toggle('active', m.active);
  $('measureClear').classList.toggle('hidden', !state.measures.length);
  $('measureText').textContent = m.first ? 'Zweiten Punkt antippen'
    : last ? `Abstand ${fmtNum(pointDist(last.a, last.b), 2)} mm. Nächster Punkt …`
    : 'Zwei Punkte antippen. Lochmitten rasten ein.';
  $('legMeasure').classList.toggle('hidden', !state.measures.length);
}

export function startMeasure() {
  if (!state.A || !state.G) return;
  if (state.showingSide >= 0) activate(state.active); // tools work on the top view
  stopPick(); if (state.edit.active) stopEdit();
  if (state.view !== 'rect') setView('rect');
  state.measure = { active: true, first: null };
  $('stage').classList.add('picking');
  renderMeasureBar(); draw();
}

export function stopMeasure() {
  state.measure = { active: false, first: null };
  $('stage').classList.remove('picking');
  renderMeasureBar();
}

export function drawMeasures(toScreen: (p: Pt) => Pt, css: CSSStyleDeclaration) {
  const col = css.getPropertyValue('--measure').trim() || '#7c3aed';
  const toDisp = finalToSheet;
  const dot = (sp: Pt) => { ctx.beginPath(); ctx.arc(sp[0], sp[1], 5, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill(); ctx.stroke(); };
  ctx.strokeStyle = col; ctx.lineWidth = 2;
  for (const m of state.measures) {
    const a = toScreen(toDisp(m.a)), b = toScreen(toDisp(m.b));
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    dot(a); dot(b);
    const txt = `${fmtNum(pointDist(m.a, m.b), 2)} mm`;
    ctx.font = '600 12px system-ui, sans-serif';
    const w = ctx.measureText(txt).width + 12, mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    ctx.fillStyle = col; ctx.fillRect(mx - w / 2, my - 9, w, 18);
    ctx.fillStyle = '#fff'; ctx.fillText(txt, mx - w / 2 + 6, my + 4);
  }
  if (state.measure.first) { ctx.strokeStyle = col; dot(toScreen(toDisp(state.measure.first))); }
}
export function zoomToObject(i: number) {
  const o = state.G!.objects[i], A = state.A!;
  if (state.view !== 'rect') setView('rect');
  const [x0, y0, x1, y1] = displayBox([o]);
  const r = canvas.getBoundingClientRect(), m = 6;
  const bx0 = (x0 - m - A.rect.x0) * A.ppm, by0 = (y0 - m - A.rect.y0) * A.ppm;
  const bx1 = (x1 + m - A.rect.x0) * A.ppm, by1 = (y1 + m - A.rect.y0) * A.ppm;
  const sc = Math.min(r.width / (bx1 - bx0), r.height / (by1 - by0)) * 0.96;
  vs.scale = sc; vs.tx = r.width / 2 - (bx0 + bx1) / 2 * sc; vs.ty = r.height / 2 - (by0 + by1) / 2 * sc; vs.fitted = false;
  draw();
}
export function initMeasure() {
  $('btnMeasure').addEventListener('click', () => state.measure.active ? stopMeasure() : startMeasure());
  $('measureDone').addEventListener('click', () => { stopMeasure(); draw(); });
  $('measureClear').addEventListener('click', () => { state.measures = []; state.measure.first = null; renderMeasureBar(); draw(); });
  shieldOverlay('measurebar');
}

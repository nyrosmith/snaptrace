/** "Known length" calibration: two picked points plus the real length. */
import { $, shieldOverlay } from './io.ts';
import { activate, state } from './state.ts';
import { draw, screenToSheet, setView, vs } from './viewer.ts';
import { readOpts } from './panels.ts';
import { recompute, renderAutoHint, schedule } from './controller.ts';
import { stopMeasure } from './measure.ts';
import { stopEdit } from './editor.ts';
import { nearestOnObjects, pointDist } from '../core/geom.ts';
import { fmtNum } from '../core/format.ts';
import type { Options } from '../core/types.ts';

export function renderPickbar(opts: Options) {
  const bar = $('pickbar');
  const show = !!state.A && opts.thick === 'known' && (state.pick.active || state.calib);
  bar.classList.toggle('hidden', !show);
  if (!show) return;
  if (state.pick.active) {
    $('pickText').textContent = `Punkt ${state.pick.points.length + 1} von 2: Ende des bekannten Maßes antippen`;
    $('pickLenWrap').classList.add('hidden'); $('pickCancel').textContent = 'Abbrechen';
  } else {
    const c = state.G && state.G.calib;
    $('pickText').textContent = c ? `Foto ${fmtNum(c.measured, 2)} mm → echt:` : 'Echte Länge:';
    $('pickLenWrap').classList.remove('hidden'); $('pickCancel').textContent = 'Neu setzen';
    if (document.activeElement !== $('pickLen')) $('pickLen').value = $('optKnown').value;
  }
}

export function renderKnownHint(opts: Options) {
  renderPickbar(opts);
  const el = $('knownHint'), c = state.G && state.G.calib;
  if (state.pick.active) { el.textContent = `Punkt ${state.pick.points.length + 1} von 2 im Bild antippen (Esc bricht ab). Vorher hineinzoomen hilft.`; return; }
  if (!state.calib) { el.textContent = 'Zwei Punkte auf die Enden eines bekannten Maßes setzen (Kontur oder sichtbare Oberkante) und die echte Länge eintragen.'; return; }
  if (!c) { el.textContent = ''; return; }
  let t = `Im Foto: ${fmtNum(c.measured, 2)} mm.`;
  if (!(opts.calib && opts.calib.length! > 0)) t += ' Jetzt die echte Länge eintragen.';
  else if (c.height && c.height > 0) t += ` Entspricht einer Objekthöhe von ca. ${fmtNum(c.height, 1)} mm.`;
  else if (c.uniform && c.uniform !== 1) t += ` Kontur gleichmäßig um ${fmtNum((c.uniform - 1) * 100, 2)} % skaliert.`;
  el.textContent = t;
}

export function setThickMode() {
  const m = $('optThick').value;
  $('thickKnown').classList.toggle('hidden', m !== 'known');
  $('thickHeight').classList.toggle('hidden', m !== 'height');
  if (m !== 'known') stopPick();
  renderAutoHint(readOpts());
}

export function startPick() {
  if (!state.A) return;
  if (state.showingSide >= 0) activate(state.active); // tools work on the top view
  stopMeasure(); if (state.edit.active) stopEdit();
  if (state.view !== 'rect') setView('rect');
  state.pick = { active: true, points: [] };
  $('btnPick').classList.add('active'); $('btnPick').textContent = 'Abbrechen';
  $('stage').classList.add('picking');
  // on narrow screens the viewer is above the settings: bring it into view
  const viewer = document.querySelector('.viewer')!, vr = viewer.getBoundingClientRect();
  if (vr.top < 0 || vr.bottom > window.innerHeight) viewer.scrollIntoView({ behavior: 'smooth', block: 'start' });
  renderKnownHint(readOpts()); draw();
}

export function stopPick() {
  state.pick = { active: false, points: [] };
  $('btnPick').classList.remove('active'); $('btnPick').textContent = state.calib ? 'Maß neu setzen' : 'Maß im Bild setzen';
  $('stage').classList.remove('picking');
}

export function pickAt(sx: number, sy: number) {
  const A = state.A!;
  let p = screenToSheet(sx, sy);
  // snap to the detected outline only when very close (10 px and 0.75 mm): an end point may
  // also be a top edge inside the silhouette, which must stay where it was clicked
  const q = state.G && state.G.silhouette.length ? nearestOnObjects(p, state.G.silhouette) : null;
  if (q && pointDist(p, q) < Math.min(0.75, 10 / (vs.scale * A.ppm))) p = q;
  state.pick.points.push(p);
  if (state.pick.points.length === 2) {
    state.calib = { p1: state.pick.points[0], p2: state.pick.points[1] };
    stopPick();
    recompute();
    $('pickLen').focus({ preventScroll: true });
  } else { renderKnownHint(readOpts()); draw(); }
}
export function initCalibrate() {
  $('optThick').addEventListener('change', () => { setThickMode(); recompute(); });
  $('btnPick').addEventListener('click', () => state.pick.active ? (stopPick(), renderKnownHint(readOpts()), draw()) : startPick());
  $('optKnown').addEventListener('input', () => { schedule(250); });
  $('pickLen').addEventListener('input', () => { $('optKnown').value = $('pickLen').value; schedule(250); });
  $('pickCancel').addEventListener('click', () => { if (state.pick.active) { stopPick(); renderKnownHint(readOpts()); draw(); } else startPick(); });
  // the bar sits on the viewer: keep its pointer events away from pan/zoom
  shieldOverlay('pickbar');
}

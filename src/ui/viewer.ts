/** Viewer: rectified image or photo with outlines, pan and zoom. */
import { $ } from './io.ts';
import { shownGeometry, state, type State } from './state.ts';
import { readOpts } from './panels.ts';
import { fmtNum } from '../core/format.ts';
import { applyH } from '../core/geom.ts';
import { distortPt } from '../core/lens.ts';
import { xfApply, xfInv } from '../core/shape.ts';
import type { Obj, Pt } from '../core/types.ts';
import { drawMeasures, measureAt } from './measure.ts';
import { drawEditor, editAfterChange, editDragMove, editDragStart, hitElement, hitHandle, renderEditBar } from './editor.ts';
import { pickAt } from './calibrate.ts';

export const vs = { scale: 1, tx: 0, ty: 0, fitted: false };

export let canvas: HTMLCanvasElement;
export let ctx: CanvasRenderingContext2D;

// screen <-> coordinates of the final (scaled) outline in the rectified view
export function screenToSheet(sx: number, sy: number): Pt {
  const A = state.A!;
  return [A.rect.x0 + (sx - vs.tx) / (vs.scale * A.ppm), A.rect.y0 + (sy - vs.ty) / (vs.scale * A.ppm)];
}
// with a side photo shown, its own geometry and transform apply
export const sheetToFinal = (p: Pt): Pt => xfApply(shownGeometry()!.xf, p);
export const finalToSheet = (p: Pt): Pt => xfInv(shownGeometry()!.xf, p);

/** Screen point of a final coordinate in the rectified view. */
export function finalToScreen(p: Pt): Pt {
  const A = state.A!, q = finalToSheet(p);
  return [vs.tx + (q[0] - A.rect.x0) * A.ppm * vs.scale, vs.ty + (q[1] - A.rect.y0) * A.ppm * vs.scale];
}

export function contentSize(): [number, number] | null {
  if (state.view === 'photo' && state.photo) return [state.photo.width, state.photo.height];
  if (state.A) return [state.A.rect.w, state.A.rect.h];
  return null;
}

/** Bounding box of objects in sheet (display) coordinates. */
export function displayBox(objs: Obj[]): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const o of objs) for (const p of o.outer) {
    const [x, y] = finalToSheet(p);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return [x0, y0, x1, y1];
}

export function fit() {
  const cs = contentSize(); if (!cs) return;
  const r = canvas.getBoundingClientRect();
  // content rectangle to show: the outlines (+ margin) in the rectified view, else everything
  let [bx0, by0, bx1, by1] = [0, 0, cs[0], cs[1]];
  const A = state.A;
  const SG = shownGeometry();
  if (state.view === 'rect' && A && SG && SG.objects.length) {
    const [x0, y0, x1, y1] = displayBox(SG.objects);
    const m = 12;
    bx0 = Math.max(0, (x0 - m - A.rect.x0) * A.ppm); by0 = Math.max(0, (y0 - m - A.rect.y0) * A.ppm);
    bx1 = Math.min(cs[0], (x1 + m - A.rect.x0) * A.ppm); by1 = Math.min(cs[1], (y1 + m - A.rect.y0) * A.ppm);
  }
  const s = Math.min(r.width / (bx1 - bx0), r.height / (by1 - by0)) * 0.96;
  vs.scale = s; vs.tx = r.width / 2 - (bx0 + bx1) / 2 * s; vs.ty = r.height / 2 - (by0 + by1) / 2 * s; vs.fitted = true;
  draw();
}

export function zoomAt(f: number, cx: number, cy: number) {
  const ns = Math.min(Math.max(vs.scale * f, 0.02), 40);
  const k = ns / vs.scale;
  vs.tx = cx - (cx - vs.tx) * k; vs.ty = cy - (cy - vs.ty) * k; vs.scale = ns; vs.fitted = false;
  draw();
}

export function draw() {
  const r = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) {
    canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, r.width, r.height);
  $('empty').classList.toggle('hidden', !!state.A || !!state.photo);
  const cs = contentSize();
  if (!cs) return;
  ctx.save();
  ctx.translate(vs.tx, vs.ty); ctx.scale(vs.scale, vs.scale);
  ctx.imageSmoothingEnabled = vs.scale < 2;
  const img = state.view === 'photo' ? state.photo! : state.A!.rectCanvas;
  ctx.drawImage(img, 0, 0);
  ctx.restore();

  // overlay in screen space; map mm -> content px -> screen
  const A = state.A;
  if (!A) {
    $('legHole').classList.add('hidden'); $('legWeak').classList.add('hidden');
    if (state.view === 'photo' && state.errFound) {
      ctx.lineWidth = 2; ctx.strokeStyle = '#30d158';
      for (const f of state.errFound) {
        ctx.beginPath();
        f.pts.forEach((p, i) => { const sx = vs.tx + p[0] * vs.scale, sy = vs.ty + p[1] * vs.scale; i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
        ctx.closePath(); ctx.stroke();
      }
    }
    return;
  }
  let toScreen: (p: Pt) => Pt;
  if (state.view === 'rect') {
    toScreen = ([x, y]) => [vs.tx + (x - A.rect.x0) * A.ppm * vs.scale, vs.ty + (y - A.rect.y0) * A.ppm * vs.scale];
  } else {
    toScreen = ([x, y]) => { const p = distortPt(applyH(A.Hmm2img, x, y), A.lens); return [vs.tx + p[0] * vs.scale, vs.ty + p[1] * vs.scale]; };
  }
  const css = getComputedStyle(document.documentElement);
  const cOut = css.getPropertyValue('--outline').trim() || '#ff2d55', cHole = css.getPropertyValue('--hole').trim() || '#ff9f0a';
  const path = (ring: Pt[]) => {
    ctx.beginPath();
    ring.forEach((p, i) => { const [sx, sy] = toScreen(p); i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
    ctx.closePath();
  };
  if (state.view === 'photo') {
    ctx.lineWidth = 2; ctx.strokeStyle = '#30d158';
    for (const f of A.found) {
      ctx.beginPath();
      f.pts.forEach((p, i) => { const sx = vs.tx + p[0] * vs.scale, sy = vs.ty + p[1] * vs.scale; i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
      ctx.closePath(); ctx.stroke();
    }
    ctx.setLineDash([6, 5]); ctx.strokeStyle = 'rgba(48,209,88,.8)'; ctx.lineWidth = 1.5;
    const [x0, y0, x1, y1] = A.layout.work;
    path([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]); ctx.stroke(); ctx.setLineDash([]);
  }
  const G = shownGeometry(), side = state.showingSide >= 0;
  if (!G) return;
  // undo the printer scale correction for display (overlay must match the image)
  const opts = readOpts();
  const unscale = (r: Pt[]) => r.map(finalToSheet);
  ctx.lineJoin = 'round';
  if (state.seg && state.seg.weak.length) {
    ctx.fillStyle = 'rgba(255, 214, 10, .9)';
    const r = Math.max(1.5, Math.min(3, vs.scale * A.ppm * 0.15));
    for (const p of state.seg.weak) { const [sx, sy] = toScreen(p); ctx.fillRect(sx - r, sy - r, 2 * r, 2 * r); }
  }
  $('legHole').classList.toggle('hidden', !G.objects.some(o => o.holes.length));
  $('legWeak').classList.toggle('hidden', !(state.seg && state.seg.weak.length));
  G.objects.forEach((o, i) => {
    const off = !side && state.exclude.has(i);
    ctx.setLineDash(off ? [5, 4] : []);
    ctx.lineWidth = !side && state.hover === i ? 3.5 : 2; ctx.strokeStyle = off ? 'rgba(140,140,140,.9)' : cOut; path(unscale(o.outer)); ctx.stroke();
    ctx.strokeStyle = off ? 'rgba(140,140,140,.9)' : cHole; for (const h of o.holes) { path(unscale(h)); ctx.stroke(); }
    // fitted shapes: centre crosses of circles and arcs, small ticks where primitives meet
    if (!off) for (const ring of [o.outer, ...o.holes]) {
      if (!ring.prims) continue;
      ctx.strokeStyle = ring === o.outer ? cOut : cHole; ctx.lineWidth = 1.2;
      for (const p of ring.prims) {
        if (p.t !== 'line') {
          const [x, y] = toScreen(unscale([p.c])[0]);
          ctx.beginPath(); ctx.moveTo(x - 4, y); ctx.lineTo(x + 4, y); ctx.moveTo(x, y - 4); ctx.lineTo(x, y + 4); ctx.stroke();
        }
        if (p.t !== 'circle' && vs.scale * A.ppm > 3) {
          const [x, y] = toScreen(unscale([p.a])[0]);
          ctx.fillStyle = '#fff'; ctx.fillRect(x - 2, y - 2, 4, 4); ctx.strokeRect(x - 2, y - 2, 4, 4);
        }
      }
    }
    ctx.setLineDash([]);
    // label just above the topmost point of the outline
    const disp = unscale(o.outer);
    let top = disp[0];
    for (const p of disp) if (p[1] < top[1]) top = p;
    const [lx, ly] = toScreen(top);
    const label = String(i + 1);
    ctx.font = '600 12px system-ui, sans-serif';
    const w = ctx.measureText(label).width + 10;
    ctx.fillStyle = off ? '#8c8c8c' : cOut; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(lx - w / 2, ly - 24, w, 18, 4) : ctx.rect(lx - w / 2, ly - 24, w, 18); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(label, lx - w / 2 + 5, ly - 11);
  });
  // calibration measurement (sheet coordinates, before any scaling)
  const cp = side ? [] : state.pick.active ? state.pick.points : (state.calib ? [state.calib.p1, state.calib.p2] : []);
  if (cp.length) {
    const acc = css.getPropertyValue('--accent').trim() || '#0b6bcb';
    const sp = cp.map(toScreen);
    ctx.strokeStyle = acc; ctx.lineWidth = 2;
    if (sp.length === 2) { ctx.beginPath(); ctx.moveTo(sp[0][0], sp[0][1]); ctx.lineTo(sp[1][0], sp[1][1]); ctx.stroke(); }
    for (const [x, y] of sp) {
      ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill(); ctx.stroke();
    }
    if (sp.length === 2 && opts.thick === 'known' && G.calib) {
      const c = G.calib, L = opts.calib && opts.calib.length;
      const txt = L ? `${fmtNum(L, 2)} mm` : `${fmtNum(c.measured, 2)} mm gemessen`;
      ctx.font = '600 12px system-ui, sans-serif';
      const w = ctx.measureText(txt).width + 12, mx = (sp[0][0] + sp[1][0]) / 2, my = (sp[0][1] + sp[1][1]) / 2;
      ctx.fillStyle = acc; ctx.fillRect(mx - w / 2, my - 22, w, 18);
      ctx.fillStyle = '#fff'; ctx.fillText(txt, mx - w / 2 + 6, my - 9);
    }
  }
  if (!side) { drawMeasures(toScreen, css); if (state.view === 'rect') drawEditor(css); }
  if (state.view === 'rect') drawScaleBar(r, vs.scale * A.ppm);
}

export function drawScaleBar(r: DOMRect, pxPerMm: number) {
  // pick a round length that is 60..150 px on screen
  const steps = [0.5, 1, 2, 5, 10, 20, 50, 100, 200];
  let mm = steps[steps.length - 1];
  for (const s of steps) if (s * pxPerMm >= 60) { mm = s; break; }
  const len = mm * pxPerMm, x = 12, y = r.height - 14;
  ctx.fillStyle = 'rgba(255,255,255,.85)';
  ctx.fillRect(x - 6, y - 20, len + 12, 28);
  ctx.strokeStyle = '#1b1c1e'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(x, y - 5); ctx.lineTo(x, y); ctx.lineTo(x + len, y); ctx.lineTo(x + len, y - 5); ctx.stroke();
  ctx.fillStyle = '#1b1c1e'; ctx.font = '12px system-ui, sans-serif';
  ctx.fillText(`${String(mm).replace('.', ',')} mm`, x, y - 8);
}

export function setView(v: State['view']) {
  state.view = v;
  $('vRect').setAttribute('aria-pressed', String(v === 'rect')); $('vPhoto').setAttribute('aria-pressed', String(v === 'photo'));
  $('legendMarkers').classList.toggle('hidden', v !== 'photo');
  fit();
}

export function initViewer() {
  canvas = $<HTMLCanvasElement>('view'); ctx = canvas.getContext('2d')!;
  const stage = $('stage');
  // pointer interaction: drag to pan, wheel / pinch to zoom, double-click to fit
  const pointers = new Map<number, [number, number]>();

  let pinch: { d: number } | null = null;


  let tap: { id: number; x: number; y: number; moved: boolean } | null = null; // single-pointer press that has not moved yet: a click/tap
  stage.addEventListener('pointerdown', e => {
    stage.setPointerCapture(e.pointerId); pointers.set(e.pointerId, [e.clientX, e.clientY]);
    tap = pointers.size === 1 ? { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false } : null;
    if (state.edit.active && pointers.size === 1 && state.view === 'rect') {
      const r = canvas.getBoundingClientRect(), h = hitHandle(e.clientX - r.left, e.clientY - r.top);
      if (h) { editDragStart(h); return; }
    }
    if (state.edit.drag && pointers.size > 1) state.edit.drag = null;
    stage.classList.add('dragging');
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]) };
    }
  });
  stage.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId)) return;
    const prev = pointers.get(e.pointerId)!; pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 6) tap.moved = true;
    if (state.edit.drag && pointers.size === 1) {
      const r = canvas.getBoundingClientRect();
      editDragMove(e.clientX - r.left, e.clientY - r.top);
      return;
    }
    if (pointers.size === 1) { vs.tx += e.clientX - prev[0]; vs.ty += e.clientY - prev[1]; vs.fitted = false; draw(); }
    else if (pointers.size === 2 && pinch) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const r = canvas.getBoundingClientRect();
      zoomAt(d / pinch.d, (a[0] + b[0]) / 2 - r.left, (a[1] + b[1]) / 2 - r.top);
      pinch.d = d;
    }
  });

  const endPointer = (e: PointerEvent) => { pointers.delete(e.pointerId); if (pointers.size < 2) pinch = null; if (!pointers.size) stage.classList.remove('dragging'); };
  stage.addEventListener('pointerup', e => {
    const t = tap; endPointer(e); tap = null;
    if (state.edit.drag) {
      const moved = t && t.moved;
      state.edit.drag = null;
      if (!moved) state.edit.undo.pop(); // a click on a handle is no edit
      editAfterChange();
      return;
    }
    if (t && t.id === e.pointerId && !t.moved && state.A) {
      const r = canvas.getBoundingClientRect();
      if (state.edit.active && state.view === 'rect') { state.edit.sel = hitElement(e.clientX - r.left, e.clientY - r.top); renderEditBar(); draw(); return; }
      if (state.pick.active) pickAt(e.clientX - r.left, e.clientY - r.top);
      else if (state.measure.active && state.view === 'rect') measureAt(e.clientX - r.left, e.clientY - r.top);
    }
  });
  stage.addEventListener('pointercancel', endPointer);
  stage.addEventListener('wheel', e => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  stage.addEventListener('dblclick', () => { if (!state.pick.active && !state.measure.active && !state.edit.active) fit(); });
  $('zIn').onclick = () => { const r = canvas.getBoundingClientRect(); zoomAt(1.5, r.width / 2, r.height / 2); };
  $('zOut').onclick = () => { const r = canvas.getBoundingClientRect(); zoomAt(1 / 1.5, r.width / 2, r.height / 2); };
  $('zFit').onclick = fit;
  new ResizeObserver(() => { if (vs.fitted) fit(); else draw(); }).observe(stage);
    $('vRect').onclick = () => setView('rect');
  $('vPhoto').onclick = () => setView('photo');
}

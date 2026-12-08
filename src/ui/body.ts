/** "FreeCAD-Modell" card: body type, side view, turned part, receptacle, export options. */
import { $ } from './io.ts';
import { state } from './state.ts';
import { loadSideFiles, recompute, schedule } from './controller.ts';
import { readOpts } from './panels.ts';
import { draw } from './viewer.ts';
import { sideProfile } from '../core/side.ts';
import { samplePrims } from '../core/fit.ts';
import { xfApply, xfInv } from '../core/shape.ts';
import { fmtNum } from '../core/format.ts';
import type { FcOptions } from '../core/export/fcstd.ts';
import type { Obj, Pt } from '../core/types.ts';

export type BodyKind = NonNullable<FcOptions['body']>;

const num = (id: string) => { const v = parseFloat($(id).value.replace(',', '.')); return Number.isFinite(v) && v > 0 ? v : null; };

export const bodyKind = (): BodyKind => $<HTMLSelectElement>('optBody').value as BodyKind;
export const receptacleOn = () => $('optRecept').checked;
export const clearance = () => { const v = parseFloat($('optClearance').value.replace(',', '.')); return Number.isFinite(v) && v >= 0 ? v : 0.3; };

/** Height of the part as far as known: entered, from the thickness correction or the side view. */
function partHeight(): { h: number | null; src: string } {
  const G = state.G, kind = bodyKind();
  if (kind === 'side' && G && G.side && G.side.objects.length) return { h: G.side.objects[0].size[1], src: 'aus der Seitenansicht' };
  const typed = num('optBodyHeight');
  if (typed) return { h: typed, src: 'eingegeben' };
  const p = G && G.parallax;
  if (p && 'h' in p && p.h > 0) return { h: p.h, src: 'aus der Dickenkorrektur' };
  return { h: null, src: '' };
}

export function renderBody() {
  const kind = bodyKind(), G = state.G;
  $('bodyExtrude').classList.toggle('hidden', kind !== 'extrude');
  $('bodySide').classList.toggle('hidden', kind !== 'side');
  $('bodyTurned').classList.toggle('hidden', kind !== 'turned');
  $('receptOpts').classList.toggle('hidden', !receptacleOn());
  $('recomputeHint').classList.toggle('hidden', kind === 'none' && !receptacleOn());
  $('sideFlipX').classList.toggle('active', state.sideFlip.x);
  $('sideFlipZ').classList.toggle('active', state.sideFlip.z);
  const p = G && G.parallax;
  $('bodyHeightHint').textContent = p && 'h' in p && p.h > 0 ? `Leer = ${fmtNum(p.h, 1)} mm aus der Dickenkorrektur` : 'Ohne Dickenkorrektur hier eingeben';
  const hint: string[] = [];
  if (G && G.objects.length) {
    const top = G.objects[0];
    if (kind === 'extrude' && !partHeight().h) hint.push('Höhe fehlt: hier eingeben oder unter „Dicke Teile“ bestimmen.');
    if (kind === 'side') {
      if (!state.sideViews.length) hint.push('Noch kein Foto der Seitenansicht.');
      else if (!G.side || !G.side.objects.length) hint.push('In der Seitenansicht wurde keine Kontur gefunden.');
      else {
        const s = G.side.objects[0], dl = (s.size[0] - top.size[0]) / top.size[0] * 100;
        hint.push(`Seitenansicht ${fmtNum(s.size[0], 1)} × ${fmtNum(s.size[1], 1)} mm.`);
        if (Math.abs(dl) > 2) hint.push(`Die Länge weicht um ${fmtNum(dl, 1)} % von der Draufsicht ab (${fmtNum(top.size[0], 1)} mm). Liegt dasselbe Teil richtig gekippt?`);
        else hint.push('Oben Draufsicht, unten Seitenansicht. Passt die Ausrichtung nicht, mit ⇆ / ⇅ spiegeln.');
      }
    }
    if (kind === 'turned' && G.turned) {
      const t = G.turned;
      hint.push(`Länge ${fmtNum(t.length, 1)} mm, ${t.diameters.length ? 'Ø ' + t.diameters.map(d => fmtNum(d, 2)).join(' / ') : 'keine zylindrischen Abschnitte'}.`);
    }
    if (receptacleOn()) {
      const h = num('optDepth') || partHeight().h;
      if (!h) hint.push('Aufnahme: Tiefe fehlt.');
    }
  }
  $('bodyHint').textContent = hint.join(' ');
  drawPreview();
}

/* ---------------------------- preview ---------------------------- */

/** Top outline above the side profile (same x scale), or the turned part's profile. */
function drawPreview() {
  const cv = $<HTMLCanvasElement>('bodyPreview'), G = state.G, kind = bodyKind();
  const top = G && G.objects[0];
  const side = kind === 'side' && G && G.side && G.side.objects[0] ? sideProfile(G.side.objects[0], state.sideFlip.x, state.sideFlip.z) : null;
  const show = !!top && (!!side || (kind === 'turned' && !!G!.turned));
  cv.classList.toggle('hidden', !show);
  if (!show || !top) return;
  const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
  const c = cv.getContext('2d')!;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, r.width, r.height);
  const css = getComputedStyle(document.documentElement);
  const col = css.getPropertyValue('--outline').trim() || '#ff2d55', muted = css.getPropertyValue('--muted').trim() || '#888';
  const [x0, y0, x1, y1] = top.bbox, W = x1 - x0, Ht = y1 - y0;
  // room for a label above each view
  const Hs = side ? side.height : 0, pad = 10, label = 22, views = side ? 2 : 1;
  const avail = r.height - 2 * pad - views * label;
  const k = Math.min((r.width - 2 * pad) / W, avail / (Ht + Hs));
  const gap = label * 1 / k; // gap between the views in mm (holds the second label)
  const ox = (r.width - W * k) / 2, oy = pad + label + (avail - (Ht + Hs) * k) / 2;
  const line = (pts: Pt[], f: (p: Pt) => Pt) => { c.beginPath(); pts.forEach((p, i) => { const q = f(p); i ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1]); }); c.closePath(); c.stroke(); };
  c.lineWidth = 1.5; c.strokeStyle = col;
  const ring = (o: Obj['outer']) => (o.prims ? samplePrims(o.prims) : o);
  const fTop = ([x, y]: Pt): Pt => [ox + (x - x0) * k, oy + (y - y0) * k];
  line(ring(top.outer), fTop);
  for (const h of top.holes) line(ring(h), fTop);
  c.font = '11px system-ui, sans-serif'; c.fillStyle = muted;
  if (side) {
    const base = oy + (Ht + gap + Hs) * k;
    const fSide = ([x, z]: Pt): Pt => [ox + x * k, base - z * k];
    line(ring(side.outline), fSide);
    // projection lines at the ends
    c.setLineDash([3, 3]); c.strokeStyle = muted; c.lineWidth = 1;
    for (const x of [0, W]) { c.beginPath(); c.moveTo(ox + x * k, oy + Ht * k); c.lineTo(ox + x * k, base - Hs * k); c.stroke(); }
    c.setLineDash([]);
    c.fillText('Draufsicht', ox, oy - 6); c.fillText('Seitenansicht', ox, oy + (Ht + gap) * k - 6);
  } else if (G!.turned) {
    c.setLineDash([6, 3, 1, 3]); c.strokeStyle = muted; c.lineWidth = 1;
    const ya = oy + (G!.turned.axisY - y0) * k;
    c.beginPath(); c.moveTo(ox - 6, ya); c.lineTo(ox + W * k + 6, ya); c.stroke(); c.setLineDash([]);
    c.fillText('Drehteil mit Achse', ox, oy - 6);
  }
}

/* ---------------------------- export options ---------------------------- */

/** The rectified photo around the exported objects, for the image plane in FreeCAD. */
async function photoFor(objs: readonly Obj[]): Promise<FcOptions['image']> {
  const G = state.G;
  if (!G || !objs.length || !state.views.length) return null;
  // the photo taken most directly from above
  const doc = state.views.reduce((a, b) => (b.camera.tilt < a.camera.tilt ? b : a));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const o of objs) for (const p of [[o.bbox[0], o.bbox[1]], [o.bbox[2], o.bbox[1]], [o.bbox[2], o.bbox[3]], [o.bbox[0], o.bbox[3]]] as Pt[]) {
    const q = xfInv(G.xf, p);
    x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]);
  }
  const m = 10, R = doc.rect, ppm = doc.ppm;
  x0 = Math.max(R.x0, x0 - m); y0 = Math.max(R.y0, y0 - m);
  x1 = Math.min(R.x0 + R.w / ppm, x1 + m); y1 = Math.min(R.y0 + R.h / ppm, y1 + m);
  if (!(x1 > x0 && y1 > y0)) return null;
  const sx = Math.round((x0 - R.x0) * ppm), sy = Math.round((y0 - R.y0) * ppm);
  const w = Math.round((x1 - x0) * ppm), h = Math.round((y1 - y0) * ppm);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d')!.drawImage(doc.rectCanvas, sx, sy, w, h, 0, 0, w, h);
  const blob = await new Promise<Blob | null>(res => c.toBlob(res, 'image/jpeg', 0.85));
  if (!blob) return null;
  const centre = xfApply(G.xf, [x0 + w / ppm / 2, y0 + h / ppm / 2]);
  return { data: new Uint8Array(await blob.arrayBuffer()), centre, angle: Math.atan2(G.xf.sin, G.xf.cos), w: w / ppm * G.xf.s, h: h / ppm * G.xf.s };
}

/** Options for the FreeCAD export of the given objects; `error` explains a missing input. */
export async function fcOptions(objs: readonly Obj[]): Promise<{ options: Partial<FcOptions>; error?: string }> {
  const G = state.G!, kind = bodyKind(), snap = readOpts().snap;
  const o: Partial<FcOptions> = {
    dims: $('optDims').checked, lengthStep: snap ? 0.1 : 0.01, angleStep: snap ? 0.1 : 0.01, body: kind,
  };
  const { h } = partHeight();
  if (kind === 'extrude' || kind === 'side') o.height = h;
  if (kind === 'extrude' && !h) return { options: o, error: 'Für die Extrusion fehlt die Höhe (Karte „FreeCAD-Modell“).' };
  if (kind === 'side') {
    if (!G.side || !G.side.objects.length) return { options: o, error: 'Für den Körper fehlt die Seitenansicht.' };
    const sp = sideProfile(G.side.objects[0], state.sideFlip.x, state.sideFlip.z);
    o.side = { outline: sp.outline, height: sp.height };
  }
  if (kind === 'turned') {
    if (!G.turned) return { options: o, error: 'Kein Drehteil erkannt.' };
    o.turned = { profile: G.turned.profile, axisHeight: G.turned.axisHeight, axisY: G.turned.axisY, x0: G.turned.x0 };
  }
  if (receptacleOn()) {
    const depth = num('optDepth') || h || (G.turned ? 2 * G.turned.axisHeight : null);
    if (!depth) return { options: o, error: 'Für die Aufnahme fehlt die Tiefe.' };
    o.receptacle = { wall: num('optWall') || 5, floor: num('optFloor') || 3, depth };
  }
  if ($('optImage').checked) o.image = await photoFor(objs);
  return { options: o };
}

export function initBody() {
  $('optBody').addEventListener('change', () => { renderBody(); recompute(); });
  $('optRecept').addEventListener('change', () => { renderBody(); recompute(); });
  $('optClearance').addEventListener('input', () => schedule(250));
  for (const id of ['optBodyHeight', 'optDepth', 'optWall', 'optFloor']) $(id).addEventListener('input', () => renderBody());
  $('fileSide').addEventListener('change', e => { const inp = e.target as HTMLInputElement; loadSideFiles([...(inp.files || [])]); inp.value = ''; });
  $('sideFlipX').addEventListener('click', () => { state.sideFlip.x = !state.sideFlip.x; renderBody(); draw(); });
  $('sideFlipZ').addEventListener('click', () => { state.sideFlip.z = !state.sideFlip.z; renderBody(); draw(); });
  new ResizeObserver(() => drawPreview()).observe($('bodyPreview'));
  renderBody();
}

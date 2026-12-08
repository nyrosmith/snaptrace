/** Settings form, result table and measurement facts. */
import { $ } from './io.ts';
import { selectedObjects, state } from './state.ts';
import { draw } from './viewer.ts';
import { zoomToObject } from './measure.ts';
import { recompute } from './controller.ts';
import { holeInfo } from '../core/shape.ts';
import { holeGuesses } from '../core/holes.ts';
import { bodyKind, clearance, receptacleOn } from './body.ts';
import { fmtNum } from '../core/format.ts';
import type { Obj, Options } from '../core/types.ts';

export function updateExportButtons() {
  const n = selectedObjects().length;
  for (const id of ['btnSvg', 'btnDxf', 'btnFcstd', 'btnPdf', 'btnZip']) $<HTMLButtonElement>(id).disabled = !n;
}

export function readOpts(): Options {
  const num = (id: string, def: number) => { const v = parseFloat($(id).value.replace(',', '.')); return Number.isFinite(v) ? v : def; };
  return {
    thick: $('optThick').value as Options['thick'],
    height: Math.max(0, num('optHeight', 0)),
    calib: state.calib ? { ...state.calib, length: num('optKnown', 0) } : null,
    offset: num('optOffset', 0),
    holes: $('optHoles').checked,
    threshold: num('optThreshold', 50) / 100,
    simplify: Math.max(0, num('optSimplify', 0.05)),
    fit: $('optFit').checked,
    // the side view is matched along the length: both views must be aligned
    align: $('optAlign').checked || bodyKind() === 'side',
    snap: $('optSnap').checked,
    idealGears: state.idealGears,
    fitTol: Math.min(1, Math.max(0.02, num('optFitTol', 0.1))),
    minArea: Math.max(1, num('optMinArea', 30)),
    check: num('optCheck', 0) || null,
    focal: num('optFocal', 0) || null,
    body: bodyKind(),
    clearance: receptacleOn() ? clearance() : null,
  };
}

export function shapeSummary(o: Obj) {
  if (o.gearIdeal) return `<span class="sub">Evolventenrad (ideal), Löcher: ${o.holes.length}</span>`;
  const c: Record<'line' | 'arc' | 'circle', number> = { line: 0, arc: 0, circle: 0 }, poly = [o.outer, ...o.holes].filter(r => !r.prims).length;
  for (const r of [o.outer, ...o.holes]) if (r.prims) for (const p of r.prims) c[p.t]++;
  const parts: string[] = [];
  if (c.line) parts.push(`${c.line} ${c.line === 1 ? 'Gerade' : 'Geraden'}`);
  if (c.arc) parts.push(`${c.arc} ${c.arc === 1 ? 'Bogen' : 'Bögen'}`);
  if (c.circle) parts.push(`${c.circle} ${c.circle === 1 ? 'Kreis' : 'Kreise'}`);
  if (poly) parts.push(`${poly} ${poly === 1 ? 'Polylinie' : 'Polylinien'}`);
  return `<span class="sub">${parts.join(' · ')}</span>`;
}

export function gearInfo(o: Obj, i: number) {
  const g = o.gear;
  if (!g) return '';
  const dev = Math.abs(g.dev) * 100;
  // a standard involute gear has its root circle at m (z − 2.5)
  const rootOk = Math.abs(g.mRoot - g.m) / g.m < 0.05;
  return `<span class="sub">Zahnrad: z = ${g.z}, m ≈ ${fmtNum(g.m, 2)} (Kopfkreis Ø ${fmtNum(g.da, 1)}, Fußkreis Ø ${fmtNum(g.df, 1)}). ` +
    `Nächster Normmodul ${fmtNum(g.mStd, 2)} (${dev < 0.5 ? 'passt' : (g.dev > 0 ? '+' : '−') + fmtNum(dev, 1) + ' %'}).` +
    (rootOk ? '' : ' Der Fußkreis passt nicht zum Normprofil – vermutlich kein Standard-Evolventenrad (oder mit Profilverschiebung).') + `</span>` +
    `<label class="pick sub gearpick"><input type="checkbox" class="gear" ${state.idealGears.has(i) ? 'checked' : ''}> Als Evolventenrad z = ${g.z}, m = ${fmtNum(g.mStd, 2)} ausgeben</label>`;
}

/** Round holes grouped by diameter, with the matching screw size: "2× Ø 10,00 (Durchgang grob M8)". */
export function holeSummary(o: Obj) {
  const ds = o.holes.map(h => holeInfo(h)).filter(h => h.round).map(h => +h.d!.toFixed(2)).sort((a, b) => a - b);
  if (!ds.length) return '';
  const groups: [number, number][] = [];
  for (const d of ds) { const g = groups[groups.length - 1]; if (g && g[0] === d) g[1]++; else groups.push([d, 1]); }
  const label = ([d, n]: [number, number]) => { const g = holeGuesses(d)[0]; return (n > 1 ? n + '× ' : '') + 'Ø ' + fmtNum(d, 2) + (g ? ` (${g.label})` : ''); };
  const rest = o.holes.length - ds.length;
  return `<span class="sub">Bohrungen: ${groups.map(label).join(', ')}${rest ? `, ${rest} andere` : ''}</span>`;
}

export function renderTable() {
  const tb = $('objTable').querySelector('tbody')!; tb.innerHTML = '';
  // the part height is known from the thickness correction (given, known length or photos)
  const G = state.G, p = G && G.parallax, h = p && 'h' in p && p.h > 0 ? p.h : 0;
  $('objTable').querySelector('th.colH')!.classList.toggle('hidden', !h);
  $('sizeHint').textContent = 'Maße in mm, Fläche in cm². Länge × Breite = kleinstes umschließendes Rechteck' + (h ? ', Höhe aus der Dickenkorrektur.' : '.');
  const cols = h ? 6 : 5;
  if (!G || !G.objects.length) { tb.innerHTML = `<tr><td colspan="${cols}" class="hint">–</td></tr>`; return; }
  G.objects.forEach((o, i) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td><label class="pick"><input type="checkbox" ${state.exclude.has(i) ? '' : 'checked'} aria-label="Objekt ${i + 1} exportieren"> ${i + 1}</label></td><td class="num">${fmtNum(o.size[0])}</td><td class="num">${fmtNum(o.size[1])}</td>` + (h ? `<td class="num">${fmtNum(h)}</td>` : '') +
      `<td class="num">${fmtNum(o.area / 100, 2)}</td><td class="num">${o.holes.length}</td>`;
    tr.className = 'obj';
    tr.title = 'Klicken zeigt das Objekt';
    tr.addEventListener('mouseenter', () => { state.hover = i; draw(); });
    tr.addEventListener('mouseleave', () => { state.hover = null; draw(); });
    tr.addEventListener('click', e => { if (!(e.target as Element).closest('label')) zoomToObject(i); });
    tr.querySelector('input')!.addEventListener('change', e => {
      if ((e.target as HTMLInputElement).checked) state.exclude.delete(i); else state.exclude.add(i);
      updateExportButtons(); draw();
    });
    if (state.exclude.has(i)) tr.classList.add('off');
    tb.appendChild(tr);
    const sub = document.createElement('tr');
    sub.className = 'subrow' + (state.exclude.has(i) ? ' off' : '');
    sub.innerHTML = `<td colspan="${cols}">${shapeSummary(o)}${holeSummary(o)}${gearInfo(o, i)}</td>`;
    const gt = sub.querySelector('input.gear');
    if (gt) gt.addEventListener('change', e => {
      if ((e.target as HTMLInputElement).checked) state.idealGears.add(i); else state.idealGears.delete(i);
      recompute();
    });
    tb.appendChild(sub);
  });
}

export function renderFacts(opts: Options) {
  const A = state.A!, G = state.G!, m = G.multi, cam = m?.views[state.active]?.cam ?? G.cam;
  const rows = [
    ['Blatt', `${A.layout.fmt.label}, ${A.found.length}/8 Marker`],
    ['Marker-Abweichung', `${fmtNum(A.rms, 2)} mm (max. ${fmtNum(A.maxErr, 2)} mm)`],
    ['Auflösung im Foto', `${fmtNum(A.photoPpm, 1)} px/mm`],
    ['Kamera', `ca. ${fmtNum(cam.height / 10, 0)} cm über dem Blatt, ${fmtNum(cam.tilt, 0)}° geneigt`],
    ['Linsenverzeichnung', A.lens.k ? `korrigiert (k = ${fmtNum(A.lens.k, 3)})` : 'keine erkannt'],
    ['Brennweite', `${opts.focal || A.camera.f35} mm KB (${opts.focal ? 'manuell' : A.camera.focalSource})`],
    ['Objektkontrast', `${fmtNum(A.objLevel * 100, 0)} % gegenüber Papier`],
  ];
  if (m) {
    const used = m.views.filter(v => v.used).length;
    rows.unshift(['Fotos', `${used} von ${m.views.length} verwendet; Angaben unten zu Foto ${state.active + 1}`]);
    rows.push(['Abweichung der Fotos', m.views.map((v, i) => `${i + 1}: ${v.used ? fmtNum(v.dev, 2) + ' mm' : 'nicht verwendet'}`).join(', ')]);
  }
  if (G.parallax && 'h' in G.parallax && G.parallax.h) {
    const src = m && m.heightAuto !== null && opts.thick !== 'height' ? 'aus den Fotos ermittelt' : opts.thick === 'known' ? 'aus bekanntem Maß' : 'angegeben';
    rows.push(['Dickenkorrektur', `Höhe ${fmtNum(G.parallax.h, 1)} mm (${src})`]);
  }
  if (G.calib && G.calib.uniform && G.calib.uniform !== 1) rows.push(['Kalibrierung', `gleichmäßig skaliert um ${fmtNum((G.calib.uniform - 1) * 100, 2)} %`]);
  if (opts.check) rows.push(['Druckmaßstab', `${fmtNum(opts.check / A.layout.checkDist * 100, 2)} %`]);
  $('facts').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
  $('checkHint').textContent = `Soll ${fmtNum(A.layout.checkDist, 1)} mm, leer = Druck exakt`;
  $('focalHint').textContent = `Leer = ${A.camera.focalSource === 'Standard' ? 'Standard 26 mm' : A.camera.f35 + ' mm (' + A.camera.focalSource + ')'}`;
}

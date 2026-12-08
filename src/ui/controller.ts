/**
 * Glue between the UI and the processing worker: loading a photo and recomputing the
 * outline when settings change.
 */
import { $, addMessages, setMessages, toast } from './io.ts';
import { activate, activateSide, state, type Doc } from './state.ts';
import { renderBody } from './body.ts';
import { ProcessingClient, WorkerError, type Computed } from './client.ts';
import { readOpts, renderFacts, renderTable, updateExportButtons } from './panels.ts';
import { draw, fit, setView } from './viewer.ts';
import { renderKnownHint, setThickMode, stopPick } from './calibrate.ts';
import { renderEditBar, stopEdit } from './editor.ts';
import { stopMeasure } from './measure.ts';
import { readExifFocal } from '../core/exif.ts';
import { layoutFor } from '../core/sheet.ts';
import { fmtNum } from '../core/format.ts';
import type { Geometry, Options } from '../core/types.ts';

/** Longest image side passed on for processing; larger photos are scaled down. */
export const MAX_SIDE = 4600;

export let client: ProcessingClient;

export function initController() {
  client = new ProcessingClient('worker.js');
  return client.ready;
}

let debounceTimer: ReturnType<typeof setTimeout> | undefined;
/** Recompute after a pause in typing / dragging. */
export function schedule(ms = 200) {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => { recompute(); }, ms);
}

let running = 0;
let spinnerTimer: ReturnType<typeof setTimeout> | undefined;
function computing(on: boolean) {
  running += on ? 1 : -1;
  clearTimeout(spinnerTimer);
  // only show the indicator when a computation takes noticeably long
  if (running > 0) spinnerTimer = setTimeout(() => $('computing').classList.remove('hidden'), 150);
  else $('computing').classList.add('hidden');
}

/** Requests a new outline for the current settings. Older pending requests are superseded. */
export async function recompute(): Promise<void> {
  const views = state.views.slice();
  if (!views.length) return;
  const opts = readOpts();
  $('thrVal').textContent = Math.round(opts.threshold * 100) + ' %';
  computing(true);
  let r: Computed | null;
  const side = opts.body === 'side' ? state.sideViews.map(v => v.viewId) : [];
  try { r = await client.compute(views.map(v => v.viewId), opts, false, side); }
  catch (e) {
    if (sameViews(views)) setMessages([(e as Error).message], 'err');
    return;
  } finally { computing(false); }
  if (!r || !sameViews(views)) return; // superseded or photos changed meanwhile
  apply(r, opts);
}

const sameViews = (v: Doc[]) => v.length === state.views.length && v.every((d, i) => d === state.views[i]);

function apply(r: Computed, opts: Options) {
  const G = r.geom;
  if (state.edit.dirty) toast('Einstellung geändert: Bearbeitungen an der Kontur wurden verworfen.');
  state.edit.undo = []; state.edit.redo = []; state.edit.dirty = false; state.edit.sel = null; state.edit.drag = null;
  state.segs = r.segs;
  state.sideSegs = r.sideSegs;
  state.G = G;
  if (state.showingSide >= 0 && state.showingSide < state.sideViews.length && G.side) activateSide(state.showingSide);
  else activate(state.active);
  window.__lastG = G;
  if (G.objects.length !== state.lastCount) {
    // new set of objects: preselect everything except tiny leftovers (< 2 % of the largest)
    state.exclude = new Set();
    const big = G.objects.length ? G.objects[0].area : 0;
    G.objects.forEach((o, i) => { if (o.area < 0.02 * big) state.exclude.add(i); });
    state.lastCount = G.objects.length;
  }
  setMessages(warnings(r, opts));
  renderViews(); renderTable(); renderFacts(opts); renderBody(); draw();
  updateExportButtons();
  $<HTMLButtonElement>('btnEdit').disabled = !G.objects.some(o => o.outer.prims);
  if (state.edit.active) renderEditBar();
  $('heightHint').classList.toggle('hidden', opts.thick !== 'none' || !G.objects.length);
  renderKnownHint(opts);
  renderAutoHint(opts);
}

function warnings(r: Computed, opts: Options): string[] {
  const G = r.geom, multi = G.multi, n = state.views.length;
  const label = (i: number) => (n > 1 ? `Foto ${i + 1}: ` : '');
  const warns: string[] = [];
  state.views.forEach((v, i) => {
    if (multi && !multi.views[i].used) return;
    const seg = r.segs[i];
    for (const w of v.warnings) warns.push(label(i) + w);
    if (n === 1 && G.cam.tilt > 20) warns.push(`Kamera ca. ${fmtNum(G.cam.tilt, 0)}° schräg. Senkrecht von oben ist genauer, besonders bei dicken Teilen.`);
    if (seg.weakShare > 0.03) warns.push(label(i) + `${Math.round(seg.weakShare * 100)} % der Kontur haben kaum Kontrast (gelb markiert), z. B. durch Schatten oder helle Stellen. Dort ist die Kante unsicher.`);
    if (seg.touches) warns.push(label(i) + 'Etwas ragt über den gestrichelten Arbeitsbereich hinaus und wird abgeschnitten.');
  });
  if (multi) multi.views.forEach((v, i) => { if (!v.used && v.reason) warns.push(`Foto ${i + 1} wird nicht verwendet: ${v.reason}`); });
  if (G.side) state.sideViews.forEach((v, i) => {
    const seg = r.sideSegs[i];
    for (const w of v.warnings) warns.push(`Seitenansicht ${i + 1}: ${w}`);
    if (seg && seg.touches) warns.push(`Seitenansicht ${i + 1}: Etwas ragt über den Arbeitsbereich hinaus.`);
  });
  if (G.side && G.side.error) warns.push('Seitenansicht: ' + G.side.error);
  if (!G.objects.length) warns.push('Keine Kontur gefunden. Kantenschwelle oder Mindestgröße anpassen.');
  if (G.error) warns.push(G.error);
  if (n > 1 && opts.thick === 'known') warns.push('„Bekanntes Maß“ geht nur mit einem Foto.');
  return warns;
}

/** Hint below the thickness setting for the multi-photo mode. */
export function renderAutoHint(opts: Options) {
  const el = $('autoHint'), G = state.G, n = state.views.length;
  el.classList.toggle('hidden', opts.thick !== 'auto');
  if (opts.thick !== 'auto') return;
  if (n < 2) { el.textContent = 'Dasselbe Teil 3–5 Mal fotografieren: rundum schräg von allen Seiten, ohne es zu bewegen. Die Höhe ergibt sich daraus. Mit „+ Foto“ hinzufügen.'; return; }
  const m = G && G.multi;
  if (!m) { el.textContent = ''; return; }
  el.textContent = m.heightAuto !== null
    ? `Aus ${m.views.filter(v => v.used).length} Fotos ermittelte Höhe: ${fmtNum(m.heightAuto, 1)} mm.`
    : 'Höhe nicht bestimmbar. Weitere Fotos aus anderen Richtungen hinzufügen.';
}

/* ---------------------------- photo list ---------------------------- */

function thumbnail(photo: HTMLCanvasElement): string {
  const k = 96 / Math.max(photo.width, photo.height), c = document.createElement('canvas');
  c.width = Math.round(photo.width * k); c.height = Math.round(photo.height * k);
  c.getContext('2d')!.drawImage(photo, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.8);
}
const thumbs = new WeakMap<Doc, string>();

export function renderViews() {
  const box = $('views'), list = $('viewList'), multi = state.G && state.G.multi;
  box.classList.toggle('hidden', !state.views.length);
  list.innerHTML = '';
  state.views.forEach((v, i) => {
    if (!thumbs.has(v)) thumbs.set(v, thumbnail(v.photo));
    const r = multi ? multi.views[i] : null;
    const item = document.createElement('div');
    item.className = 'view' + (i === state.active ? ' active' : '') + (r && !r.used ? ' off' : '');
    const status = r && !r.used ? (r.reason || 'nicht verwendet') : r ? `Abweichung ${fmtNum(r.dev, 2)} mm` : '';
    item.innerHTML = `<button class="thumb" aria-label="Foto ${i + 1} anzeigen" title="${v.name}${status ? ' – ' + status : ''}"><img alt="" src="${thumbs.get(v)}"><span class="no">${i + 1}</span></button>` +
      `<button class="rm" aria-label="Foto ${i + 1} entfernen" title="Entfernen">×</button>`;
    item.querySelector('.thumb')!.addEventListener('click', () => showView(i));
    item.querySelector('.rm')!.addEventListener('click', () => removeView(i));
    list.appendChild(item);
  });
  $('viewCount').textContent = state.views.length > 1 ? `${state.views.length} Fotos desselben Teils` : '';
  // with a part loaded, the main buttons start another part; "+" adds photos to this one
  const lbl = $('lblFile');
  lbl.textContent = state.views.length ? 'Anderes Teil' : 'Foto wählen';
  lbl.title = state.views.length ? 'Foto eines anderen Teils wählen (ersetzt die aktuellen Fotos)' : '';
  $('btnCamera').title = state.views.length ? 'Anderes Teil mit der Live-Kamera fotografieren' : 'Live-Kamera mit Markerprüfung';
  $('btnCameraAdd').classList.toggle('hidden', !state.views.length);
  // the photo tips matter before the first photo; afterwards the hints come from the result
  $('photoHint').classList.toggle('hidden', state.views.length > 0);
  // which photo the viewer shows
  const n = state.views.length, ns = state.sideViews.length, r = multi ? multi.views[state.active] : null;
  $('viewNote').classList.toggle('hidden', n + ns < 2);
  const onSide = state.showingSide >= 0;
  $('viewNote').classList.toggle('off', !onSide && !!r && !r.used);
  $('viewNoteText').textContent = onSide ? `Seitenansicht ${state.showingSide + 1} von ${ns}`
    : `Foto ${state.active + 1} von ${n}` + (r && !r.used ? ' – nicht verwendet' : '');
  renderSideList();
  const known = $<HTMLSelectElement>('optThick').querySelector('option[value="known"]') as HTMLOptionElement;
  known.disabled = state.views.length > 1;
}

/**
 * Shows photo i of all photos (top view photos first, then side view photos). Photos of the
 * same view share the sheet coordinates, so the zoom is kept within a view.
 */
export function showView(i: number) {
  const n = state.views.length, ns = state.sideViews.length, all = n + ns;
  if (!n) return;
  const k = ((i % all) + all) % all, wasSide = state.showingSide >= 0;
  if (k < n) activate(k); else activateSide(k - n);
  renderViews(); renderFacts(readOpts());
  if (state.view === 'photo' || wasSide !== (state.showingSide >= 0)) fit(); else draw();
}

/** Index of the shown photo in the combined list. */
export const shownIndex = () => (state.showingSide >= 0 ? state.views.length + state.showingSide : state.active);

/** Thumbnails of the side view photos (in the model card). */
function renderSideList() {
  const list = $('sideList'), multi = state.G && state.G.side && state.G.side.multi;
  list.innerHTML = '';
  state.sideViews.forEach((v, i) => {
    if (!thumbs.has(v)) thumbs.set(v, thumbnail(v.photo));
    const r = multi ? multi.views[i] : null;
    const item = document.createElement('div');
    item.className = 'view' + (i === state.showingSide ? ' active' : '') + (r && !r.used ? ' off' : '');
    item.innerHTML = `<button class="thumb" aria-label="Seitenansicht ${i + 1} anzeigen" title="${v.name}"><img alt="" src="${thumbs.get(v)}"><span class="no">S${i + 1}</span></button>` +
      `<button class="rm" aria-label="Seitenansicht ${i + 1} entfernen" title="Entfernen">×</button>`;
    item.querySelector('.thumb')!.addEventListener('click', () => showView(state.views.length + i));
    item.querySelector('.rm')!.addEventListener('click', () => removeSideView(i));
    list.appendChild(item);
  });
}

export function removeSideView(i: number) {
  const v = state.sideViews[i];
  if (!v) return;
  client.removeView(v.viewId);
  state.sideViews.splice(i, 1); state.sideSegs.splice(i, 1);
  if (state.showingSide >= 0) activate(state.active);
  renderViews();
  recompute();
}

export function removeView(i: number) {
  const v = state.views[i];
  if (!v) return;
  client.removeView(v.viewId);
  state.views.splice(i, 1);
  state.segs.splice(i, 1);
  if (state.active >= state.views.length) state.active = state.views.length - 1;
  state.lastCount = -1;
  if (!state.views.length) { resetDocument(); return; }
  activate(state.active);
  renderViews();
  recompute();
}

function resetDocument() {
  for (const v of state.sideViews) client.removeView(v.viewId);
  state.sideViews = []; state.sideSegs = []; state.showingSide = -1;
  state.views = []; state.segs = []; state.active = 0;
  state.A = null; state.G = null; state.seg = null; state.photo = null; state.errFound = null;
  for (const id of TOOL_BUTTONS) $<HTMLButtonElement>(id).disabled = true;
  setMessages([]); renderViews(); renderTable(); fit(); draw();
  $('loadState').textContent = '';
}

const TOOL_BUTTONS = ['btnSvg', 'btnDxf', 'btnFcstd', 'btnPdf', 'btnZip', 'btnMeasure', 'btnPick', 'btnEdit'];

/** Decodes an image file into pixels, scaled to at most MAX_SIDE. */
export async function decodeImage(file: Blob, type: string): Promise<{ canvas: HTMLCanvasElement; exif: { f35?: number } | null }> {
  const buf = await file.arrayBuffer();
  const exif = readExifFocal(buf);
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(new Blob([buf], { type }), { imageOrientation: 'from-image' }); }
  catch { throw new WorkerError('Dieses Bildformat kann der Browser nicht öffnen (z. B. HEIC in Chrome). Bitte als JPEG exportieren.', true, null); }
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d', { willReadFrequently: true })!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return { canvas: c, exif };
}

function imageDataToCanvas(img: ImageData): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  c.getContext('2d')!.putImageData(img, 0, 0);
  return c;
}

let nextViewId = 1;

/** Runs the sheet analysis of one photo in the worker. */
export async function analyzePixels(img: ImageData, exif: { f35?: number } | null, opts: { replace: boolean; name: string; photo: HTMLCanvasElement; onStep?: (s: string) => void }): Promise<Doc> {
  const viewId = nextViewId++;
  const { info, rect } = await client.analyze(viewId, opts.replace, img, exif, opts.onStep);
  return { ...info, viewId, name: opts.name, photo: opts.photo, layout: layoutFor(info.formatKey), rectCanvas: imageDataToCanvas(rect) };
}

const isImage = (f: File) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|heif|bmp|tiff?)$/i.test(f.name);
const errorText = (e: unknown) => e instanceof WorkerError ? e.message : 'Fehler bei der Verarbeitung: ' + ((e as Error).message || e);

let loadSeq = 0;

/**
 * Loads photos. Without `add` they replace the current part (several files at once are
 * photos of the same part); with `add` they are further photos of the current part.
 */
export async function loadFiles(input: File[], add = false) {
  const files = input.filter(isImage);
  if (!files.length) { if (input.length) setMessages(['Das ist keine Bilddatei.'], 'err'); return; }
  if (!state.views.length) add = false;
  const seq = ++loadSeq;
  const step = (s: string) => { if (seq === loadSeq) { $('loadState').textContent = s; $('busyText').textContent = s; } };
  setMessages([]);
  $('loadBar').classList.remove('hidden');
  $('busy').classList.remove('hidden');
  if (state.edit.active) stopEdit();
  stopPick();
  if (!add) {
    stopMeasure(); state.measures = [];
    state.baseName = (files[0].name || 'umriss').replace(/\.[^.]+$/, '') || 'umriss';
    for (const v of state.sideViews) client.removeView(v.viewId);
    state.views = []; state.segs = []; state.active = 0; state.sideViews = []; state.sideSegs = []; state.showingSide = -1;
    state.A = null; state.G = null; state.seg = null; state.errFound = null;
    state.calib = null; state.idealGears = new Set();
    renderViews();
  }
  const errors: string[] = [];
  let firstError: unknown = null;
  let replace = !add;
  try {
    for (const [k, file] of files.entries()) {
      const tag = files.length > 1 || add ? `Foto „${file.name}“: ` : '';
      const pre = files.length > 1 ? `Foto ${k + 1}/${files.length}: ` : '';
      try {
        step(pre + 'Bild laden …');
        const { canvas, exif } = await decodeImage(file, file.type);
        if (seq !== loadSeq) return;
        if (!state.views.length) { state.photo = canvas; setView('photo'); } // show it while it is processed
        step(pre + 'Verarbeitung wird gestartet …');
        await client.ready;
        const px = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, canvas.width, canvas.height);
        const r = replace; replace = false;
        const doc = await analyzePixels(px, exif, { replace: r, name: file.name, photo: canvas, onStep: t => step(pre + t) });
        if (seq !== loadSeq) return;
        if (state.views.length && doc.formatKey !== state.views[0].formatKey) {
          client.removeView(doc.viewId);
          throw new WorkerError(`Anderes Blattformat (${doc.layout.fmt.label}) als bei den übrigen Fotos (${state.views[0].layout.fmt.label}).`, true, null);
        }
        state.views.push(doc);
      } catch (e) {
        if (seq !== loadSeq) return;
        if (!(e instanceof WorkerError && e.user)) console.error(e);
        errors.push(tag + errorText(e));
        firstError = firstError || e;
      }
    }
    if (!state.views.length) { showLoadError(firstError, errors); step(''); return; }
    // several photos of one part: let them determine the height
    const thick = $<HTMLSelectElement>('optThick');
    if (state.views.length >= 2 && (thick.value === 'none' || thick.value === 'known')) {
      thick.value = 'auto'; setThickMode();
      thick.dispatchEvent(new Event('change')); // persists the setting and recomputes
      toast('Mehrere Fotos: Die Dicke wird aus den Fotos bestimmt.');
    }
    state.lastCount = -1;
    state.edit.dirty = false; state.edit.undo = []; state.edit.redo = [];
    // show the new photo when adding, else the one taken most directly from above
    const steepest = state.views.reduce((b, v, i) => (v.camera.tilt < state.views[b].camera.tilt ? i : b), 0);
    activate(add ? state.views.length - 1 : steepest);
    renderViews();
    for (const id of ['btnPick', 'btnMeasure']) $<HTMLButtonElement>(id).disabled = false;
    step('Kontur berechnen …');
    await recompute();
    if (seq !== loadSeq) return;
    if (errors.length) addMessages(errors, 'err');
    setView('rect');
    if (!add && window.matchMedia('(max-width: 860px)').matches) document.querySelector('.viewer')!.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const G = state.G as Geometry | null, n = G ? G.objects.length : 0;
    step(`Fertig: ${n} ${n === 1 ? 'Objekt' : 'Objekte'} erkannt.`);
  } finally {
    if (seq === loadSeq) {
      $('loadBar').classList.add('hidden');
      $('busy').classList.add('hidden');
    }
  }
}

export const loadFile = (file: File | null | undefined) => loadFiles(file ? [file] : []);

/** Photos of the side view (part tipped onto its side). */
export async function loadSideFiles(input: File[]) {
  const files = input.filter(isImage);
  if (!files.length || !state.views.length) { if (!state.views.length) toast('Zuerst das Foto der Draufsicht laden.'); return; }
  const errors: string[] = [];
  $('busy').classList.remove('hidden');
  try {
    for (const [k, file] of files.entries()) {
      const pre = `Seitenansicht ${k + 1}/${files.length}: `;
      try {
        $('busyText').textContent = pre + 'Bild laden …';
        const { canvas, exif } = await decodeImage(file, file.type);
        const px = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, canvas.width, canvas.height);
        const doc = await analyzePixels(px, exif, { replace: false, name: file.name, photo: canvas, onStep: t => { $('busyText').textContent = pre + t; } });
        state.sideViews.push(doc);
      } catch (e) { errors.push(`Seitenansicht „${file.name}“: ` + errorText(e)); }
    }
    if (state.sideViews.length) activateSide(state.sideViews.length - 1);
    renderViews();
    await recompute();
    if (errors.length) addMessages(errors, 'err');
    if (state.sideViews.length) fit();
  } finally { $('busy').classList.add('hidden'); }
}

/** No photo could be used: show why, with the markers that were found. */
function showLoadError(e: unknown, errors: string[]) {
  const we = e instanceof WorkerError ? e : null;
  state.A = null; state.G = null;
  state.errFound = errors.length === 1 ? we?.found ?? null : null;
  const msgs = errors.length === 1 ? [errorText(e)] : errors;
  if (errors.length === 1 && state.photo && we?.found) msgs.push(we.found.length ? `${we.found.length} Marker erkannt (grün markiert).` : 'Im Foto wurde kein Marker erkannt.');
  setMessages(msgs, 'err');
  for (const id of TOOL_BUTTONS) $<HTMLButtonElement>(id).disabled = true;
  renderTable();
  if (state.photo) setView('photo'); else fit();
}

/** Entry point: wires the page together. */
import { $, saveFile, setMessages, shieldOverlay, toast } from './io.ts';
import { selectedObjects, state, type Doc } from './state.ts';
import { readOpts } from './panels.ts';
import { canvas, draw, finalToScreen, fit, initViewer, vs, zoomAt } from './viewer.ts';
import { editDelete, editRedo, editUndo, initEditor, renderEditBar, stopEdit } from './editor.ts';
import { initMeasure, renderMeasureBar, stopMeasure } from './measure.ts';
import { initCalibrate, renderKnownHint, setThickMode, stopPick } from './calibrate.ts';
import { fcOptions, initBody, renderBody } from './body.ts';
import { initCamera } from './camera.ts';
import { analyzePixels, client, initController, loadFile, loadFiles, recompute, schedule, showView } from './controller.ts';
import { toSVG } from '../core/export/svg.ts';
import { toDXF } from '../core/export/dxf.ts';
import { toFCStd } from '../core/export/fcstd.ts';
import { toJSON } from '../core/export/json.ts';
import { drawingPDF, sheetPDF } from '../core/export/pdf.ts';
import { makeZip } from '../core/export/zip.ts';
import { layoutFor } from '../core/sheet.ts';
import { sideProfile } from '../core/side.ts';
import type { Options } from '../core/types.ts';

/* ---------------------------- photo input ---------------------------- */
function initInput() {
  for (const [id, add] of [['file', false], ['fileAdd', true]] as const) $(id).addEventListener('change', e => {
    const inp = e.target as HTMLInputElement;
    loadFiles([...(inp.files || [])], add); inp.value = '';
  });
  const drop = $('drop');
  for (const t of ['dragenter', 'dragover']) drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); });
  for (const t of ['dragleave', 'drop']) drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('over'); });
  // paste an image (Strg+V) and drop anywhere on the page
  document.addEventListener('paste', e => {
    const item = [...(e.clipboardData ? e.clipboardData.items : [])].find(i => i.type.startsWith('image/'));
    const f = item && item.getAsFile();
    if (f) { e.preventDefault(); loadFile(new File([f], 'eingefuegt.' + (f.type.split('/')[1] || 'png'), { type: f.type })); }
  });
  document.addEventListener('dragover', e => e.preventDefault());
  $('vPrev').addEventListener('click', () => showView(state.active - 1));
  $('vNext').addEventListener('click', () => showView(state.active + 1));
  shieldOverlay('viewNote');
  document.addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer && e.dataTransfer.files.length) loadFiles([...e.dataTransfer.files]); });
}

/* ---------------------------- settings ---------------------------- */
function initSettings() {
  $('optThreshold').addEventListener('input', () => { $('thrVal').textContent = $('optThreshold').value + ' %'; schedule(120); });
  for (const id of ['optFit', 'optSnap', 'optAlign', 'optHoles']) $(id).addEventListener('change', () => recompute());
  for (const id of ['optHeight', 'optOffset', 'optSimplify', 'optFitTol', 'optCheck', 'optFocal', 'optMinArea']) $(id).addEventListener('input', () => schedule(200));
}

// general settings are remembered in this browser (not the per-part values)
const PERSIST = ['sheetFormat', 'optBody', 'optDims', 'optImage', 'optRecept', 'optClearance', 'optWall', 'optFloor', 'optThick', 'optOffset', 'optHoles', 'optFit', 'optSnap', 'optAlign', 'optFitTol', 'optThreshold', 'optSimplify', 'optMinArea', 'optCheck', 'optFocal'];
const STORAGE_KEY = 'snaptrace.settings';

function saveSettings() {
  try {
    const v: Record<string, string | boolean> = {};
    for (const id of PERSIST) { const el = $(id); v[id] = el.type === 'checkbox' ? el.checked : el.value; }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(v));
  } catch { /* storage unavailable */ }
}

function restoreSettings() {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    for (const id of PERSIST) if (id in v) { const el = $(id); if (el.type === 'checkbox') el.checked = !!v[id]; else el.value = v[id]; }
  } catch { /* storage unavailable or damaged */ }
  for (const id of PERSIST) { $(id).addEventListener('change', saveSettings); $(id).addEventListener('input', saveSettings); }
}

/* ---------------------------- export ---------------------------- */
async function saveWithZipFallback(name: string, data: string | Uint8Array<ArrayBuffer>, mime: string, zipName: string, note: string) {
  const r = await saveFile(name, data, mime);
  if (r === 'rejected') {
    toast(note);
    await saveFile(zipName, makeZip([{ name, data }]), 'application/zip');
  }
}

/** FreeCAD document with the settings of the model card; null (and a message) if an input is missing. */
async function fcstdBytes(): Promise<Uint8Array<ArrayBuffer> | null> {
  const objs = selectedObjects(), { options, error } = await fcOptions(objs);
  if (error) { toast(error); return null; }
  return new Uint8Array(await toFCStd(objs, state.baseName, options).arrayBuffer());
}

function jsonExport(opts: Options) {
  const A = state.A!;
  return toJSON({ sheet: A.layout.fmt.label, markers: A.found.length, rms: A.rms, photoPpm: A.photoPpm, camera: state.G!.cam }, selectedObjects(), opts);
}

function initExport() {
  $('btnSheet').onclick = async () => {
    const key = $<HTMLSelectElement>('sheetFormat').value;
    const btn = $<HTMLButtonElement>('btnSheet');
    btn.disabled = true;
    try {
      const r = await saveFile(`markerblatt-${key}.pdf`, sheetPDF(key), 'application/pdf');
      if (r === 'rejected') toast('Speichern hier nicht möglich.');
    } finally { btn.disabled = false; }
  };
  $('btnSvg').onclick = () => saveFile(`${state.baseName}.svg`, toSVG(selectedObjects()), 'image/svg+xml');
  $('btnDxf').onclick = () => saveWithZipFallback(`${state.baseName}.dxf`, toDXF(selectedObjects()), 'application/dxf',
    `${state.baseName}-dxf.zip`, 'DXF wird hier als ZIP gespeichert.');
  $('btnFcstd').onclick = async () => {
    const bytes = await fcstdBytes();
    if (bytes) await saveWithZipFallback(`${state.baseName}.FCStd`, bytes, 'application/zip', `${state.baseName}-freecad.zip`, 'FreeCAD-Datei wird hier als ZIP gespeichert.');
  };
  $('btnPdf').onclick = async () => {
    const d = drawingPDF(selectedObjects(), state.baseName);
    if (d.error) { toast(d.error); return; }
    await saveFile(`${state.baseName}-1zu1.pdf`, d.pdf!, 'application/pdf');
  };
  $('btnZip').onclick = async () => {
    const n = state.baseName, objs = selectedObjects(), d = drawingPDF(objs, n), fc = await fcstdBytes();
    const zip = makeZip([
      { name: `${n}.svg`, data: toSVG(objs) },
      { name: `${n}.dxf`, data: toDXF(objs) },
      { name: `${n}.json`, data: jsonExport(readOpts()) },
      ...(fc ? [{ name: `${n}.FCStd`, data: fc }] : []),
      ...(d.error ? [] : [{ name: `${n}-1zu1.pdf`, data: d.pdf! }]),
    ]);
    await saveFile(`${n}.zip`, zip, 'application/zip');
  };
}

/* ---------------------------- keyboard ---------------------------- */
function initKeyboard() {
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (state.edit.active) { if (state.edit.sel) { state.edit.sel = null; renderEditBar(); draw(); } else stopEdit(); return; }
      if (state.pick.active) { stopPick(); renderKnownHint(readOpts()); draw(); }
      else if (state.measure.active) {
        if (state.measure.first) state.measure.first = null; else stopMeasure();
        renderMeasureBar(); draw();
      }
      return;
    }
    // view shortcuts, not while typing
    const tag = document.activeElement ? document.activeElement.tagName : '';
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(tag)) return;
    if (state.edit.active) {
      const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
      if (mod && k === 'z' && !e.shiftKey) { e.preventDefault(); editUndo(); return; }
      if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); editRedo(); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && state.edit.sel && !$('editDelete').classList.contains('hidden')) { e.preventDefault(); editDelete(); return; }
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const r = canvas.getBoundingClientRect();
    if (e.key === '+' || e.key === '=') zoomAt(1.5, r.width / 2, r.height / 2);
    else if (e.key === '-') zoomAt(1 / 1.5, r.width / 2, r.height / 2);
    else if (e.key === '0') fit();
  });
}

/* ---------------------------- test hook ---------------------------- */
// Used by the automated end-to-end tests: runs a full analysis on raw pixels.
function installTestHook(ready: Promise<void>) {
  window.__state = state; window.__vs = vs;
  Object.assign(window, { editScreen: finalToScreen, toFCStd, selectedObjects, recompute });
  window.snaptrace = {
    cvReady: ready, toSVG, toDXF, toJSON, toFCStd, sheetPDF, drawingPDF, layoutFor, readOpts, loadFile,
    /** One photo. */
    run(imgData: ImageData, exif: { f35?: number } | null, opts?: TestOpts) { return runTest([{ img: imgData, exif }], opts); },
    /** Several photos of the same part. */
    runMulti(photos: { img: ImageData; exif: { f35?: number } | null }[], opts?: TestOpts, side: { img: ImageData; exif: { f35?: number } | null }[] = []) { return runTest(photos, opts, side); },
    sideProfile, fcOptionsFor: fcOptions,
  };
}

type TestOpts = Partial<Options> & { debug?: boolean };

async function runTest(photos: { img: ImageData; exif: { f35?: number } | null }[], opts?: TestOpts, side: { img: ImageData; exif: { f35?: number } | null }[] = []) {
  const canvas = document.createElement('canvas');
  const docs: Doc[] = [], sideDocs: Doc[] = [];
  for (const [k, p] of [...photos, ...side].entries()) {
    const img = new ImageData(new Uint8ClampedArray(p.img.data), p.img.width, p.img.height);
    const d = await analyzePixels(img, p.exif, { replace: k === 0, name: `test${k}`, photo: canvas });
    (k < photos.length ? docs : sideDocs).push(d);
  }
  const A = docs[0];
  const o = Object.assign({ height: 0, offset: 0, holes: true, threshold: 0.5, simplify: 0.02, minArea: 30, check: null, focal: null,
    fit: false, fitTol: 0.1, align: false, snap: false, calib: null, idealGears: [] as number[] }, opts || {}) as Options & { debug?: boolean };
  if (!o.thick) o.thick = o.calib ? 'known' : (o.height > 0 ? 'height' : 'none');
  const r = await client.compute(docs.map(d => d.viewId), o, !!o.debug, sideDocs.map(d => d.viewId));
  if (!r) throw new Error('superseded');
  const G = r.geom, seg = r.segs[0];
  if (o.debug) window.__lastG = G;
  return {
    xf: G.xf, gears: G.objects.map(ob => ob.gear || null), objects: G.objects, prims: G.objects.map(ob => [ob.outer, ...ob.holes].map(g => g.prims || null)),
    warnings: A.warnings, rms: A.rms, markers: A.found.length, photoPpm: A.photoPpm,
    camera: { height: G.cam.height, tilt: G.cam.tilt, foot: G.cam.foot, f35: G.cam.f35, focalSource: G.cam.focalSource }, lensK: A.lens.k,
    level: seg.level, objLevel: A.objLevel, format: A.formatKey, parallax: G.parallax, touches: seg.touches, weakShare: seg.weakShare, calib: G.calib,
    multi: G.multi, geomError: G.error, ms: r.ms, turned: G.turned || null, side: G.side ? { objects: G.side.objects, error: G.side.error, parallax: G.side.parallax } : null,
    debug: o.debug ? { img: A.rectCanvas.toDataURL('image/jpeg', 0.9), x0: A.rect.x0, y0: A.rect.y0, ppm: A.ppm, raw: seg.rings } : null,
  };
}

/* ---------------------------- start ---------------------------- */
function start() {
  initViewer(); initEditor(); initMeasure(); initCalibrate(); initBody(); initCamera();
  initInput(); initSettings(); initExport(); initKeyboard();
  restoreSettings();
  setThickMode();
  renderBody();
  $('thrVal').textContent = $('optThreshold').value + ' %';

  $('loadState').textContent = 'Wird geladen …';
  $('loadBar').classList.remove('hidden');
  const ready = initController();
  ready.then(
    () => { if (!state.A && !state.photo) { $('loadState').textContent = 'Bereit.'; $('loadBar').classList.add('hidden'); } },
    e => { setMessages([(e as Error).message], 'err'); $('loadState').textContent = ''; $('loadBar').classList.add('hidden'); });
  installTestHook(ready);
  fit();
  // offline use and installation as an app (where the hosting allows a service worker)
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

start();

/**
 * Processing worker: OpenCV, contour extraction and geometry run here so the UI stays
 * responsive. Holds the analysis of every loaded photo (contrast map, camera) between
 * requests; the UI only receives what it displays.
 *
 * Compute requests are coalesced: while one runs, only the newest waiting one is kept.
 */
import { setDeps } from '../core/deps.ts';
import { analyzeImage, liveCheck } from '../core/analyze.ts';
import { segment } from '../core/segment.ts';
import { buildGeometry, buildMultiGeometry, buildTurnedGeometry } from '../core/build.ts';
import { geometryToWire } from '../core/wire.ts';
import { UserError } from '../core/errors.ts';
import type { Analysis, Geometry, Options, Segmentation } from '../core/types.ts';
import type { Request, Response, SegInfo } from './protocol.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ctx = self as any;
const post = (msg: Response, transfer: Transferable[] = []) => ctx.postMessage(msg, transfer);

interface View { A: Analysis; seg: Segmentation | null; segKey: string }
const views = new Map<number, View>();
let busy = false;
let pendingCompute: Extract<Request, { type: 'compute' }> | null = null;

// external libraries are classic scripts next to this file
try {
  ctx.importScripts('clipper.js', 'opencv.js');
} catch (e) {
  post({ type: 'fatal', message: 'Bibliotheken konnten nicht geladen werden: ' + ((e as Error).message || e) });
}
const ready: Promise<void> = new Promise<void>((resolve, reject) => {
  const g = ctx.cv;
  const done = (m: unknown) => { setDeps({ cv: m, ClipperLib: ctx.ClipperLib }); resolve(); };
  if (!g) reject(new Error('OpenCV fehlt'));
  // the build exports either a promise or the module (possibly still initialising);
  // the module itself must not be awaited: it may be a thenable resolving to itself
  else if (g instanceof Promise) g.then(done, reject);
  else if (g.Mat) done(g);
  else g.onRuntimeInitialized = () => done(g);
});
ready.then(() => post({ type: 'ready' }), e => post({ type: 'fatal', message: 'OpenCV konnte nicht gestartet werden: ' + (e.message || e) }));

function fail(id: number, e: unknown) {
  const user = e instanceof UserError;
  post({ type: 'error', id, user, message: user ? (e as Error).message : 'Fehler bei der Verarbeitung: ' + ((e as Error).message || e), found: user ? (e as UserError).found : null });
  if (!user) console.error(e);
}

function handleAnalyze(m: Extract<Request, { type: 'analyze' }>) {
  if (m.replace) views.clear();
  views.delete(m.viewId);
  try {
    const img = new ImageData(new Uint8ClampedArray(m.pixels), m.width, m.height);
    const A = analyzeImage(img, m.exif, text => post({ type: 'progress', id: m.id, text }));
    views.set(m.viewId, { A, seg: null, segKey: '' });
    const image = A.rect.image!;
    delete A.rect.image; // the worker does not need its own copy
    const { C: _c, K: _k, pose: _p, rect, layout, ...rest } = A;
    post({
      type: 'analyzed', id: m.id,
      info: { ...rest, rect: { w: rect.w, h: rect.h, x0: rect.x0, y0: rect.y0 }, formatKey: layout.fmt.key },
      rect: { width: image.width, height: image.height, pixels: image.data.buffer as ArrayBuffer },
    }, [image.data.buffer as ArrayBuffer]);
  } catch (e) { fail(m.id, e); }
}

const segInfo = (seg: Segmentation, debug?: boolean): SegInfo => ({ level: seg.level, touches: seg.touches, weak: seg.weak, weakShare: seg.weakShare, rings: debug ? seg.rings : undefined });

/** Outline from one or several photos of the same part. */
function geometryFor(ids: number[], opts: Options): { G: Geometry; sel: View[] } | null {
  const sel = ids.map(id => views.get(id)).filter((v): v is View => !!v);
  if (!sel.length) return null;
  // the segmentation only depends on these settings
  const key = `${opts.threshold}|${opts.minArea}|${opts.holes}`;
  for (const v of sel) if (!v.seg || v.segKey !== key) { v.seg = segment(v.A, opts); v.segKey = key; }
  const data = sel.map(v => ({ A: v.A, seg: v.seg! }));
  if (opts.body === 'turned') {
    // one photo is enough; take the one from most directly above
    const best = data.reduce((a, b) => (b.A.camera.tilt < a.A.camera.tilt ? b : a));
    return { G: buildTurnedGeometry(best.A, best.seg, opts), sel };
  }
  const G = data.length === 1 ? buildGeometry(data[0].A, data[0].seg, opts)
    : buildMultiGeometry(data, opts, `${ids.join(',')}|${key}|${opts.focal}`);
  return { G, sel };
}

function handleCompute(m: Extract<Request, { type: 'compute' }>) {
  const t0 = performance.now();
  try {
    const opts: Options = { ...m.opts, idealGears: new Set(m.opts.idealGears as number[]) };
    const top = geometryFor(m.views, opts);
    if (!top) { post({ type: 'error', id: m.id, user: true, message: 'Kein Foto geladen.', found: null }); return; }
    let sideSegs: SegInfo[] = [];
    if (opts.body === 'side' && m.sideViews && m.sideViews.length) {
      // lying on its side the part is as "thick" as it is wide in the top view
      const W = top.G.objects.length ? top.G.objects[0].size[1] : 0;
      const sideOpts: Options = { ...opts, body: 'none', clearance: null, align: true, idealGears: new Set(),
        thick: m.sideViews.length > 1 ? 'auto' : (W > 0 ? 'height' : 'none'), height: W };
      const side = geometryFor(m.sideViews, sideOpts);
      if (side) { top.G.side = side.G; sideSegs = side.sel.map(v => segInfo(v.seg!, m.debug)); }
    }
    post({
      type: 'computed', id: m.id, ms: performance.now() - t0,
      segs: top.sel.map(v => segInfo(v.seg!, m.debug)), sideSegs,
      geom: geometryToWire(top.G),
    });
  } catch (e) { fail(m.id, e); }
}

function drop() {
  if (pendingCompute) post({ type: 'dropped', id: pendingCompute.id });
  pendingCompute = null;
}

async function pump() {
  if (busy) return;
  busy = true;
  try {
    await ready;
    while (pendingCompute) {
      const m = pendingCompute; pendingCompute = null;
      handleCompute(m);
    }
  } finally { busy = false; }
}

ctx.onmessage = async (ev: MessageEvent<Request>) => {
  const m = ev.data;
  if (m.type === 'analyze') {
    await ready.catch(() => {});
    drop();
    handleAnalyze(m);
  } else if (m.type === 'live') {
    await ready.catch(() => {});
    try { post({ type: 'live', id: m.id, check: liveCheck(new ImageData(new Uint8ClampedArray(m.pixels), m.width, m.height)) }); }
    catch (e) { fail(m.id, e); }
  } else if (m.type === 'remove') {
    views.delete(m.viewId);
  } else if (m.type === 'compute') {
    drop(); // only the newest settings matter
    pendingCompute = m;
    pump();
  }
};

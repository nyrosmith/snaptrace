/**
 * Promise-based access to the processing worker. Results of superseded compute
 * requests are dropped (newest settings win).
 */
import type { AnalysisInfo, FoundMarker, Geometry, Options } from '../core/types.ts';
import { geometryFromWire } from '../core/wire.ts';
import type { LiveCheck } from '../core/analyze.ts';
import type { Request, Response, SegInfo } from '../worker/protocol.ts';

export class WorkerError extends Error {
  user: boolean; found: FoundMarker[] | null;
  constructor(message: string, user: boolean, found: FoundMarker[] | null) { super(message); this.user = user; this.found = found; }
}

export interface Analyzed { info: AnalysisInfo; rect: ImageData }
/** `segs` in the order of the requested views */
export interface Computed { segs: SegInfo[]; sideSegs: SegInfo[]; geom: Geometry; ms: number }

type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void; onProgress?: (t: string) => void };

export class ProcessingClient {
  private worker!: Worker;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private latestCompute = 0;
  /** Resolves when the current worker has loaded its libraries. */
  ready!: Promise<void>;
  private started = false;

  private readonly url: string;

  constructor(url: string) { this.url = url; this.start(); }

  private start() {
    this.started = false;
    this.worker = new Worker(this.url);
    let resolveReady!: () => void, rejectReady!: (e: Error) => void;
    this.ready = new Promise((res, rej) => { resolveReady = res; rejectReady = rej; });
    this.ready.catch(() => {}); // reported by whoever awaits it
    this.worker.onmessage = (ev: MessageEvent<Response>) => {
      const m = ev.data;
      if (m.type === 'ready') { this.started = true; resolveReady(); return; }
      if (m.type === 'fatal') { rejectReady(new Error(m.message)); return; }
      const p = this.pending.get(m.id);
      if (!p) return;
      if (m.type === 'progress') { p.onProgress?.(m.text); return; }
      this.pending.delete(m.id);
      if (m.type === 'dropped') p.resolve(null);
      else if (m.type === 'error') p.reject(new WorkerError(m.message, m.user, m.found));
      else if (m.type === 'analyzed') p.resolve({ info: m.info, rect: new ImageData(new Uint8ClampedArray(m.rect.pixels), m.rect.width, m.rect.height) });
      else if (m.type === 'live') p.resolve(m.check);
      else if (m.type === 'computed') p.resolve({ segs: m.segs, sideSegs: m.sideSegs, geom: geometryFromWire(m.geom), ms: m.ms });
    };
    this.worker.onerror = (ev) => {
      ev.preventDefault();
      if (!this.started) { rejectReady(new Error(ev.message || 'Die Verarbeitung konnte nicht gestartet werden.')); return; }
      // the worker died (e.g. out of memory): fail what is pending and start a fresh one
      const err = new WorkerError('Die Verarbeitung ist abgebrochen, vermutlich zu wenig Arbeitsspeicher. Bitte das Foto erneut laden, notfalls in geringerer Auflösung.', true, null);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      this.worker.terminate();
      this.start();
    };
  }

  private send<T>(msg: Exclude<Request, { type: 'remove' }>, transfer: Transferable[] = [], onProgress?: (t: string) => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.pending.set(msg.id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
      this.worker.postMessage(msg, transfer);
    });
  }

  /**
   * Analyse a photo as view `viewId`; with `replace` all other views are dropped.
   * The pixel buffer is transferred (not copied).
   */
  analyze(viewId: number, replace: boolean, img: ImageData, exif: { f35?: number } | null, onProgress?: (t: string) => void): Promise<Analyzed> {
    const id = this.nextId++;
    const pixels = img.data.buffer as ArrayBuffer;
    this.latestCompute = 0;
    return this.send<Analyzed>({ type: 'analyze', id, viewId, replace, width: img.width, height: img.height, pixels, exif }, [pixels], onProgress);
  }

  /** Marker check of a camera frame (the pixel buffer is transferred). */
  live(img: ImageData): Promise<LiveCheck> {
    const id = this.nextId++, pixels = img.data.buffer as ArrayBuffer;
    return this.send<LiveCheck>({ type: 'live', id, width: img.width, height: img.height, pixels }, [pixels]);
  }

  removeView(viewId: number) { this.worker.postMessage({ type: 'remove', viewId } satisfies Request); }

  /** Contours and geometry for the given settings. Resolves null when superseded. */
  async compute(views: number[], opts: Options, debug = false, sideViews: number[] = []): Promise<Computed | null> {
    const id = this.nextId++;
    this.latestCompute = id;
    const wire = { ...opts, idealGears: Array.from(opts.idealGears) };
    try {
      const r = await this.send<Computed | null>({ type: 'compute', id, views, sideViews, opts: wire, debug });
      return id === this.latestCompute ? r : null;
    } catch (e) {
      if (id !== this.latestCompute) return null;
      throw e;
    }
  }
}

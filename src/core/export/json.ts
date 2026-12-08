/** JSON export: measurements, settings and the fitted shapes. */
import { exportFrame } from './common.ts';
import type { Camera, Obj, Pt } from '../types.ts';

export interface JsonMeta { sheet: string; markers: number; rms: number; photoPpm: number; camera: Camera }

export function toJSON(meta: JsonMeta, objects: readonly Obj[], settings: unknown): string {
  const F = exportFrame(objects);
  return JSON.stringify({
    generator: 'snaptrace', units: 'mm', origin: 'top-left of the outline bounding box, y down',
    sheet: meta.sheet, markers: meta.markers, marker_rms_mm: +meta.rms.toFixed(3),
    photo_px_per_mm: +meta.photoPpm.toFixed(2), settings,
    camera: { height_mm: Math.round(meta.camera.height), tilt_deg: +meta.camera.tilt.toFixed(1), focal_35mm: meta.camera.f35 },
    objects: objects.map((o, i) => ({
      id: i + 1, size_mm: o.size.map(v => +v.toFixed(2)), area_mm2: +o.area.toFixed(1),
      outer: o.outer.map(([x, y]) => [+(x - F.x0).toFixed(3), +(y - F.y0).toFixed(3)]),
      holes: o.holes.map(r => r.map(([x, y]) => [+(x - F.x0).toFixed(3), +(y - F.y0).toFixed(3)])),
      shapes: [o.outer, ...o.holes].map(r => r.prims ? r.prims.map(p => {
        const P = (q: Pt) => [+(q[0] - F.x0).toFixed(4), +(q[1] - F.y0).toFixed(4)];
        return p.t === 'circle' ? { type: 'circle', centre: P(p.c), radius: +p.r.toFixed(4) }
          : p.t === 'line' ? { type: 'line', from: P(p.a), to: P(p.b) }
          : { type: 'arc', from: P(p.a), to: P(p.b), centre: P(p.c), radius: +p.r.toFixed(4), sweep_deg: +(p.sweep * 180 / Math.PI).toFixed(3) };
      }) : null),
    })),
  }, null, 1);
}


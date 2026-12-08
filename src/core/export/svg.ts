/** SVG export: millimetres, y down, real arcs (A commands). */
import { exportFrame, f3 } from './common.ts';
import type { Obj, Pt, Ring } from '../types.ts';

export function toSVG(objs: readonly Obj[]): string {
  const F = exportFrame(objs);
  const P = ([x, y]: Pt) => `${f3(x - F.x0)} ${f3(y - F.y0)}`;
  const ring = (r: Ring): string => {
    if (!r.prims) return 'M' + r.map(P).join(' L') + ' Z';
    let d = '';
    for (const p of r.prims) {
      if (p.t === 'circle') {
        // two half circles; sweep-flag 1 = increasing angle in y-down coordinates
        const a: Pt = [p.c[0] + p.r, p.c[1]], b: Pt = [p.c[0] - p.r, p.c[1]];
        d += `M${P(a)} A${f3(p.r)} ${f3(p.r)} 0 1 1 ${P(b)} A${f3(p.r)} ${f3(p.r)} 0 1 1 ${P(a)} Z`;
        continue;
      }
      if (!d) d = 'M' + P(p.a);
      if (p.t === 'line') d += ' L' + P(p.b);
      else d += ` A${f3(p.r)} ${f3(p.r)} 0 ${Math.abs(p.sweep) > Math.PI ? 1 : 0} ${p.sweep > 0 ? 1 : 0} ${P(p.b)}`;
    }
    return d + (r.prims[0] && r.prims[0].t === 'circle' ? '' : ' Z');
  };
  const paths = objs.map((o, i) =>
    `  <path id="umriss-${i + 1}" fill="none" stroke="#ff0000" stroke-width="0.1" fill-rule="evenodd" d="${[o.outer, ...o.holes].map(ring).join(' ')}"/>`
  ).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${f3(F.w)}mm" height="${f3(F.h)}mm" viewBox="0 0 ${f3(F.w)} ${f3(F.h)}">
${paths}
</svg>
`;
}


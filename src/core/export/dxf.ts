/**
 * DXF export (R12, ASCII): closed POLYLINEs with bulges for arcs, CIRCLE entities for
 * round holes. Millimetres, y up, origin at the bottom-left of the outline.
 */
import { exportFrame, f3 } from './common.ts';
import type { Obj, Ring } from '../types.ts';

export function toDXF(objs: readonly Obj[]): string {
  const F = exportFrame(objs);
  const L: string[] = [];
  const g = (code: number, val: string | number) => { L.push(String(code)); L.push(String(val)); };
  g(0, 'SECTION'); g(2, 'HEADER');
  g(9, '$ACADVER'); g(1, 'AC1009');
  g(9, '$INSUNITS'); g(70, 4);
  g(9, '$EXTMIN'); g(10, 0); g(20, 0); g(30, 0);
  g(9, '$EXTMAX'); g(10, f3(F.w)); g(20, f3(F.h)); g(30, 0);
  g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'TABLES');
  g(0, 'TABLE'); g(2, 'LAYER'); g(70, 2);
  for (const [name, color] of [['UMRISS', 1], ['LOECHER', 2]]) { g(0, 'LAYER'); g(2, name); g(70, 0); g(62, color); g(6, 'CONTINUOUS'); }
  g(0, 'ENDTAB'); g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'ENTITIES');
  const X = (x: number) => f3(x - F.x0), Y = (y: number) => f3(F.h - (y - F.y0));
  const poly = (r: Ring, layer: string) => {
    if (r.prims && r.prims[0].t === 'circle') {
      const c = r.prims[0];
      g(0, 'CIRCLE'); g(8, layer); g(10, X(c.c[0])); g(20, Y(c.c[1])); g(30, 0); g(40, f3(c.r));
      return;
    }
    g(0, 'POLYLINE'); g(8, layer); g(66, 1); g(10, 0); g(20, 0); g(30, 0); g(70, 1);
    if (r.prims) {
      // one vertex per primitive start; the bulge of an arc is tan(sweep / 4), sign flipped by the y mirror
      for (const p of r.prims) {
        if (p.t === 'circle') continue;
        g(0, 'VERTEX'); g(8, layer); g(10, X(p.a[0])); g(20, Y(p.a[1])); g(30, 0);
        if (p.t === 'arc') g(42, (-Math.tan(p.sweep / 4)).toFixed(9));
      }
    } else {
      for (const [x, y] of r) { g(0, 'VERTEX'); g(8, layer); g(10, X(x)); g(20, Y(y)); g(30, 0); }
    }
    g(0, 'SEQEND'); g(8, layer);
  };
  for (const o of objs) { poly(o.outer, 'UMRISS'); for (const h of o.holes) poly(h, 'LOECHER'); }
  g(0, 'ENDSEC'); g(0, 'EOF');
  return L.join('\r\n') + '\r\n';
}


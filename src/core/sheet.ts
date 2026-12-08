/**
 * Marker sheet layout. Must match the printed PDF exactly.
 * Millimetres, origin top-left, y down. Every format uses its own block of ArUco IDs
 * (DICT_4X4_50), so the format is recognised from the photo.
 */
import type { Pt, SheetFormat, SheetLayout } from './types.ts';

export const FORMATS: Record<string, SheetFormat> = {
  a5: { key: 'a5', label: 'A5', w: 148, h: 210, s: 18, m: 8, base: 0 },
  a4: { key: 'a4', label: 'A4', w: 210, h: 297, s: 24, m: 8, base: 8 },
  a3: { key: 'a3', label: 'A3', w: 297, h: 420, s: 30, m: 8, base: 16 },
  letter: { key: 'letter', label: 'US Letter', w: 215.9, h: 279.4, s: 24, m: 8, base: 24 },
};

export const MARKERS_PER_SHEET = 8;
export const WORK_GAP = 4;

/**
 * Inner 4×4 bits of ArUco DICT_4X4_50 markers 0–31, row-major, 1 = black
 * (taken from OpenCV's generateImageMarker).
 */
const MARKER_CODES = [19149, 61541, 52434, 26297, 43873, 34354, 25041, 15117, 293, 12457, 1646, 61016, 61768, 54768,
  56142, 55745, 47514, 39423, 37793, 35152, 31092, 20436, 13098, 8829, 440, 27534, 21275, 23211, 57052, 52112, 48106, 43085];

/** 6×6 module grid including the black border; true = black. */
export function markerBits(id: number): boolean[][] {
  const code = MARKER_CODES[id];
  const g: boolean[][] = [];
  for (let r = 0; r < 6; r++) {
    const row: boolean[] = [];
    for (let c = 0; c < 6; c++) {
      if (r === 0 || r === 5 || c === 0 || c === 5) row.push(true);
      else row.push(((code >> (15 - ((r - 1) * 4 + (c - 1)))) & 1) === 1);
    }
    g.push(row);
  }
  return g;
}

export function layoutFor(key: string): SheetLayout {
  const f = FORMATS[key];
  const { w, h, s, m } = f;
  const pos: Pt[] = [
    [m, m], [(w - s) / 2, m], [w - m - s, m], [w - m - s, (h - s) / 2],
    [w - m - s, h - m - s], [(w - s) / 2, h - m - s], [m, h - m - s], [m, (h - s) / 2],
  ];
  const markers = new Map<number, Pt[]>();
  pos.forEach(([x, y], i) => markers.set(f.base + i, [[x, y], [x + s, y], [x + s, y + s], [x, y + s]]));
  const inset = m + s + WORK_GAP;
  const check: [Pt, Pt] = [markers.get(f.base)![0], markers.get(f.base + 2)![1]];
  return {
    fmt: f, markers, work: [inset, inset, w - inset, h - inset], check,
    checkDist: Math.hypot(check[1][0] - check[0][0], check[1][1] - check[0][1]),
  };
}

export function formatKeyForId(id: number): string | null {
  for (const f of Object.values(FORMATS)) if (id >= f.base && id < f.base + MARKERS_PER_SHEET) return f.key;
  return null;
}

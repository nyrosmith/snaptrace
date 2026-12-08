/**
 * PDF output without dependencies: the marker sheet and the 1:1 check drawing.
 * Helvetica (standard font, WinAnsi encoding), vector graphics only.
 */
import { exportFrame } from './common.ts';
import { layoutFor, markerBits } from '../sheet.ts';
import { fmtNum } from '../format.ts';
import type { Arc, Circle, Obj } from '../types.ts';

// Helvetica widths (1/1000 em) for the characters used on the sheet; others ≈ 556
const HELV_W: Record<string, number> = { ' ': 278, '.': 278, ',': 278, ':': 278, '=': 584, '%': 889, '/': 278, '(': 333, ')': 333,
  'i': 222, 'l': 222, 'j': 222, 't': 278, 'f': 278, 'r': 333, 'I': 278, 'm': 833, 'w': 722, 'M': 833, 'W': 944,
  'A': 667, 'B': 667, 'P': 667, 'O': 778, 'U': 722, 'L': 556, 'G': 778, 'D': 722, 'R': 722, 'ß': 611, '–': 556 };

export function textWidthMm(text: string, sizePt: number, bold: boolean): number {
  let w = 0; for (const ch of text) w += HELV_W[ch] || 556;
  return w / 1000 * sizePt * (bold ? 1.06 : 1) * 25.4 / 72;
}

/** Single-page PDF from raw content operators (points, origin bottom-left). */
export function buildPdf(wMm: number, hMm: number, content: string, title: string): Uint8Array<ArrayBuffer> {
  const PT = 72 / 25.4;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${(wMm * PT).toFixed(3)} ${(hMm * PT).toFixed(3)}] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Title (${title.replace(/[\\()]/g, m => '\\' + m)}) /Producer (snaptrace) >>`,
  ];
  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const WIN: Record<number, number> = { 0x2013: 0x96, 0x2014: 0x97, 0x201E: 0x84, 0x201C: 0x93, 0x201D: 0x94, 0x2018: 0x91, 0x2019: 0x92, 0x20AC: 0x80, 0x2026: 0x85 };
  const u8 = new Uint8Array(pdf.length);
  for (let i = 0; i < pdf.length; i++) { const c = pdf.charCodeAt(i); u8[i] = c < 256 ? c : (WIN[c] || 0x3F); }
  return u8;
}

export function sheetPDF(key: string): Uint8Array<ArrayBuffer> {
  const L = layoutFor(key), f = L.fmt;
  const PT = 72 / 25.4;
  const pt = (x: number, y: number) => [(x * PT).toFixed(3), ((f.h - y) * PT).toFixed(3)];
  const ops = ['0 g'];
  for (const [id, q] of L.markers) {
    const bits = markerBits(id);
    const mod = f.s / 6;
    for (let r = 0; r < 6; r++) {
      // merge horizontal runs of black modules into one rectangle
      let c = 0;
      while (c < 6) {
        if (!bits[r][c]) { c++; continue; }
        let e = c; while (e < 6 && bits[r][e]) e++;
        const [x, y] = pt(q[0][0] + c * mod, q[0][1] + (r + 1) * mod);
        ops.push(`${x} ${y} ${((e - c) * mod * PT).toFixed(3)} ${(mod * PT + 0.02).toFixed(3)} re f`);
        c = e;
      }
    }
  }
  const [wx0, wy0, wx1, wy1] = L.work;
  const [rx, ry] = pt(wx0, wy1);
  ops.push(`0.75 G 0.4 w [3 3] 0 d ${rx} ${ry} ${((wx1 - wx0) * PT).toFixed(3)} ${((wy1 - wy0) * PT).toFixed(3)} re S [] 0 d`);
  const lines: [boolean, string][] = [
    [true, `snaptrace Markerblatt ${f.label}`],
    [false, 'Mit 100 % / Originalgröße drucken.'],
    [false, 'Prüfmaß: Außenkante Marker links oben'],
    [false, `bis rechts oben = ${L.checkDist.toFixed(1)} mm`],
    [false, 'Objekt in den gestrichelten Bereich legen.'],
  ];
  const tx = f.m + f.s + 3, availW = (f.w - f.s) / 2 - 3 - tx, availH = f.s;
  let size = 7;
  while (size > 3) {
    const lh = size * 1.25 / PT;
    if (Math.max(...lines.map(([b, t]) => textWidthMm(t, size, b))) <= availW && lh * lines.length <= availH) break;
    size -= 0.25;
  }
  const lh = size * 1.25 / PT;
  const esc = (s: string) => s.replace(/[\\()]/g, m => '\\' + m);
  ops.push('0.35 g');
  lines.forEach(([bold, t], i) => {
    const [x, y] = pt(tx, f.m + lh * (i + 1) - 0.25 * lh);
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size.toFixed(2)} Tf ${x} ${y} Td (${esc(t)}) Tj ET`);
  });
  return buildPdf(f.w, f.h, ops.join('\n'), `snaptrace Markerblatt ${f.label}`);
}

/**
 * 1:1 drawing for checking: the real part laid on the printout must match the outline.
 * Overall dimensions, Ø for circles, R for arcs, centre marks, 50 mm check bar.
 * Returns { pdf, page } or { error }.
 */
export function drawingPDF(objs: readonly Obj[], title: string): { pdf?: Uint8Array<ArrayBuffer>; page?: string; error?: string } {
  const F = exportFrame(objs);
  const M = 12, DIM = 14, HEAD = 16; // margins, dimension band, header band (mm)
  const needW = F.w + 2 * M + DIM, needH = F.h + 2 * M + DIM + HEAD;
  const pages: [string, number, number][] = [['A4', 210, 297], ['A4 quer', 297, 210], ['A3', 297, 420], ['A3 quer', 420, 297]];
  const page = pages.find(([, w, h]) => w >= needW && h >= needH);
  if (!page) return { error: `Das Teil ist mit ${fmtNum(F.w, 0)} × ${fmtNum(F.h, 0)} mm zu groß für A3 im Maßstab 1:1.` };
  const [pname, PW, PH] = page;
  const PT = 72 / 25.4, ops: string[] = [];
  // drawing origin: part bbox placed centred in the area right of / above the dimension bands
  const ox = M + DIM + (PW - 2 * M - DIM - F.w) / 2, oy = M + HEAD + (PH - 2 * M - DIM - HEAD - F.h) / 2;
  const X = (x: number) => ((x - F.x0 + ox) * PT).toFixed(3), Y = (y: number) => ((PH - (y - F.y0 + oy)) * PT).toFixed(3);
  const XP = (x: number) => (x * PT).toFixed(3), YP = (y: number) => ((PH - y) * PT).toFixed(3); // page mm, y down
  const esc = (t: string) => t.replace(/[\\()]/g, m => '\\' + m);
  const text = (x: number, y: number, t: string, size = 9, bold = false, angle = 0, anchor: 'l' | 'c' | 'r' = 'l') => {
    const w = textWidthMm(t, size, bold);
    const dx = anchor === 'c' ? -w / 2 : anchor === 'r' ? -w : 0;
    const c = Math.cos(angle), sn = Math.sin(angle);
    const tx = x + dx * c, ty = y - dx * sn; // y down
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${c.toFixed(5)} ${sn.toFixed(5)} ${(-sn).toFixed(5)} ${c.toFixed(5)} ${XP(tx)} ${YP(ty)} Tm (${esc(t)}) Tj ET`);
  };
  const fmt = (v: number) => fmtNum(v, Math.abs(v - Math.round(v)) < 0.05 ? 0 : 1);

  // outlines
  ops.push('0 G 0.71 w 1 J 1 j');
  for (const o of objs) for (const r of [o.outer, ...o.holes]) {
    ops.push(r.map(([x, y], i) => `${X(x)} ${Y(y)} ${i ? 'l' : 'm'}`).join(' ') + ' h S');
  }
  // centre marks and labels for circles and arcs
  ops.push('0.35 w 0.4 G [4 1.5 1 1.5] 0 d');
  const labels: (Arc | Circle)[] = [];
  for (const o of objs) for (const r of [o.outer, ...o.holes]) {
    if (!r.prims) continue;
    for (const p of r.prims) {
      if (p.t === 'line') continue;
      const ext = p.r + 2;
      if (p.t === 'circle') ops.push(`${X(p.c[0] - ext)} ${Y(p.c[1])} m ${X(p.c[0] + ext)} ${Y(p.c[1])} l ${X(p.c[0])} ${Y(p.c[1] - ext)} m ${X(p.c[0])} ${Y(p.c[1] + ext)} l S`);
      labels.push(p);
    }
  }
  ops.push('[] 0 d 0 G 0 g');
  for (const p of labels) {
    if (p.t === 'circle') {
      text(p.c[0] - F.x0 + ox + p.r * 0.72 + 1, p.c[1] - F.y0 + oy - p.r * 0.72 - 1, `Ø${fmt(2 * p.r)}`, 8);
    } else if (p.r >= 1 && Math.abs(p.sweep) * p.r > 3) {
      const tm = Math.atan2(p.a[1] - p.c[1], p.a[0] - p.c[0]) + p.sweep / 2;
      const lx = p.c[0] + (p.r + 2.5) * Math.cos(tm), ly = p.c[1] + (p.r + 2.5) * Math.sin(tm);
      text(lx - F.x0 + ox, ly - F.y0 + oy + 1, `R${fmt(p.r)}`, 7, false, 0, Math.cos(tm) < -0.3 ? 'r' : Math.cos(tm) > 0.3 ? 'l' : 'c');
    }
  }
  // overall dimensions: width below, height left
  const arrow = (x: number, y: number, dirx: number, diry: number) => { // page mm, filled
    const L = 2.5, W = 0.7, nx = -diry, ny = dirx;
    ops.push(`${XP(x)} ${YP(y)} m ${XP(x - dirx * L + nx * W)} ${YP(y - diry * L + ny * W)} l ${XP(x - dirx * L - nx * W)} ${YP(y - diry * L - ny * W)} l h f`);
  };
  const bx0 = ox, bx1 = ox + F.w, by0 = oy, by1 = oy + F.h;
  ops.push('0.25 w 0 G');
  const dy = by1 + 8; // width dimension line
  ops.push(`${XP(bx0)} ${YP(by1 + 1.5)} m ${XP(bx0)} ${YP(dy + 1.5)} l ${XP(bx1)} ${YP(by1 + 1.5)} m ${XP(bx1)} ${YP(dy + 1.5)} l S`);
  ops.push(`${XP(bx0)} ${YP(dy)} m ${XP(bx1)} ${YP(dy)} l S`);
  arrow(bx0, dy, -1, 0); arrow(bx1, dy, 1, 0);
  text((bx0 + bx1) / 2, dy - 1.2, fmt(F.w), 9, false, 0, 'c');
  const dx = bx0 - 8; // height dimension line
  ops.push(`${XP(bx0 - 1.5)} ${YP(by0)} m ${XP(dx - 1.5)} ${YP(by0)} l ${XP(bx0 - 1.5)} ${YP(by1)} m ${XP(dx - 1.5)} ${YP(by1)} l S`);
  ops.push(`${XP(dx)} ${YP(by0)} m ${XP(dx)} ${YP(by1)} l S`);
  arrow(dx, by0, 0, -1); arrow(dx, by1, 0, 1);
  text(dx - 1.2, (by0 + by1) / 2, fmt(F.h), 9, false, Math.PI / 2, 'c');

  // header: title, scale note, 50 mm check bar
  text(M, M + 4, title, 11, true);
  text(M, M + 9, `Maßstab 1:1 – mit 100 % / Originalgröße drucken. Maße in mm. ${pname}.`, 8);
  const cbx = PW - M - 50, cby = M + 6;
  ops.push(`0.35 w ${XP(cbx)} ${YP(cby)} m ${XP(cbx + 50)} ${YP(cby)} l S`);
  for (let i = 0; i <= 50; i += 10) ops.push(`${XP(cbx + i)} ${YP(cby)} m ${XP(cbx + i)} ${YP(cby - (i % 50 ? 1.5 : 3))} l S`);
  text(cbx + 25, cby + 4, 'Prüfmaß 50 mm', 7, false, 0, 'c');
  return { pdf: buildPdf(PW, PH, ops.join('\n'), title), page: pname };
}

/** EXIF: focal length (35 mm equivalent and real) from JPEG bytes. */
export function readExifFocal(buf: ArrayBuffer): { f35?: number; f?: number } | null {
  try {
    const v = new DataView(buf);
    if (v.getUint16(0) !== 0xFFD8) return null;
    let off = 2;
    while (off < v.byteLength - 4) {
      const marker = v.getUint16(off); const len = v.getUint16(off + 2);
      if (marker === 0xFFE1 && v.getUint32(off + 4) === 0x45786966) {
        const t = off + 10; const le = v.getUint16(t) === 0x4949;
        const u16 = (o: number) => v.getUint16(t + o, le), u32 = (o: number) => v.getUint32(t + o, le);
        const res: { f35?: number; f?: number } = {};
        const readIfd = (o: number, cb: (e: number) => void) => { const n = u16(o); for (let i = 0; i < n; i++) cb(o + 2 + i * 12); };
        let exifPtr: number | null = null;
        readIfd(u32(4), e => { if (u16(e) === 0x8769) exifPtr = u32(e + 8); });
        if (exifPtr != null) readIfd(exifPtr, e => {
          const tag = u16(e);
          if (tag === 0xA405) res.f35 = u16(e + 8);
          if (tag === 0x920A) { const p = u32(e + 8); res.f = u32(p) / u32(p + 4); }
        });
        return res;
      }
      if ((marker & 0xFF00) !== 0xFF00) break;
      off += 2 + len;
    }
  } catch (e) { /* ignore broken EXIF */ }
  return null;
}

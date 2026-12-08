/** Number formatting for German (Austrian) output. */
export const fmtNum = (v: number, d = 1): string =>
  v.toLocaleString('de-AT', { minimumFractionDigits: d, maximumFractionDigits: d });
